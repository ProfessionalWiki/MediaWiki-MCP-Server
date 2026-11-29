import { USER_AGENT } from '../runtime/constants.ts';

const MAX_RESPONSE_BYTES = 64 * 1024;
const TIMEOUT_MS = 5000;

function strings(value: unknown): string[] {
	if (Array.isArray(value) && value.every((item: unknown) => typeof item === 'string')) {
		return value;
	}
	if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
		const entries = Object.entries(value);
		if (entries.every(([key, item]) => /^\d+$/.test(key) && typeof item === 'string')) {
			return entries.map(([, item]) => String(item));
		}
	}
	throw new Error('Invalid grants response');
}

async function resource(url: URL, token: string): Promise<unknown> {
	const response = await fetch(url, {
		headers: { Authorization: `Bearer ${token}`, 'User-Agent': USER_AGENT },
		redirect: 'error',
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
	if (!response.ok || response.body === null) throw new Error('OAuth resource unavailable');
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let bytes = 0;
	try {
		for (;;) {
			const part = await reader.read();
			if (part.done) break;
			bytes += part.value.byteLength;
			if (bytes > MAX_RESPONSE_BYTES) throw new Error('OAuth resource too large');
			chunks.push(part.value);
		}
	} finally {
		await reader.cancel();
	}
	const parsed: unknown = JSON.parse(
		new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
	);
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
		throw new Error('Invalid OAuth resource');
	}
	return parsed;
}

function field(value: unknown, key: string): unknown {
	if (typeof value !== 'object' || value === null || !(key in value)) {
		throw new Error('Invalid OAuth resource');
	}
	const result: unknown = Reflect.get(value, key);
	return result;
}

export async function verifyWriteGrants(
	server: string,
	scriptpath: string,
	token: string,
	required: string[],
): Promise<void> {
	const base = new URL(server);
	if (
		base.protocol !== 'https:' ||
		base.username ||
		base.password ||
		base.pathname !== '/' ||
		base.search ||
		base.hash ||
		!Array.isArray(required) ||
		required.length === 0 ||
		!required.every((grant) => typeof grant === 'string' && grant.trim() !== '') ||
		(scriptpath !== '' && !/^\/(?!\/)[a-zA-Z0-9_./-]*$/.test(scriptpath)) ||
		scriptpath.includes('//') ||
		scriptpath.split('/').some((part) => part === '.' || part === '..')
	) {
		throw new Error('Invalid wiki origin');
	}
	const endpoint = (name: string) => {
		const url = new URL(`${scriptpath.replace(/\/$/, '')}/rest.php/oauth2/resource/${name}`, base);
		if (url.origin !== base.origin) throw new Error('Invalid OAuth resource origin');
		return url;
	};
	const scopes = strings(field(await resource(endpoint('scopes'), token), 'scopes'));
	// MediaWiki's scopes resource can report client grants wider than this token.
	const profile = strings(field(await resource(endpoint('profile'), token), 'grants'));
	if (!required.every((grant) => scopes.includes(grant) && profile.includes(grant))) {
		throw new Error('Required OAuth grants absent');
	}
}
