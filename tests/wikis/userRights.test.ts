import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { UserRightsImpl } from '../../src/wikis/userRights.ts';
import type { MwnProvider } from '../../src/wikis/mwnProvider.ts';
import { createMockMwn } from '../helpers/mock-mwn.ts';
import { fakeClock, type FakeClock } from '../helpers/fakeClock.ts';

function userinfo(rights: readonly string[]): unknown {
	return { query: { userinfo: { id: 7, name: 'Alice', rights } } };
}

// The userinfo request of the session a token opens on a wiki, answering as each
// test arranges; it is passed the wiki's key after the request's parameters.
let request: Mock;
let token: string | undefined;
let clock: FakeClock;

const sessions: MwnProvider = {
	get: async (wikiKey) =>
		createMockMwn({ request: vi.fn((params: unknown) => request(params, wikiKey)) }) as never,
	invalidate: () => {},
};

function userRights(): UserRightsImpl {
	return new UserRightsImpl(sessions, () => token, clock.now);
}

async function rightsOf(rights: UserRightsImpl, wikiKey = 'a'): Promise<string[] | undefined> {
	const found = await rights.of(wikiKey);
	return found === undefined ? undefined : [...found].sort();
}

beforeEach(() => {
	request = vi.fn().mockResolvedValue(userinfo(['edit', 'read']));
	token = 'alice-token';
	clock = fakeClock();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('UserRightsImpl', () => {
	it('reports the rights the wiki gives the token the request carries', async () => {
		expect(await rightsOf(userRights())).toEqual(['edit', 'read']);
	});

	it('does not ask the wiki when the request carries no token', async () => {
		token = undefined;

		expect(await rightsOf(userRights())).toBeUndefined();
		expect(request).not.toHaveBeenCalled();
	});

	it('reports the rights unknown when the wiki answers anonymously', async () => {
		request.mockResolvedValue({
			query: { userinfo: { id: 0, name: '127.0.0.1', anon: true, rights: ['edit'] } },
		});

		expect(await rightsOf(userRights())).toBeUndefined();
	});

	it('reports the rights unknown when the wiki cannot be asked', async () => {
		request.mockRejectedValue(new Error('network down'));

		expect(await rightsOf(userRights())).toBeUndefined();
	});

	it('reports the rights unknown when the answer carries no rights', async () => {
		request.mockResolvedValue({ query: {} });

		expect(await rightsOf(userRights())).toBeUndefined();
	});

	it('asks once per token and wiki within five minutes', async () => {
		const rights = userRights();

		await rights.of('a');
		clock.advance(5 * 60 * 1000 - 1);
		await rights.of('a');

		expect(request).toHaveBeenCalledTimes(1);
	});

	it('asks again for another token', async () => {
		const rights = userRights();
		await rights.of('a');
		request.mockResolvedValue(userinfo(['delete', 'edit']));
		token = 'bob-token';

		expect(await rightsOf(rights)).toEqual(['delete', 'edit']);
	});

	it('asks again for another wiki', async () => {
		request.mockImplementation(async (_params: unknown, wikiKey: string) =>
			userinfo(wikiKey === 'b' ? ['delete'] : ['edit']),
		);
		const rights = userRights();
		await rights.of('a');

		expect(await rightsOf(rights, 'b')).toEqual(['delete']);
	});

	it('asks again after five minutes, taking up what the wiki now reports', async () => {
		const rights = userRights();
		await rights.of('a');
		request.mockResolvedValue(userinfo(['delete', 'edit']));

		clock.advance(5 * 60 * 1000);

		expect(await rightsOf(rights)).toEqual(['delete', 'edit']);
	});

	it('waits a minute before asking again after a failed lookup', async () => {
		request.mockRejectedValueOnce(new Error('network down'));
		const rights = userRights();
		await rights.of('a');

		clock.advance(60 * 1000 - 1);
		expect(await rightsOf(rights)).toBeUndefined();
		clock.advance(1);
		expect(await rightsOf(rights)).toEqual(['edit', 'read']);
	});

	it("asks the wiki for the user's rights", async () => {
		await userRights().of('a');

		expect(request).toHaveBeenCalledWith(
			expect.objectContaining({ meta: 'userinfo', uiprop: 'rights' }),
			'a',
		);
	});

	it('stops waiting for a wiki that does not answer within five seconds', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		request.mockReturnValue(new Promise(() => {}));
		const pending = userRights().of('a');

		await vi.advanceTimersByTimeAsync(5_000);

		await expect(pending).resolves.toBeUndefined();
	});

	it('keeps an answer that arrives after it stopped waiting for the next request', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		let answer: (value: unknown) => void = () => {};
		request.mockReturnValueOnce(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		const rights = userRights();
		const pending = rights.of('a');
		await vi.advanceTimersByTimeAsync(5_000);
		await pending;

		answer(userinfo(['delete']));
		await vi.advanceTimersByTimeAsync(0);

		expect(await rightsOf(rights)).toEqual(['delete']);
		expect(request).toHaveBeenCalledTimes(1);
	});

	it('gives up five seconds after the lookup started, for a request that joined it later', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		request.mockReturnValue(new Promise(() => {}));
		const rights = userRights();
		void rights.of('a');
		await vi.advanceTimersByTimeAsync(3_000);

		let answered = false;
		void rights.of('a').then(() => {
			answered = true;
		});
		await vi.advanceTimersByTimeAsync(2_000);

		expect(answered).toBe(true);
	});

	it("forgets the rights on a wiki it is told to, and only that wiki's", async () => {
		const rights = userRights();
		await rights.of('a');
		await rights.of('b');
		request.mockClear();

		rights.invalidate('a');
		await rights.of('a');
		await rights.of('b');

		expect(request).toHaveBeenCalledTimes(1);
	});

	it('does not share a lookup between requests with different tokens', async () => {
		request
			.mockResolvedValueOnce(userinfo(['edit']))
			.mockResolvedValueOnce(userinfo(['delete', 'edit']));
		const rights = userRights();

		const alice = rightsOf(rights);
		token = 'bob-token';
		const bob = rightsOf(rights);

		expect(await alice).toEqual(['edit']);
		expect(await bob).toEqual(['delete', 'edit']);
	});

	it('shares one lookup between concurrent requests with the same token', async () => {
		const rights = userRights();

		await Promise.all([rights.of('a'), rights.of('a'), rights.of('a')]);

		expect(request).toHaveBeenCalledTimes(1);
	});

	it('keeps only the most recent thousand callers', async () => {
		const rights = userRights();
		await rights.of('a');
		for (let caller = 0; caller < 1_000; caller++) {
			token = `caller-${caller}`;
			await rights.of('a');
		}
		request.mockClear();

		token = 'caller-0';
		await rights.of('a');
		token = 'alice-token';
		await rights.of('a');

		expect(request).toHaveBeenCalledTimes(1);
	});
});
