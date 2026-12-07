import type { Mwn } from 'mwn';
import { getClientAddress } from '../runtime/requestContext.ts';
import { onOrigin } from './wikiAuthorization.ts';

const HEADER = 'X-Forwarded-For';

// Read per request, not set on the instance: callers without a token share one.
export function forwardCallerAddress(mwn: Mwn): void {
	mwn.axiosInstance.interceptors.request.use((config) => {
		const address = getClientAddress();
		if (address !== undefined && onOrigin(config.url, mwn.options.apiUrl)) {
			config.headers.set(HEADER, address);
			// A redirect to another origin otherwise keeps every header but credentials.
			config.sensitiveHeaders = [...(config.sensitiveHeaders ?? []), HEADER];
		}
		return config;
	});
}
