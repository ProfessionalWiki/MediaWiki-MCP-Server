import { describe, it, expect, vi, beforeEach } from 'vitest';

import { Agent } from 'undici';
import type { assertPublicDestination, buildPinnedAgent } from '../../../src/outbound/ssrfGuard.ts';

// Held in top-level variables (like fetchMock below) rather than created inline
// in the vi.mock factory: a mock function referenced only through a dynamically
// re-imported module binding does not reliably share state with the instance
// cimdFetch.ts's static import resolves to, which let a consumed
// mockRejectedValueOnce leak into a later test's unrelated call.
// Typed against the real exports so the doubles keep the guard's signatures.
const assertPublicDestinationMock = vi.fn<typeof assertPublicDestination>(async () => [
	{ address: '93.184.216.34', family: 4 },
]);
const buildPinnedAgentMock = vi.fn<typeof buildPinnedAgent>(() => new Agent());
vi.mock('../../../src/outbound/ssrfGuard.ts', async () => {
	const actual = await vi.importActual<typeof import('../../../src/outbound/ssrfGuard.ts')>(
		'../../../src/outbound/ssrfGuard.ts',
	);
	return {
		...actual,
		assertPublicDestination: (...a: Parameters<typeof actual.assertPublicDestination>) =>
			assertPublicDestinationMock(...a),
		buildPinnedAgent: (...a: Parameters<typeof actual.buildPinnedAgent>) =>
			buildPinnedAgentMock(...a),
	};
});
const fetchMock = vi.fn();
vi.mock('undici', async () => {
	const actual = await vi.importActual<typeof import('undici')>('undici');
	return { ...actual, fetch: (...a: unknown[]) => fetchMock(...a) };
});

import {
	fetchCimdDocument,
	CimdFetchError,
} from '../../../src/auth/authorizationServer/cimdFetch.ts';
import { CimdHostUnreachableError } from '../../../src/auth/authorizationServer/cimd.ts';
import { SsrfValidationError } from '../../../src/outbound/ssrfGuard.ts';

function bodyOf(text: string) {
	return (async function* () {
		yield Buffer.from(text);
	})();
}

describe('fetchCimdDocument', () => {
	beforeEach(() => {
		fetchMock.mockReset();
		assertPublicDestinationMock.mockReset();
		assertPublicDestinationMock.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
	});

	it('returns status/body/cacheControl for a 200', async () => {
		fetchMock.mockResolvedValue({
			status: 200,
			body: bodyOf('{"client_id":"x"}'),
			headers: { get: (h: string) => (h === 'cache-control' ? 'max-age=3600' : null) },
		});
		const r = await fetchCimdDocument('https://vscode.dev/c.json');
		expect(r).toEqual({ status: 200, body: '{"client_id":"x"}', cacheControl: 'max-age=3600' });
		expect(fetchMock.mock.calls[0][1]).toHaveProperty('dispatcher');
		expect(fetchMock.mock.calls[0][1].signal).toBeDefined();
	});

	it('does not follow redirects (passes redirect: manual)', async () => {
		fetchMock.mockResolvedValue({ status: 302, body: bodyOf(''), headers: { get: () => null } });
		const r = await fetchCimdDocument('https://vscode.dev/c.json');
		expect(r.status).toBe(302);
		expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: 'manual' });
	});

	it('rejects a non-https URL', async () => {
		await expect(fetchCimdDocument('http://vscode.dev/c.json')).rejects.toBeInstanceOf(
			CimdFetchError,
		);
	});

	it('rejects an over-cap body', async () => {
		fetchMock.mockResolvedValue({
			status: 200,
			body: bodyOf('x'.repeat(20)),
			headers: { get: () => null },
		});
		await expect(
			fetchCimdDocument('https://vscode.dev/c.json', { maxBytes: 8 }),
		).rejects.toBeInstanceOf(CimdFetchError);
	});

	it('reports a host that resolves to a non-public address as unreachable, without fetching', async () => {
		assertPublicDestinationMock.mockRejectedValueOnce(
			new SsrfValidationError('resolves to 0.0.0.0 (unspecified)'),
		);
		await expect(fetchCimdDocument('https://vscode.dev/c.json')).rejects.toBeInstanceOf(
			CimdHostUnreachableError,
		);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it.each([
		['a timeout', Object.assign(new Error('aborted'), { name: 'AbortError' })],
		[
			'a refused connection',
			new TypeError('fetch failed', {
				cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
			}),
		],
	])('reports %s as an unreachable host', async (_failure, error) => {
		fetchMock.mockRejectedValue(error);
		await expect(
			fetchCimdDocument('https://vscode.dev/c.json', { timeoutMs: 1 }),
		).rejects.toBeInstanceOf(CimdHostUnreachableError);
	});
});
