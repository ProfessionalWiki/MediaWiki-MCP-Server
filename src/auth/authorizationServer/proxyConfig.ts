import { parseRedirectAllowlist, type RedirectAllowlist } from './redirectPolicy.ts';
import { parseCimdAllowedHosts } from './cimd.ts';
import { parseExchangeClient, type ExchangeClient } from './exchangeClient.ts';
import { errorMessage } from '../../errors/errorMessage.ts';
import { stripTrailingSlashes } from '../../runtime/trailingSlashes.ts';

export class ProxyConfigError extends Error {
	public constructor(message: string) {
		super(message);
		this.name = 'ProxyConfigError';
	}
}

export interface ProxyConfig {
	// The wiki the proxy signs users in to, and the only one its tokens are sent to.
	wikiKey: string;
	issuer: string;
	authorizeBase: string;
	// The wiki's address for server-to-server calls; authorizeBase is the one browsers reach.
	internalBase: string;
	scriptpath: string;
	callbackUrl: string;
	upstreamClientId: string;
	// The confidential upstream consumer's client secret. resolveProxyConfig
	// requires it — the proxy refuses to start without it — so it is always present
	// on a resolved config. The field stays optional only so tests can build a
	// ProxyConfig literal without one.
	upstreamClientSecret?: string;
	signingKey: string;
	consentTtlMs: number;
	tokenTtlMs: number;
	redirectAllowlist: RedirectAllowlist;
	cimdAllowedHosts: string[];
	cimdEnabled: boolean;
	exchangeClient: ExchangeClient | null;
}

const UPSTREAM_REFRESH_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_TOKEN_TTL_MS = 55 * 60 * 1000;
const DEFAULT_CONSENT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

// The slice of a wiki's config that resolveProxyConfig needs. Named distinctly
// from metadata.ts's exported WikiSlice (the client-discovery slice): different
// shape, different concern, and the two never meet at an import.
interface ProxyWikiInput {
	server: string;
	scriptpath: string;
	oauth2ClientId?: string | null;
	oauth2ClientSecret?: string | null;
	publicServer?: string | null;
}

export function resolveProxyConfig(
	wikiKey: string,
	wiki: ProxyWikiInput,
	env: NodeJS.ProcessEnv,
): ProxyConfig | null {
	const clientId = wiki.oauth2ClientId?.trim();
	const clientSecret = wiki.oauth2ClientSecret?.trim() || undefined;
	const publicUrl = env.MCP_PUBLIC_URL?.trim();
	const signingKey = env.MCP_OAUTH_JWT_SIGNING_KEY?.trim();

	if (!clientId || !publicUrl || !signingKey) {
		return null;
	}

	let parsed: URL;
	try {
		parsed = new URL(publicUrl);
	} catch {
		throw new ProxyConfigError(`MCP_PUBLIC_URL is not a valid URL: ${publicUrl}`);
	}

	// Enforce HTTPS for the public issuer: the entire AS surface (issuer, callback,
	// authorize/token/registration endpoints, and the audience of every minted JWT)
	// derives from it. Permit http only for local development hosts.
	const host = parsed.hostname;
	const isLocalHost =
		host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '[::1]';
	if (parsed.protocol !== 'https:' && !isLocalHost) {
		throw new ProxyConfigError(
			`MCP_PUBLIC_URL must use https (got "${parsed.protocol}//"); http is allowed only for localhost.`,
		);
	}

	// Intentionally slash-free: this is the RFC 8414 issuer identifier, which
	// must not carry a trailing slash. Distinct from
	// protectedResource.ts:resolvePublicBase, which guarantees a trailing slash
	// for the protected-resource `resource` field.
	const issuer = stripTrailingSlashes(parsed.toString());

	if (signingKey.length < 32) {
		throw new ProxyConfigError('MCP_OAUTH_JWT_SIGNING_KEY must be at least 32 characters.');
	}

	// The proxy must be a confidential upstream client: MediaWiki authenticates the
	// refresh grant, so a public consumer cannot refresh the upstream token and a
	// session would break when it expires. Require the secret up front rather than
	// fail silently an hour into every session.
	if (!clientSecret) {
		throw new ProxyConfigError(
			'The hosted OAuth proxy requires a confidential OAuth consumer: set oauth2ClientSecret ' +
				'(or the MCP_OAUTH2_CLIENT_SECRET environment variable) for the default wiki.',
		);
	}

	const tokenTtlMs = env.MCP_OAUTH_TOKEN_TTL
		? parseDurationMs(env.MCP_OAUTH_TOKEN_TTL)
		: DEFAULT_TOKEN_TTL_MS;
	if (tokenTtlMs > UPSTREAM_REFRESH_WINDOW_MS) {
		throw new ProxyConfigError('MCP_OAUTH_TOKEN_TTL exceeds the upstream refresh window.');
	}
	const consentTtlMs = env.MCP_OAUTH_CONSENT_TTL
		? parseDurationMs(env.MCP_OAUTH_CONSENT_TTL)
		: DEFAULT_CONSENT_TTL_MS;

	let redirectAllowlist: RedirectAllowlist;
	try {
		redirectAllowlist = parseRedirectAllowlist(env.MCP_OAUTH_ALLOWED_REDIRECTS);
	} catch (e) {
		throw new ProxyConfigError(`MCP_OAUTH_ALLOWED_REDIRECTS: ${errorMessage(e)}`);
	}

	let cimdAllowedHosts: string[];
	try {
		cimdAllowedHosts = parseCimdAllowedHosts(env.MCP_OAUTH_CIMD_ALLOWED_HOSTS);
	} catch (e) {
		throw new ProxyConfigError(`MCP_OAUTH_CIMD_ALLOWED_HOSTS: ${errorMessage(e)}`);
	}
	const cimdEnabled = parseCimdEnabled(env.MCP_OAUTH_CIMD);

	let exchangeClient: ExchangeClient | null;
	try {
		exchangeClient = parseExchangeClient(env, clientId);
	} catch (e) {
		throw new ProxyConfigError(errorMessage(e));
	}

	return {
		wikiKey,
		issuer,
		authorizeBase: stripTrailingSlashes(wiki.publicServer?.trim() || wiki.server),
		internalBase: stripTrailingSlashes(wiki.server),
		scriptpath: wiki.scriptpath,
		callbackUrl: `${issuer}/oauth/callback`,
		upstreamClientId: clientId,
		upstreamClientSecret: clientSecret,
		signingKey,
		consentTtlMs,
		tokenTtlMs,
		redirectAllowlist,
		cimdAllowedHosts,
		cimdEnabled,
		exchangeClient,
	};
}

function parseCimdEnabled(raw: string | undefined): boolean {
	const value = raw?.trim() ?? '';
	if (value === '' || value === 'true') {
		return true;
	}
	if (value === 'false') {
		return false;
	}
	throw new ProxyConfigError(`MCP_OAUTH_CIMD must be true or false, not "${value}".`);
}

// Accepts "55m" | "1h" | "30d", or a bare number = seconds.
function parseDurationMs(s: string): number {
	const m = /^(\d+)\s*([smhd])?$/.exec(s.trim());
	if (!m) {
		throw new ProxyConfigError(`Unparseable duration: ${s}`);
	}
	const n = Number(m[1]);
	const unit = m[2] ?? 's';
	const mult = { s: 1e3, m: 60e3, h: 3600e3, d: 86400e3 }[unit]!;
	const result = n * mult;
	if (result <= 0) {
		throw new ProxyConfigError(`Duration must be positive: ${s}`);
	}
	return result;
}
