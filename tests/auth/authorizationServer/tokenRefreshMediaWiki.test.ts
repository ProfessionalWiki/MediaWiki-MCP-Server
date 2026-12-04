import { afterEach, describe, expect, it } from 'vitest';
import { handleToken } from '../../../src/auth/authorizationServer/token.ts';
import { InMemoryProxyStore } from '../../../src/auth/authorizationServer/proxyStore.ts';
import { mintRefreshToken } from '../../../src/auth/authorizationServer/jwt.ts';
import { fakeProxyConfig } from '../../helpers/fakeProxyConfig.ts';
import { startFakeAs, type FakeAsHandle } from '../../helpers/fakeAuthorizationServer.ts';

let fakeAs: FakeAsHandle;

afterEach(async () => {
	await fakeAs?.close();
});

describe('refresh grant against a MediaWiki 1.39–1.45 wiki that has dropped the refresh token', () => {
	it('tells the client to sign in again (400 invalid_grant), not to retry (503)', async () => {
		// What Extension:OAuth on MediaWiki 1.43 returns when the refresh token is no
		// longer in its session cache (e.g. the cache was wiped by a web-server restart).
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
		const pc = fakeProxyConfig({ internalBase: fakeAs.url, scriptpath: '/w' });
		const store = new InMemoryProxyStore();
		const upstreamTokenId = store.putUpstreamToken({
			accessToken: 'OLD',
			refreshToken: 'WIKI-REFRESH',
			expiresAt: Date.now(),
		});
		store.setRefreshId(upstreamTokenId, 'RID0');
		const rt = await mintRefreshToken({
			issuer: pc.issuer,
			signingKey: pc.signingKey,
			upstreamTokenId,
			refreshId: 'RID0',
			ttlMs: 60_000,
		});

		const r = await handleToken({ grant_type: 'refresh_token', refresh_token: rt }, pc, store);

		expect(r.status).toBe(400);
		expect(r.body.error).toBe('invalid_grant');
	});
});
