#!/usr/bin/env node

import express, {
	type ErrorRequestHandler,
	type RequestHandler,
	type Request,
	type Response,
} from 'express';
import {
	createMcpHandler,
	INTERNAL_ERROR,
	InMemoryServerEventBus,
	isJsonContentType,
	PARSE_ERROR,
	type McpServer,
} from '@modelcontextprotocol/server';
import {
	hostHeaderValidation,
	localhostHostValidation,
	originValidation,
} from '@modelcontextprotocol/express';
import { checkHttpDeployment } from './httpDeployment.ts';
import { LOCALHOST_HOSTS, resolveHttpConfig } from './httpConfig.ts';
import { logger } from '../runtime/logger.ts';
import { readMetrics, type Metrics } from '../runtime/metrics.ts';
import { createInFlightCounter, type InFlightCounter } from './inFlight.ts';
import { createMcpRouteHandler, resolveRequestProto } from './mcpRoute.ts';
import { createRateLimiter, type RateLimiter } from './rateLimit.ts';
import { PAYLOAD_TOO_LARGE_ERROR_CODE } from './errorCodes.ts';
import { sendJsonRpcError } from './jsonRpcError.ts';
import { stripTrailingSlashes } from '../runtime/trailingSlashes.ts';
import { mountReadyEndpoint } from './ready.ts';
import { loadConfigFromFile } from '../config/loadConfig.ts';
import type { WikiRegistry } from '../wikis/wikiRegistry.ts';
import { fetchMetadata, type UpstreamAsMetadata } from '../auth/metadata.ts';
import { buildProtectedResource } from '../auth/protectedResource.ts';
import { resolveProxyConfig } from '../auth/authorizationServer/proxyConfig.ts';
import {
	AUTHORIZATION_SERVER_PATHS,
	startHostedProxy,
} from '../auth/authorizationServer/hostedProxy.ts';
import { mountAuthorizationServer } from '../auth/authorizationServer/router.ts';
import { createAppState, type AppState } from '../wikis/state.ts';
import { createServer, type ChangePublisher, type CreateServerOptions } from '../server.ts';
import { emitStartupBanner } from '../runtime/banner.ts';
import { createSharedContext } from '../runtime/createContext.ts';
import { registerShutdownHandlers, resolveShutdownGrace } from '../runtime/shutdown.ts';
import { readAuthPolicy, usesOAuthSignIn, type AuthPolicy } from '../runtime/authShape.ts';

export function resolveMcpHostValidation(
	host: string,
	allowedHosts: string[] | undefined,
): RequestHandler | undefined {
	if (allowedHosts) {
		return hostHeaderValidation(allowedHosts);
	}
	if (LOCALHOST_HOSTS.includes(host)) {
		return localhostHostValidation();
	}
	if (host === '0.0.0.0' || host === '::') {
		logger.warning(
			`Server is binding to ${host} without a Host-header allowlist. ` +
				'Set MCP_ALLOWED_HOSTS to restrict allowed Host-header values, ' +
				'or use authentication to protect your server.',
		);
	}
	return undefined;
}

// Reduces one configured value to the hostname the Origin middleware compares
// against. Three spellings have to work: a full origin, a bare hostname, and a
// `host:port` pair. Only the first parses as a URL on its own — a bare hostname
// throws, and `host:port` is worse, parsing as a scheme with an opaque path and
// yielding an EMPTY hostname rather than throwing. Retrying behind `https://`
// covers both, and has the side benefit of punycoding an internationalised name,
// which is the form a browser actually sends in the Origin header.
function hostnameOf(value: string): string | undefined {
	try {
		const { hostname } = new URL(value);
		if (hostname !== '') {
			return hostname;
		}
	} catch {
		// Not a URL on its own; it may still be a bare hostname or host:port.
	}
	// Only retry a value that carries no scheme of its own. Prefixing one that
	// already has a scheme would read the hostname back out of the scheme itself,
	// turning the malformed `https://` into the hostname `https`. A `host:port`
	// pair has no `//`, so this still lets that case through to the retry.
	if (value.includes('://')) {
		return undefined;
	}
	try {
		const { hostname } = new URL(`https://${value}`);
		return hostname === '' ? undefined : hostname;
	} catch {
		return undefined;
	}
}

