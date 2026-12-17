import { describe, it, expect } from 'vitest';
import {
	resolveProxyConfig,
	ProxyConfigError,
} from '../../../src/auth/authorizationServer/proxyConfig.ts';
import { PUBLIC_EC_JWK } from '../../helpers/exchangeClient.ts';

const wiki = {
	server: 'http://mediawiki.svc:80',
	scriptpath: '/w',
	oauth2ClientId: 'abc123',
	oauth2ClientSecret: 'sekret',
	publicServer: 'https://wiki.example',
};
const env = {
	MCP_PUBLIC_URL: 'https://wiki.example/mcp',
	MCP_OAUTH_JWT_SIGNING_KEY: 'k'.repeat(32),
};

describe('resolveProxyConfig', () => {
	it('returns null when oauth2ClientId is absent', () => {
		expect(resolveProxyConfig('w', { ...wiki, oauth2ClientId: null }, env)).toBeNull();
	});
	it('names the wiki it signs users in to', () => {
		expect(resolveProxyConfig('w', wiki, env)?.wikiKey).toBe('w');
	});
	it('derives the three bases', () => {
		const c = resolveProxyConfig('w', wiki, env)!;
		expect(c.issuer).toBe('https://wiki.example/mcp');
		expect(c.callbackUrl).toBe('https://wiki.example/mcp/oauth/callback');
		expect(c.authorizeBase).toBe('https://wiki.example');
		expect(c.internalBase).toBe('http://mediawiki.svc:80');
	});
	it('populates upstreamClientSecret from the confidential wiki config', () => {
		const c = resolveProxyConfig('w', { ...wiki, oauth2ClientSecret: 'shh' }, env)!;
		expect(c.upstreamClientSecret).toBe('shh');
	});
	it('throws when the proxy is enabled without a client secret', () => {
		expect(() => resolveProxyConfig('w', { ...wiki, oauth2ClientSecret: undefined }, env)).toThrow(
			ProxyConfigError,
		);
	});
	it('throws on a blank client secret', () => {
		expect(() => resolveProxyConfig('w', { ...wiki, oauth2ClientSecret: '  ' }, env)).toThrow(
			ProxyConfigError,
		);
	});
	it('falls back to server when publicServer unset', () => {
		const c = resolveProxyConfig('w', { ...wiki, publicServer: undefined }, env)!;
		expect(c.authorizeBase).toBe('http://mediawiki.svc:80');
	});
	it('throws when enabled but signing key too short', () => {
		expect(() =>
			resolveProxyConfig('w', wiki, { ...env, MCP_OAUTH_JWT_SIGNING_KEY: 'short' }),
		).toThrow(ProxyConfigError);
	});
	it('throws when MCP_PUBLIC_URL malformed', () => {
		expect(() => resolveProxyConfig('w', wiki, { ...env, MCP_PUBLIC_URL: 'not a url' })).toThrow(
			ProxyConfigError,
		);
	});
	it('throws when MCP_PUBLIC_URL is http on a non-local host', () => {
		expect(() =>
			resolveProxyConfig('w', wiki, { ...env, MCP_PUBLIC_URL: 'http://wiki.example/mcp' }),
		).toThrow(ProxyConfigError);
	});
	it('allows http for localhost (development)', () => {
		const c = resolveProxyConfig('w', wiki, {
			...env,
			MCP_PUBLIC_URL: 'http://localhost:8080/mcp',
		})!;
		expect(c.issuer).toBe('http://localhost:8080/mcp');
	});
	it('allows http for a *.localhost development host', () => {
		const c = resolveProxyConfig('w', wiki, {
			...env,
			MCP_PUBLIC_URL: 'http://dockerwiki.localhost:8080/mcp',
		})!;
		expect(c.issuer).toBe('http://dockerwiki.localhost:8080/mcp');
	});
	it('throws when token TTL exceeds the 30-day refresh window', () => {
		expect(() => resolveProxyConfig('w', wiki, { ...env, MCP_OAUTH_TOKEN_TTL: '40d' })).toThrow(
			ProxyConfigError,
		);
	});
	it('parses a minutes duration', () => {
		const c = resolveProxyConfig('w', wiki, { ...env, MCP_OAUTH_TOKEN_TTL: '55m' })!;
		expect(c.tokenTtlMs).toBe(3_300_000);
	});
	it('treats a bare number as seconds', () => {
		const c = resolveProxyConfig('w', wiki, { ...env, MCP_OAUTH_TOKEN_TTL: '3600' })!;
		expect(c.tokenTtlMs).toBe(3_600_000);
	});
	it('throws on a non-positive token TTL', () => {
		expect(() => resolveProxyConfig('w', wiki, { ...env, MCP_OAUTH_TOKEN_TTL: '0' })).toThrow(
			ProxyConfigError,
		);
	});
	it('throws on an unparseable token TTL', () => {
		expect(() => resolveProxyConfig('w', wiki, { ...env, MCP_OAUTH_TOKEN_TTL: '1.5h' })).toThrow(
			ProxyConfigError,
		);
	});
	it('uses documented defaults when TTL env vars are absent', () => {
		const c = resolveProxyConfig('w', wiki, env)!;
		expect(c.tokenTtlMs).toBe(55 * 60 * 1000);
		expect(c.consentTtlMs).toBe(30 * 24 * 60 * 60 * 1000);
	});
});

