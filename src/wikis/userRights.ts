import { createHash } from 'node:crypto';
import type { MwnProvider } from './mwnProvider.ts';
import { withCallBounds } from './abortableMwn.ts';
import { callDeadline } from '../runtime/callDeadline.ts';
import { monotonicNow } from '../runtime/clock.ts';
import { logger } from '../runtime/logger.ts';
import { errorMessage } from '../errors/errorMessage.ts';

const TTL_SUCCESS_MS = 5 * 60 * 1000;
const TTL_FAILURE_MS = 60 * 1000;

// Over HTTP every request builds the tool list and waits for the lookup, opening
// the session included.
const LOOKUP_TIMEOUT_MS = 5_000;

// Tokens rotate, so an expired entry is never asked for again; this bounds how
// many stay.
const MAX_ENTRIES = 1_000;

/**
 * The user rights a caller holds on a wiki, as the wiki reports them for the
 * token this server issued the request for that wiki, and so already limited
 * to that token's grants. A forwarded token is never sent for this: it would
 * reach every wiki, not the one the caller aimed it at.
 */
export interface UserRights {
	/**
	 * Undefined when the request carries no token issued for the wiki, when the
	 * wiki could not be asked, or when it answered as an anonymous user.
	 */
	of(wikiKey: string): Promise<ReadonlySet<string> | undefined>;
	invalidate(wikiKey: string): void;
}

interface UserinfoResponse {
	query?: { userinfo?: { anon?: boolean; rights?: string[] } };
}

type CacheEntry = { rights: ReadonlySet<string> | undefined; expiresAt: number };

export class UserRightsImpl implements UserRights {
	private readonly cache = new Map<string, CacheEntry>();
	private readonly inflight = new Map<string, Promise<ReadonlySet<string> | undefined>>();

	public constructor(
		private readonly sessions: MwnProvider,
		private readonly tokenIssuedFor: (wikiKey: string) => string | undefined,
		private readonly now: () => number = monotonicNow,
	) {}

	public async of(wikiKey: string): Promise<ReadonlySet<string> | undefined> {
		const token = this.tokenIssuedFor(wikiKey);
		if (token === undefined) {
			return undefined;
		}

		const key = `${wikiKey}\n${createHash('sha256').update(token).digest('hex')}`;
		const cached = this.cache.get(key);
		if (cached !== undefined && cached.expiresAt > this.now()) {
			return cached.rights;
		}

		return this.inflight.get(key) ?? this.lookUp(wikiKey, key);
	}

	public invalidate(wikiKey: string): void {
		for (const key of this.cache.keys()) {
			if (key.startsWith(`${wikiKey}\n`)) {
				this.cache.delete(key);
			}
		}
	}

	// Every request that joins the lookup shares one deadline, after which it
	// stops waiting. The lookup goes on and remembers its answer for the next.
	private lookUp(wikiKey: string, key: string): Promise<ReadonlySet<string> | undefined> {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const givenUp = new Promise<undefined>((resolve) => {
			timer = setTimeout(() => resolve(undefined), LOOKUP_TIMEOUT_MS);
		});
		const answer = this.readRights(wikiKey)
			.then(
				(rights) => {
					this.remember(key, rights, TTL_SUCCESS_MS);
					return rights;
				},
				(error: unknown) => {
					logger.warning('User rights lookup failed', { wikiKey, error: errorMessage(error) });
					this.remember(key, undefined, TTL_FAILURE_MS);
					return undefined;
				},
			)
			.finally(() => {
				clearTimeout(timer);
				this.inflight.delete(key);
			});
		const lookup = Promise.race([answer, givenUp]);
		this.inflight.set(key, lookup);
		return lookup;
	}

	// Bounded on a budget of its own rather than the request's, since the answer
	// is shared with every request that joins it.
	private async readRights(wikiKey: string): Promise<ReadonlySet<string> | undefined> {
		const session = withCallBounds(
			await this.sessions.get(wikiKey),
			callDeadline(LOOKUP_TIMEOUT_MS, 'calling'),
		);
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- mwn API response shape; checked below
		const response = (await session.request({
			action: 'query',
			meta: 'userinfo',
			uiprop: 'rights',
			formatversion: '2',
		})) as UserinfoResponse;

		// Read as no rights, a missing list would hide every write tool.
		const userinfo = response.query?.userinfo;
		if (userinfo?.rights === undefined) {
			throw new Error('userinfo response carried no rights');
		}
		// A token the wiki did not take leaves the request anonymous, which says
		// nothing about what the caller may do once it is.
		if (userinfo.anon === true) {
			return undefined;
		}
		return new Set(userinfo.rights);
	}

	private remember(key: string, rights: ReadonlySet<string> | undefined, ttlMs: number): void {
		this.cache.delete(key);
		if (this.cache.size >= MAX_ENTRIES) {
			const oldest = this.cache.keys().next().value;
			if (oldest !== undefined) {
				this.cache.delete(oldest);
			}
		}
		this.cache.set(key, { rights, expiresAt: this.now() + ttlMs });
	}
}
