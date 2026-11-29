import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CallToolResult } from '@modelcontextprotocol/server';
import { dispatch } from '../../src/runtime/dispatcher.ts';
import { getRuntimeToken } from '../../src/runtime/requestContext.ts';
import type { Tool } from '../../src/runtime/tool.ts';
import { ctxForWiki } from '../helpers/fakeContext.ts';
import { useTempTokenStore } from '../helpers/tempTokenStore.ts';
import { createTokenStore } from '../../src/auth/tokenStore.ts';
import { _resetMetadataCacheForTesting } from '../../src/auth/metadata.ts';
import { verifyWriteGrants } from '../../src/auth/writeGrants.ts';

const grant = 'createeditmovepage';
useTempTokenStore();
const config = {
	sitename: 'Test',
	server: 'https://wiki.example',
	articlepath: '/wiki',
	scriptpath: '/w',
	oauth2ClientId: 'client',
	oauth2RequiredWriteGrants: [grant],
};

function setup(tokens = ['token-one']) {
	const ctx = ctxForWiki(config, 'stdio');
	const acquire = vi.spyOn(ctx.auth.stdioSignIn!, 'acquire');
	for (const token of tokens) acquire.mockResolvedValueOnce(token);
	const writes: string[] = [];
	const tool: Tool<Record<string, never>> = {
		name: 'test-write',
		description: 'Test write',
		inputSchema: {},
		annotations: { readOnlyHint: false },
		async handle(_args, callCtx): Promise<CallToolResult> {
			writes.push(getRuntimeToken(callCtx.wiki.key) ?? '');
			return { content: [{ type: 'text', text: 'written' }] };
		},
	};
	return { ctx, writes, call: () => dispatch(tool, ctx)({}) };
}

function mockResources(scopes: unknown, grants: unknown) {
	const fetchMock = vi.fn(async (url: URL, init: RequestInit) => {
		const body = url.pathname.endsWith('/scopes') ? { scopes } : { grants };
		expect(init.redirect).toBe('error');
		return Response.json(body);
	});
	vi.stubGlobal('fetch', fetchMock);
	return fetchMock;
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	_resetMetadataCacheForTesting();
});

