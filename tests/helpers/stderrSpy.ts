import type { MockInstance } from 'vitest';

// The logger writes NDJSON to stderr, so suites that assert on what was logged
// read it back through a spy on process.stderr.write.
export type StderrWriteSpy = MockInstance<typeof process.stderr.write>;

export function captureEvents(spy: StderrWriteSpy, name: string): Record<string, unknown>[] {
	return spy.mock.calls
		.map((c) => String(c[0]))
		.filter((s) => s.startsWith('{'))
		.map((s) => JSON.parse(s.replace(/\n$/, '')) as Record<string, unknown>)
		.filter((e) => e.event === name);
}
