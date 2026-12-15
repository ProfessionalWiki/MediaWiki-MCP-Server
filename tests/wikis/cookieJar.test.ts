import { describe, expect, it } from 'vitest';
import type { CookieJar } from 'tough-cookie';
import { cookieJarPerCaller, type CallerCookieLimits } from '../../src/wikis/cookieJar.ts';
import { withRequestFields } from '../../src/runtime/requestContext.ts';

const WIKI = 'https://wiki.example/w/api.php';
const ROOMY: CallerCookieLimits = { callers: 100, idleMs: 60_000 };

function setFor(jar: CookieJar, address: string, cookie: string): Promise<unknown> {
	return withRequestFields({ clientAddress: address }, () => jar.setCookie(cookie, WIKI));
}

function sentFor(jar: CookieJar, address: string): Promise<string> {
	return withRequestFields({ clientAddress: address }, () => jar.getCookieString(WIKI));
}

describe('cookieJarPerCaller', () => {
	it("sends a caller's cookie back for that caller", async () => {
		const jar = cookieJarPerCaller(ROOMY, () => 0);

		await setFor(jar, '198.51.100.1', 'session=first');

		expect(await sentFor(jar, '198.51.100.1')).toBe('session=first');
	});

	it("does not send one caller's cookie for another", async () => {
		const jar = cookieJarPerCaller(ROOMY, () => 0);

		await setFor(jar, '198.51.100.1', 'session=first');

		expect(await sentFor(jar, '198.51.100.2')).toBe('');
	});

	it('keeps an IPv6 caller by the /64 it sends from', async () => {
		const jar = cookieJarPerCaller(ROOMY, () => 0);

		await setFor(jar, '2001:db8:0:1::1', 'session=first');

		expect(await sentFor(jar, '2001:db8:0:1::ffff')).toBe('session=first');
		expect(await sentFor(jar, '2001:db8:0:2::1')).toBe('');
	});

	it('takes an IPv4-mapped address as the IPv4 address', async () => {
		const jar = cookieJarPerCaller(ROOMY, () => 0);

		await setFor(jar, '::ffff:198.51.100.1', 'session=first');

		expect(await sentFor(jar, '198.51.100.1')).toBe('session=first');
	});

	it('keeps no cookie outside a request made for a caller', async () => {
		const jar = cookieJarPerCaller(ROOMY, () => 0);

		await jar.setCookie('session=first', WIKI);

		expect(await jar.getCookieString(WIKI)).toBe('');
	});

	it('forgets the caller unused longest once the limit is reached', async () => {
		const jar = cookieJarPerCaller({ callers: 2, idleMs: 60_000 }, () => 0);
		await setFor(jar, '198.51.100.1', 'session=first');
		await setFor(jar, '198.51.100.2', 'session=second');
		await sentFor(jar, '198.51.100.1');

		await setFor(jar, '198.51.100.3', 'session=third');

		expect(await sentFor(jar, '198.51.100.1')).toBe('session=first');
		expect(await sentFor(jar, '198.51.100.2')).toBe('');
		expect(await sentFor(jar, '198.51.100.3')).toBe('session=third');
	});

	it("forgets a caller's cookies once they go unused for the idle time", async () => {
		let now = 0;
		const jar = cookieJarPerCaller({ callers: 100, idleMs: 60_000 }, () => now);
		await setFor(jar, '198.51.100.1', 'session=first');

		now = 59_999;
		const withinIdleTime = await sentFor(jar, '198.51.100.1');
		now = 59_999 + 59_999;
		const withinIdleTimeOfLastUse = await sentFor(jar, '198.51.100.1');
		now = 59_999 + 59_999 + 60_000;
		const afterIdleTime = await sentFor(jar, '198.51.100.1');

		expect(withinIdleTime).toBe('session=first');
		expect(withinIdleTimeOfLastUse).toBe('session=first');
		expect(afterIdleTime).toBe('');
	});
});
