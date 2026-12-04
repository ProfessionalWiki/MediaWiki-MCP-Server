// tests/auth/oauthFlow.test.ts
import type { RequestHandler } from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import {
	classifyRefreshError,
	exchangeCode,
	fetchProfile,
	OAuthFlowError,
	refreshTokens,
} from '../../src/auth/oauthFlow.ts';
import { USER_AGENT } from '../../src/runtime/constants.ts';
import { startFakeAs, type FakeAsHandle } from '../helpers/fakeAuthorizationServer.ts';

let fakeAs: FakeAsHandle;

afterEach(async () => {
	await fakeAs?.close();
});

describe('exchangeCode', () => {
	it('returns a TokenResponse on success', async () => {
		fakeAs = await startFakeAs();
		const tokenEndpoint = `${fakeAs.url}/w/rest.php/oauth2/access_token`;
		const result = await exchangeCode({
			tokenEndpoint,
			code: 'mycode',
			verifier: 'myverifier',
			clientId: 'client-abc',
			redirectUri: 'http://localhost/callback',
		});
		expect(result.access_token).toBe('access-mycode');
		expect(result.refresh_token).toBe('refresh-mycode');
		expect(result.expires_in).toBe(3600);
		expect(result.scope).toBe('edit');
		expect(result.token_type).toBe('Bearer');
	});

	it('identifies itself to the token endpoint with the server User-Agent', async () => {
		let userAgent: string | undefined;
		fakeAs = await startFakeAs({
			token: (req, res) => {
				userAgent = req.headers['user-agent'];
				res.json({ access_token: 'a', expires_in: 3600 });
			},
		});
		await exchangeCode({
			tokenEndpoint: `${fakeAs.url}/w/rest.php/oauth2/access_token`,
			code: 'c',
			verifier: 'v',
			clientId: 'c',
			redirectUri: 'http://localhost/callback',
		});
		expect(userAgent).toBe(USER_AGENT);
	});

	it('throws OAuthFlowError(invalid_grant) on 400 invalid_grant', async () => {
		fakeAs = await startFakeAs({
			token: (_req, res) => {
				res.status(400).json({ error: 'invalid_grant' });
			},
		});
		const tokenEndpoint = `${fakeAs.url}/w/rest.php/oauth2/access_token`;
		await expect(
			exchangeCode({
				tokenEndpoint,
				code: 'bad',
				verifier: 'v',
				clientId: 'c',
				redirectUri: 'http://localhost/callback',
			}),
		).rejects.toMatchObject({ kind: 'invalid_grant' });
	});

	it('throws OAuthFlowError(invalid_client) on 400 invalid_client', async () => {
		fakeAs = await startFakeAs({
			token: (_req, res) => {
				res.status(400).json({ error: 'invalid_client' });
			},
		});
		const tokenEndpoint = `${fakeAs.url}/w/rest.php/oauth2/access_token`;
		await expect(
			exchangeCode({
				tokenEndpoint,
				code: 'c',
				verifier: 'v',
				clientId: 'bad-client',
				redirectUri: 'http://localhost/callback',
			}),
		).rejects.toMatchObject({ kind: 'invalid_client' });
	});

	it('throws OAuthFlowError(transient) on 500', async () => {
		fakeAs = await startFakeAs({
			token: (_req, res) => {
				res.status(500).end();
			},
		});
		const tokenEndpoint = `${fakeAs.url}/w/rest.php/oauth2/access_token`;
		await expect(
			exchangeCode({
				tokenEndpoint,
				code: 'c',
				verifier: 'v',
				clientId: 'c',
				redirectUri: 'http://localhost/callback',
			}),
		).rejects.toMatchObject({ kind: 'transient' });
	});

	it('throws OAuthFlowError(malformed) when access_token missing', async () => {
		fakeAs = await startFakeAs({
			token: (_req, res) => {
				res.json({ expires_in: 3600 });
			},
		});
		const tokenEndpoint = `${fakeAs.url}/w/rest.php/oauth2/access_token`;
		await expect(
			exchangeCode({
				tokenEndpoint,
				code: 'c',
				verifier: 'v',
				clientId: 'c',
				redirectUri: 'http://localhost/callback',
			}),
		).rejects.toMatchObject({ kind: 'malformed' });
	});

	it('throws OAuthFlowError(malformed) when expires_in missing', async () => {
		fakeAs = await startFakeAs({
			token: (_req, res) => {
				res.json({ access_token: 'tok' });
			},
		});
		const tokenEndpoint = `${fakeAs.url}/w/rest.php/oauth2/access_token`;
		await expect(
			exchangeCode({
				tokenEndpoint,
				code: 'c',
				verifier: 'v',
				clientId: 'c',
				redirectUri: 'http://localhost/callback',
			}),
		).rejects.toMatchObject({ kind: 'malformed' });
	});

	it('throws OAuthFlowError(transient) for network error', async () => {
		// Point at a port that is not listening
		await expect(
			exchangeCode({
				tokenEndpoint: 'http://127.0.0.1:1/token',
				code: 'c',
				verifier: 'v',
				clientId: 'c',
				redirectUri: 'http://localhost/callback',
			}),
		).rejects.toMatchObject({ kind: 'transient' });
	});

	it('throws OAuthFlowError(transient) for other 400 error codes', async () => {
		fakeAs = await startFakeAs({
			token: (_req, res) => {
				res.status(400).json({ error: 'unsupported_grant_type' });
			},
		});
		const tokenEndpoint = `${fakeAs.url}/w/rest.php/oauth2/access_token`;
		await expect(
			exchangeCode({
				tokenEndpoint,
				code: 'c',
				verifier: 'v',
				clientId: 'c',
				redirectUri: 'http://localhost/callback',
			}),
		).rejects.toMatchObject({ kind: 'transient' });
	});

	it('throws instances of OAuthFlowError', async () => {
		fakeAs = await startFakeAs({
			token: (_req, res) => {
				res.status(400).json({ error: 'invalid_grant' });
			},
		});
		const tokenEndpoint = `${fakeAs.url}/w/rest.php/oauth2/access_token`;
		await expect(
			exchangeCode({
				tokenEndpoint,
				code: 'c',
				verifier: 'v',
				clientId: 'c',
				redirectUri: 'http://localhost/callback',
			}),
		).rejects.toBeInstanceOf(OAuthFlowError);
	});
});

