import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface RecordingHost {
	origin: string;
	/** The recorded header each request to this host arrived with, by path. */
	received: Map<string, string | undefined>;
}

const servers: Server[] = [];

/** Closes every host opened since the last call, for `afterEach`. */
export async function closeHosts(): Promise<void> {
	await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
}

// Answers `/redirect?to=<url>` with a 302 to that URL and anything else with 200,
// or everything with a 401 carrying `challenge` when one is given.
export async function recordingHost(header: string, challenge?: string): Promise<RecordingHost> {
	const received = new Map<string, string | undefined>();
	const server = createServer((req, res) => {
		const url = new URL(req.url ?? '/', 'http://unused');
		const value = req.headers[header.toLowerCase()];
		received.set(url.pathname, typeof value === 'string' ? value : undefined);
		const to = url.searchParams.get('to');
		if (challenge !== undefined) {
			res.writeHead(401, { 'www-authenticate': challenge });
		} else {
			res.writeHead(to === null ? 200 : 302, to === null ? {} : { location: to });
		}
		res.end();
	});
	servers.push(server);
	await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
	const { port } = server.address() as AddressInfo;
	return { origin: `http://127.0.0.1:${port}`, received };
}
