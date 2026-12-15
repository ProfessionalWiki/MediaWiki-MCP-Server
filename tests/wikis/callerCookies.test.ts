import { describe, expect, it } from 'vitest';
import type { CookieJar } from 'tough-cookie';
import { cookieJarPerCaller, type CallerCookieLimits } from '../../src/wikis/callerCookies.ts';
import { withRequestFields } from '../../src/runtime/requestContext.ts';
import { fakeClock } from '../helpers/fakeClock.ts';

const WIKI = 'https://wiki.example/w/api.php';
const ROOMY: CallerCookieLimits = { callers: 100, idleMs: 60_000 };

function roomyJar(): CookieJar {
	return cookieJarPerCaller(ROOMY, () => 0);
}

function setFor(jar: CookieJar, address: string, cookie: string): Promise<unknown> {
	return withRequestFields({ clientAddress: address }, () => jar.setCookie(cookie, WIKI));
}

function sentFor(jar: CookieJar, address: string): Promise<string> {
	return withRequestFields({ clientAddress: address }, () => jar.getCookieString(WIKI));
}

describe('cookieJarPerCaller', () => {
	it("sends a caller's cookie back for that caller", async () => {
		const jar = roomyJar();

		await setFor(jar, '198.51.100.1', 'session=first');

		expect(await sentFor(jar, '198.51.100.1')).toBe('session=first');
	});

	it('sends the value the wiki last set for a cookie', async () => {
		const jar = roomyJar();
		await setFor(jar, '198.51.100.1', 'session=first');

		await setFor(jar, '198.51.100.1', 'session=second');

		expect(await sentFor(jar, '198.51.100.1')).toBe('session=second');
	});

	it("does not send one caller's cookie for another", async () => {
		const jar = roomyJar();

		await setFor(jar, '198.51.100.1', 'session=first');

		expect(await sentFor(jar, '198.51.100.2')).toBe('');
	});

	it('keeps an IPv6 caller by the /64 it sends from', async () => {
		const jar = roomyJar();

		await setFor(jar, '2001:db8:0:1::1', 'session=first');

		expect(await sentFor(jar, '2001:db8:0:1:ffff::1')).toBe('session=first');
		expect(await sentFor(jar, '2001:db8:0:2::1')).toBe('');
	});

	it('takes an IPv4-mapped address as the IPv4 address', async () => {
		const jar = roomyJar();

		await setFor(jar, '::ffff:198.51.100.1', 'session=first');

		expect(await sentFor(jar, '198.51.100.1')).toBe('session=first');
	});

	it('keeps one set of cookies for requests made for no caller, apart from callers', async () => {
		const jar = roomyJar();

		await jar.setCookie('session=first', WIKI);

		expect(await jar.getCookieString(WIKI)).toBe('session=first');
		expect(await sentFor(jar, '198.51.100.1')).toBe('');
	});

	it('forgets the caller unused longest once the limit is reached', async () => {
		let tick = 0;
		const jar = cookieJarPerCaller({ ...ROOMY, callers: 2 }, () => tick++);
		await setFor(jar, '198.51.100.1', 'session=first');
		await sentFor(jar, '198.51.100.1');
		await setFor(jar, '198.51.100.2', 'session=second');
		await sentFor(jar, '198.51.100.1');

		await setFor(jar, '198.51.100.3', 'session=third');

		expect(await sentFor(jar, '198.51.100.1')).toBe('session=first');
		expect(await sentFor(jar, '198.51.100.2')).toBe('');
		expect(await sentFor(jar, '198.51.100.3')).toBe('session=third');
	});

	it("keeps a caller's cookies while each use comes within the idle time of the last", async () => {
		const clock = fakeClock(0);
		const jar = cookieJarPerCaller(ROOMY, clock.now);
		await setFor(jar, '198.51.100.1', 'session=first');

		clock.advance(59_999);
		await sentFor(jar, '198.51.100.1');
		clock.advance(59_999);

		expect(await sentFor(jar, '198.51.100.1')).toBe('session=first');
	});

	it("forgets a caller's cookies once they go unused for the idle time", async () => {
		const clock = fakeClock(0);
		const jar = cookieJarPerCaller(ROOMY, clock.now);
		await setFor(jar, '198.51.100.1', 'session=first');

		clock.advance(60_000);

		expect(await sentFor(jar, '198.51.100.1')).toBe('');
	});
});
