import ipaddr from 'ipaddr.js';
import { CookieJar, MemoryCookieStore, Store, type Cookie } from 'tough-cookie';
import { getClientAddress } from '../runtime/requestContext.ts';

export interface CallerCookieLimits {
	/** How many callers' cookies one wiki's client keeps at once; the caller unused longest is forgotten first. */
	callers: number;
	/** How long a caller's cookies are kept unused. */
	idleMs: number;
}

export const CALLER_COOKIE_LIMITS: CallerCookieLimits = {
	callers: 10_000,
	idleMs: 24 * 60 * 60 * 1000,
};

interface KeptCookies {
	store: MemoryCookieStore;
	usedAt: number;
}

type Done = (error: Error | null) => void;

class CookiesPerCaller extends Store {
	private readonly forNoCaller = new MemoryCookieStore();
	// In the order the callers were last used, so the first is the one unused longest.
	private readonly byCaller = new Map<string, KeptCookies>();
	// The caller last in that order. A busy caller is not moved on every call: each move leaves
	// a deleted entry behind, which slows every lookup until the map compacts.
	private newest: string | undefined;

	public constructor(
		private readonly limits: CallerCookieLimits,
		private readonly now: () => number,
	) {
		super();
	}

	public override findCookie(
		domain: string,
		path: string,
		key: string,
		done: (error: Error | null, cookie: Cookie | null) => void,
	): void {
		this.storeFor(false).findCookie(domain, path, key, done);
	}

	public override findCookies(
		domain: string,
		path: string,
		allowSpecialUseDomain: boolean,
		done: (error: Error | null, cookies: Cookie[]) => void,
	): void {
		this.storeFor(false).findCookies(domain, path, allowSpecialUseDomain, done);
	}

	public override putCookie(cookie: Cookie, done: Done): void {
		this.storeFor(true).putCookie(cookie, done);
	}

	public override updateCookie(oldCookie: Cookie, newCookie: Cookie, done: Done): void {
		this.storeFor(true).updateCookie(oldCookie, newCookie, done);
	}

	public override removeCookie(domain: string, path: string, key: string, done: Done): void {
		this.storeFor(false).removeCookie(domain, path, key, done);
	}

	public override removeCookies(domain: string, path: string, done: Done): void {
		this.storeFor(false).removeCookies(domain, path, done);
	}

	public override getAllCookies(done: (error: Error | null, cookies: Cookie[]) => void): void {
		this.storeFor(false).getAllCookies(done);
	}

	// A caller with no cookies kept is read from an empty store that is then dropped,
	// so a caller who only reads takes no place under the limit.
	private storeFor(writing: boolean): MemoryCookieStore {
		const address = getClientAddress();
		if (address === undefined) {
			return this.forNoCaller;
		}

		const caller = callerKey(address);
		const at = this.now();
		const kept = this.byCaller.get(caller);
		if (kept !== undefined && this.fresh(kept, at)) {
			kept.usedAt = at;
			if (caller !== this.newest) {
				this.byCaller.delete(caller);
				this.byCaller.set(caller, kept);
				this.newest = caller;
			}
			return kept.store;
		}

		this.byCaller.delete(caller);
		const store = new MemoryCookieStore();
		if (writing) {
			this.forgetUnused(at);
			this.byCaller.set(caller, { store, usedAt: at });
			this.newest = caller;
		}
		return store;
	}

	private forgetUnused(at: number): void {
		for (const [caller, kept] of this.byCaller) {
			if (this.byCaller.size < this.limits.callers && this.fresh(kept, at)) {
				return;
			}
			this.byCaller.delete(caller);
		}
	}

	private fresh(kept: KeptCookies, at: number): boolean {
		return at - kept.usedAt < this.limits.idleMs;
	}
}

// A caller over HTTP has no identity the server can recognise but its address,
// and one user typically holds a whole IPv6 /64.
function callerKey(address: string): string {
	if (!ipaddr.isValid(address)) {
		return address;
	}
	const ip = ipaddr.process(address);
	if (ip instanceof ipaddr.IPv6) {
		return `${ipaddr.IPv6.networkAddressFromCIDR(`${ip.toString()}/64`).toString()}/64`;
	}
	return ip.toString();
}

/**
 * A jar that keeps each caller's cookies apart, by the address of the caller a
 * request is made for, and one set for requests made for no caller.
 */
export function cookieJarPerCaller(limits: CallerCookieLimits, now: () => number): CookieJar {
	return new CookieJar(new CookiesPerCaller(limits, now));
}