// MCP_ALLOWED_ORIGINS is configured as full origins (`https://wiki.example.org`),
// but the SDK's Origin middleware matches on hostname alone. Reduce each entry to
// its hostname so existing configuration keeps working untouched. IPv6 keeps its
// brackets (`[::1]`), which is the form the middleware expects. An entry nothing
// can be read from is dropped with a warning rather than poisoning the allowlist
// with a value no Origin header could ever match.
export function toOriginHostnames(allowedOrigins: readonly string[]): string[] {
	const hostnames = new Set<string>();
	const unusable: string[] = [];
	for (const entry of allowedOrigins) {
		const trimmed = entry.trim();
		if (trimmed === '') {
			continue;
		}
		const hostname = hostnameOf(trimmed);
		if (hostname === undefined) {
			unusable.push(trimmed);
			continue;
		}
		hostnames.add(hostname);
	}
	if (unusable.length > 0) {
		logger.warning(
			`Ignoring unreadable MCP_ALLOWED_ORIGINS ${unusable.length === 1 ? 'entry' : 'entries'}: ` +
				`${unusable.join(', ')}. Expected an origin (https://wiki.example.org), ` +
				'a hostname, or host:port.',
		);
	}
	return [...hostnames];
}

// Builds the Origin guard. See buildApp for why it is attached per route rather
// than mounted on the /mcp prefix. Always returns a guard: the spec makes Origin
// validation unconditional, and an allowlist that reduces to nothing must refuse
// every cross-origin request rather than wave them all through. A request with no
// Origin header is unaffected either way — that is every non-browser client.
export function resolveMcpOriginValidation(allowedOrigins: readonly string[]): RequestHandler {
	const hostnames = toOriginHostnames(allowedOrigins);
	if (allowedOrigins.length > 0 && hostnames.length === 0) {
		logger.warning(
			'MCP_ALLOWED_ORIGINS is set but no usable hostname could be read from it, ' +
				'so every browser request will be refused. Correct the values or unset the variable.',
		);
	}
	return originValidation([...hostnames]);
}

// Handles a fatal error from app.listen — a failed bind (EADDRINUSE / EACCES) or
// any other listen error. The 'error' event fires asynchronously after
// startHttpServer() has returned, so index.ts's main().catch cannot catch it and,
// with no listener registered, a net.Server 'error' event would surface as an
// uncaught exception with a raw stack trace. Log a clear, actionable message and
// terminate. onFatal is injectable so tests can assert the message without exiting
// the test process.
export function handleListenError(
	err: NodeJS.ErrnoException,
	host: string,
	port: number,
	onFatal: (code: number) => void = (code) => process.exit(code),
): void {
	if (err.code === 'EADDRINUSE') {
		logger.error(`Cannot start HTTP server: ${host}:${port} is already in use.`);
	} else if (err.code === 'EACCES') {
		logger.error(`Cannot start HTTP server: permission denied binding ${host}:${port}.`);
	} else {
		logger.error(`HTTP server failed to start on ${host}:${port}: ${err.message}`);
	}
	onFatal(1);
}

export function createOAuthProtectedResourceHandler(deps: {
	wikiRegistry: WikiRegistry;
	// The hosted proxy's issuer; null without the proxy, which leaves this
	// document nothing to name.
	authorizationServer: string | null;
}): RequestHandler {
	return async (req, res, next) => {
		try {
			// Only the hosted proxy makes this server an authorization server. Without
			// it there is nothing to advertise: naming the wikis' own issuers is what
			// steered clients into minting tokens this server must not accept. Answered
			// before the metadata fetches below, so an unauthenticated request no
			// longer triggers one outbound fetch per OAuth wiki.
			const { authorizationServer } = deps;
			if (authorizationServer === null) {
				res.status(404).end();
				return;
			}
			const wikis = deps.wikiRegistry.getAll();
			const oauthWikis = Object.entries(wikis).filter(([, w]) => usesOAuthSignIn(w));
			if (oauthWikis.length === 0) {
				res.status(404).end();
				return;
			}
			const settled = await Promise.allSettled(
				oauthWikis.map(([key, cfg]) =>
					fetchMetadata(key, { server: cfg.server, scriptpath: cfg.scriptpath }),
				),
			);
			const metadatas = settled
				.filter((r): r is PromiseFulfilledResult<UpstreamAsMetadata> => r.status === 'fulfilled')
				.map((r) => r.value);
			if (metadatas.length === 0) {
				const reasons = settled
					.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
					.map((r) => String(r.reason));
				logger.warning('OAuth protected-resource discovery failed for all wikis', {
					reasons,
				});
				res.status(503).json({ error: 'discovery_failed' });
				return;
			}
			const requestProto = resolveRequestProto(req);
			const doc = buildProtectedResource({
				wikis,
				metadatas,
				requestHost: req.headers.host ?? undefined,
				requestProto,
				authorizationServers: [authorizationServer],
			});
			if (!doc) {
				res.status(404).end();
				return;
			}
			res.json(doc);
		} catch (err) {
			next(err);
		}
	};
}