describe('OAuth write-grant verification', () => {
	it('checks both resources with the same token that reaches the write', async () => {
		const fetchMock = mockResources({ 0: 'basic', 1: grant }, ['basic', grant]);
		const { call, writes } = setup();
		expect((await call()).isError).toBeUndefined();
		expect(writes).toEqual(['token-one']);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		for (const [url, init] of fetchMock.mock.calls) {
			expect(url.origin).toBe('https://wiki.example');
			expect(url.pathname).toMatch(/^\/w\/rest\.php\/oauth2\/resource\/(scopes|profile)$/);
			expect(init.headers).toMatchObject({ Authorization: 'Bearer token-one' });
		}
	});

	it('verifies again with the newly acquired token after refresh', async () => {
		const fetchMock = mockResources([grant], [grant]);
		const { call, writes } = setup(['token-before', 'token-after']);
		await call();
		await call();
		expect(writes).toEqual(['token-before', 'token-after']);
		expect(
			fetchMock.mock.calls.map(
				([, init]) => (init.headers as Record<string, string>).Authorization,
			),
		).toEqual([
			'Bearer token-before',
			'Bearer token-before',
			'Bearer token-after',
			'Bearer token-after',
		]);
	});

	it('checks the actual refreshed token, not the expired token or stored scope metadata', async () => {
		await createTokenStore().put('wiki-key', {
			access_token: 'expired-token',
			refresh_token: 'refresh-token',
			expires_at: '2000-01-01T00:00:00Z',
			obtained_at: '2000-01-01T00:00:00Z',
			scopes: [],
			issuer: 'https://wiki.example',
		});
		const seen: string[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: string | URL, init?: RequestInit) => {
				const url = new URL(input);
				if (url.pathname === '/.well-known/oauth-authorization-server') {
					return Response.json({
						issuer: url.origin,
						authorization_endpoint: `${url.origin}/authorize`,
						token_endpoint: `${url.origin}/token`,
					});
				}
				if (url.pathname === '/token') {
					return Response.json({ access_token: 'refreshed-token', expires_in: 3600 });
				}
				seen.push(new Headers(init?.headers).get('Authorization') ?? '');
				return Response.json(
					url.pathname.endsWith('/scopes') ? { scopes: [grant] } : { grants: [grant] },
				);
			}),
		);
		const ctx = ctxForWiki(config, 'stdio');
		const writes: string[] = [];
		const tool: Tool<Record<string, never>> = {
			name: 'test-write',
			description: 'Test write',
			inputSchema: {},
			annotations: { readOnlyHint: false },
			async handle(_args, callCtx) {
				writes.push(getRuntimeToken(callCtx.wiki.key) ?? '');
				return { content: [{ type: 'text', text: 'written' }] };
			},
		};
		expect((await dispatch(tool, ctx)({})).isError).toBeUndefined();
		expect(seen).toEqual(['Bearer refreshed-token', 'Bearer refreshed-token']);
		expect(writes).toEqual(['refreshed-token']);
	});

	it.each([
		'//other.example',
		'/../elsewhere',
		'/a/../b',
		'/w\\evil',
		'/w%2fother',
		'/w?test',
		'/w#x',
		'/w//other',
	])('refuses unsafe script paths', async (path) => {
		const fetchMock = mockResources([grant], [grant]);
		await expect(
			verifyWriteGrants('https://wiki.example', path, 'token-one', [grant]),
		).rejects.toThrow();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it.each([
		'http://wiki.example',
		'https://user@wiki.example',
		'https://wiki.example/path',
		'https://wiki.example?query',
	])('refuses unsafe servers', async (server) => {
		const fetchMock = mockResources([grant], [grant]);
		await expect(verifyWriteGrants(server, '/w', 'token-one', [grant])).rejects.toThrow();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('keeps unprotected writes and protected reads compatible', async () => {
		const fetchMock = mockResources([grant], [grant]);
		const protectedCtx = ctxForWiki(config, 'stdio');
		vi.spyOn(protectedCtx.auth.stdioSignIn!, 'acquire').mockResolvedValue('token-one');
		const readTool: Tool<Record<string, never>> = {
			name: 'test-read',
			description: 'Test read',
			inputSchema: {},
			annotations: { readOnlyHint: true },
			async handle() {
				return { content: [{ type: 'text', text: 'read' }] };
			},
		};
		expect((await dispatch(readTool, protectedCtx)({})).isError).toBeUndefined();
		const unprotectedCtx = ctxForWiki(
			{ ...config, oauth2ClientId: undefined, oauth2RequiredWriteGrants: undefined },
			'http',
		);
		const writeTool: Tool<Record<string, never>> = {
			name: 'test-write',
			description: 'Test write',
			inputSchema: {},
			annotations: { readOnlyHint: false },
			async handle() {
				return { content: [{ type: 'text', text: 'write' }] };
			},
		};
		expect((await dispatch(writeTool, unprotectedCtx)({})).isError).toBeUndefined();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it.each([
		[[], [grant]],
		[['basic'], [grant]],
		[[grant], []],
		[[grant], undefined],
		[[grant], ['basic']],
		[[grant], { unexpected: grant }],
	])('refuses missing or malformed client/token grants', async (scopes, grants) => {
		mockResources(scopes, grants);
		const { call, writes } = setup();
		expect((await call()).isError).toBe(true);
		expect(writes).toEqual([]);
	});

	it.each([
		'http error',
		'redirect',
		'network error',
		'timeout',
		'malformed json',
		'oversized response',
	])('refuses %s without exposing the token', async (failure) => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: URL, init: RequestInit) => {
				expect(init.signal).toBeInstanceOf(AbortSignal);
				if (failure === 'timeout') throw new DOMException('Timed out', 'TimeoutError');
				if (failure === 'network error') throw new Error('token-one');
				if (failure === 'http error') return new Response('token-one', { status: 500 });
				if (failure === 'redirect')
					return new Response(null, {
						status: 302,
						headers: { Location: 'https://other.example' },
					});
				if (failure === 'malformed json') return new Response('token-one');
				return new Response('x'.repeat(65537));
			}),
		);
		const { call, writes } = setup();
		const result = await call();
		expect(result.isError).toBe(true);
		expect(JSON.stringify(result)).not.toContain('token-one');
		expect(writes).toEqual([]);
	});

	it('refuses protected writes over HTTP transport instead of bypassing verification', async () => {
		const ctx = ctxForWiki({ ...config, oauth2ClientId: undefined, token: 'static-token' }, 'http');
		const tool: Tool<Record<string, never>> = {
			name: 'test-write',
			description: 'Test write',
			inputSchema: {},
			annotations: { readOnlyHint: false },
			async handle() {
				throw new Error('must not write');
			},
		};
		expect((await dispatch(tool, ctx)({})).isError).toBe(true);
	});

	it('enforces read-only on dynamically added wikis for extension write tools too', async () => {
		const ctx = ctxForWiki(
			{
				...config,
				oauth2ClientId: undefined,
				oauth2RequiredWriteGrants: undefined,
				readOnly: true,
			},
			'stdio',
		);
		const tool: Tool<Record<string, never>> = {
			name: 'extension-write',
			description: 'Extension write',
			inputSchema: {},
			annotations: { readOnlyHint: false },
			async handle() {
				throw new Error('must not write');
			},
		};
		expect((await dispatch(tool, ctx)({})).isError).toBe(true);
	});
});
