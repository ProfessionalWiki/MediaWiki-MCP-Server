import { describe, it, expect, afterEach, vi } from 'vitest';
import { createClientRefusalLog } from '../../../src/auth/authorizationServer/clientRefusalLog.ts';
import type { StderrWriteSpy } from '../../helpers/stderrSpy.ts';
import { fakeClock } from '../../helpers/fakeClock.ts';

let stderrSpy: StderrWriteSpy;

function captureStderr(): void {
	vi.stubEnv('MCP_LOG_LEVEL', 'debug');
	stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
}

function loggedLines(): Record<string, unknown>[] {
	return stderrSpy.mock.calls.map(([line]) => JSON.parse(String(line)));
}

function refuseCallbacks(log: ReturnType<typeof createClientRefusalLog>, count: number): void {
	for (let i = 0; i < count; i++) {
		log.refusedRedirect(`https://client.example/cb/${i}`);
	}
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

describe('createClientRefusalLog', () => {
	it('warns with a refused callback and the variable that admits it', () => {
		captureStderr();

		createClientRefusalLog(fakeClock().now).refusedRedirect('https://client.example/cb');

		expect(loggedLines()).toEqual([
			expect.objectContaining({
				level: 'warning',
				value: 'https://client.example/cb',
				variable: 'MCP_OAUTH_ALLOWED_REDIRECTS',
			}),
		]);
	});

	it('warns with a refused metadata-document host and the variable that admits it', () => {
		captureStderr();

		createClientRefusalLog(fakeClock().now).refusedCimdHost('client.example');

		expect(loggedLines()).toEqual([
			expect.objectContaining({
				level: 'warning',
				value: 'client.example',
				variable: 'MCP_OAUTH_CIMD_ALLOWED_HOSTS',
			}),
		]);
	});

	it('logs at most ten refusals a minute', () => {
		captureStderr();

		refuseCallbacks(createClientRefusalLog(fakeClock().now), 11);

		expect(loggedLines()).toHaveLength(10);
	});

	it('logs refusals again once the minute has passed', () => {
		captureStderr();
		const clock = fakeClock();
		const log = createClientRefusalLog(clock.now);
		refuseCallbacks(log, 10);

		clock.advance(60_000);
		log.refusedRedirect('https://late.example/cb');

		expect(loggedLines().at(-1)).toMatchObject({ value: 'https://late.example/cb' });
	});

	it('cuts an overlong value short', () => {
		captureStderr();
		const overlong = `https://client.example/${'a'.repeat(5000)}`;

		createClientRefusalLog(fakeClock().now).refusedRedirect(overlong);

		const [line] = loggedLines();
		expect(String(line.value)).toMatch(/^https:\/\/client\.example\/a/);
		expect(String(line.value).length).toBeLessThan(1000);
	});

	it('keeps terminal control characters out of the logged value', () => {
		captureStderr();

		createClientRefusalLog(fakeClock().now).refusedRedirect(
			'https://client.example/cb\u009b2J\u001b[31m‮',
		);

		const [line] = loggedLines();
		expect(String(line.value)).toMatch(/^https:\/\/client\.example\/cb[\x20-\x7e]*$/);
	});
});