// express.json() is mounted app-wide, so its failures also reach the browser-facing
// authorization-server routes under the same /mcp prefix, where an OAuth client
// expects RFC 6749's error shape rather than a JSON-RPC envelope. Only the JSON-RPC
// endpoint itself gets the JSON-RPC dialect. Express matches `/mcp` non-strictly and
// case-insensitively by default, so the trailing-slash and case-variant spellings
// reach that same route and must be recognised here too.
function isMcpEndpoint(req: Request): boolean {
	const path = req.path.toLowerCase();
	return path === '/mcp' || path === '/mcp/';
}

// The browser-facing authorization-server routes speak RFC 6749; the JSON-RPC
// endpoint speaks JSON-RPC. A body-parser failure happens before routing, so an
// unrouted path reaches this handler too and gets neither dialect: telling an
// arbitrary path it is an OAuth endpoint would advertise the whole server as one.
const authorizationServerPaths: ReadonlySet<string> = new Set(
	Object.values(AUTHORIZATION_SERVER_PATHS),
);

type ErrorDialect = 'jsonrpc' | 'oauth' | 'plain';

function dialectFor(req: Request): ErrorDialect {
	const path = req.path.toLowerCase();
	if (isMcpEndpoint(req)) {
		return 'jsonrpc';
	}
	const withoutTrailingSlash = path.length > 1 ? stripTrailingSlashes(path) : path;
	return authorizationServerPaths.has(withoutTrailingSlash) ? 'oauth' : 'plain';
}

// body-parser tags each of its failures with a `type` discriminator; anything
// else reaching an error handler carries none.
function bodyErrorType(err: unknown): string | undefined {
	if (typeof err !== 'object' || err === null || !('type' in err)) {
		return undefined;
	}
	return typeof err.type === 'string' ? err.type : undefined;
}

// Express attaches a status to the failures it can characterise; anything else
// is ours and is a 500.
function errorStatus(err: unknown): number {
	if (typeof err === 'object' && err !== null && 'status' in err) {
		const { status } = err;
		if (typeof status === 'number' && status >= 400 && status <= 599) {
			return status;
		}
	}
	return 500;
}

// The terminal error handler, mounted after every route so that both a
// body-parser failure and a throw from a route reach it. Without it they reach
// Express's finalhandler, which answers HTML — unparseable by an MCP client, and
// carrying absolute filesystem paths in a stack trace outside production. The
// error is never serialised into the response for that reason.
export function errorHandler(limit: string): ErrorRequestHandler {
	return (err, req, res, _next) => {
		if (res.headersSent) {
			return;
		}
		const type = bodyErrorType(err);
		const tooLarge = type === 'entity.too.large';
		const parseFailed = type === 'entity.parse.failed';
		const status = tooLarge ? 413 : parseFailed ? 400 : errorStatus(err);
		const message = tooLarge
			? `Request body exceeds the configured maximum size of ${limit}`
			: parseFailed
				? 'Request body is not valid JSON'
				: 'Request could not be processed';

		switch (dialectFor(req)) {
			case 'jsonrpc':
				// Every failure reaching here happened before a request id could be read.
				sendJsonRpcError(res, status, { code: jsonRpcCodeFor(tooLarge, parseFailed), message });
				return;
			case 'oauth':
				res.status(status).json({ error: 'invalid_request', error_description: message });
				return;
			default:
				res.status(status).json({ error: message });
		}
	};
}

function jsonRpcCodeFor(tooLarge: boolean, parseFailed: boolean): number {
	if (tooLarge) {
		return PAYLOAD_TOO_LARGE_ERROR_CODE;
	}
	return parseFailed ? PARSE_ERROR : INTERNAL_ERROR;
}

