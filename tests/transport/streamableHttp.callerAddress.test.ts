// Through the real buildApp, which decides whose X-Forwarded-For is believed.
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { McpServer } from '@modelcontextprotocol/server';
import { buildApp } from '../../src/transport/streamableHttp.ts';
import { getClientAddress } from '../../src/runtime/requestContext.ts';
import { fakeAppDeps } from '../helpers/fakeAppDeps.ts';

// The address a tool call's wiki requests are made for, when the call arrives
// carrying `forwardedFor` at a server trusting `trustedProxies`.
async function callerAddress(
	trustedProxies: string[],
	forwardedFor: string,
): Promise<string | undefined> {
	const { app } = buildApp(
		fakeAppDeps({
			trustedProxies,
			createServerFn: () => {
				const server = new McpServer(
					{ name: 'address-app', version: '0.0.0' },
					{ capabilities: { tools: {} } },
				);
				server.registerTool('address', { description: 'test tool', inputSchema: {} }, () => ({
					content: [{ type: 'text' as const, text: getClientAddress() ?? 'none' }],
				}));
				return server;
			},
		}),
	);
	const res = await request(app)
		.post('/mcp')
		.set('Accept', 'application/json, text/event-stream')
		.set('X-Forwarded-For', forwardedFor)
		.send({
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/call',
			params: { name: 'address', arguments: {} },
		});
	const message = JSON.parse(/^data: (.*)$/m.exec(res.text)?.[1] ?? '{}');
	return message.result?.content?.[0]?.text;
}

describe("a caller's address", () => {
	it('is the connecting address when no proxy is trusted, whatever X-Forwarded-For says', async () => {
		expect(await callerAddress([], '198.51.100.7')).toMatch(/^(::ffff:)?127\.0\.0\.1$/);
	});

	it('is the one a trusted proxy forwarded for, not ones the caller sent it', async () => {
		expect(await callerAddress(['127.0.0.1'], '203.0.113.9, 198.51.100.7')).toBe('198.51.100.7');
	});
});
