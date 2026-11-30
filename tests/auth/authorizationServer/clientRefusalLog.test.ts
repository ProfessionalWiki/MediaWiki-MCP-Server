import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createClientRefusalLog } from '../../../src/auth/authorizationServer/clientRefusalLog.ts';
import type { StderrWriteSpy } from '../../helpers/stderrSpy.ts';
import { fakeClock } from '../../helpers/fakeClock.ts';

let stderrSpy: StderrWriteSpy;

function loggedLines(): Record<string, unknown>[] {
	return stderrSpy.mock.calls.map(([line]) => JSON.parse(String(line)));
}

function refuseCallbacks(log: ReturnType<typeof createClientRefusalLog>, count: number): void {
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

	it('cuts an overlong value short', () => {
		const overlong = `https://client.example/${'a'.repeat(5000)}`;

		createClientRefusalLog(fakeClock().now).refusedRedirect(overlong);

		const [line] = loggedLines();
		expect(String(line.value)).toMatch(/^https:\/\/client\.example\/a/);
		expect(String(line.value).length).toBeLessThan(1000);
	});

	it('keeps terminal control characters out of the logged value', () => {
		createClientRefusalLog(fakeClock().now).refusedRedirect(
			'https://client.example/cb\u009b2J\u001b[31m\u202e',
		);

		const [line] = loggedLines();
		expect(String(line.value)).toMatch(/^https:\/\/client\.example\/cb[\x20-\x7e]*$/);
	});
});
