import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { INVALID_SPAN_CONTEXT, trace, type Tracer } from '@opentelemetry/api';
import { createServer } from '../src/server.ts';
import { fakeContext } from './helpers/fakeContext.ts';

/** Stands in for the OpenTelemetry SDK an operator loads, noting the name of each span. */
function registerSpanRecorder(): string[] {
	const spanNames: string[] = [];
	const startSpan = (name: string) => {
		spanNames.push(name);
		return trace.wrapSpanContext(INVALID_SPAN_CONTEXT);
	};
	const startActiveSpan: Tracer['startActiveSpan'] = () => {
		throw new Error('registerSpanRecorder: startActiveSpan is not supported');
	};
	trace.setGlobalTracerProvider({ getTracer: () => ({ startSpan, startActiveSpan }) });
	return spanNames;
}

async function callListWikis(): Promise<void> {
	const server = await createServer(fakeContext());
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: 'telemetry-test', version: '0.0.0' });
	await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
	try {
		await client.callTool({ name: 'list-wikis', arguments: {} });
	} finally {
		await client.close();
	}
}

describe('MCP_OPENTELEMETRY', () => {
	afterEach(() => {
		trace.disable();
		vi.unstubAllEnvs();
	});

	it('records a span for a tool call when set to true', async () => {
		vi.stubEnv('MCP_OPENTELEMETRY', 'true');
		const spanNames = registerSpanRecorder();

		await callListWikis();

		expect(spanNames).toContain('tools/call list-wikis');
	});

	it('records nothing when unset, even with an OpenTelemetry SDK loaded', async () => {
		vi.stubEnv('MCP_OPENTELEMETRY', undefined);
		const spanNames = registerSpanRecorder();

		await callListWikis();

		expect(spanNames).toEqual([]);
	});
});
