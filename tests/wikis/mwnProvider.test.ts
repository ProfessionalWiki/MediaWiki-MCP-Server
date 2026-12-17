import { afterEach, describe, expect, it, vi } from 'vitest';
import { Mwn, type MwnOptions } from 'mwn';
import { MwnProviderImpl, type MwnProvider } from '../../src/wikis/mwnProvider.ts';
import { WikiRegistryImpl } from '../../src/wikis/wikiRegistry.ts';
import type { WikiConfig } from '../../src/config/loadConfig.ts';
import type { runExecSecret } from '../../src/wikis/execSecret.ts';
import { CredentialResolutionError } from '../../src/errors/credentialResolutionError.ts';
import { USER_AGENT } from '../../src/runtime/constants.ts';
import { withRequestContext, withRequestFields } from '../../src/runtime/requestContext.ts';
import { createAppState } from '../../src/wikis/state.ts';
import { signedInAs, wikisSignedInAs } from '../helpers/signedInWiki.ts';
import { rejectionOf } from '../helpers/rejectionOf.ts';

const sample = (name: string): WikiConfig => ({
	sitename: name,
	server: `https://${name}.example.com`,
	articlepath: '/wiki',
	scriptpath: '/w',
});

/** A request as mwn hands it to its HTTP layer: a query as a GET, anything else as a POST. */
interface RawRequest {
	params?: Record<string, string>;
	data?: string;
	headers?: Record<string, string>;
	signal?: AbortSignal;
}

/** A request as the wiki receives it. */
interface SentRequest {
	params: URLSearchParams;
	authorization?: string;
	signal?: AbortSignal;
}

function asSent(request: RawRequest): SentRequest {
	return {
		params: new URLSearchParams(request.data ?? request.params),
		authorization: request.headers?.Authorization,
		signal: request.signal,
	};
}

const SIGNED_IN = signedInAs([]);

const REFUSED = { error: { code: 'internal_api_error_DBQueryError', info: 'transient' } };

interface FakeWikis {
	createMwn: (options: MwnOptions) => Mwn;
	/** The options of each Mwn the provider created: one per sign-in. */
	signIns: MwnOptions[];
	/** Every request the wikis received, in order. */
	requests: SentRequest[];
}

// Each Mwn the provider creates is a real one with only its HTTP layer stubbed,
// so mwn's own sign-in runs. The n-th sign-in is answered with the n-th of
// `answers`, the last repeating; with none given, every sign-in succeeds.
function fakeWikis(...answers: object[]): FakeWikis {
	const signIns: MwnOptions[] = [];
	const requests: SentRequest[] = [];
	return {
		signIns,
		requests,
		createMwn: (options) => {
			const answer = answers[Math.min(signIns.length, answers.length - 1)] ?? SIGNED_IN;
			signIns.push(options);
			const mwn = new Mwn(options);
			vi.spyOn(mwn, 'rawRequest').mockImplementation((async (request: RawRequest) => {
				requests.push(asSent(request));
				return { data: answer };
			}) as never);
			return mwn;
		},
	};
}

const noCommand: typeof runExecSecret = async () => {
	throw new Error('A credential command ran');
};

/** The value of one header each request reached a wiki with, if any. */
interface RecordingWiki {
	createMwn: (options: MwnOptions) => Mwn;
	received: { url?: string; value?: string }[];
	/** From now on, refuses every request with an error that carries it, as axios's errors do. */
	refuse: () => void;
}

// Stubs below mwn's HTTP client rather than at `rawRequest`, so the record is
// what the wiki receives once the client has added its headers.
function wikiReceiving(header: string): RecordingWiki {
	const received: RecordingWiki['received'] = [];
	let refusing = false;
	return {
		received,
		refuse: () => {
			refusing = true;
		},
		createMwn: (options) => {
			const mwn = new Mwn(options);
			mwn.axiosInstance.defaults.adapter = async (config) => {
				const value = config.headers.get(header);
				received.push({
					url: config.url,
					value: typeof value === 'string' ? value : undefined,
				});
				if (refusing) {
					throw Object.assign(new Error('Request failed with status code 400'), {
						config,
						response: { status: 400, config },
					});
				}
				return { data: SIGNED_IN, status: 200, statusText: 'OK', headers: {}, config };
			};
			return mwn;
		},
	};
}

