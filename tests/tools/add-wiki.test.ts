import { describe, it, expect, vi, beforeEach } from 'vitest';
import { allTools } from '../../src/tools/index.ts';

vi.mock('../../src/wikis/wikiDiscovery.ts', () => ({
	discoverWiki: vi.fn(),
}));

import type { RegisteredTool } from '@modelcontextprotocol/server';
import { discoverWiki } from '../../src/wikis/wikiDiscovery.ts';
import { WikiTimeoutError } from '../../src/errors/wikiTimeoutError.ts';
import { WIKI_CONNECT_TIMEOUT_MS } from '../../src/runtime/callDeadline.ts';
import { SsrfValidationError } from '../../src/outbound/ssrfGuard.ts';
import { DuplicateWikiKeyError, WikiRegistryImpl } from '../../src/wikis/wikiRegistry.ts';
import type { WikiConfig } from '../../src/config/loadConfig.ts';
import { reconcileTools } from '../../src/runtime/reconcile.ts';
import { WRITE_TOOL_NAMES } from '../../src/runtime/wikiCapability.ts';
import { formatPayload } from '../../src/results/format.ts';
import { assertStructuredError, assertStructuredSuccess } from '../helpers/structuredResult.ts';
import { fakeManagementContext } from '../helpers/fakeContext.ts';
import { addWiki } from '../../src/tools/add-wiki.ts';
import { dispatch } from '../../src/runtime/dispatcher.ts';