describe('redirect allowlist plumbing', () => {
	it('defaults to an empty list', () => {
		expect(resolveProxyConfig('w', wiki, env)?.redirectAllowlist).toEqual([]);
	});

	it('parses entries from MCP_OAUTH_ALLOWED_REDIRECTS', () => {
		const pc = resolveProxyConfig('w', wiki, {
			...env,
			MCP_OAUTH_ALLOWED_REDIRECTS: 'https://vscode.dev/redirect',
		});
		expect(pc?.redirectAllowlist).toEqual([{ kind: 'exact', uri: 'https://vscode.dev/redirect' }]);
	});

	it('rejects a bare star', () => {
		expect(() =>
			resolveProxyConfig('w', wiki, { ...env, MCP_OAUTH_ALLOWED_REDIRECTS: '*' }),
		).toThrow(ProxyConfigError);
	});

	it('wraps parse failures in ProxyConfigError naming the env var', () => {
		expect(() =>
			resolveProxyConfig('w', wiki, { ...env, MCP_OAUTH_ALLOWED_REDIRECTS: 'vscode.dev' }),
		).toThrow(ProxyConfigError);
		expect(() =>
			resolveProxyConfig('w', wiki, { ...env, MCP_OAUTH_ALLOWED_REDIRECTS: 'vscode.dev' }),
		).toThrow(/MCP_OAUTH_ALLOWED_REDIRECTS/);
	});
});

describe('CIMD host allowlist plumbing', () => {
	it('defaults to an empty list', () => {
		expect(resolveProxyConfig('w', wiki, env)?.cimdAllowedHosts).toEqual([]);
	});

	it('parses entries from MCP_OAUTH_CIMD_ALLOWED_HOSTS', () => {
		const pc = resolveProxyConfig('w', wiki, { ...env, MCP_OAUTH_CIMD_ALLOWED_HOSTS: 'my.wiki' });
		expect(pc?.cimdAllowedHosts).toEqual(['my.wiki']);
	});

	it('wraps parse failures in ProxyConfigError naming the env var', () => {
		expect(() =>
			resolveProxyConfig('w', wiki, { ...env, MCP_OAUTH_CIMD_ALLOWED_HOSTS: 'bad host' }),
		).toThrow(ProxyConfigError);
		expect(() =>
			resolveProxyConfig('w', wiki, { ...env, MCP_OAUTH_CIMD_ALLOWED_HOSTS: 'bad host' }),
		).toThrow(/MCP_OAUTH_CIMD_ALLOWED_HOSTS/);
	});
});

describe('CIMD switch', () => {
	it.each([
		[undefined, true],
		['', true],
		['true', true],
		['false', false],
		[' false ', false],
	])('reads MCP_OAUTH_CIMD=%s as %s', (value, enabled) => {
		const pc = resolveProxyConfig('w', wiki, { ...env, MCP_OAUTH_CIMD: value });
		expect(pc?.cimdEnabled).toBe(enabled);
	});

	it('refuses to start on any other value, naming the env var', () => {
		expect(() => resolveProxyConfig('w', wiki, { ...env, MCP_OAUTH_CIMD: 'off' })).toThrow(
			/MCP_OAUTH_CIMD\b/,
		);
	});
});

describe('token exchange plumbing', () => {
	const exchangeEnv = {
		...env,
		MCP_OAUTH_EXCHANGE_CLIENT_ID: 'backend',
		MCP_OAUTH_EXCHANGE_CLIENT_JWKS: JSON.stringify({
			keys: [PUBLIC_EC_JWK],
		}),
	};

	it("accepts the proxy's own consumer's tokens unless told otherwise", () => {
		expect(resolveProxyConfig('w', wiki, exchangeEnv)?.exchangeClient?.consumers).toEqual([
			'abc123',
		]);
	});

	it('refuses to start with a misconfigured exchange client', () => {
		expect(() =>
			resolveProxyConfig('w', wiki, { ...env, MCP_OAUTH_EXCHANGE_CLIENT_ID: 'backend' }),
		).toThrow(/MCP_OAUTH_EXCHANGE_CLIENT/);
	});
});