describe('refreshTokens', () => {
	it('returns a TokenResponse on success', async () => {
		fakeAs = await startFakeAs();
		const tokenEndpoint = `${fakeAs.url}/w/rest.php/oauth2/access_token`;
		const result = await refreshTokens({
			tokenEndpoint,
			refreshToken: 'old-refresh',
			clientId: 'client-abc',
		});
		expect(result.access_token).toBe('access-refreshed');
		expect(result.refresh_token).toBe('refresh-rotated');
		expect(result.expires_in).toBe(3600);
	});

	it('throws OAuthFlowError(invalid_grant) on 400 invalid_grant', async () => {
		fakeAs = await startFakeAs({
			token: (_req, res) => {
				res.status(400).json({ error: 'invalid_grant' });
			},
		});
		const tokenEndpoint = `${fakeAs.url}/w/rest.php/oauth2/access_token`;
		await expect(
			refreshTokens({ tokenEndpoint, refreshToken: 'expired', clientId: 'c' }),
		).rejects.toMatchObject({ kind: 'invalid_grant' });
	});

	it('throws OAuthFlowError(transient) on 503', async () => {
		fakeAs = await startFakeAs({
			token: (_req, res) => {
				res.status(503).end();
			},
		});
		const tokenEndpoint = `${fakeAs.url}/w/rest.php/oauth2/access_token`;
		await expect(
			refreshTokens({ tokenEndpoint, refreshToken: 'r', clientId: 'c' }),
		).rejects.toMatchObject({ kind: 'transient' });
	});

	it('throws OAuthFlowError(invalid_client) on 401 invalid_client (public-client refresh)', async () => {
		// MediaWiki returns 401 (not 400) when a public client cannot authenticate
		// for the refresh grant; it must classify as invalid_client, not transient.
		fakeAs = await startFakeAs({
			token: (_req, res) => {
				res
					.status(401)
					.json({ error: 'invalid_client', error_description: 'Client authentication failed' });
			},
		});
		const tokenEndpoint = `${fakeAs.url}/w/rest.php/oauth2/access_token`;
		await expect(
			refreshTokens({ tokenEndpoint, refreshToken: 'r', clientId: 'c' }),
		).rejects.toMatchObject({ kind: 'invalid_client' });
	});

	it('throws OAuthFlowError(invalid_grant) on 401 invalid_request (MediaWiki ≤1.45 revoked refresh token)', async () => {
		// The league/oauth2-server fork MediaWiki 1.39–1.45 ship answers a revoked,
		// expired or undecryptable refresh token with 401 invalid_request. Treating
		// it as transient leaves the client retrying a dead token forever.
		fakeAs = await startFakeAs({
			token: (_req, res) => {
				res.status(401).json({
					error: 'invalid_request',
					error_description: 'The refresh token is invalid.',
					hint: 'Token has been revoked',
					message: 'The refresh token is invalid.',
				});
			},
		});
		const tokenEndpoint = `${fakeAs.url}/w/rest.php/oauth2/access_token`;
		await expect(
			refreshTokens({ tokenEndpoint, refreshToken: 'revoked', clientId: 'c' }),
		).rejects.toMatchObject({ kind: 'invalid_grant' });
	});

	it('still treats a 400 invalid_request as transient', async () => {
		fakeAs = await startFakeAs({
			token: (_req, res) => {
				res.status(400).json({ error: 'invalid_request' });
			},
		});
		const tokenEndpoint = `${fakeAs.url}/w/rest.php/oauth2/access_token`;
		await expect(
			refreshTokens({ tokenEndpoint, refreshToken: 'r', clientId: 'c' }),
		).rejects.toMatchObject({ kind: 'transient' });
	});
});