export function mountMetricsEndpoint(app: express.Express, metrics: Metrics): void {
	const { exposition } = metrics;
	if (exposition === undefined) {
		return;
	}
	app.get('/metrics', async (_req: Request, res: Response) => {
		res.set('Content-Type', exposition.contentType);
		res.status(200).send(await exposition.render());
	});
}

// The HTTP server's boot — config load, the static-credentials guard, proxy-
// infrastructure construction, route wiring, and app.listen — lives in
// startHttpServer() at the bottom of this module. Importing this module has no
// side effects; index.ts calls startHttpServer() for the `http` transport, and
// tests import the pure factory/helpers without booting a server.

// Everything buildApp needs that startHttpServer resolves from config/env.
// Extracting these into an explicit deps object lets the end-to-end test mount
// the REAL routes against a fake authorization server (with a proxy config whose
// upstream base is only known at runtime), without running startHttpServer (no
// app.listen, no process.exit guard, no encrypted-store hydration).
export interface BuildAppDeps {
	state: AppState;
	auth: AuthPolicy;
	// Called once per serving unit — every HTTP request under createMcpHandler
	// (modern or stateless legacy alike) gets a fresh instance. The options
	// carry the change publisher buildApp wires to the handler's notify facade.
	createServerFn: (opts?: CreateServerOptions) => McpServer | Promise<McpServer>;
	host: string;
	allowedHosts?: string[];
	// Required, and empty means refuse every cross-origin request. See
	// resolveMcpOriginValidation.
	allowedOrigins: readonly string[];
	maxRequestBody: string;
	trustedProxies: readonly string[];
	// Limits tools/call per caller; omitted when disabled (MCP_RATE_LIMIT=0).
	rateLimiter?: RateLimiter;
	metrics: Metrics;
}

export interface BuiltApp {
	app: express.Express;
	inFlight: InFlightCounter;
	// The era-routing /mcp handler; shutdown calls close() after the in-flight
	// drain to end subscriptions/listen streams gracefully.
	mcpHandler: { close: () => Promise<void> };
	// The change-event bus behind subscriptions/listen; its listenerCount is
	// the number of open subscription streams.
	bus: InMemoryServerEventBus;
}

