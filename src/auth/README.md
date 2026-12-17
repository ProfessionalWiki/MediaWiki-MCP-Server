# src/auth

OAuth for MediaWiki, in two roles. The split between them is the thing to hold in your head:

- **`src/auth/` (top level)** — this server acting as an OAuth **client** to a wiki: discover the wiki's authorization server, run a login flow, acquire and refresh a token, and store it.
- **`src/auth/authorizationServer/`** — this server acting as an OAuth **authorization server** itself: the hosted proxy that fronts a wiki, mints its own per-user tokens, and speaks the full authorize / consent / callback / token / registration surface to downstream MCP clients.

Which role is active depends on configuration. The proxy path turns on only when `resolveProxyConfig` returns a config (HTTP transport + public URL + signing key + a confidential upstream consumer); otherwise the server uses the client path or plain bearer pass-through. Discovery (`metadata.ts`) and the protected-resource metadata are shared: both roles need to know a wiki's authorization server.

## Client side (top level)

- `metadata.ts` — discover an upstream wiki's AS metadata (`.well-known`, pathed, or synthesized). `UpstreamAsMetadata` is the wiki's metadata — not to be confused with the proxy's own `AsMetadataDoc`.
- `mwOauth2Endpoints.ts` — build a wiki's `rest.php/oauth2/{authorize,access_token,resource/profile}` URLs. Single source of truth for those paths, shared with the proxy side.
- `oauthFlow.ts` — the low-level code exchange, refresh and profile HTTP calls to a wiki, plus the error classifier (`invalid_grant` / `invalid_client` / `invalid_token` / transient / malformed).
- `upstreamBearer.ts` — resolve a proxy-minted `/mcp` JWT to the stored upstream wiki token it stands for, proactively refreshing near-expiry tokens with per-token coalescing. Used by the HTTP transport's request guard; bridges the two roles.
- `stdioSignIn.ts` — `StdioSignIn`, created once by the stdio transport: acquire a token for a wiki (stored, refreshed, or by browser login), one acquisition per wiki at a time.
- `browserAuth.ts` — the interactive login: open the browser, catch the redirect on a loopback listener.
- `tokenRefresh.ts` — refresh a stored token when it is near expiry.
- `tokenStore.ts` — persist and read back acquired tokens on disk.
- `protectedResource.ts` — build the protected-resource metadata this server advertises to MCP clients.
- `pkce.ts` — PKCE verifier / challenge helpers (used by both roles).
- `paths.ts` — resolve the on-disk config-dir file paths: the client credentials file and the proxy's durable store.

## Authorization server side (`authorizationServer/`, the hosted proxy)

- `proxyConfig.ts` — resolve the proxy config from a wiki plus environment. `ProxyWikiInput` is the wiki slice it needs (distinct from the client-side `WikiSlice`).
- `hostedProxy.ts` — `HostedProxy`, the proxy's config, store, redirect policy and CIMD resolver, started once with the HTTP server; and the paths its endpoints are mounted at.
- `router.ts` — `mountAuthorizationServer` mounts every AS route on the Express app.
- `asMetadata.ts` — build the RFC 8414 metadata document advertising this server as the authorization server (`AsMetadataDoc`).
- `register.ts` — dynamic client registration.
- `authorize.ts` — plan the `/authorize` step: validate the downstream client and redirect, then produce the upstream authorize URL.
- `consent.ts` — the consent / cancelled / error pages, plus the CSRF, transaction, and consent cookie plumbing (the consent cookie is signed and verified in `jwt.ts`).
- `callback.ts` — handle the upstream wiki's callback, exchange the code, mint a downstream client code.
- `token.ts` — the `/token` endpoint: authorization-code and refresh grants, and token exchange when a backend is registered.
- `tokenExchange.ts` — the RFC 8693 token-exchange grant: confirm a backend's wiki token with the wiki and issue a proxy token for its user, one stored token per user, consumer and grant set.
- `exchangeClient.ts` — the backend registered for token exchange: read from the environment, and authenticate its signed client assertions (RFC 7523).
- `jwt.ts` — mint and verify the proxy's own access / refresh JWTs, and sign / verify the consent cookie.
- `cimd.ts` — client-id metadata documents: resolve a URL `client_id` into a client record, host-gated.
- `cimdFetch.ts` — fetch a client-id metadata document: https only, SSRF-guarded, no redirects, size- and time-capped.
- `redirectPolicy.ts` — redirect-URI matching and the registration-time redirect-URI allowlist (the CIMD _host_ allowlist lives in `cimd.ts`).
- `clientRefusalLog.ts` — log, rate-capped, each redirect URI or CIMD host an allowlist refused, so the operator can allow it, and each CIMD host the server could not reach.
- `proxyStore.ts` — the in-memory store (clients, transactions, codes, upstream tokens).
- `proxyStoreCrypto.ts` — encrypt and decrypt the persisted store.
- `proxyStorePersistence.ts` — mirror the store to an encrypted file with write-through.

## Shared

`pageShell.ts` renders the HTML shell used by both roles' user-facing pages — the proxy's consent / status pages and the stdio loopback login pages. Request-scoped state (`runtime/requestContext.ts`) and the auth-shape classifier (`runtime/authShape.ts`) live under `runtime/`, not here, because the transport layer uses them too.
