import type { Mwn, MwnOptions } from 'mwn';
import { USER_AGENT } from '../runtime/constants.ts';
import { callDeadline, WIKI_CONNECT_TIMEOUT_MS } from '../runtime/callDeadline.ts';
import { withCallBounds } from './abortableMwn.ts';
import {
	sendsHeaders,
	setsAuthorization,
	type ExecSecret,
	type WikiConfig,
} from '../config/loadConfig.ts';
import { ClassifiedError } from '../errors/classifyError.ts';
import { redactAuthorizationHeader, wrapMwnErrors } from './mwnErrorSanitizer.ts';
import { forwardCallerAddress } from './callerAddress.ts';
import { explainBasicChallenge, sendOnWikiOrigin } from './wikiHeaders.ts';
import type { WikiRegistry } from './wikiRegistry.ts';

export interface MwnProvider {
	get(wikiKey: string): Promise<Mwn>;
	invalidate(wikiKey: string): void;
}

export interface CredentialResolver {
	/**
	 * Settles once the credentials that `get`, called now, would open the wiki's
	 * session with are resolved, so that `get` then runs no command to resolve one.
	 */
	resolveCredentials(wikiKey: string): Promise<void>;
}

type Credentials = {
	token?: string;
	headers: Record<string, string>;
	username?: string | null;
	password?: string | null;
};

export class MwnProviderImpl implements MwnProvider, CredentialResolver {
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
	) {}

	public async get(wikiKey: string): Promise<Mwn> {
		return this.getInstance(wikiKey, this.configOf(wikiKey));
	}

	public async resolveCredentials(wikiKey: string): Promise<void> {
		await this.credentials(wikiKey, this.configOf(wikiKey), this.getRuntimeToken(wikiKey));
	}

	private configOf(wikiKey: string): Readonly<WikiConfig> {
		const config = this.wikis.get(wikiKey);
		if (!config) {
			throw new Error(`Wiki "${wikiKey}" not found`);
		}
		return config;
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
		field: string,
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

	private async resolveHeaders(
		wikiKey: string,
		headers: WikiConfig['headers'],
	): Promise<Record<string, string>> {
		const resolved: Record<string, string> = {};
		for (const [name, raw] of Object.entries(headers ?? {})) {
			const value = await this.resolveSecret(wikiKey, `headers.${name}`, raw);
			if (value !== null) {
				resolved[name] = value;
			}
		}
		return resolved;
	}

	// Resolves only the secrets the session uses, since resolving one may run a command.
	private async credentials(
		key: string,
		config: Readonly<WikiConfig>,
		runtimeToken?: string,
	): Promise<Credentials> {
		const token =
			runtimeToken ?? (await this.resolveSecret(key, 'token', config.token)) ?? undefined;

		if (token && setsAuthorization(config.headers)) {
			throw new ClassifiedError(
				'authentication',
				`Wiki "${key}" sends an Authorization header of its own, set in its configured headers, so it cannot also take this request's OAuth token.`,
			);
		}
		const headers = await this.resolveHeaders(key, config.headers);

		if (token) {
			return { token, headers };
		}
		return {
			headers,
			username: await this.resolveSecret(key, 'username', config.username),
			password: await this.resolveSecret(key, 'password', config.password),
		};
	}

	private async create(
		key: string,
		config: Readonly<WikiConfig>,
		runtimeToken?: string,
	): Promise<Mwn> {
		const { server, scriptpath } = config;
		const { token, headers, username, password } = await this.credentials(
			key,
			config,
			runtimeToken,
		);

		const options: MwnOptions = {
			apiUrl: `${server}${scriptpath}/api.php`,
			userAgent: USER_AGENT,
		};
		if (token) {
			options.OAuth2AccessToken = token;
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
		forwardCallerAddress(instance);
		sendOnWikiOrigin(instance, () => headers);
		if (token) {
			// mwn adds the token to its own API requests, but not to a `rawRequest`.
			sendOnWikiOrigin(instance, () => ({ Authorization: `Bearer ${token}` }));
		}
		explainBasicChallenge(instance, sendsHeaders(config));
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
			if (token) {
				// Makes no request, so it has no reason to go through the view.
				instance.initOAuth();
				await connecting.getTokensAndSiteInfo();
			} else if (username && password) {
				await connecting.login();
			} else {
				await connecting.getSiteInfo();
			}
		} catch (error: unknown) {
			redactAuthorizationHeader(error, token);
			throw error;
		}

		return wrapMwnErrors(instance, token);
	}
}
