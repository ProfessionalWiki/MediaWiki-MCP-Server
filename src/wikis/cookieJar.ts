import ipaddr from 'ipaddr.js';
import { CookieJar, MemoryCookieStore, Store, type Cookie } from 'tough-cookie';
import { getClientAddress } from '../runtime/requestContext.ts';

export interface CallerCookieLimits {
	/** How many callers' cookies are kept at once; the caller unused longest is forgotten first. */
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

// A caller over HTTP has no identity the server can recognise but its address.
// An IPv6 caller is taken by its /64, which one user typically holds whole.
function callerAt(address: string): string {
	if (!ipaddr.isValid(address)) {
		return address;
	}
	const ip = ipaddr.process(address);
	if (ip instanceof ipaddr.IPv6) {
		return `${ip.parts
			.slice(0, 4)
			.map((part) => part.toString(16))
			.join(':')}::/64`;
	}
	return ip.toString();
}

class CookiesPerCaller extends Store {
	// In the order the callers were last used, so the first is the one unused longest.
	private readonly kept = new Map<string, KeptCookies>();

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
		const store = this.callerStore(false);
		if (store === undefined) {
			done(null, null);
			return;
		}
		store.findCookie(domain, path, key, done);
	}

	public override findCookies(
		domain: string,
		path: string,
		allowSpecialUseDomain: boolean,
		done: (error: Error | null, cookies: Cookie[]) => void,
	): void {
		const store = this.callerStore(false);
		if (store === undefined) {
			done(null, []);
			return;
		}
		store.findCookies(domain, path, allowSpecialUseDomain, done);
	}

	public override putCookie(cookie: Cookie, done: Done): void {
		const store = this.callerStore(true);
		if (store === undefined) {
			done(null);
			return;
		}
		store.putCookie(cookie, done);
	}

	public override updateCookie(oldCookie: Cookie, newCookie: Cookie, done: Done): void {
		const store = this.callerStore(true);
		if (store === undefined) {
			done(null);
			return;
		}
		store.updateCookie(oldCookie, newCookie, done);
	}

	public override removeCookie(domain: string, path: string, key: string, done: Done): void {
		const store = this.callerStore(false);
		if (store === undefined) {
			done(null);
			return;
		}
		store.removeCookie(domain, path, key, done);
	}

	public override removeCookies(domain: string, path: string, done: Done): void {
		const store = this.callerStore(false);
		if (store === undefined) {
			done(null);
			return;
		}
		store.removeCookies(domain, path, done);
	}

	public override getAllCookies(done: (error: Error | null, cookies: Cookie[]) => void): void {
		const store = this.callerStore(false);
		if (store === undefined) {
			done(null, []);
			return;
		}
		store.getAllCookies(done);
	}

	// Keeps nothing for a request made for no caller.
	private callerStore(create: boolean): MemoryCookieStore | undefined {
		const address = getClientAddress();
		if (address === undefined) {
			return undefined;
		}
		const caller = callerAt(address);
		const at = this.now();
		const kept = this.kept.get(caller);
		this.kept.delete(caller);
		if (kept !== undefined && at - kept.usedAt < this.limits.idleMs) {
			this.kept.set(caller, { store: kept.store, usedAt: at });
			return kept.store;
		}
		if (!create) {
			return undefined;
		}
		this.forgetUnused(at);
		const store = new MemoryCookieStore();
		this.kept.set(caller, { store, usedAt: at });
		return store;
	}

	private forgetUnused(at: number): void {
		for (const [caller, kept] of this.kept) {
			if (this.kept.size < this.limits.callers && at - kept.usedAt < this.limits.idleMs) {
				return;
			}
			this.kept.delete(caller);
		}
	}
}

/**
 * A jar that keeps each caller's cookies apart, by the address of the caller the
 * request is made for.
 */
export function cookieJarPerCaller(limits: CallerCookieLimits, now: () => number): CookieJar {
	return new CookieJar(new CookiesPerCaller(limits, now));
}
