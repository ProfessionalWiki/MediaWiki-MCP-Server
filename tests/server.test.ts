import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createServer } from '../src/server.ts';
import { fakeContext } from './helpers/fakeContext.ts';
import { fakeAuthPolicy } from './helpers/fakeAuthPolicy.ts';
import type { SharedContext } from '../src/runtime/context.ts';
import type { WikiProbe } from '../src/wikis/wikiProbe.ts';
import { neowikiPack } from '../src/tools/extensions/neowiki/index.ts';
import { rightsEverywhere } from './helpers/fakeUserRights.ts';
import { wikisSignedInAs } from './helpers/signedInWiki.ts';
import { fakeLogger } from './helpers/fakeLogger.ts';
import { metricsOff } from './helpers/metrics.ts';
import { createAppState } from '../src/wikis/state.ts';
import { createSharedContext } from '../src/runtime/createContext.ts';
import { withRequestContext } from '../src/runtime/requestContext.ts';

const wikiConfig = {
	sitename: 'Test',
	server: 'https://test.wiki',
	articlepath: '/wiki',
	scriptpath: '/w',
	tags: null,
};

describe('createServer capabilities', () => {
	it('does not advertise the logging capability', async () => {
		const server = await createServer(fakeContext());
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		const client = new Client({ name: 'server-test', version: '0.0.0' });
		await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
		try {
			// The positive assertion anchors the negative one: without it, a
			// capabilities object that never arrived would also pass.
			expect(client.getServerCapabilities()?.tools).toBeDefined();
			expect(client.getServerCapabilities()?.logging).toBeUndefined();
		} finally {
			await client.close();
		}
	});

	it('rejects construction when the initial gating pass fails', async () => {
		const ctx = fakeContext({
			wikiProbe: {
				// Fails the construction-time gating pass, after tool registration.
				inspect: (async () => {
					throw new Error('probe exploded');
				}) as never,
				invalidate: (() => {}) as never,
			},
		});
		await expect(createServer(ctx)).rejects.toThrow('probe exploded');
	});
});

async function offeredToolNames(ctx: SharedContext): Promise<string[]> {
	const server = await createServer(ctx);
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: 'server-test', version: '0.0.0' });
	await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
	try {
		return (await client.listTools()).tools.map((tool) => tool.name);
	} finally {
		await client.close();
	}
}

describe('createServer tool offering', () => {
	it('offers the stored sign-in tools on stdio', async () => {
		const names = await offeredToolNames(fakeContext());

		expect(names).toContain('oauth-status');
	});

	it('leaves the stored sign-in tools out over HTTP', async () => {
		const names = await offeredToolNames(
			fakeContext({ auth: fakeAuthPolicy({ transport: 'http' }) }),
		);

		expect(names).toContain('get-page');
		expect(names).not.toContain('oauth-status');
	});
});

// The production services, as the HTTP transport builds them, on one wiki.
function liveContext(): SharedContext {
	const state = createAppState('http', {
		defaultWiki: 'local',
		wikis: {
			local: {
				sitename: 'Local',
				server: 'http://wiki.invalid',
				articlepath: '/wiki',
				scriptpath: '/w',
			},
		},
		uploadDirs: [],
	});
	return createSharedContext({
		logger: fakeLogger(),
		state,
		auth: fakeAuthPolicy({ transport: 'http' }),
		metrics: metricsOff(),
	});
}

describe('createServer for a caller with a token', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('leaves out a write tool the wiki says the token lacks the rights for', async () => {
		wikisSignedInAs(['read', 'edit', 'createpage']);

		const names = await withRequestContext(
			{ runtimeToken: { value: 'signed-in', wikiKey: 'local' } },
			() => offeredToolNames(liveContext()),
		);

		expect(names).toContain('create-page');
		expect(names).not.toContain('delete-page');
	});

	it('sends a forwarded token to no wiki', async () => {
		const authorizations = wikisSignedInAs(['read']);

		await withRequestContext({ runtimeToken: { value: 'forwarded', wikiKey: null } }, () =>
			offeredToolNames(liveContext()),
		);

		expect(authorizations).not.toContain('Bearer forwarded');
	});
});

function probeFinding(extensions: readonly string[]): WikiProbe {
	return {
		inspect: async () => ({ reachable: true, extensions: new Set(extensions) }),
		invalidate: (() => {}) as never,
	};
}

async function serverInstructions(ctx: SharedContext): Promise<string | undefined> {
	const server = await createServer(ctx);
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: 'server-test', version: '0.0.0' });
	await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
	try {
		return client.getInstructions();
	} finally {
		await client.close();
	}
}

describe('createServer instructions', () => {
	it("adds a pack's instructions while a wiki has its extension", async () => {
		const instructions = await serverInstructions(
			fakeContext({ wikiProbe: probeFinding(['NeoWiki']) }),
		);

		expect(instructions).toContain(neowikiPack.instructions);
	});

	it('names the write tools the caller lacks the rights for', async () => {
		const instructions = await serverInstructions(
			fakeContext({ userRights: rightsEverywhere(['edit']) }),
		);

		expect(instructions).toContain('protect-page');
	});

	it("leaves out a pack's instructions while no wiki has its extension", async () => {
		const instructions = await serverInstructions(
			fakeContext({ wikiProbe: probeFinding(['SemanticMediaWiki']) }),
		);

		expect(instructions).toContain('list-wikis');
		expect(instructions).not.toContain(neowikiPack.instructions);
	});
});

describe('createServer change publishing', () => {
	it('does not publish during construction', async () => {
		const publisher = { toolsChanged: vi.fn(), resourcesChanged: vi.fn() };
		await createServer(fakeContext(), { publisher });
		expect(publisher.toolsChanged).not.toHaveBeenCalled();
		expect(publisher.resourcesChanged).not.toHaveBeenCalled();
	});

	it('publishes through the supplied publisher when a management tool reconciles', async () => {
		const wikis: Record<string, typeof wikiConfig> = {
			'test-wiki': wikiConfig,
			'fr.wikipedia.org': wikiConfig,
			'de.wikipedia.org': wikiConfig,
		};
		const ctx = fakeContext({
			wikis: {
				getAll: () => wikis as never,
				get: ((key: string) => (Object.hasOwn(wikis, key) ? wikis[key] : undefined)) as never,
				add: vi.fn() as never,
				remove: ((key: string) => {
					delete wikis[key];
				}) as never,
				isManagementAllowed: () => true,
			},
			wikiCache: { invalidate: vi.fn() as never },
		});
		const publisher = { toolsChanged: vi.fn(), resourcesChanged: vi.fn() };
		const server = await createServer(ctx, { publisher });

		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		const client = new Client({ name: 'server-test', version: '0.0.0' });
		await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
		try {
			const result = await client.callTool({
				name: 'remove-wiki',
				arguments: { uri: 'mcp://wikis/fr.wikipedia.org' },
			});
			expect(result.isError ?? false).toBe(false);
			expect(publisher.resourcesChanged).toHaveBeenCalledTimes(1);
			expect(publisher.toolsChanged).toHaveBeenCalledTimes(1);
			expect(publisher.resourcesChanged.mock.invocationCallOrder[0]).toBeLessThan(
				publisher.toolsChanged.mock.invocationCallOrder[0],
			);
		} finally {
			await client.close();
		}
	});
});
