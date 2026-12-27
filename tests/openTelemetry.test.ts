import { afterEach, describe, expect, it, vi } from 'vitest';
import { INVALID_SPAN_CONTEXT, trace, type Tracer } from '@opentelemetry/api';
import { callTool } from './helpers/callTool.ts';
import { fakeContext } from './helpers/fakeContext.ts';

/** Stands in for the OpenTelemetry SDK an operator loads, noting the name of each span. */
function registerSpanRecorder(): string[] {
	const spanNames: string[] = [];
	const startSpan = (name: string) => {
		spanNames.push(name);
		return trace.wrapSpanContext(INVALID_SPAN_CONTEXT);
	};
	const startActiveSpan: Tracer['startActiveSpan'] = () => {
		throw new Error('registerSpanRecorder: startActiveSpan is not supported');
	};
	trace.setGlobalTracerProvider({ getTracer: () => ({ startSpan, startActiveSpan }) });
	return spanNames;
}

describe('MCP_OPENTELEMETRY', () => {
	afterEach(() => {
		trace.disable();
		vi.unstubAllEnvs();
	});

	it('records a span for a tool call when set to true', async () => {
		vi.stubEnv('MCP_OPENTELEMETRY', 'true');
		const spanNames = registerSpanRecorder();

		await callTool(fakeContext(), 'list-wikis', {});

		expect(spanNames).toContain('tools/call list-wikis');
	});

	it.each([undefined, 'false'])(
		'records nothing when set to %s, even with an OpenTelemetry SDK loaded',
		async (value) => {
			vi.stubEnv('MCP_OPENTELEMETRY', value);
			const spanNames = registerSpanRecorder();

			await callTool(fakeContext(), 'list-wikis', {});

			expect(spanNames).toEqual([]);
		},
	);
});
