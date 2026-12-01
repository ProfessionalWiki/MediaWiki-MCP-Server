import { vi } from 'vitest';
import { Mwn } from 'mwn';

/**
 * Every part of a successful sign-in in one body, so it answers each request an
 * anonymous, token or bot-password sign-in makes, and a userinfo query, as a
 * user holding `rights`: mwn reads only the part it asked for.
 */
export function signedInAs(rights: readonly string[]): object {
	return {
		login: { result: 'Success', lgusername: 'Bot' },
		query: {
			tokens: { logintoken: 'login-token', csrftoken: 'csrf-token' },
			general: { legaltitlechars: ' A-Za-z0-9' },
			namespaces: { '0': { id: 0, name: '', canonical: '' } },
			namespacealiases: [],
			userinfo: { rights },
		},
	};
}

/**
 * Stubs the HTTP layer of every Mwn so each wiki answers as signed in as a user
 * holding `rights`, and returns the Authorization header of each request sent.
 */
export function wikisSignedInAs(rights: readonly string[]): (string | undefined)[] {
	const authorizations: (string | undefined)[] = [];
	vi.spyOn(Mwn.prototype, 'rawRequest').mockImplementation((async (request: {
		headers?: Record<string, string>;
	}) => {
		authorizations.push(request.headers?.Authorization);
		return { data: signedInAs(rights) };
	}) as never);
	return authorizations;
}