// Builds the HTTP transport's Express app and all its routes. Pure with respect
// to its deps: no app.listen, no process.exit, no config/env reads beyond what
// the deps carry. startHttpServer (bottom of this module) resolves the deps and
// calls this; the end-to-end test calls it directly with a fake-AS-backed proxy
// config so it can drive the real OAuth-proxy routes.
export function buildApp(deps: BuildAppDeps): BuiltApp {
	const {
		state,
		auth,
		createServerFn,
		host,
		allowedHosts,
		allowedOrigins,
		maxRequestBody,
		trustedProxies,
		rateLimiter,
		metrics,
	} = deps;

	// A `private` wiki challenges anonymous callers with a 401 whose discovery
	// document only resolves to an authorization server when the wiki has an
	// `oauth2ClientId`. Warn the operator about a private wiki that lacks one.
	for (const [key, cfg] of Object.entries(state.wikiRegistry.getAll())) {
		if (cfg.private === true && !usesOAuthSignIn(cfg)) {
			logger.warning(
				`Wiki "${key}" is marked private but has no oauth2ClientId, so a client cannot be ` +
					'pointed anywhere to sign in. Configure hosted OAuth sign-in (oauth2ClientId, ' +
					'oauth2ClientSecret, MCP_PUBLIC_URL and MCP_OAUTH_JWT_SIGNING_KEY) or unset `private`.',
			);
		}
	}

	const app = express();
	app.set('trust proxy', trustedProxies);
	// The type predicate must match the SDK's own, or a Content-Type it accepts
	// but body-parser's default matcher rejects (`application/json;`) arrives
	// unparsed: the handler then reads the raw stream while req.body is undefined,
	// bypassing both the size cap and anything that classifies from the body.
	app.use(
		express.json({
			limit: maxRequestBody,
			type: (req) => isJsonContentType(req.headers['content-type']),
		}),
	);

	const hostValidation = resolveMcpHostValidation(host, allowedHosts);
	if (hostValidation) {
		app.use('/mcp', hostValidation);
	}

	// Attached per route below rather than with app.use('/mcp', …), which would
	// prefix-match and so also guard the authorization-server endpoints mounted
	// under /mcp/register, /mcp/authorize, /mcp/consent, /mcp/oauth/callback and
	// /mcp/token. Those are browser-facing: the consent form POSTs from the
	// server's OWN origin, which an operator listing only their client origins
	// would not have allowlisted, and the sign-in would 403 at the Approve click.
	// Host-header validation above is prefix-mounted on purpose — it matches the
	// server's own hostname, so it is correct for every route under /mcp.
	const mcpOriginGuard: RequestHandler[] = [resolveMcpOriginValidation(allowedOrigins)];

	// Every non-loopback bind, not only the two wildcard spellings: a bind to a
	// specific routable address is just as reachable from another origin.
	if (!LOCALHOST_HOSTS.includes(host) && allowedOrigins.length === 0) {
		logger.warning(
			`Server is binding to ${host} with no Origin allowlist, so every browser ` +
				'request will be refused. Set MCP_ALLOWED_ORIGINS to the origins your ' +
				'browser-based clients are served from. Clients that send no Origin ' +
				'header are unaffected.',
		);
	}

	const inFlight = createInFlightCounter();
	app.use('/mcp', inFlight.middleware);

	// The change-event bus behind subscriptions/listen. Owned here (rather than
	// auto-created inside the handler) so the subscription-stream count is
	// observable and the reconcile publisher can reach subscribers through the
	// handler's notify facade below.
	const bus = new InMemoryServerEventBus((error) =>
		logger.error(`Change-event listener failed: ${error.message}`),
	);
	// The publisher the per-request server factory hands to createServer's
	// reconcile callback: a per-request instance has no client left to push to
	// by the time add-wiki / remove-wiki changes anything, so change events go
	// to every open subscriptions/listen stream instead. Deliberately closes
	// over `handler` (assigned next) — the factory only runs per request, long
	// after the handler exists.
	const publisher: ChangePublisher = {
		toolsChanged: (): void => handler.notify.toolsChanged(),
		resourcesChanged: (): void => handler.notify.resourcesChanged(),
	};
	const handler = createMcpHandler(() => createServerFn({ publisher }), {
		legacy: 'stateless',
		bus,
		onerror: (error) => logger.error(`MCP handler error: ${error.message}`),
	});

	const mcpRoute = createMcpRouteHandler(handler, {
		auth,
		wikiRegistry: state.wikiRegistry,
		defaultWikiKey: state.defaultWikiKey,
		onerror: (error) => logger.error(`MCP adapter error: ${error.message}`),
		rateLimiter,
		metrics,
	});
	// OPTIONS is routed explicitly: Express answers it from its own default
	// handler otherwise, which sits outside the route stack and so outside the
	// Origin guard. The operational endpoints below are deliberately not guarded
	// — they are read-only, set no CORS headers, and so cannot be read
	// cross-origin, while a probe from Kubernetes or Prometheus sends no Origin
	// and would be unaffected either way.
	app.post('/mcp', ...mcpOriginGuard, mcpRoute);
	app.get('/mcp', ...mcpOriginGuard, mcpRoute);
	app.delete('/mcp', ...mcpOriginGuard, mcpRoute);
	app.options('/mcp', ...mcpOriginGuard, mcpRoute);

	app.get('/health', (_req: Request, res: Response) => {
		res.status(200).json({ status: 'ok' });
	});

	app.get(
		'/.well-known/oauth-protected-resource',
		createOAuthProtectedResourceHandler({
			wikiRegistry: state.wikiRegistry,
			authorizationServer: auth.hostedProxy?.config.issuer ?? null,
		}),
	);

	const { hostedProxy } = auth;
	if (hostedProxy) {
		mountAuthorizationServer(app, hostedProxy);
		metrics.setProxyStoreStatsProvider(() => hostedProxy.store.stats());
	}

	mountReadyEndpoint(app, {
		defaultWikiKey: state.defaultWikiKey,
		mwnProvider: state.mwnProvider,
		metrics,
	});
	mountMetricsEndpoint(app, metrics);
	metrics.setInFlightProvider(inFlight.count);
	// Every open subscriptions/listen stream registers one bus listener, so the
	// listener count IS the open-stream count (nothing else subscribes).
	metrics.setSubscriptionStreamsProvider(() => bus.listenerCount);

	// Last, so that a throw from any route above reaches it as well as a
	// body-parser failure from before routing.
	app.use(errorHandler(maxRequestBody));

	return { app, inFlight, mcpHandler: handler, bus };
}

