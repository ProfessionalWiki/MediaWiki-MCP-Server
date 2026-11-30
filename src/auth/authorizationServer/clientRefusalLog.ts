import { emitTelemetryEvent } from '../../runtime/logger.ts';
import { canBeListedExactly } from './redirectPolicy.ts';

/** Tells the operator what to allow when hosted sign-in refuses a client. */
export interface ClientRefusalLog {
	/** A client asked to register a redirect URI that no allowlist admits. */
	refusedRedirect(uri: string): void;
	/** A client identified itself by a metadata document on an untrusted host. */
	refusedCimdHost(host: string): void;
}

// Registration and authorization are unauthenticated, so anyone can trigger a
// refusal: cap the lines, and log only a short printable value the operator can
// copy into the variable as it stands.
const WINDOW_MS = 60_000;
const MAX_LINES_PER_WINDOW = 10;
const COPYABLE_VALUE = /^[\x20-\x7e]{1,2048}$/;

export function createClientRefusalLog(now: () => number): ClientRefusalLog {
	let windowStart = -Infinity;
	let linesInWindow = 0;

	function report(variable: string, value: string): void {
		if (!COPYABLE_VALUE.test(value)) {
			return;
		}
		const t = now();
		if (t - windowStart >= WINDOW_MS) {
			windowStart = t;
			linesInWindow = 0;
		}
		if (linesInWindow >= MAX_LINES_PER_WINDOW) {
			return;
		}
		linesInWindow++;
		emitTelemetryEvent('warning', { event: 'oauth_client_refused', variable, value });
	}

	return {
		refusedRedirect: (uri) => {
			if (canBeListedExactly(uri)) {
				report('MCP_OAUTH_ALLOWED_REDIRECTS', uri);
			}
		},
		refusedCimdHost: (host) => report('MCP_OAUTH_CIMD_ALLOWED_HOSTS', host),
	};
}
