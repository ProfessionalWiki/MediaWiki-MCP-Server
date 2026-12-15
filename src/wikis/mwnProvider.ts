import type { Mwn, MwnOptions } from 'mwn';
import { USER_AGENT } from '../runtime/constants.ts';
import { callDeadline, WIKI_CONNECT_TIMEOUT_MS } from '../runtime/callDeadline.ts';
import { withCallBounds } from './abortableMwn.ts';
import type { ExecSecret, WikiConfig } from '../config/loadConfig.ts';
import { redactAuthorizationHeader, wrapMwnErrors } from './mwnErrorSanitizer.ts';
import { forwardCallerAddress } from './callerAddress.ts';
import { CALLER_COOKIE_LIMITS, cookieJarPerCaller } from './cookieJar.ts';
import { monotonicNow } from '../runtime/clock.ts';
import type { WikiRegistry } from './wikiRegistry.ts';
import type { Transport } from '../runtime/authShape.ts';

export interface MwnProvider {
	get(wikiKey: string): Promise<Mwn>;
	invalidate(wikiKey: string): void;
}

export class MwnProviderImpl implements MwnProvider {
	// Cache the Promise, not the resolved instance, so concurrent first-calls
	// for the same wiki share a single login / getSiteInfo round-trip.
	private readonly cache = new Map<string, Promise<Mwn>>();

	// Resolved exec-backed secrets, cached per `${wikiKey} ${field}` for the
	// process lifetime. Caches the Promise so concurrent first-resolves share one
	// command run; a rejection is evicted so a transient failure can retry.
	private readonly secretCache = new Map<string, Promise<string | null>>();

	public constructor(
		private readonly wikis: WikiRegistry,
		private readonly getRuntimeToken: (wikiKey: string) => string | undefined,
		private readonly createMwn: (options: MwnOptions) => Mwn,
		private readonly runExecSecret: (spec: ExecSecret, descriptor: string) => Promise<string>,
		private readonly transport: Transport,
	) {}

	public async get(wikiKey: string): Promise<Mwn> {
		const config = this.wikis.get(wikiKey);
		if (!config) {
			throw new Error(`Wiki "${wikiKey}" not found`);
		}
		return this.getInstance(wikiKey, config);
	}

	private async getInstance(key: string, config: Readonly<WikiConfig>): Promise<Mwn> {
		const runtimeToken = this.getRuntimeToken(key);
		if (runtimeToken) {
			return this.create(key, config, runtimeToken);
		}

		let pending = this.cache.get(key);
		if (!pending) {
			pending = this.create(key, config);
			this.cache.set(key, pending);
			// On failure, remove from cache so the next call retries rather than
			// permanently caching the rejected Promise.
			pending.catch(() => {
				this.cache.delete(key);
			});
		}
		return pending;
	}

	public invalidate(key: string): void {
		// Only the live mwn instance is dropped — e.g. after an OAuth token
		// refresh. secretCache is intentionally left intact: a config-derived
		// exec secret is stable for the process, so re-running the command
		// would be wasteful.
		this.cache.delete(key);
	}

	private async resolveSecret(
		wikiKey: string,
		field: 'token' | 'username' | 'password',
		raw: string | ExecSecret | null | undefined,
	): Promise<string | null> {
		if (raw === null || raw === undefined) {
			return null;
		}
		if (typeof raw === 'string') {
			return raw;
		}
		const cacheKey = `${wikiKey} ${field}`;
		let pending = this.secretCache.get(cacheKey);
		if (!pending) {
			pending = this.runExecSecret(raw, `the "${field}" credential for wiki "${wikiKey}"`);
			this.secretCache.set(cacheKey, pending);
			// Evict a rejected resolution so the next use of the wiki retries
			// rather than permanently caching a transient failure.
			pending.catch(() => {
				this.secretCache.delete(cacheKey);
			});
		}
		return pending;
	}

	private async create(
		key: string,
		config: Readonly<WikiConfig>,
		runtimeToken?: string,
	): Promise<Mwn> {
		const { server, scriptpath } = config;

		// A runtime token always wins, so config secrets are not even resolved
		// in that path. Otherwise resolve the config token; only if there is no
		// token at all do we resolve the bot-password pair.
		const token = runtimeToken ? undefined : await this.resolveSecret(key, 'token', config.token);
		const effectiveToken: string | undefined = runtimeToken ?? token ?? undefined;

		let username: string | null = null;
		let password: string | null = null;
		if (!effectiveToken) {
			username = await this.resolveSecret(key, 'username', config.username);
			password = await this.resolveSecret(key, 'password', config.password);
		}

		const options: MwnOptions = {
			apiUrl: `${server}${scriptpath}/api.php`,
			userAgent: USER_AGENT,
		};
		if (effectiveToken) {
			options.OAuth2AccessToken = effectiveToken;
		} else if (username && password) {
			options.username = username;
			options.password = password;
			// Force `assert=user` so MediaWiki returns `assertuserfailed` (instead of
			// silently downgrading to anonymous) once the BotPassword session expires.
			// mwn already auto-relogs in and retries on that code; without `assert`,
			// writes would fail with `permissiondenied` and no recovery would occur.
			options.defaultParams = { ...options.defaultParams, assert: 'user' };
		}

		const instance = this.createMwn(options);
		if (this.transport === 'http' && !effectiveToken && !(username && password)) {
			// Callers without a token share this client, so the session the wiki starts for one of
			// them, such as the temporary account an anonymous edit creates, is kept for that caller.
			instance.cookieJar = cookieJarPerCaller(CALLER_COOKIE_LIMITS, monotonicNow);
		}
		forwardCallerAddress(instance);
		try {
			// `Mwn.init` constructs and signs in in one step, leaving nowhere to
			// bound three round-trips that each fund a fresh retry ladder. The
			// branch is ours to make because the provider only ever sets an OAuth 2
			// token or a bot-password pair. No cancellation: `getInstance` hands
			// this promise to every concurrent caller, and one caller walking away
			// must not fail the others.
			const connecting = withCallBounds(
				instance,
				callDeadline(WIKI_CONNECT_TIMEOUT_MS, 'connecting'),
			);
			if (effectiveToken) {
				// Makes no request, so it has no reason to go through the view.
				instance.initOAuth();
				await connecting.getTokensAndSiteInfo();
			} else if (username && password) {
				await connecting.login();
			} else {
				await connecting.getSiteInfo();
			}
		} catch (error: unknown) {
			redactAuthorizationHeader(error, effectiveToken);
			throw error;
		}

		return wrapMwnErrors(instance, effectiveToken);
	}
}
