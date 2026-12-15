# Deployment

This guide is for administrators running the MediaWiki MCP Server as a shared HTTP endpoint that other people's AI clients reach over the network. To run the server for yourself only, install it locally instead; see the [README](../README.md#installation).

Clients connect to the `/mcp` path on your host, such as `https://wiki.example.org/mcp`. The path is fixed.

## Choose your setup

| Setup | Users can | You provide |
|---|---|---|
| [Public read-only endpoint](#public-read-only-endpoint) | Read the wiki without signing in | A `readOnly` wiki entry |
| [Hosted OAuth sign-in](#hosted-oauth-sign-in) | Read, and edit as their own wiki account after signing in through their browser | An OAuth consumer on the wiki and a signing key |

Both setups then [run the server](#run-the-server) behind a [reverse proxy](#configure-the-reverse-proxy) and finish with the [security checklist](#security-checklist).

## Public read-only endpoint

Serve a wiki for anonymous reads, with no sign-in and no writes:

```json
{
  "allowWikiManagement": false,
  "defaultWiki": "example.org",
  "wikis": {
    "example.org": {
      "sitename": "Example Wiki",
      "server": "https://wiki.example.org",
      "articlepath": "/wiki",
      "scriptpath": "/w",
      "readOnly": true
    }
  }
}
```

Rate-limit requests per IP address at your reverse proxy: anonymous callers share one [server-side limit](#rate-limiting), which a single caller can use up for everyone.

## Hosted OAuth sign-in

Hosted sign-in needs [Extension:OAuth](https://www.mediawiki.org/wiki/Extension:OAuth) on your wiki, and works for the default wiki only; other wikis in `config.json` are read-only.

On a public wiki, users read without signing in, and their client asks them to sign in at their first write. On a private wiki, it asks when they connect. If you run a backend that calls this server for users whose wiki tokens it already holds, such as a wiki extension, see [Exchanging wiki tokens from a backend](#exchanging-wiki-tokens-from-a-backend) to spare them a second sign-in.

### 1. Register an OAuth consumer

Registering a consumer needs the `mwoauthproposeconsumer` right, and approving it `mwoauthmanageconsumer`. Extension:OAuth gives them to no group, so grant them in `LocalSettings.php`, for example to administrators:

```php
$wgGroupPermissions['sysop']['mwoauthproposeconsumer'] = true;
$wgGroupPermissions['sysop']['mwoauthmanageconsumer'] = true;
```

Register **one** consumer at `Special:OAuthConsumerRegistration/propose/oauth2` on your wiki, with these fields set:

| Field | Value |
|---|---|
| Owner-only | Unchecked |
| OAuth "callback" URL | Your public `/mcp` URL followed by `/oauth/callback`, such as `https://wiki.example.org/mcp/oauth/callback`. It must match exactly. |
| Client is confidential | Checked |
| Allowed OAuth2 grant types | Authorization code and Refresh token |
| Types of grants being requested | Request authorization for specific permissions |
| Applicable grants | The grants your users' tools need; see [Suggested grants](configuration.md#suggested-grants) |

Record the client application key and secret shown after you submit; the server refuses to start without the secret. Then approve the consumer at `Special:OAuthManageConsumers/proposed`, unless your wiki approves consumers automatically.

On MediaWiki 1.44 or later, you can register and approve it from the wiki's command line instead, as an account with an email address. [OAuth/For Admins](https://www.mediawiki.org/wiki/OAuth/For_Admins) lists the grant names `--grants` takes.

```bash
php maintenance/run.php OAuth:createOAuthConsumer \
  --oauthVersion 2 --approve --jsonOnSuccess \
  --user <your account> --name "MCP server" --version 1.0 \
  --description "Sign-in for the wiki's MCP server" \
  --callbackUrl https://wiki.example.org/mcp/oauth/callback \
  --grants editpage --grants <another grant>
```

### 2. Configure the wiki

```json
{
  "allowWikiManagement": false,
  "defaultWiki": "example.org",
  "wikis": {
    "example.org": {
      "sitename": "Example Wiki",
      "server": "http://mediawiki.svc",
      "publicServer": "https://wiki.example.org",
      "articlepath": "/wiki",
      "scriptpath": "/w",
      "oauth2ClientId": "${WIKI_OAUTH_CLIENT_ID}",
      "oauth2ClientSecret": "${WIKI_OAUTH_CLIENT_SECRET}"
    }
  }
}
```

- `server`: the address the server reaches the wiki at, for every call it makes to the wiki. It can be an internal address, such as a Docker network alias that bypasses your public reverse proxy; list its host in `MCP_TRUSTED_HOSTS` ([outbound SSRF guard](#outbound-ssrf-guard)).
- `publicServer`: the wiki URL users' browsers are sent to for the wiki's consent screen. Omit it when the wiki has one URL; `server` is used instead.
- `oauth2ClientId` and `oauth2ClientSecret`: the client application key and secret from step 1. Keep them out of the file with `${…}` substitution as shown, or set `MCP_OAUTH2_CLIENT_ID` and `MCP_OAUTH2_CLIENT_SECRET` instead.
- `private`: add `"private": true` when reading the wiki requires signing in.

Leave out `readOnly`, `token`, `username` and `password`: each signed-in user writes with their own token.

### 3. Set the sign-in variables

Sign-in turns on when the server runs over HTTP, the default wiki has `oauth2ClientId` and `oauth2ClientSecret`, and both of these are set:

- `MCP_PUBLIC_URL`: your public `/mcp` URL, such as `https://wiki.example.org/mcp`. It must use `https`, except on localhost.
- `MCP_OAUTH_JWT_SIGNING_KEY`: a secret of at least 32 characters, such as the output of `openssl rand -base64 48`. Keep it fixed: changing it signs every user out.

Token and consent lifetimes can be tuned; see the [hosted OAuth proxy variables](#hosted-oauth-proxy).

## Run the server

The image is `ghcr.io/professionalwiki/mediawiki-mcp-server`. It serves HTTP on port 8080 as a non-root user and reads `/app/config.json`. A sign-in deployment, with the configuration from [step 2](#2-configure-the-wiki) and the three secrets exported in your shell:

```bash
docker run -d --name mediawiki-mcp \
  --network wiki \
  -p 127.0.0.1:8080:8080 \
  -v "$(pwd)/config.json:/app/config.json:ro" \
  -v mediawiki-mcp-data:/app/data \
  -e MCP_ALLOWED_HOSTS=wiki.example.org \
  -e MCP_TRUSTED_HOSTS=mediawiki.svc \
  -e MCP_PUBLIC_URL=https://wiki.example.org/mcp \
  -e MCP_OAUTH_JWT_SIGNING_KEY \
  -e WIKI_OAUTH_CLIENT_ID \
  -e WIKI_OAUTH_CLIENT_SECRET \
  ghcr.io/professionalwiki/mediawiki-mcp-server:<version>
```

For a read-only endpoint, keep the port, the configuration file and `MCP_ALLOWED_HOSTS`, plus the network and `MCP_TRUSTED_HOSTS` if the wiki's `server` is an internal address.

- `--network` joins the Docker network your wiki is on, where `mediawiki.svc` resolves.
- Publish the port on loopback, as here, for a reverse proxy on the same host; a reverse proxy in a container reaches the server over a shared network instead. Never publish it on a public interface.
- `/app/data` holds sign-in state. Mount a named volume there, or a restart signs every user out.
- With sign-in, run exactly one container. A second one using the same state file overwrites sign-ins and client registrations, with no error logged.
- The image's healthcheck calls `/health`. For readiness and shutdown behaviour, see [operations.md](operations.md).

Without Docker, run `npx @professional-wiki/mediawiki-mcp-server` with `MCP_TRANSPORT=http`. It listens on `127.0.0.1:3000`; see `MCP_BIND` and `PORT` under [Environment variables](#environment-variables).

### Image tags

Each release publishes these tags:

| Tag | Tracks | Use for |
|---|---|---|
| `X.Y.Z` | That release | **Production**; reproducible builds |
| `X.Y` | Latest patch release of `X.Y` | Auto-pickup of patch releases |
| `X` | Latest release of `X` | Auto-pickup until the next major |
| `latest` | Most recent stable release | Trying it out, dev environments |
| `edge` | Tip of `master` | Tracking unreleased changes; no stability promise |

To pin an image that cannot change, refer to it by digest, `@sha256:<digest>`, as `docker pull` prints it.

### Verify the image signature

Release images are signed with [cosign](https://github.com/sigstore/cosign) keyless signing. Verify one by digest before deploying:

```bash
cosign verify ghcr.io/professionalwiki/mediawiki-mcp-server@<digest> \
  --certificate-identity-regexp 'https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/.github/workflows/publish-image.yml@.*' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

`edge` images are not signed but carry SBOM and SLSA provenance attestations; verify them with `cosign verify-attestation` or `gh attestation verify`.

## Configure the reverse proxy

1. Put a reverse proxy that terminates TLS, such as Caddy, nginx or Traefik, in front of the server.
2. Forward `/mcp` and every path under it to the server.
3. With sign-in, also forward these paths at the root of your public host: `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server` and `/.well-known/oauth-authorization-server/mcp`.
4. Pass the `Authorization` and `Host` headers through unchanged, and put no basic auth on these paths. nginx replaces `Host` unless you add `proxy_set_header Host $host;`.
5. Set `MCP_ALLOWED_HOSTS` on the server to your public hostname, without scheme or port, such as `wiki.example.org`.
6. If web pages call the server from users' browsers, set `MCP_ALLOWED_ORIGINS` to their origins, such as `https://app.example.org`.
7. To have the wiki see each user's own address, set `MCP_TRUSTED_PROXIES` on the server to your reverse proxy's address as the server sees it, and add the server's address as the wiki sees it to the wiki's [`$wgCdnServersNoPurge`](https://www.mediawiki.org/wiki/Manual:$wgCdnServersNoPurge). The reverse proxy must send `X-Forwarded-For`; nginx sends it only with `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`. If the server reaches the wiki through a proxy or CDN of the wiki's own, that proxy must keep the server's `X-Forwarded-For` too. Once the wiki trusts the server, an OAuth consumer or bot password restricted to the server's address refuses requests until you widen its allowed IP ranges. Without sign-in, the server keeps each anonymous caller's wiki session by the address it sees, for IPv6 by its /64, so on a wiki with temporary accounts a caller keeps the account its first edit creates, until it goes a day without a request or the server restarts; each server instance keeps its own. Callers who share an address share that account: without `MCP_TRUSTED_PROXIES`, every caller behind the reverse proxy, and with it, every user of a hosted AI client that calls from its vendor's servers. A wiki that does not trust the server counts each caller's new temporary account against the server's address.
8. Point an MCP client at `https://wiki.example.org/mcp` and read a page. With sign-in, make an edit: the client opens a browser sign-in, and after consent the edit is made as your account.

Clients on the user's own machine and verified first-party clients sign in without configuration. If another client can't sign in, look for an [`oauth_client_refused`](operations.md#refused-sign-ins) line in the server log: it names the value to allow and the [variable](#hosted-oauth-proxy) to add it to.

## Security checklist

Before you let others reach the server, confirm that:

- The server's port is reachable only by your reverse proxy, and the reverse proxy terminates TLS.
- `MCP_ALLOWED_HOSTS` lists your public hostname, and `MCP_ALLOWED_ORIGINS`, if set, lists only origins whose pages you trust to call the server.
- No wiki in `config.json` sets `token`, or `username` and `password`. The HTTP transport refuses to start with them, because every caller without a token would act as that one account and no write could be attributed to its author. `MCP_ALLOW_STATIC_FALLBACK=true` accepts that shared identity, and the server names the affected wikis in a warning at startup.
- `MCP_ALLOW_BEARER_PASSTHROUGH` is unset; see [Per-request bearer token](#per-request-bearer-token-http-transport-deprecated).
- `MCP_TRUSTED_HOSTS` lists only hosts you control.
- `MCP_TRUSTED_PROXIES` lists only your reverse proxy and backend: a listed address can give any address as the caller's, and without sign-in act as that address's temporary account.
- Uploads stay off unless you need them: `upload-file` is disabled until you list directories in `uploadDirs` or `MCP_UPLOAD_DIRS`; see [upload directories](configuration.md#upload-directories).
- Your reverse proxy and error tracking keep request headers and raw error objects out of their logs: they can carry users' tokens.
- `MCP_OAUTH_JWT_SIGNING_KEY` is stored as a secret: it decrypts the state file, which holds every signed-in user's wiki token.

## Exchanging wiki tokens from a backend

If you run a backend that calls this server for its users, such as a wiki extension, and it already holds their OAuth 2 access tokens for the default wiki, it can exchange each token for one this server issues under [hosted OAuth sign-in](#hosted-oauth-sign-in) ([RFC 8693](https://www.rfc-editor.org/rfc/rfc8693)). Its users then act as themselves without signing in a second time. You can register one backend, and a user's exchanged tokens share a [rate limit](#rate-limiting).

To register it, give the server the backend's client id, its public keys as a one-line JWKS with a `kid` on each key, and the key of the OAuth consumer its wiki tokens are issued to; leave out `MCP_OAUTH_EXCHANGE_CONSUMERS` when that is the consumer from [step 1](#1-register-an-oauth-consumer):

```sh
MCP_OAUTH_EXCHANGE_CLIENT_ID=wiki-backend
MCP_OAUTH_EXCHANGE_CLIENT_JWKS='{"keys":[{"kty":"EC","crv":"P-256","kid":"2026-11","x":"<x>","y":"<y>"}]}'
MCP_OAUTH_EXCHANGE_CONSUMERS=<consumer key>
```

The backend then POSTs an `application/x-www-form-urlencoded` form to `<MCP_PUBLIC_URL>/token`:

| Field | Value |
|---|---|
| `grant_type` | `urn:ietf:params:oauth:grant-type:token-exchange` |
| `subject_token` | The user's wiki access token |
| `subject_token_type` | `urn:ietf:params:oauth:token-type:access_token` |
| `client_assertion_type` | `urn:ietf:params:oauth:client-assertion-type:jwt-bearer` |
| `client_assertion` | A JWT signed ES256 or RS256 with one of the backend's keys, its `kid` in the header ([RFC 7523](https://www.rfc-editor.org/rfc/rfc7523)). Claims: `iss` and `sub` the client id; `aud` `MCP_PUBLIC_URL` without a trailing slash (the `issuer` in the server's authorization-server metadata) as its only value, not the token endpoint URL; a unique `jti`; and an `exp` at most five minutes ahead. Each assertion is accepted once while the server runs. |
| `client_id` | Optional: the client id |
| `resource`, `audience` | Optional: `MCP_PUBLIC_URL`, with or without a trailing slash |

The reply is a token response without a refresh token:

```json
{
  "access_token": "eyJhbGciOiJIUzI1NiJ9…",
  "issued_token_type": "urn:ietf:params:oauth:token-type:access_token",
  "token_type": "Bearer",
  "expires_in": 599
}
```

Send `access_token` as `Authorization: Bearer` to `MCP_PUBLIC_URL`, cache it per user, and exchange again shortly before `expires_in` runs out; it expires no later than the wiki token. Exchange each new wiki token as soon as you have it, including one from a refresh, which revokes the token before it. A refused exchange answers:

| Status | `error` | When |
|---|---|---|
| 400 | `invalid_request` | The wiki token is invalid, expired or revoked, acts for no user, or was issued to a consumer not in `MCP_OAUTH_EXCHANGE_CONSUMERS` |
| 400 | `invalid_scope` | The request has a `scope`: the token has the wiki token's grants |
| 400 | `invalid_target` | `resource` or `audience` names another server |
| 400 | `unsupported_grant_type` | No backend is registered |
| 401 | `invalid_client` | The assertion fails a check |
| 503 | `temporarily_unavailable` | The wiki could not check the token |

To have the wiki see each user's own address, send it as `X-Forwarded-For` alongside the user's `access_token`, add the backend's address to `MCP_TRUSTED_PROXIES`, and set up the wiki as in [Configure the reverse proxy](#configure-the-reverse-proxy). A reverse proxy between the backend and the server must keep that header: Caddy and Traefik replace it for addresses they do not trust.

## Reference

### Environment variables

These apply when you self-host the HTTP transport. Variables common to every setup (`CONFIG`, `MCP_TRANSPORT`, `MCP_LOG_LEVEL`, the result-size caps) are in the [README](../README.md#environment-variables); config-file substitution and `MCP_UPLOAD_DIRS` are in [configuration.md](configuration.md).

#### HTTP transport

| Name | Default | Description |
|---|---|---|
| `PORT` | `3000` (Docker: `8080`) | Listen port. |
| `MCP_BIND` | `127.0.0.1` (Docker: `0.0.0.0`) | Listen interface. Set to `0.0.0.0` outside Docker only when you need remote access. |
| `MCP_MAX_REQUEST_BODY` | `1mb` | HTTP request body cap, as a size string (`b`, `kb`, `mb`, `gb`). Raise it if `update-page` calls on large pages return 413, such as on a wiki that has raised `$wgMaxArticleSize` (MediaWiki default 2 MB). |
| `MCP_SHUTDOWN_GRACE_MS` | `10000` | Drain timeout in ms on `SIGTERM` / `SIGINT`. See [Graceful shutdown](operations.md#graceful-shutdown). |
| `MCP_METRICS` | unset | Set to `true` to expose Prometheus metrics at `GET /metrics`. See [Metrics](operations.md#metrics). |
| `MCP_ALLOWED_HOSTS` | auto on localhost | Comma-separated Host-header allowlist. See [Host and Origin matching](#host-and-origin-matching). |
| `MCP_ALLOWED_ORIGINS` | auto on localhost | Comma-separated `Origin`-header allowlist. See [Host and Origin matching](#host-and-origin-matching). |
| `MCP_TRUSTED_HOSTS` | unset | Comma-separated **outbound** SSRF-guard exemptions for internal destinations (e.g. `mediawiki.svc`). See [Outbound SSRF guard](#outbound-ssrf-guard). |
| `MCP_TRUSTED_PROXIES` | unset | Comma-separated IP addresses or CIDR ranges of the reverse proxies and [backends](#exchanging-wiki-tokens-from-a-backend) whose `X-Forwarded-For` gives the caller's address; for any other connection, it is the connecting address. The server sends the caller's address to the wiki as `X-Forwarded-For`. See [Configure the reverse proxy](#configure-the-reverse-proxy). |
| `MCP_ALLOW_STATIC_FALLBACK` | unset | Allow HTTP startup when a wiki has static credentials, making them a shared fallback identity. See [Security checklist](#security-checklist). |
| `MCP_ALLOW_BEARER_PASSTHROUGH` | unset | Deprecated. Forward a caller's `Authorization` header to MediaWiki as that caller. Without it such a request is refused with `401`. See [Per-request bearer token](#per-request-bearer-token-http-transport-deprecated). |
| `MCP_RATE_LIMIT` | `30` | Sustained `tools/call` per second per authenticated caller. `0` disables rate limiting. See [Rate limiting](#rate-limiting). |
| `MCP_RATE_LIMIT_BURST` | 2 × rate | How far a caller's burst can run ahead of the sustained rate. |
| `MCP_RATE_LIMIT_ANONYMOUS` | `100` | Sustained `tools/call` per second across **all** anonymous callers combined (burst 2 × the rate, not separately tunable). `0` leaves anonymous traffic unlimited. |

#### Hosted OAuth proxy

| Name | Default | Description |
|---|---|---|
| `MCP_PUBLIC_URL` | unset | Your public `/mcp` URL, e.g. `https://wiki.example.org/mcp`. Turns on [hosted OAuth sign-in](#hosted-oauth-sign-in) together with `MCP_OAUTH_JWT_SIGNING_KEY` and the default wiki's `oauth2ClientId` and `oauth2ClientSecret`. |
| `MCP_OAUTH_JWT_SIGNING_KEY` | unset | Secret (≥32 chars) that signs the tokens and consent cookies the server issues and encrypts the state file. See [step 3](#3-set-the-sign-in-variables). |
| `MCP_OAUTH2_CLIENT_ID` | unset | Overrides the default wiki's `oauth2ClientId`. |
| `MCP_OAUTH2_CLIENT_SECRET` | unset | Overrides the default wiki's `oauth2ClientSecret`. |
| `MCP_OAUTH_TOKEN_TTL` | `55m` | Lifetime of an access token the server issues; the client then refreshes it. At most the wiki's 30-day refresh window, or startup fails. Takes a number with an optional `s`/`m`/`h`/`d` unit; a bare number is seconds. |
| `MCP_OAUTH_CONSENT_TTL` | `30d` | How long a returning user, with the same client and redirect host, skips the consent page. Same format. |
| `MCP_OAUTH_PROXY_STORE_FILE` | `proxy-store.enc` under the config dir (Docker: `/app/data/proxy-store.enc`) | File that keeps sign-in state across restarts, encrypted with a key derived from `MCP_OAUTH_JWT_SIGNING_KEY`. See [Run the server](#run-the-server). |
| `MCP_OAUTH_ALLOWED_REDIRECTS` | unset | Additional OAuth callback URLs clients may register: comma-separated exact URLs, or `https://…/*` to match a prefix. Add only callbacks you recognise as the client's own: sign-in hands the user's authorisation to them. Loopback and verified first-party callbacks are always allowed, including `cursor://anysphere.cursor-mcp/oauth/callback`, which any program on the user's machine could claim. |
| `MCP_OAUTH_CIMD_ALLOWED_HOSTS` | unset | Extra hosts to trust for clients that identify by a vendor-hosted URL (Client ID Metadata Documents): comma-separated bare hosts or `host:port`. |
| `MCP_OAUTH_EXCHANGE_CLIENT_ID` | unset | The client id a backend authenticates as to exchange its users' wiki tokens. Enables token exchange together with `MCP_OAUTH_EXCHANGE_CLIENT_JWKS`; startup fails if only one is set. See [Exchanging wiki tokens from a backend](#exchanging-wiki-tokens-from-a-backend). |
| `MCP_OAUTH_EXCHANGE_CLIENT_JWKS` | unset | That backend's public signing keys (ES256 or RS256), as a JWKS document on one line (`{"keys":[…]}`), each key with its own `kid`. Startup fails on a private or symmetric key. |
| `MCP_OAUTH_EXCHANGE_CONSUMERS` | the default wiki's `oauth2ClientId` | Comma-separated keys of the OAuth consumers whose wiki access tokens that backend may exchange. Replaces the default. |

### Outbound SSRF guard

The server refuses outbound requests to private, loopback and other non-public addresses: its siteinfo read of each wiki, wiki discovery, `*-file-from-url` uploads, and the SPARQL queries `wikibase-query` sends to the query service a wiki publishes. A wiki whose `server` is an internal address, such as a Docker network alias, is refused too: its extension tools do not appear, and links are built from the internal address.

List such a host in `MCP_TRUSTED_HOSTS`, comma-separated. A bare host (`mediawiki.svc`) matches any port; `host:port` matches only that port. Matching is exact and case-insensitive, with no wildcards.

A listed host skips only the public-address check, and is trusted for every outbound request, including URLs callers pass to `upload-file-from-url`, so list only hosts you control. If you list a SPARQL query service, have the wiki publish a read-only endpoint, and restrict or disable federation (`SERVICE`), since callers' queries reach it verbatim.

`MCP_TRUSTED_HOSTS` is unrelated to `MCP_ALLOWED_HOSTS`, which checks the `Host` header of incoming requests.

### Host and Origin matching

`MCP_ALLOWED_HOSTS` takes bare lowercase hostnames, such as `wiki.example.org`. An entry with a scheme or a port, such as `https://wiki.example.org` or `wiki.example.org:8443`, matches nothing, so every request gets a 403. Unset on a localhost bind, it allows `localhost`, `127.0.0.1` and `[::1]`; unset on any other bind, the check is off and the server logs a warning.

`MCP_ALLOWED_ORIGINS` compares only the hostname, ignoring scheme and port, so `https://wiki.example.org` also admits `http://wiki.example.org` and `https://wiki.example.org:8443`; enforce a single scheme or port at your reverse proxy. Each of these entries is read as the same host:

```
https://wiki.example.org      https://wiki.example.org/mcp    HTTPS://WIKI.EXAMPLE.ORG
https://wiki.example.org/     https://wiki.example.org:443    wiki.example.org
```

Unset on a localhost bind, it admits `localhost`, `127.0.0.1` and `[::1]` on any port; on any other bind it refuses every browser request, as does a value with no readable hostname. A request with an `Origin` the server cannot parse gets a 403; a request with no `Origin` passes. The sign-in pages under `/mcp` are not checked, so you need not list the server's own origin, and `MCP_PUBLIC_URL` adds nothing to the list.

Neither allowlist applies to `/health` or `/ready`.

### Rate limiting

`tools/call` is rate limited per caller: each authenticated caller gets its own allowance (`MCP_RATE_LIMIT`, burst `MCP_RATE_LIMIT_BURST`), and all anonymous callers share one (`MCP_RATE_LIMIT_ANONYMOUS`). A request over the limit is refused with `429` and a `Retry-After` header, and never reaches the wiki. Every other request, including subscription streams, passes untouched.

Each server process enforces its own allowance, and `mcp_rate_limited_total` on [`/metrics`](operations.md#metrics) counts refusals for tuning.

### Per-request bearer token (HTTP transport, deprecated)

> **Deprecated, and off by default.** An MCP server must not accept tokens that were not issued for it. Use [hosted OAuth sign-in](#hosted-oauth-sign-in), or [token exchange](#exchanging-wiki-tokens-from-a-backend) for a backend that holds its users' wiki tokens. This option will be removed.

With `MCP_ALLOW_BEARER_PASSTHROUGH=true`, the server forwards a caller's `Authorization: Bearer <token>` header to MediaWiki as that caller's OAuth 2 access token, and logs a warning at startup. Without it, a request carrying a bearer is refused with `401`. It has no effect while hosted sign-in is configured.

Clients cannot discover where to get a token: create one at `Special:OAuthConsumerRegistration/propose/oauth2` on the wiki and configure it on the client. A request without a bearer is answered `401` when no configured wiki can be used without a token, and served anonymously otherwise.

A request acts as, in order: its bearer, the wiki's `token`, the wiki's `username` and `password`, or anonymous. Static credentials need `MCP_ALLOW_STATIC_FALLBACK`; see the [security checklist](#security-checklist).
