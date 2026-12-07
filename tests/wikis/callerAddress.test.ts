// Real HTTP, because redirects are followed below the layer the provider tests stub.
import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Mwn } from 'mwn';
import { forwardCallerAddress } from '../../src/wikis/callerAddress.ts';
import { withRequestFields } from '../../src/runtime/requestContext.ts';

interface Host {
	origin: string;
	/** The X-Forwarded-For each request to this host arrived with, by path. */
	forwardedFor: Map<string, string | undefined>;
}

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

// Answers `/redirect?to=<url>` with a 302 to that URL, and anything else with 200.
async function host(): Promise<Host> {
	const forwardedFor = new Map<string, string | undefined>();
	const server = createServer((req, res) => {
		const url = new URL(req.url ?? '/', 'http://unused');
		const header = req.headers['x-forwarded-for'];
		forwardedFor.set(url.pathname, typeof header === 'string' ? header : undefined);
		const to = url.searchParams.get('to');
		res.writeHead(to === null ? 200 : 302, to === null ? {} : { location: to });
		res.end();
	});
	servers.push(server);
	await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
	const { port } = server.address() as AddressInfo;
	return { origin: `http://127.0.0.1:${port}`, forwardedFor };
}

async function fetchAs(address: string, wiki: Host, url: string): Promise<void> {
	const mwn = new Mwn({ apiUrl: `${wiki.origin}/w/api.php` });
	forwardCallerAddress(mwn);
	await withRequestFields({ clientAddress: address }, () => mwn.rawRequest({ url, method: 'get' }));
}

describe("a caller's address on a redirect", () => {
	it('stays on a redirect within the wiki', async () => {
		const wiki = await host();

		await fetchAs('198.51.100.7', wiki, `${wiki.origin}/redirect?to=${wiki.origin}/file`);

		expect(wiki.forwardedFor.get('/file')).toBe('198.51.100.7');
	});

	it('is not sent on to another host', async () => {
		const wiki = await host();
		const cdn = await host();

		await fetchAs('198.51.100.7', wiki, `${wiki.origin}/redirect?to=${cdn.origin}/file`);

		expect(cdn.forwardedFor.has('/file')).toBe(true);
		expect(cdn.forwardedFor.get('/file')).toBeUndefined();
	});
});
