import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
	createClientRefusalLog,
	type ClientRefusalLog,
} from '../../../src/auth/authorizationServer/clientRefusalLog.ts';
import { captureEvents, type StderrWriteSpy } from '../../helpers/stderrSpy.ts';
import { fakeClock } from '../../helpers/fakeClock.ts';

let stderrSpy: StderrWriteSpy;

function loggedLines(): Record<string, unknown>[] {
	return captureEvents(stderrSpy, 'oauth_client_refused');
}

function refuseCallbacks(log: ClientRefusalLog, count: number): void {
	for (let i = 0; i < count; i++) {
		log.refusedRedirect(`https://client.example/cb/${i}`);
	}
}

beforeEach(() => {
	vi.stubEnv('MCP_LOG_LEVEL', 'debug');
	stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

describe('createClientRefusalLog', () => {
	it('logs at most ten refusals a minute', () => {
		refuseCallbacks(createClientRefusalLog(fakeClock().now), 11);

		expect(loggedLines()).toHaveLength(10);
	});

	it('counts refused hosts against the same ten a minute', () => {
		const log = createClientRefusalLog(fakeClock().now);
		refuseCallbacks(log, 10);

		log.refusedCimdHost('client.example');

		expect(loggedLines()).toHaveLength(10);
	});

	it('counts unreachable metadata hosts against the same ten a minute', () => {
		const log = createClientRefusalLog(fakeClock().now);
		refuseCallbacks(log, 9);

		log.unreachableCimdHost('client.example');
		log.unreachableCimdHost('client.example');

		expect(captureEvents(stderrSpy, 'oauth_client_document_unreachable')).toHaveLength(1);
	});

	it('logs refusals again a minute after the first, even while they keep coming', () => {
		const clock = fakeClock();
		const log = createClientRefusalLog(clock.now);
		refuseCallbacks(log, 10);
		clock.advance(30_000);
		log.refusedRedirect('https://dropped.example/cb');

		clock.advance(31_000);
		log.refusedRedirect('https://late.example/cb');

		expect(loggedLines().at(-1)).toMatchObject({ value: 'https://late.example/cb' });
	});

	it('does not log a callback the redirect allowlist cannot list', () => {
		createClientRefusalLog(fakeClock().now).refusedRedirect('com.example.app:/oauth');

		expect(loggedLines()).toEqual([]);
	});

	it('does not log an overlong callback', () => {
		createClientRefusalLog(fakeClock().now).refusedRedirect(
			`https://client.example/${'a'.repeat(5000)}`,
		);

		expect(loggedLines()).toEqual([]);
	});

	it('does not log a callback carrying terminal control characters', () => {
		createClientRefusalLog(fakeClock().now).refusedRedirect(
			'https://client.example/cb\u009b2J\u202e',
		);

		expect(loggedLines()).toEqual([]);
	});
});
