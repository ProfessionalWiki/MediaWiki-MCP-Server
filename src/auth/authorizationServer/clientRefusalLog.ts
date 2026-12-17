import { emitTelemetryEvent, type LogContext } from '../../runtime/logger.ts';
import { canBeListedExactly } from './redirectPolicy.ts';

/** Tells the operator why hosted sign-in refused a client. */
export interface ClientRefusalLog {
	/** A client asked to register a redirect URI that no allowlist admits. */
	refusedRedirect(uri: string): void;
	/** A client identified itself by a metadata document on an untrusted host. */
	refusedCimdHost(host: string): void;
	/** A client's metadata document is on a trusted host the server could not reach. */
	unreachableCimdHost(host: string): void;
}

// Registration and authorization are unauthenticated, so anyone can trigger a
// refusal: cap the lines.
const WINDOW_MS = 60_000;
const MAX_LINES_PER_WINDOW = 10;

// A redirect URI is logged only as one the operator can paste into the variable as
// it stands; keeping it to short printable ASCII also keeps terminal control
// sequences out of the log. A host needs no check: the URL parser yields ASCII.
const PRINTABLE_URI = /^[\x20-\x7e]{1,2048}$/;

export function createClientRefusalLog(now: () => number): ClientRefusalLog {
	let windowStart = -Infinity;
	let linesInWindow = 0;

	function emit(data: LogContext): void {
		const t = now();
		if (t - windowStart >= WINDOW_MS) {
			windowStart = t;
			linesInWindow = 0;
		}
		if (linesInWindow >= MAX_LINES_PER_WINDOW) {
			return;
		}
		linesInWindow++;
		emitTelemetryEvent('warning', data);
	}

	function report(variable: string, value: string): void {
		emit({ event: 'oauth_client_refused', variable, value });
	}

	return {
		refusedRedirect: (uri) => {
			if (PRINTABLE_URI.test(uri) && canBeListedExactly(uri)) {
				report('MCP_OAUTH_ALLOWED_REDIRECTS', uri);
			}
		},
		refusedCimdHost: (host) => report('MCP_OAUTH_CIMD_ALLOWED_HOSTS', host),
		unreachableCimdHost: (host) => emit({ event: 'oauth_client_document_unreachable', host }),
	};
}
