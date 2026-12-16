// Real HTTP, because redirects are followed below the layer the provider tests stub.
import { afterEach, describe, expect, it } from 'vitest';
import { Mwn } from 'mwn';
import { forwardCallerAddress } from '../../src/wikis/callerAddress.ts';
import { withRequestFields } from '../../src/runtime/requestContext.ts';
import { closeHosts, recordingHost, type RecordingHost } from '../helpers/recordingHost.ts';

afterEach(closeHosts);

const host = (): Promise<RecordingHost> => recordingHost('X-Forwarded-For');

async function fetchAs(address: string, wiki: RecordingHost, url: string): Promise<void> {
	const mwn = new Mwn({ apiUrl: `${wiki.origin}/w/api.php` });
	forwardCallerAddress(mwn);
	await withRequestFields({ clientAddress: address }, () => mwn.rawRequest({ url, method: 'get' }));
}

describe("a caller's address on a redirect", () => {
	it('stays on a redirect within the wiki', async () => {
		const wiki = await host();

		await fetchAs('198.51.100.7', wiki, `${wiki.origin}/redirect?to=${wiki.origin}/file`);

		expect(wiki.received.get('/file')).toBe('198.51.100.7');
	});

	it('is not sent on to another host', async () => {
		const wiki = await host();
		const cdn = await host();

		await fetchAs('198.51.100.7', wiki, `${wiki.origin}/redirect?to=${cdn.origin}/file`);

		expect(cdn.received.has('/file')).toBe(true);
		expect(cdn.received.get('/file')).toBeUndefined();
	});
});
