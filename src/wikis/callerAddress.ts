import type { Mwn } from 'mwn';
import { getClientAddress } from '../runtime/requestContext.ts';
import { onOrigin } from './wikiAuthorization.ts';

// Read per request, not set on the instance: callers without a token share one.
export function forwardCallerAddress(mwn: Mwn): void {
	mwn.axiosInstance.interceptors.request.use((config) => {
		const address = getClientAddress();
		if (address !== undefined && onOrigin(config.url, mwn.options.apiUrl)) {
			config.headers.set('X-Forwarded-For', address);
		}
		return config;
	});
}