function providerOn(
	wikis: Pick<FakeWikis, 'createMwn'>,
	setup: {
		configs: Record<string, WikiConfig>;
		runtimeToken?: string;
		command?: typeof runExecSecret;
	},
): MwnProviderImpl {
	return new MwnProviderImpl(
		new WikiRegistryImpl(setup.configs, true),
		() => setup.runtimeToken,
		wikis.createMwn,
		setup.command ?? noCommand,
	);
}

// What the wiki receives for a read made through the session the provider hands out.
async function readThrough(
	wikis: FakeWikis,
	provider: MwnProvider,
	key: string,
): Promise<SentRequest | undefined> {
	const mwn = await provider.get(key);
	await mwn.request({ action: 'query', meta: 'siteinfo' });
	return wikis.requests.at(-1);
}

const BOT_PASSWORD = { username: 'Bot@MCP', password: 'secret' };

describe('MwnProviderImpl', () => {
	it('signs in to a wiki once, however often it is asked for', async () => {
		const wikis = fakeWikis();
		const provider = providerOn(wikis, { configs: { a: sample('a') } });

		await provider.get('a');
		await provider.get('a');

		expect(wikis.signIns).toHaveLength(1);
	});

	it('signs in to each wiki on its own', async () => {
		const wikis = fakeWikis();
		const provider = providerOn(wikis, { configs: { a: sample('a'), b: sample('b') } });

		await provider.get('a');
		await provider.get('b');

		expect(wikis.signIns.map((options) => options.apiUrl)).toEqual([
			'https://a.example.com/w/api.php',
			'https://b.example.com/w/api.php',
		]);
	});

	it('signs in afresh on every call when a runtime token is set', async () => {
		const wikis = fakeWikis();
		const provider = providerOn(wikis, { configs: { a: sample('a') }, runtimeToken: 'TOKEN' });

		await provider.get('a');
		await provider.get('a');

		expect(wikis.signIns).toHaveLength(2);
	});

	it('invalidate makes only that wiki sign in again', async () => {
		const wikis = fakeWikis();
		const provider = providerOn(wikis, { configs: { a: sample('a'), b: sample('b') } });

		await provider.get('a');
		await provider.get('b');
		provider.invalidate('a');
		await provider.get('a');
		await provider.get('b');

		expect(wikis.signIns.map((options) => options.apiUrl)).toEqual([
			'https://a.example.com/w/api.php',
			'https://b.example.com/w/api.php',
			'https://a.example.com/w/api.php',
		]);
	});

	it('throws when wiki key is unknown', async () => {
		const provider = providerOn(fakeWikis(), { configs: {} });

		await expect(provider.get('missing')).rejects.toThrow(/not found/);
	});

	it('signs in again on the next call after a failed sign-in', async () => {
		const wikis = fakeWikis(REFUSED, SIGNED_IN);
		const provider = providerOn(wikis, { configs: { a: sample('a') } });

		await expect(provider.get('a')).rejects.toThrow(/transient/);
		await provider.get('a');

		expect(wikis.signIns).toHaveLength(2);
	});

	it('identifies itself to the wiki with the server User-Agent', async () => {
		const wikis = fakeWikis();
		const provider = providerOn(wikis, { configs: { a: sample('a') } });

		await provider.get('a');

		expect(wikis.signIns[0]?.userAgent).toBe(USER_AGENT);
	});

	it('signs in with the OAuth 2 token from config', async () => {
		const wikis = fakeWikis();
		const provider = providerOn(wikis, {
			configs: { a: { ...sample('a'), token: 'config-token' } },
		});

		await provider.get('a');

		expect(new Set(wikis.requests.map((request) => request.authorization))).toEqual(
			new Set(['Bearer config-token']),
		);
	});

	it('runtime token wins over config token', async () => {
		const wikis = fakeWikis();
		const provider = providerOn(wikis, {
			configs: { a: { ...sample('a'), token: 'config-token' } },
			runtimeToken: 'runtime-token',
		});

		await provider.get('a');

		expect(new Set(wikis.requests.map((request) => request.authorization))).toEqual(
			new Set(['Bearer runtime-token']),
		);
	});

	// Built as the server builds it, so the wiring between the request scope and
	// the provider is what is tested. Its Mwn instances are created there too, so
	// their HTTP layer is stubbed on the class.
	describe("a request's token", () => {
		afterEach(() => {
			vi.restoreAllMocks();
		});

		function providerFor(...keys: string[]): MwnProvider {
			return createAppState({
				defaultWiki: keys[0],
				wikis: Object.fromEntries(keys.map((key) => [key, sample(key)])),
				uploadDirs: [],
			}).mwnProvider;
		}

		it('is sent to the wiki it was issued for', async () => {
			const authorizations = wikisSignedInAs([]);
			const provider = providerFor('home', 'added');

			await withRequestContext({ runtimeToken: { value: 'USER-TOKEN', wikiKey: 'home' } }, () =>
				provider.get('home'),
			);

			expect(authorizations).toContain('Bearer USER-TOKEN');
		});

		it('is not sent to a wiki it was not issued for', async () => {
			const authorizations = wikisSignedInAs([]);
			const provider = providerFor('home', 'added');

			await withRequestContext({ runtimeToken: { value: 'USER-TOKEN', wikiKey: 'home' } }, () =>
				provider.get('added'),
			);

			expect(authorizations).not.toHaveLength(0);
			expect(authorizations).not.toContain('Bearer USER-TOKEN');
		});
	});

	it('asserts the user on reads with a bot password, so mwn logs in again on session loss', async () => {
		const wikis = fakeWikis();
		const provider = providerOn(wikis, { configs: { a: { ...sample('a'), ...BOT_PASSWORD } } });

		const read = await readThrough(wikis, provider, 'a');

		expect(read?.params.get('assert')).toBe('user');
	});

	it('does not assert the user on reads with an OAuth 2 token', async () => {
		const wikis = fakeWikis();
		const provider = providerOn(wikis, {
			configs: { a: { ...sample('a'), token: 'config-token' } },
		});

		const read = await readThrough(wikis, provider, 'a');

		expect(read?.params.has('assert')).toBe(false);
	});

	it('does not assert the user on anonymous reads', async () => {
		const wikis = fakeWikis();
		const provider = providerOn(wikis, { configs: { a: sample('a') } });

		const read = await readThrough(wikis, provider, 'a');

		expect(read?.params.has('assert')).toBe(false);
	});

	it('does not log in when a token is configured', async () => {
		const wikis = fakeWikis();
		const provider = providerOn(wikis, {
			configs: { a: { ...sample('a'), token: 'config-token', ...BOT_PASSWORD } },
		});

		await provider.get('a');

		expect(wikis.requests.map((request) => request.params.get('action'))).not.toContain('login');
	});

	it('logs in when a bot password is configured', async () => {
		const wikis = fakeWikis();
		const provider = providerOn(wikis, { configs: { a: { ...sample('a'), ...BOT_PASSWORD } } });

		await provider.get('a');

		const login = wikis.requests.find((request) => request.params.get('action') === 'login');
		expect(login?.params.get('lgname')).toBe('Bot@MCP');
		expect(login?.params.get('lgpassword')).toBe('secret');
	});

	it('only reads site info when the wiki has no credentials', async () => {
		const wikis = fakeWikis();
		const provider = providerOn(wikis, { configs: { a: sample('a') } });

		await provider.get('a');

		expect(wikis.requests.map((request) => request.params.get('meta'))).toEqual(['siteinfo']);
		expect(wikis.requests[0]?.authorization).toBeUndefined();
	});

	it('bounds the sign-in that reaching a wiki for the first time performs', async () => {
		const wikis = fakeWikis();
		const provider = providerOn(wikis, { configs: { a: { ...sample('a'), ...BOT_PASSWORD } } });

		await provider.get('a');

		// Three round-trips that each fund a fresh retry ladder, which `Mwn.init`
		// left carrying no signal at all.
		expect(wikis.requests.map((request) => request.signal)).not.toContain(undefined);
	});

	it('keeps a shared sign-in alive when the caller that triggered it cancels', async () => {
		const wikis = fakeWikis();
		const provider = providerOn(wikis, { configs: { a: sample('a') } });
		const controller = new AbortController();

		await withRequestFields({ signal: controller.signal }, () => provider.get('a'));
		controller.abort();

		// Cached and handed to every concurrent caller, so tying it to the first
		// arrival's cancellation would fail the rest.
		expect(wikis.requests[0]?.signal?.aborted).toBe(false);
	});

	describe('the OAuth 2 token on a raw request', () => {
		const ON_THE_WIKI = 'https://a.example.com/w/rest.php/v1/page/Main_Page';

		async function rawRequestTo(provider: MwnProvider, url: string): Promise<void> {
			const mwn = await provider.get('a');
			await mwn.rawRequest({ url, method: 'get' });
		}

		it('reaches the wiki', async () => {
			const wiki = wikiReceiving('Authorization');
			const provider = providerOn(wiki, { configs: { a: { ...sample('a'), token: 'T' } } });

			await rawRequestTo(provider, ON_THE_WIKI);

			expect(wiki.received.at(-1)?.value).toBe('Bearer T');
		});

		it('reaches the wiki when it comes with the request', async () => {
			const wiki = wikiReceiving('Authorization');
			const provider = providerOn(wiki, { configs: { a: sample('a') }, runtimeToken: 'R' });

			await rawRequestTo(provider, ON_THE_WIKI);

			expect(wiki.received.at(-1)?.value).toBe('Bearer R');
		});

		it('is not sent to a host other than the wiki', async () => {
			const wiki = wikiReceiving('Authorization');
			const provider = providerOn(wiki, { configs: { a: { ...sample('a'), token: 'T' } } });

			await rawRequestTo(provider, 'https://upload.example/a.png');

			expect(wiki.received.at(-1)).toEqual({ url: 'https://upload.example/a.png' });
		});

		it('is not sent by a wiki that signs in with a bot password', async () => {
			const wiki = wikiReceiving('Authorization');
			const provider = providerOn(wiki, { configs: { a: { ...sample('a'), ...BOT_PASSWORD } } });

			await rawRequestTo(provider, ON_THE_WIKI);

			expect(wiki.received.at(-1)?.value).toBeUndefined();
		});
	});

	describe("a caller's address", () => {
		async function read(provider: MwnProvider): Promise<void> {
			const mwn = await provider.get('a');
			await mwn.request({ action: 'query', meta: 'siteinfo' });
		}

		it('reaches the wiki with every request made for that caller', async () => {
			const wiki = wikiReceiving('X-Forwarded-For');
			const provider = providerOn(wiki, { configs: { a: sample('a') } });

			await withRequestFields({ clientAddress: '198.51.100.7' }, () => read(provider));

			expect(new Set(wiki.received.map((request) => request.value))).toEqual(
				new Set(['198.51.100.7']),
			);
		});

		it("is the current caller's on a connection an earlier caller opened", async () => {
			const wiki = wikiReceiving('X-Forwarded-For');
			const provider = providerOn(wiki, { configs: { a: sample('a') } });

			await withRequestFields({ clientAddress: '198.51.100.7' }, () => read(provider));
			await withRequestFields({ clientAddress: '203.0.113.9' }, () => read(provider));

			expect(wiki.received.at(-1)?.value).toBe('203.0.113.9');
		});

		it('is not sent to a host other than the wiki', async () => {
			const wiki = wikiReceiving('X-Forwarded-For');
			const provider = providerOn(wiki, { configs: { a: sample('a') } });

			await withRequestFields({ clientAddress: '198.51.100.7' }, async () => {
				const mwn = await provider.get('a');
				await mwn.rawRequest({ url: 'https://upload.example/a.png', method: 'get' });
			});

			expect(wiki.received.at(-1)).toEqual({ url: 'https://upload.example/a.png' });
		});
	});

	describe('configured headers', () => {
		it('reach the wiki with every request, their credential commands run', async () => {
			const wiki = wikiReceiving('X-Gateway-Key');
			const provider = providerOn(wiki, {
				configs: {
					a: {
						...sample('a'),
						headers: {
							'X-Other': { exec: { command: 'op', args: ['read', 'other'] } },
							'X-Gateway-Key': { exec: { command: 'op', args: ['read', 'gate'] } },
						},
					},
				},
				command: async (spec) => spec.exec.args[1] ?? '',
			});

			const mwn = await provider.get('a');
			await mwn.request({ action: 'query', meta: 'siteinfo' });

			expect(new Set(wiki.received.map((request) => request.value))).toEqual(new Set(['gate']));
		});

		it('reach a wiki that signs in with a token, when none of them is Authorization', async () => {
			const wiki = wikiReceiving('X-Gateway-Key');
			const provider = providerOn(wiki, {
				configs: { a: { ...sample('a'), token: 'T', headers: { 'X-Gateway-Key': 'k3y' } } },
			});

			await provider.get('a');

			expect(wiki.received.at(-1)?.value).toBe('k3y');
		});

		it('are kept out of the error of a failed request', async () => {
			const wiki = wikiReceiving('X-Gateway-Key');
			const provider = providerOn(wiki, {
				configs: { a: { ...sample('a'), headers: { 'X-Gateway-Key': 'k3y' } } },
			});
			const mwn = await provider.get('a');
			wiki.refuse();

			const refused = await rejectionOf(mwn.request({ action: 'query', meta: 'siteinfo' }));

			expect(JSON.stringify(refused)).not.toContain('k3y');
		});

		it("refuse a caller's token on a wiki whose headers carry Authorization", async () => {
			const provider = providerOn(fakeWikis(), {
				configs: { a: { ...sample('a'), headers: { Authorization: 'Basic bWNwOnMzY3JldA==' } } },
				runtimeToken: 'TOKEN',
			});

			await expect(provider.get('a')).rejects.toMatchObject({
				category: 'authentication',
				message: expect.stringMatching(/Authorization/),
			});
		});
	});

	describe('lazy exec-backed credentials', () => {
		const exec = { exec: { command: 'op', args: ['read', 'x'] } };
		const execWiki = (name: string): WikiConfig => ({ ...sample(name), token: exec });
		const execBotPasswordWiki = (name: string): WikiConfig => ({
			...sample(name),
			username: exec,
			password: exec,
		});
		const providerWithRuntimeToken = (command: typeof runExecSecret): MwnProviderImpl =>
			providerOn(fakeWikis(), {
				configs: { a: execWiki('a'), b: execBotPasswordWiki('b') },
				runtimeToken: 'runtime-token',
				command,
			});

		it('runs the exec command once and reuses its value when the wiki signs in again', async () => {
			const command = vi.fn<typeof runExecSecret>().mockResolvedValue('exec-token');
			const wikis = fakeWikis();
			const provider = providerOn(wikis, { configs: { a: execWiki('a') }, command });

			await provider.get('a');
			provider.invalidate('a');
			await provider.get('a');

			expect(command).toHaveBeenCalledOnce();
			expect(new Set(wikis.requests.map((request) => request.authorization))).toEqual(
				new Set(['Bearer exec-token']),
			);
		});

		it('never runs the exec command for a wiki that is not used', async () => {
			const command = vi.fn<typeof runExecSecret>().mockResolvedValue('exec-token');
			const provider = providerOn(fakeWikis(), {
				configs: { a: sample('a'), b: execWiki('b') },
				command,
			});

			await provider.get('a');

			expect(command).not.toHaveBeenCalled();
		});

		it('surfaces a failing exec command as a CredentialResolutionError', async () => {
			const command = vi
				.fn<typeof runExecSecret>()
				.mockRejectedValue(
					new CredentialResolutionError('Could not resolve the "token" credential for wiki "a"'),
				);
			const provider = providerOn(fakeWikis(), { configs: { a: execWiki('a') }, command });

			await expect(provider.get('a')).rejects.toBeInstanceOf(CredentialResolutionError);
		});

		it('does not resolve config secrets when a runtime token is present', async () => {
			const command = vi.fn<typeof runExecSecret>().mockResolvedValue('exec-token');
			const provider = providerWithRuntimeToken(command);

			await provider.get('a');
			await provider.get('b');

			expect(command).not.toHaveBeenCalled();
		});

		it('resolves no config secret ahead of a session a runtime token opens', async () => {
			const command = vi.fn<typeof runExecSecret>().mockResolvedValue('exec-token');
			const provider = providerWithRuntimeToken(command);

			await provider.resolveCredentials('a');
			await provider.resolveCredentials('b');

			expect(command).not.toHaveBeenCalled();
		});

		it('retries a failing exec command on the next call', async () => {
			const command = vi
				.fn<typeof runExecSecret>()
				.mockRejectedValueOnce(new CredentialResolutionError('transient'))
				.mockResolvedValueOnce('exec-token');
			const provider = providerOn(fakeWikis(), { configs: { a: execWiki('a') }, command });

			await expect(provider.get('a')).rejects.toBeInstanceOf(CredentialResolutionError);
			await provider.get('a');

			expect(command).toHaveBeenCalledTimes(2);
		});
	});
});