describe('confidential client secret', () => {
	// Records the parsed form body the fake token endpoint received.
	function bodyRecorder(): { body: Record<string, unknown> | undefined; token: RequestHandler } {
		const rec: { body: Record<string, unknown> | undefined; token: RequestHandler } = {
			body: undefined,
			token: (req, res) => {
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test capture of the parsed form body
				rec.body = req.body as Record<string, unknown>;
				res.json({ access_token: 'a', expires_in: 3600 });
			},
		};
		return rec;
	}

	it('exchangeCode sends client_secret when configured', async () => {
		const rec = bodyRecorder();
		fakeAs = await startFakeAs({ token: rec.token });
		await exchangeCode({
			tokenEndpoint: `${fakeAs.url}/w/rest.php/oauth2/access_token`,
			code: 'c',
			verifier: 'v',
			clientId: 'c',
			redirectUri: 'r',
			clientSecret: 'shh',
		});
		expect(rec.body?.client_secret).toBe('shh');
	});

	it('exchangeCode omits client_secret when not configured', async () => {
		const rec = bodyRecorder();
		fakeAs = await startFakeAs({ token: rec.token });
		await exchangeCode({
			tokenEndpoint: `${fakeAs.url}/w/rest.php/oauth2/access_token`,
			code: 'c',
			verifier: 'v',
			clientId: 'c',
			redirectUri: 'r',
		});
		expect(rec.body).not.toHaveProperty('client_secret');
	});

	it('refreshTokens sends client_secret when configured', async () => {
		const rec = bodyRecorder();
		fakeAs = await startFakeAs({ token: rec.token });
		await refreshTokens({
			tokenEndpoint: `${fakeAs.url}/w/rest.php/oauth2/access_token`,
			refreshToken: 'r',
			clientId: 'c',
			clientSecret: 'shh',
		});
		expect(rec.body?.client_secret).toBe('shh');
	});

	it('refresh against a wiki that authenticates the grant: fails as a public client, succeeds with the secret', async () => {
		fakeAs = await startFakeAs({ refreshRequiresClientSecret: 'shh' });
		const tokenEndpoint = `${fakeAs.url}/w/rest.php/oauth2/access_token`;
		// Public client (no secret) — the MediaWiki-style rejection the old fake masked.
		await expect(
			refreshTokens({ tokenEndpoint, refreshToken: 'r', clientId: 'c' }),
		).rejects.toMatchObject({ kind: 'invalid_client' });
		// Confidential client (correct secret) — refresh now works.
		const ok = await refreshTokens({
			tokenEndpoint,
			refreshToken: 'r',
			clientId: 'c',
			clientSecret: 'shh',
		});
		expect(ok.access_token).toBe('access-refreshed');
	});
});