// Boots the HTTP transport: loads config, enforces the static-credentials guard,
// constructs the shared proxy infrastructure, wires the app via buildApp, and
// binds the listening socket. Called by index.ts for the `http` transport. Kept
// out of module top-level so importing this module (for buildApp or a pure
// helper, as the tests do) has no side effects — no config read, no process.exit,
// no bound socket.
export function startHttpServer(): void {
	// Wiki config must load before HTTP config so checkHttpDeployment below can
	// inspect wikiRegistry.getAll(). resolveHttpConfig() reads only env vars and
	// is order-independent — placed after for visual grouping with the HTTP setup.
	const config = loadConfigFromFile();
	const state = createAppState('http', config);

	// The hosted OAuth proxy signs users in to the default wiki. A ProxyConfigError
	// (e.g. signing key too short) fails the boot, like the other fatal config errors.
	const { defaultWikiKey } = state;
	const defaultWiki = state.wikiRegistry.get(defaultWikiKey);
	const proxyConfig = defaultWiki
		? resolveProxyConfig(defaultWikiKey, defaultWiki, process.env)
		: null;

	const metrics = readMetrics(process.env, 'http');
	const hostedProxy =
		proxyConfig && defaultWiki
			? startHostedProxy(proxyConfig, defaultWiki.sitename, metrics, (err) =>
					logger.error(`Proxy store persistence write failed: ${err.message}`),
				)
			: null;
	const auth = readAuthPolicy(process.env, 'http', hostedProxy, null);

	const {
		host,
		port,
		allowedHosts,
		allowedOrigins,
		maxRequestBody,
		rateLimit,
		trustedProxies,
		warnings,
	} = resolveHttpConfig();
	const deployment = checkHttpDeployment({
		wikis: state.wikiRegistry.getAll(),
		defaultWikiKey,
		auth,
	});
	if (deployment.refusal !== undefined) {
		logger.error(deployment.refusal);
		process.exit(1);
	}
	for (const warning of [...deployment.warnings, ...warnings]) {
		logger.warning(warning);
	}
	emitStartupBanner(
		{ transport: 'http', http: { host, port, allowedHosts, allowedOrigins, maxRequestBody } },
		{
			wikiRegistry: state.wikiRegistry,
			defaultWikiKey: state.defaultWikiKey,
			uploadDirs: state.uploadDirs,
			auth,
		},
	);

	const ctx = createSharedContext({ logger, state, auth, metrics });

	if (rateLimit) {
		logger.info(
			`Rate limiting tools/call: ${rateLimit.ratePerSecond}/s per authenticated caller ` +
				`(burst ${rateLimit.burst}), anonymous callers ` +
				(rateLimit.anonymousRatePerSecond > 0
					? `${rateLimit.anonymousRatePerSecond}/s shared`
					: 'unlimited') +
				'. Tune with MCP_RATE_LIMIT, MCP_RATE_LIMIT_BURST, MCP_RATE_LIMIT_ANONYMOUS.',
		);
	} else {
		logger.warning('Rate limiting is disabled (MCP_RATE_LIMIT=0).');
	}
	const { app, inFlight, mcpHandler } = buildApp({
		state,
		auth,
		createServerFn: (opts) => createServer(ctx, opts),
		host,
		allowedHosts,
		allowedOrigins,
		maxRequestBody,
		trustedProxies,
		rateLimiter: rateLimit ? createRateLimiter(rateLimit) : undefined,
		metrics,
	});

	const httpServer = app.listen(port, host, () => {
		// Express fires this callback even when the bind failed (e.g. EADDRINUSE), where
		// httpServer.listening is false. Guard the success log so a failed start does not
		// print a misleading "listening" line just before handleListenError reports it.
		if (httpServer.listening) {
			logger.info(`MCP Streamable HTTP Server listening on ${host}:${port}`);
		}
	});
	httpServer.on('error', (err) => handleListenError(err, host, port));

	registerShutdownHandlers({
		transport: 'http',
		graceMs: resolveShutdownGrace(process.env),
		httpServer,
		inFlight,
		mcpHandler,
	});
}
