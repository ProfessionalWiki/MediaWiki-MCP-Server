import type { Mwn } from 'mwn';

const BASIC_AUTHENTICATION_REQUIRED =
	'The web server in front of the wiki requires HTTP Basic authentication (HTTP 401). Set it in this wiki\'s "headers" in config.json.';

const CONFIGURED_HEADERS_REFUSED =
	'The web server in front of the wiki refused the configured headers and asks for HTTP Basic authentication (HTTP 401). Check this wiki\'s "headers" in config.json.';

// The scheme of each challenge, not a parameter such as realm="basic-tier".
const BASIC_SCHEME = /(?:^|,)\s*basic(?:\s|,|$)/i;

// Set per request rather than as the client's defaults, which would also reach
// every other host the wiki points at, such as a file repository's CDN.
export function sendOnWikiOrigin(
	mwn: Mwn,
	headersFor: () => Readonly<Record<string, string>>,
): void {
	mwn.axiosInstance.interceptors.request.use((config) => {
		const headers = headersFor();
		const names = Object.keys(headers);
		if (names.length > 0 && onOrigin(config.url, mwn.options.apiUrl)) {
			for (const name of names) {
				config.headers.set(name, headers[name]);
			}
			// A redirect to another origin otherwise keeps these headers. axios before
			// 1.18 ignores this, which is why package.json names axios.
			config.sensitiveHeaders = [...(config.sensitiveHeaders ?? []), ...names];
		}
		return config;
	});
}

function onOrigin(url: string | undefined, apiUrl: string | undefined): boolean {
	if (url === undefined || apiUrl === undefined) {
		return false;
	}
	try {
		return new URL(url).origin === new URL(apiUrl).origin;
	} catch {
		return false;
	}
}

// A Basic challenge from the wiki's web server otherwise reaches the caller as
// a bare "Request failed with status code 401".
export function explainBasicChallenge(mwn: Mwn, headersConfigured: boolean): void {
	mwn.axiosInstance.interceptors.response.use(undefined, (error: unknown) => {
		if (error instanceof Error && asksForBasicAuthentication(error, mwn.options.apiUrl)) {
			error.message = headersConfigured
				? CONFIGURED_HEADERS_REFUSED
				: BASIC_AUTHENTICATION_REQUIRED;
		}
		throw error;
	});
}

interface RefusedRequest {
	config?: { url?: string };
	response?: { status?: number; headers?: Record<string, unknown> };
}

function asksForBasicAuthentication(error: Error, apiUrl: string | undefined): boolean {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- axios error shape at this boundary
	const { config, response } = error as Error & RefusedRequest;
	const challenge = response?.headers?.['www-authenticate'];
	return (
		response?.status === 401 &&
		typeof challenge === 'string' &&
		BASIC_SCHEME.test(challenge) &&
		onOrigin(config?.url, apiUrl)
	);
}