describe('classifyRefreshError', () => {
	it('classifies a transient upstream failure as retryable', () => {
		expect(classifyRefreshError(new OAuthFlowError('transient', 'wiki 503'))).toBe('retryable');
	});

	it('classifies a malformed upstream response as retryable', () => {
		expect(classifyRefreshError(new OAuthFlowError('malformed', 'garbled'))).toBe('retryable');
	});

	it('classifies a rejected refresh token (invalid_grant) as dead', () => {
		expect(classifyRefreshError(new OAuthFlowError('invalid_grant', 'expired'))).toBe('dead');
	});

	it('classifies a rejected client (invalid_client) as dead', () => {
		expect(classifyRefreshError(new OAuthFlowError('invalid_client', 'bad client'))).toBe('dead');
	});

	it('classifies a non-OAuth error as dead', () => {
		expect(classifyRefreshError(new Error('boom'))).toBe('dead');
	});
});

describe('fetchProfile', () => {
	async function profileAnswering(handler: RequestHandler): Promise<string> {
		fakeAs = await startFakeAs({ profile: handler });
		return `${fakeAs.url}/w/rest.php/oauth2/resource/profile`;
	}

	it('names the user the token acts for', async () => {
		const endpoint = await profileAnswering((_req, res) => {
			res.json({ sub: '42', username: 'Alice' });
		});

		expect(await fetchProfile(endpoint, 'wiki-token')).toEqual({ sub: '42' });
	});

	it('presents the token as a bearer', async () => {
		let authorization: string | undefined;
		const endpoint = await profileAnswering((req, res) => {
			authorization = req.headers.authorization;
			res.json({ sub: '42' });
		});

		await fetchProfile(endpoint, 'wiki-token');

		expect(authorization).toBe('Bearer wiki-token');
	});

	it('reports a token the wiki refuses as invalid', async () => {
		const endpoint = await profileAnswering((_req, res) => {
			res.status(401).json({ error: 'access_denied' });
		});

		await expect(fetchProfile(endpoint, 'wiki-token')).rejects.toMatchObject({
			kind: 'invalid_token',
		});
	});

	it('reports a token the wiki forbids as invalid', async () => {
		const endpoint = await profileAnswering((_req, res) => {
			res.status(403).json({ error: 'access_denied' });
		});

		await expect(fetchProfile(endpoint, 'wiki-token')).rejects.toMatchObject({
			kind: 'invalid_token',
		});
	});

	it('reports a wiki error as transient', async () => {
		const endpoint = await profileAnswering((_req, res) => {
			res.status(503).end();
		});

		await expect(fetchProfile(endpoint, 'wiki-token')).rejects.toMatchObject({
			kind: 'transient',
		});
	});

	it('gives up on a profile whose body stops arriving', async () => {
		let stalled: import('node:http').ServerResponse | undefined;
		const endpoint = await profileAnswering((_req, res) => {
			stalled = res;
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.write('{"sub":');
		});

		await expect(fetchProfile(endpoint, 'wiki-token')).rejects.toBeInstanceOf(OAuthFlowError);
		stalled?.destroy();
	}, 10_000);

	it('reports a machine token, which acts as the anonymous user, as invalid', async () => {
		const endpoint = await profileAnswering((_req, res) => {
			res.json({ sub: '0' });
		});

		await expect(fetchProfile(endpoint, 'wiki-token')).rejects.toMatchObject({
			kind: 'invalid_token',
		});
	});

	it('reports a token for an account with no central id as invalid', async () => {
		const endpoint = await profileAnswering((_req, res) => {
			res.json({ sub: '' });
		});

		await expect(fetchProfile(endpoint, 'wiki-token')).rejects.toMatchObject({
			kind: 'invalid_token',
		});
	});

	it('reports a profile without sub as malformed', async () => {
		const endpoint = await profileAnswering((_req, res) => {
			res.json({ username: 'Alice' });
		});

		await expect(fetchProfile(endpoint, 'wiki-token')).rejects.toMatchObject({ kind: 'malformed' });
	});
});
