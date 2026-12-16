// Real HTTP, because redirects are followed below the layer the provider tests stub.
import { afterEach, describe, expect, it } from 'vitest';
import { Mwn } from 'mwn';
import { explainBasicChallenge, sendOnWikiOrigin } from '../../src/wikis/wikiHeaders.ts';
import { sendsHeaders } from '../../src/config/loadConfig.ts';
import { forwardCallerAddress } from '../../src/wikis/callerAddress.ts';
import { withRequestFields } from '../../src/runtime/requestContext.ts';
import { closeHosts, recordingHost, type RecordingHost } from '../helpers/recordingHost.ts';

afterEach(closeHosts);

const host = (challenge?: string): Promise<RecordingHost> =>
	recordingHost('X-Gateway-Key', challenge);

const GATEWAY_KEY = { 'X-Gateway-Key': 'k3y' };

const BASIC_CHALLENGE = 'Basic realm="Private wiki"';

function wikiOn(wiki: RecordingHost, headers: Record<string, string>): Mwn {
	const mwn = new Mwn({ apiUrl: `${wiki.origin}/w/api.php` });
	sendOnWikiOrigin(mwn, () => headers);
	explainBasicChallenge(mwn, sendsHeaders({ headers }));
	return mwn;
}

async function fetchThrough(wiki: RecordingHost, url: string): Promise<void> {
	await wikiOn(wiki, GATEWAY_KEY).rawRequest({ url, method: 'get' });
}

describe('configured headers', () => {
	it('stay on a redirect within the wiki', async () => {
		const wiki = await host();

		await fetchThrough(wiki, `${wiki.origin}/redirect?to=${wiki.origin}/file`);

		expect(wiki.received.get('/file')).toBe('k3y');
	});

	it('are not sent on to another host', async () => {
		const wiki = await host();
		const cdn = await host();

		await fetchThrough(wiki, `${wiki.origin}/redirect?to=${cdn.origin}/file`);

		expect(cdn.received.has('/file')).toBe(true);
		expect(cdn.received.get('/file')).toBeUndefined();
	});

	it('are not sent on to another host alongside a forwarded caller address', async () => {
		const wiki = await host();
		const cdn = await host();
		const mwn = new Mwn({ apiUrl: `${wiki.origin}/w/api.php` });
		forwardCallerAddress(mwn);
		sendOnWikiOrigin(mwn, () => GATEWAY_KEY);

		await withRequestFields({ clientAddress: '198.51.100.7' }, () =>
			mwn.rawRequest({ url: `${wiki.origin}/redirect?to=${cdn.origin}/file`, method: 'get' }),
		);

		expect(cdn.received.has('/file')).toBe(true);
		expect(cdn.received.get('/file')).toBeUndefined();
	});

	it('are not sent with a request to another host', async () => {
		const wiki = await host();
		const cdn = await host();

		await fetchThrough(wiki, `${cdn.origin}/file`);

		expect(cdn.received.has('/file')).toBe(true);
		expect(cdn.received.get('/file')).toBeUndefined();
	});
});

describe('a web server in front of the wiki asking for HTTP Basic authentication', () => {
	it('is named when the wiki has no headers configured', async () => {
		const wiki = await host(BASIC_CHALLENGE);

		await expect(wikiOn(wiki, {}).request({ action: 'query' })).rejects.toThrow(
			/requires HTTP Basic authentication/,
		);
	});

	it('is reported as refusing the configured headers', async () => {
		const wiki = await host(BASIC_CHALLENGE);

		await expect(wikiOn(wiki, GATEWAY_KEY).request({ action: 'query' })).rejects.toThrow(
			/refused the configured headers/,
		);
	});

	it('is not named for a 401 that asks for another scheme', async () => {
		const wiki = await host('Bearer');

		await expect(wikiOn(wiki, {}).request({ action: 'query' })).rejects.not.toThrow(
			/Basic authentication/,
		);
	});

	it('is not named for another scheme whose parameters mention basic', async () => {
		const wiki = await host('Bearer realm="basic-tier"');

		await expect(wikiOn(wiki, {}).request({ action: 'query' })).rejects.not.toThrow(
			/Basic authentication/,
		);
	});

	it('is not named for another host that asks for it', async () => {
		const wiki = await host();
		const cdn = await host(BASIC_CHALLENGE);

		await expect(
			wikiOn(wiki, {}).rawRequest({ url: `${cdn.origin}/file`, method: 'get' }),
		).rejects.not.toThrow(/Basic authentication/);
	});
});
