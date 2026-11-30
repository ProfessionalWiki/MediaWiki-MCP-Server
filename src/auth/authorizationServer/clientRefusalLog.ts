import { emitTelemetryEvent } from '../../runtime/logger.ts';
import { monotonicNow } from '../../runtime/clock.ts';

/** Tells the operator what to allow when hosted sign-in refuses a client. */
export interface ClientRefusalLog {
	/** A client asked to register a redirect URI that no allowlist admits. */
	refusedRedirect(uri: string): void;
	/** A client identified itself by a metadata document on an untrusted host. */
	refusedCimdHost(host: string): void;
}

// Registration and authorization are unauthenticated, so anyone can trigger a
// refusal: cap the lines, and keep each one short and free of terminal control
// sequences. The JSON encoding already escapes line breaks.
const WINDOW_MS = 60_000;
const MAX_LINES_PER_WINDOW = 10;
const MAX_VALUE_LENGTH = 256;

export function createClientRefusalLog(now: () => number = monotonicNow): ClientRefusalLog {
	let windowStart = -Infinity;
	let linesInWindow = 0;

	function report(variable: string, value: string): void {
		const t = now();
		if (t - windowStart >= WINDOW_MS) {
			windowStart = t;
			linesInWindow = 0;
		}
		if (linesInWindow >= MAX_LINES_PER_WINDOW) {
			return;
		}
		linesInWindow++;
		emitTelemetryEvent('warning', {
			event: 'oauth_client_refused',
			variable,
			value: printable(value),
		});
	}

	return {
		refusedRedirect: (uri) => report('MCP_OAUTH_ALLOWED_REDIRECTS', uri),
		refusedCimdHost: (host) => report('MCP_OAUTH_CIMD_ALLOWED_HOSTS', host),
	};
}

function printable(value: string): string {
	const shortened =
		value.length > MAX_VALUE_LENGTH ? `${value.slice(0, MAX_VALUE_LENGTH)}...` : value;
	return shortened.replace(
		/[^\x20-\x7e]/g,
		(c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
	);
}
