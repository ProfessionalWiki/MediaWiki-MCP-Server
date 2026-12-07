import type { Mwn } from 'mwn';
import { getClientAddress } from '../runtime/requestContext.ts';
import { onOrigin } from './wikiAuthorization.ts';

const HEADER = 'X-Forwarded-For';

// Read per request, not set on the instance: callers without a token share one.
export function forwardCallerAddress(mwn: Mwn): void {
	mwn.axiosInstance.interceptors.request.use((config) => {
		const address = getClientAddress();
		if (address === undefined || !onOrigin(config.url, mwn.options.apiUrl)) {
			return config;
		}
		config.headers.set(HEADER, address);
		// A redirect keeps every header but credentials, wherever it leads.
		const beforeRedirect = config.beforeRedirect;
		config.beforeRedirect = (options, response, request) => {
			if (!onOrigin(options.href, mwn.options.apiUrl)) {
				dropHeader(options.headers ?? {});
			}
			beforeRedirect?.(options, response, request);
		};
		return config;
	});
}

function dropHeader(headers: Record<string, unknown>): void {
	for (const name of Object.keys(headers)) {
		if (name.toLowerCase() === HEADER.toLowerCase()) {
			delete headers[name];
		}
	}
}
