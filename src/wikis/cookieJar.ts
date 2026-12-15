import { CookieJar, MemoryCookieStore, type Cookie } from 'tough-cookie';

class StoreKeepingNothing extends MemoryCookieStore {
	public override putCookie(cookie: Cookie): Promise<void>;
	public override putCookie(cookie: Cookie, callback: (error: Error | null) => void): void;
	public override putCookie(
		_cookie: Cookie,
		callback?: (error: Error | null) => void,
	): Promise<void> | void {
		if (callback === undefined) {
			return Promise.resolve();
		}
		callback(null);
	}
}

/** A jar that stores no cookie, so a client using it never sends one back. */
export function cookieJarKeepingNothing(): CookieJar {
	return new CookieJar(new StoreKeepingNothing());
}
