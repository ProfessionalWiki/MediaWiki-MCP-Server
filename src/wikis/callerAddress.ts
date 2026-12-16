import type { Mwn } from 'mwn';
import { getClientAddress } from '../runtime/requestContext.ts';
import { sendOnWikiOrigin } from './wikiHeaders.ts';

const HEADER = 'X-Forwarded-For';

// Read per request, not set on the instance: callers without a token share one.
export function forwardCallerAddress(mwn: Mwn): void {
	sendOnWikiOrigin(mwn, (): Record<string, string> => {
		const address = getClientAddress();
		return address === undefined ? {} : { [HEADER]: address };
	});
}