describe('add-wiki', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('returns a structured payload on success and reconciles', async () => {
		vi.mocked(discoverWiki).mockResolvedValue({
			servername: 'example.org',
			sitename: 'Example Wiki',
			server: 'https://example.org',
			articlepath: '/wiki',
			scriptpath: '/w',
		});

		const reconcile = vi.fn();
		const add = vi.fn();
		const ctx = fakeManagementContext({
			reconcile,
			wikis: {
				getAll: () => ({}),
				get: () => undefined,
				add,
				remove: () => {},
				isManagementAllowed: () => true,
			},
		});
		const result = await dispatch(addWiki, ctx)({ wikiUrl: 'https://example.org/' });

		const text = assertStructuredSuccess(result);
		expect(text).toBe(
			formatPayload({
				wikiKey: 'example.org',
				sitename: 'Example Wiki',
				server: 'https://example.org',
				articlepath: '/wiki',
				scriptpath: '/w',
			}),
		);
		expect(add).toHaveBeenCalledWith(
			'example.org',
			expect.objectContaining({
				sitename: 'Example Wiki',
				server: 'https://example.org',
				articlepath: '/wiki',
				scriptpath: '/w',
			}),
		);
		expect(reconcile).toHaveBeenCalledTimes(1);
	});

	function discoversExampleOrg(): void {
		vi.mocked(discoverWiki).mockResolvedValue({
			servername: 'example.org',
			sitename: 'Example Wiki',
			server: 'https://example.org',
			articlepath: '/wiki',
			scriptpath: '/w',
		});
	}

	function wikiConfig(overrides: Partial<WikiConfig> = {}): WikiConfig {
		return {
			sitename: 'Existing',
			server: 'https://existing.example',
			articlepath: '/wiki',
			scriptpath: '/w',
			...overrides,
		};
	}

	it('makes the added wiki read-only when every configured wiki is read-only', async () => {
		discoversExampleOrg();
		const registry = new WikiRegistryImpl(
			{ 'existing.example': wikiConfig({ readOnly: true }) },
			true,
		);
		const ctx = fakeManagementContext({ reconcile: vi.fn(), wikis: registry });

		await dispatch(addWiki, ctx)({ wikiUrl: 'https://example.org/' });

		expect(registry.get('example.org')?.readOnly).toBe(true);
	});

	it('makes dynamically added wikis read-only when a grant policy is configured', async () => {
		discoversExampleOrg();
		const registry = new WikiRegistryImpl(
			{ 'existing.example': wikiConfig({ oauth2RequiredWriteGrants: ['createeditmovepage'] }) },
			true,
		);
		const ctx = fakeManagementContext({ reconcile: vi.fn(), wikis: registry });
		await dispatch(addWiki, ctx)({ wikiUrl: 'https://example.org/' });
		expect(registry.get('example.org')?.readOnly).toBe(true);
	});

	it('leaves the added wiki writable when any configured wiki is writable', async () => {
		discoversExampleOrg();
		const registry = new WikiRegistryImpl(
			{
				'ro.example': wikiConfig({ readOnly: true }),
				'rw.example': wikiConfig({ readOnly: false }),
			},
			true,
		);
		const ctx = fakeManagementContext({ reconcile: vi.fn(), wikis: registry });

		await dispatch(addWiki, ctx)({ wikiUrl: 'https://example.org/' });

		expect(registry.get('example.org')?.readOnly).toBe(false);
	});

	// The behaviour the inheritance exists for, proven through the real registry
	// and the real gating rules rather than by composing two unit assertions.
	it('keeps the write tools hidden after adding a wiki to a read-only deployment', async () => {
		discoversExampleOrg();
		const registry = new WikiRegistryImpl({ 'ro.example': wikiConfig({ readOnly: true }) }, true);
		const ctx = fakeManagementContext({ reconcile: vi.fn(), wikis: registry });

		const tools = new Map<string, RegisteredTool>();
		const states = new Map<string, boolean>();
		for (const name of [...WRITE_TOOL_NAMES, 'get-page']) {
			states.set(name, true);
			tools.set(name, {
				get enabled() {
					return states.get(name) === true;
				},
				enable: () => states.set(name, true),
				disable: () => states.set(name, false),
			} as unknown as RegisteredTool);
		}
		const deps = {
			wikiRegistry: registry,
			transport: 'http' as const,
			wikiProbe: {
				inspect: async () => ({ reachable: true, extensions: new Set<string>() }),
			} as never,
			extensionPacks: [],
			descriptors: allTools,
		};

		await reconcileTools(tools, deps);
		expect(states.get('update-page')).toBe(false);

		await dispatch(addWiki, ctx)({ wikiUrl: 'https://example.org/' });
		await reconcileTools(tools, deps);

		// Still hidden: the added wiki inherited the deployment's read-only posture.
		expect(states.get('update-page')).toBe(false);
		expect(states.get('get-page')).toBe(true);
	});

	it('categorises SSRF rejections as invalid_input', async () => {
		vi.mocked(discoverWiki).mockRejectedValue(
			new SsrfValidationError(
				'Refusing to fetch URL resolving to non-public address 169.254.169.254 (linkLocal): http://169.254.169.254/',
			),
		);

		const reconcile = vi.fn();
		const ctx = fakeManagementContext({ reconcile });
		const result = await dispatch(addWiki, ctx)({ wikiUrl: 'http://169.254.169.254/' });

		const envelope = assertStructuredError(result, 'invalid_input');
		expect(envelope.message).toMatch(/Failed to add wiki:.*169\.254\.169\.254/);
		expect(reconcile).not.toHaveBeenCalled();
	});

	it('categorises duplicate-wiki-key failures as conflict', async () => {
		vi.mocked(discoverWiki).mockResolvedValue({
			servername: 'example.org',
			sitename: 'Example',
			server: 'https://example.org',
			articlepath: '/wiki',
			scriptpath: '/w',
		});

		const reconcile = vi.fn();
		const add = vi.fn().mockImplementation(() => {
			throw new DuplicateWikiKeyError('example.org');
		});
		const ctx = fakeManagementContext({
			reconcile,
			wikis: {
				getAll: () => ({}),
				get: () => undefined,
				add,
				remove: () => {},
				isManagementAllowed: () => true,
			},
		});
		const result = await dispatch(addWiki, ctx)({ wikiUrl: 'https://example.org/' });

		const envelope = assertStructuredError(result, 'conflict');
		expect(envelope.message).toBe('Wiki "example.org" already exists in configuration');
		expect(reconcile).not.toHaveBeenCalled();
	});

	it('categorises unexpected discoverWiki errors as upstream_failure', async () => {
		vi.mocked(discoverWiki).mockRejectedValue(new Error('Connection refused'));

		const reconcile = vi.fn();
		const ctx = fakeManagementContext({ reconcile });
		const result = await dispatch(addWiki, ctx)({ wikiUrl: 'https://example.org/' });

		const envelope = assertStructuredError(result, 'upstream_failure');
		expect(envelope.message).toMatch(/Failed to add wiki: Connection refused/);
		expect(reconcile).not.toHaveBeenCalled();
	});

	it('gives discovery the budget for reaching a wiki the first time', async () => {
		vi.mocked(discoverWiki).mockResolvedValue(null);

		await dispatch(
			addWiki,
			fakeManagementContext({ reconcile: vi.fn() }),
		)({
			wikiUrl: 'https://example.org/',
		});

		// The phase also picks the timeout message: one about reaching the wiki,
		// not one about a call that may have landed.
		expect(vi.mocked(discoverWiki).mock.calls[0]?.[1]).toMatchObject({
			timeoutMs: WIKI_CONNECT_TIMEOUT_MS,
			phase: 'connecting',
		});
	});

	it('names a discovery timeout rather than blaming the URL', async () => {
		vi.mocked(discoverWiki).mockRejectedValue(new WikiTimeoutError(15_000, 'connecting'));

		const reconcile = vi.fn();
		const ctx = fakeManagementContext({ reconcile });
		const result = await dispatch(addWiki, ctx)({ wikiUrl: 'https://example.org/' });

		const envelope = assertStructuredError(result, 'upstream_failure', 'request-timeout');
		expect(envelope.message).toMatch(/Gave up trying to reach the wiki/);
		// add-wiki changes this server's list of wikis, not a wiki, so there is no
		// wiki write that could have landed.
		expect(envelope.message).not.toMatch(/may or may not have been applied/);
		expect(reconcile).not.toHaveBeenCalled();
	});

	it('does not call reconcile on the DuplicateWikiKeyError path', async () => {
		vi.mocked(discoverWiki).mockResolvedValue({
			servername: 'example.org',
			sitename: 'Example Wiki',
			server: 'https://example.org',
			articlepath: '/wiki',
			scriptpath: '/w',
		});

		const reconcile = vi.fn();
		const add = vi.fn().mockImplementation(() => {
			throw new DuplicateWikiKeyError('example.org');
		});
		const ctx = fakeManagementContext({
			reconcile,
			wikis: {
				getAll: () => ({}),
				get: () => undefined,
				add,
				remove: () => {},
				isManagementAllowed: () => true,
			},
		});
		const result = await dispatch(addWiki, ctx)({ wikiUrl: 'https://example.org/' });

		assertStructuredError(result, 'conflict');
		expect(reconcile).not.toHaveBeenCalled();
	});

	it('does not call reconcile on the SsrfValidationError path', async () => {
		vi.mocked(discoverWiki).mockRejectedValue(new SsrfValidationError('rejected'));

		const reconcile = vi.fn();
		const ctx = fakeManagementContext({ reconcile });
		const result = await dispatch(addWiki, ctx)({ wikiUrl: 'https://example.org/' });

		assertStructuredError(result, 'invalid_input');
		expect(reconcile).not.toHaveBeenCalled();
	});
});
