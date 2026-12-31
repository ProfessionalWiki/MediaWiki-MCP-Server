# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Breaking changes

- Every tool refuses an argument it does not declare, naming it, instead of ignoring it.
- `update-page`'s `find-replace` takes `replacements`, a list of `find` and `replaceWith` pairs, instead of top-level
  `find` and `replaceWith`.

### Added

- `update-page`'s `find-replace` makes up to 100 replacements in one revision. Each `find` is matched against the text
  as it was before any of them, so their order does not matter. If any matches nothing, matches more than one place or
  overlaps another's match, nothing is written, and the refusal names each that failed.
- `MCP_OPENTELEMETRY=true` records MCP requests as OpenTelemetry spans and a duration histogram, once you load an
  OpenTelemetry SDK into the server's process. Off by default. See [OpenTelemetry](docs/operations.md#opentelemetry).

### Changed

- Over HTTP, a request whose id, tool name or resource URI is longer than 1024 characters is refused with a 400.

### Fixed

- A `find-replace` whose `find` appears very many times on a large page no longer blocks the server, and every
  request to it, for seconds or minutes.
- An `MCP_ALLOWED_HOSTS` entry matches regardless of case. One with a capital letter used to match nothing, so every
  request got a 403.

## [0.27.0] - 2026-12-22

### Added

- A per-wiki `headers` field sets HTTP headers to send with every request to the wiki, such as the credentials a web
  server or gateway in front of it asks for. Over the HTTP transport, a wiki with `headers` needs
  `MCP_ALLOW_STATIC_FALLBACK=true`, as one with `token` does. See
  [HTTP headers](docs/configuration.md#http-headers-headers).
- `get-file-data` with `format: 'text-layer'` returns the text layer the wiki stored for a PDF or DjVu file, page by page, and `pages` selects which pages, such as `'15-20,47'`. A response holds the pages that fit `MCP_CONTENT_MAX_BYTES` (default 75000 bytes), and a marker names the pages left out.
- Hosted sign-in works on a server that cannot reach the hosts of clients' Client ID Metadata Documents: set
  `MCP_OAUTH_CIMD=false`, and clients register instead. A client that already tried a metadata document registers
  only after its user removes the server from it and adds it again. A host the server cannot reach is logged as
  `oauth_client_document_unreachable`. See [Refused sign-ins](docs/operations.md#refused-sign-ins).

### Changed

- OAuth tokens are no longer sent through a redirect from a wiki to another origin, such as to a `www.` host or from
  `http` to `https`. If a wiki's `server` redirects like that, set it to the origin the redirect leads to, or the
  wiki's tools act anonymously.
- With `MCP_ALLOW_BEARER_PASSTHROUGH`, the server checks a wiki's extensions with the wiki's configured credentials
  instead of a caller's forwarded token, so one caller's token no longer hides the wiki's extension tools from every
  caller for up to a minute. A wiki that requires sign-in to read and has no `token` or bot password configured offers
  no extension tools, and `list-wikis` reports it unreachable.

### Fixed

- An HTTP 401 from a wiki's API is reported as `authentication` instead of `upstream_failure`.
- Over HTTP, the server no longer sends the caller's IP address (`X-Forwarded-For`) on to another host the wiki
  redirects to, which it did from 0.25.0 when installed through npm or npx with `axios` 1.17 or earlier. The server
  now requires `axios` 1.18.0 or later.
- Browser-based sign-in sends the wiki's `oauth2ClientSecret`. It now works with a confidential OAuth consumer. If your
  wiki runs MediaWiki 1.45 or earlier, set the secret to stay signed in after the access token expires; your wiki admin
  can [provide or reset it](docs/configuration.md#for-wiki-admins-registering-the-oauth-consumer).
- When a wiki refuses to refresh a browser-based sign-in with `invalid_client`, the browser opens to sign in again.
  Before, every call failed until `oauth-logout`.
- A `private` wiki that cannot be reached holds up requests for 5 seconds instead of 30 while the server checks its
  extensions. The 5 seconds start once any command that resolves its credentials has finished.

## [0.26.0] - 2026-12-15

### Added

- `whoami` reports whether the account is temporary.

### Changed

- `whoami` returns no username for an anonymous session.

## [0.25.0] - 2026-12-07

### Added

- Over HTTP, the server sends the wiki each caller's IP address as `X-Forwarded-For`. It reads the address from an incoming `X-Forwarded-For` only when a proxy listed in the new `MCP_TRUSTED_PROXIES` sent it. See [Configure the reverse proxy](docs/deployment.md#configure-the-reverse-proxy).

### Fixed

- A write refused because the caller's IP address is autoblocked is reported as `permission_denied` instead of `upstream_failure`.
- Hosted OAuth proxy: when a wiki on MediaWiki 1.45 or earlier rejects the stored refresh token (for example after its session cache is cleared), the client is told to sign in again instead of looping on a retryable "temporarily unavailable".

## [0.24.0] - 2026-12-01

### Added

- Over HTTP, a caller signed in through hosted sign-in or token exchange whose token lacks the user rights of a write tool, `cargo-query`, `neowiki-cypher-query` or `neowiki-sparql-query` is not offered that tool, and the server's instructions name, per wiki, the tools the caller lacks the rights for, so that a model asked for one of those actions says the sign-in does not allow it rather than reaching the result another way. The server caches a token's rights for five minutes.

## [0.23.0] - 2026-12-01

### Added

- When hosted sign-in refuses a client's callback URL or metadata-document host, the server logs an `oauth_client_refused` warning naming the refused value and the variable to add it to. See [Refused sign-ins](docs/operations.md#refused-sign-ins).

### Changed

- When a configured wiki has NeoWiki, the server's instructions say that a page's subjects can state a fact its wikitext also states, that `update-page` changes only the wikitext, and which tools read and change the statements, so that a model correcting such a fact changes the statement too.

## [0.22.0] - 2026-11-26

### Breaking changes

- `neowiki-update-subject` needs NeoWiki with ProfessionalWiki/NeoWiki#1870 (2026-11-24) or later, and takes a required `baseRevisionId`: the revision ID the change was made from. NeoWiki with that change refused every update the tool sent before.
- `neowiki-search-subjects` takes `schema` as an array of schema names, so that one search covers several. A single name given as a string is refused.
- `neowiki-search-subjects` returns each subject's name as `displayName`, as `neowiki-get-subject` and `neowiki-list-subjects` do, instead of as `label`.
- `neowiki-get-schema` returns a schema's properties as NeoWiki's `propertyDefinitions` map, keyed by property name, instead of as a `properties` list.
- `neowiki-get-subject`, `neowiki-get-page-subjects` and the subject write tools return a subject's statements as NeoWiki's `statements` map, of property name to `{ propertyType, value }`, which the write tools take, instead of as a list of `{ property, type, value }`.

### Added

- The hosted OAuth proxy can exchange a wiki access token held by a registered backend for a token the proxy issues (RFC 8693 token exchange), so the backend's users act as themselves without a browser sign-in or bearer passthrough. See [Exchanging wiki tokens from a backend](docs/deployment.md#exchanging-wiki-tokens-from-a-backend).
- `get-file-data` with `format: 'original'` returns the contents of a text-based original file, such as SVG, JSON or XML, so a client that cannot download the file can still read it. Contents are cut at `MCP_CONTENT_MAX_BYTES` (default 75000 bytes); other file types are refused.
- `neowiki-sparql-query` runs a read-only SPARQL query against a NeoWiki wiki's SPARQL store, so a wiki without Neo4j, where `neowiki-cypher-query` cannot run, can be queried too.
- `neowiki-get-referencing-subjects` lists the NeoWiki subjects whose relations point at a subject, on any NeoWiki wiki, with or without a graph store.
- `neowiki-create-schema`, `neowiki-update-schema` and `neowiki-delete-schema` create, replace and delete NeoWiki schemas. Create and update take a schema in the shape `neowiki-get-schema` returns. Create refuses a schema that exists, and update one that does not.
- `neowiki-list-subjects` lists NeoWiki subjects page by page, filtered by schema or by text in their name, page title or ID, and sorted by creation, name, schema, page or last edit.
- `neowiki-move-subject` moves a NeoWiki subject, with its dependent subjects, to another page and keeps its ID.
- `neowiki-set-statement` and `neowiki-remove-statement` change one statement of a NeoWiki subject and leave its label and other statements as they are. Like `neowiki-update-subject`, they take a `baseRevisionId` and need NeoWiki with ProfessionalWiki/NeoWiki#1870 or later.
- `neowiki-get-schema` returns a schema's `labels`, and `subjectsAreControlled: true` for a schema of controlled subjects. `neowiki-list-schemas` returns `subjectsAreControlled` only when it is `true`, as it does `subjectsAreDependent`.
- `neowiki-search-subjects` lists the subjects of the given schemas in name order when called without `search`.

### Changed

- `neowiki-set-main-subject` is annotated as destructive, since it can demote or clear a page's main subject.
- On a wiki whose NeoWiki lacks the endpoint a NeoWiki tool calls, the tool fails as invalid input naming that endpoint, not as not found. `neowiki-cypher-query` says instead that the wiki has no Neo4j store.
- `neowiki-get-subject` returns a subject as the latest revision of its page holds it, with that revision ID as `revisionId`. Where the latest revision cannot be read, it returns the revision the wiki publishes, without `revisionId`. `neowiki-create-subject` and `neowiki-update-subject` return the revision ID the page is at after the write as `revisionId`.

### Fixed

- The hosted OAuth proxy's token endpoint sends `Cache-Control: no-store`, so no cache keeps the tokens it returns.
- A NeoWiki tool fails as `authentication` on a refused or expired sign-in (HTTP 401), not as invalid input or an upstream failure. A status it does not otherwise name is read by its class, whatever the error body: other 4xx as invalid input, 5xx as an upstream failure.

## [0.21.0] - 2026-11-05

### Breaking changes

- The server now needs Node.js 22.19 or later (was 22.12). On Node.js 22.12–22.18 it fails at startup.
- `update-page` now refuses a `section=N` replace whose source does not begin with a heading, and quotes the heading to keep. Empty sources, appends, prepends, `find-replace`, the lead and full-page replaces are exempt.

### Added

- `get-random-pages` tool that returns a random sample of wiki pages from one namespace, as Special:Random does for readers. It excludes redirects by default.
- `wikibase-edit-entity` and `wikibase-add-statement` accept a `bot` parameter that marks the edit as a bot edit, and report `botMarked`, as `create-page` and `update-page` do.
- A per-wiki `bot` setting marks the edits of `create-page`, `update-page`, `wikibase-edit-entity` and `wikibase-add-statement` as bot edits unless the call passes `bot: false`. Without it, nothing changes. See [docs/configuration.md](docs/configuration.md#bot-edits-bot).

### Changed

- The Docker image runs on Node.js 26 (was 24).

## [0.20.1] - 2026-10-29

### Security

- Updated the Docker image to Node.js 24.22.2 and updated dependencies to resolve known advisories, among them high-severity issues in how the HTTP transport decompresses and parses request bodies, which let an unauthenticated client crash the server or possibly run code in it. If you run the server from npm, update Node.js to 22.23.4, 24.22.1, 26.12.1 or later.

## [0.20.0] - 2026-10-22

### Breaking changes

- The NeoWiki tools now need NeoWiki from 2026-09-19 or later. On an earlier NeoWiki, `neowiki-validate-subject` fails before 2026-08-25, `neowiki-create-subject` fails before 2026-09-14 for a subject that is not the page's main subject (ProfessionalWiki/NeoWiki#1422), and `neowiki-search-subjects` needs a schema before 2026-09-19.

### Added

- `neowiki-create-subject` and `neowiki-update-subject` take `dependentSubjects`, which writes Dependent Subjects in the same revision as the subject pointing at them. Their IDs come from the new `neowiki-mint-subject-ids` tool. `dependentSubjects` needs NeoWiki with ProfessionalWiki/NeoWiki#1673 (2026-10-15) or later.

### Changed

- The NeoWiki tool descriptions now describe relations as https://github.com/ProfessionalWiki/NeoWiki/pull/1633 changed them. On a NeoWiki without that change, Cypher queries written from them miss relation edges, so upgrade NeoWiki and the server together.
- `neowiki-create-subject` and `neowiki-update-subject` return the violations a subject was saved with, and the subject as saved. Their label is optional: omitting it, or passing an empty one, creates a subject without one, or clears it. `neowiki-validate-subject` no longer takes a label, which NeoWiki ignores.
- The NeoWiki read tools return a subject's display name and, for a Dependent Subject, the subject it belongs to; `neowiki-get-subject` also returns the page holding it. `neowiki-search-subjects` searches every schema when none is given, and returns each match's page title. `neowiki-get-schema` and `neowiki-list-schemas` mark a schema whose subjects are dependent.
- The NeoWiki tool descriptions cover monolingual text values, Dependent Subjects, and the current graph model, including whole nodes, which Cypher queries can now return.
- Failure messages from the NeoWiki tools and `wikibase-query` now start with "Failed to <action>:", as other tools' do. The server logs these failures as `Tool failed`, and tool-call telemetry records the HTTP status the service answered with.
- `cargo-query`, `smw-query` and `bucket-query` stop at the content byte budget, 75000 bytes by default (`MCP_CONTENT_MAX_BYTES`): they return the whole rows that fit, and continueFrom resumes at the first row left out. A row larger than the budget on its own is left out, and the truncation marker says how to narrow or skip it.
- The requests the server makes itself (probing a wiki, discovering one for `add-wiki`, fetching a file for the from-URL upload tools, Wikibase SPARQL queries, client metadata documents for the hosted sign-in) refuse the ports the Fetch standard blocks, such as 6000, 6665–6669 and 10080. A wiki on one of those ports still answers tool calls, but its probe fails, so its extension tools are not offered.
- Links in tool results take a wiki's public address from the same siteinfo check that decides its extension tools. A wiki on an internal host needs the host in `MCP_TRUSTED_HOSTS` for public links, as it already did for its extension tools. A wiki slower than 5 seconds to answer, rather than 30, gets links from its configured server until a check a minute later succeeds.

### Fixed

- `move-page` now reports `redirectCreated: false` when no redirect was left at the old title, instead of always reporting `true`.
- `neowiki-create-subject` creates a subject that is not the page's main subject again, instead of failing as not found.
- `neowiki-list-schemas` pages through every schema again. Against NeoWiki from 2026-07-24 on, it returned only the first 50, and continueFrom returned the same page.
- `neowiki-search-subjects` returns up to 50 matches instead of 10, and marks a full result as capped.
- The NeoWiki write tools now describe the `dateTime` property type by its name. A statement written as `datetime`, as they described it before, was stored under a type NeoWiki does not know and flagged as a type mismatch.
- A NeoWiki write refused for its violations now fails as `invalid_input` and lists the violations, instead of `upstream_failure`. A NeoWiki read refused because the wiki requires login to read now fails as `permission_denied` instead of `invalid_input`.
- Page URLs in tool results no longer contain a literal `$1`, as in `/index.php?title=$1/Main_Page`, on a wiki whose `$wgArticlePath` puts the title in a query string.
- Page URLs for titles containing `?` now link to the page instead of to the title cut off at the `?`.
- OAuth tokens saved at the same moment on stdio, such as two wikis refreshing at once, are all kept. Before, one could be lost, forcing a new browser sign-in, or the save failed.
- `create-page` marks a page creation as a bot edit only when `bot` is set.
- `list-wikis` no longer starts an OAuth sign-in on stdio when the default wiki uses OAuth.
- `get-pages` with `followRedirects: false` returns a page asked for by a non-canonical title, such as `main_Page`, instead of reporting it missing.
- `get-pages` fails with the wiki's error when the wiki refuses the read, instead of reporting every page missing.
- `upload-file` and `upload-file-from-url` fail as `conflict` when a file with the target title already exists, instead of uploading a new version over it.
- `get-page` and `update-page`'s `find-replace` fail with the wiki's error when the wiki refuses the read, such as `permission_denied`, instead of an `upstream_failure` naming a JavaScript error.
- `create-page` fails when the wiki refuses the creation without an error code, as it does for a CAPTCHA, instead of reporting success.
- With hosted OAuth sign-in, a user's wiki token is sent only to the wiki sign-in is set up for.
- With hosted OAuth sign-in, a write to a wiki other than the one sign-in covers fails as `permission_denied`, naming that wiki, instead of asking the caller to authenticate.
- Hosted OAuth sign-in signs users out when the default wiki changes, instead of sending their token for the previous wiki to the new one. Sessions started before this release are not affected.
- On stdio, a wiki whose configuration now points at a different OAuth issuer asks for a new sign-in instead of reusing the token stored under its key. Tokens stored before this release are not affected.
- A wiki error whose code is a JavaScript built-in name, such as `constructor`, is reported as `upstream_failure` instead of as an error with no category.
- `compare-pages` names the page that does not exist, instead of reporting only "Page not found".
- `cargo-query` and `cargo-describe-table` report a query or table that Cargo refuses as `invalid_input`, with Cargo's reason and a hint, instead of `upstream_failure`.
- `upload-file` and `upload-file-from-url` refuse to upload over an existing file whose title spells the File prefix another way, such as `Datei:` on a German wiki, `Image:` or `file:`, instead of overwriting it. With such a title, `get-file` and `get-file-data` find the file instead of reporting it missing, and `update-file` and `update-file-from-url` update it instead of refusing it as missing.
- `get-file` and `get-file-data` return a file the wiki serves from a shared repository, such as Commons on Wikipedia or a wiki using InstantCommons, instead of reporting it missing.
- `smw-query` and `smw-list-properties` refuse a `continueFrom` that is not a non-negative integer as `invalid_input`, instead of silently returning the first page again.
- The server now offers the extension tools on a wiki that keeps anonymous users from reading, when the wiki has credentials in `config.json`, instead of hiding them. A wiki reached only through OAuth sign-in still gets none.
- `get-site-info` lists a wiki's extensions even when the server cannot check them itself, as on a private wiki reached only through OAuth sign-in.
- `upload-file` and `update-file` no longer time out when an upload is retried, as after a lost bot-password session: the retry sends the whole file instead of none of it. A call without credentials, which was retried every time, now fails at once.
- `list-wikis`, `add-wiki`, `remove-wiki`, `oauth-status` and `oauth-logout` work when `defaultWiki` names no configured wiki, instead of failing with "not found in registry".

### Security

- Updated dependencies to resolve known advisories, among them high-severity issues in the HTTP client that carries every wiki request and in its redirect handling. The server now requires `@modelcontextprotocol/server` 2.3.0 or later.

## [0.19.0] - 2026-09-25

### Added

- `protect-page` tool that protects or unprotects a wiki page, setting edit, move, upload or create protection separately, with an optional expiry. It needs the `Protect and unprotect pages` grant.
- `MCP_USER_AGENT` replaces the `User-Agent` header the server sends, so wiki operators can reach you rather than this project.

### Fixed

- The Docker health check now follows `PORT` instead of always probing port 8080.
- Unauthenticated requests to Wikimedia wikis no longer fall under Wikimedia's lowest rate limit, which is shared across all of its wikis and made `list-wikis` report some of them unreachable when many were configured. The default `User-Agent` now includes a contact URL.
- `search-page` now picks up a change to which namespaces a wiki counts as content without a server restart: the list is re-read once it is an hour old. The wiki's public address, license, content language and query service endpoint are re-read on the same schedule.

## [0.18.0] - 2026-09-10

### Breaking changes

- `update-page` now refuses a call that replaces a page or section when the source would shorten a target too large for one read to return whole. Pass `removeUnreadContent: true` to do it deliberately, or use `operation='find-replace'` to change part of a page without resending it; appends, growth and any target inside the byte budget are unaffected.
- `update-page` now requires `latestId` on a replace scoped to a section, so the wiki resolves the section number against the revision it was read from. The lead, appends and prepends are unaffected.
- `update-page` now refuses `removeSubsections` unless the write is a section replace, the only case it means anything for.

### Added

- `update-page` takes an `operation` argument naming what the write does: `replace`, `append`, `prepend` or `find-replace`. Omitting it means `replace`; with `section` set, `append` writes at the end of that section and `prepend` immediately above its heading, which inserts a section before an existing one.
- `update-page` can now rewrite one passage of a page without resending the rest: `operation='find-replace'` takes `find`, the existing wikitext to change, and `replaceWith`, what it becomes. `find` is matched in full and exactly; one that matches nothing, or more than one place, is refused without writing.
- `search-page` accepts `namespaces` to name the namespace IDs to search, and each result now reports the namespace it came from. When the namespaces searched are not the ones asked for — the wiki refused an ID, or a namespace prefix in the query overrode them — the response says so.

### Changed

- The content byte cap is now one budget for the whole response rather than one per body, and its default rises from 50000 to 75000 bytes. `get-pages` returns whole pages until that budget is spent and names the ones left out for a follow-up call to fetch.
- `get-revision` now applies the same content cap as every other read, to both wikitext and rendered HTML.
- `get-page` now reports `latestRevisionId` on any read that returns wikitext, so a section replace no longer needs a separate `metadata=true` call to obtain it.
- `search-page` now searches the namespaces a wiki counts as content, instead of the main namespace only. Pass `namespaces: [0]` for the previous behaviour.
- `update-page`'s `mode` argument is deprecated in favour of `operation`, which spells the same choice. Calls sending `mode='append'` or `mode='prepend'` keep working; a call sending both is refused when they disagree.
- The section list `get-page` reports now labels each section with the number that edits it, as `1 (History)` where it was `History`, and leaves out headings that arrive by transclusion, which no section number addresses. The same list appears in the truncation marker of both `get-page` and `get-pages`.

### Fixed

- A truncated body no longer ends mid-character: the cut falls on a character boundary, so what comes back is a byte-exact prefix and never exceeds the cap it reports against. This affects every capped read, including `get-page`, `get-pages`, `get-revision`, `compare-pages` and `parse-wikitext`.
- A truncated read no longer offers a narrowing that returns the same bytes. A `section=N` read names that section's own subsections, and a read with nothing narrower left says so instead of repeating the call that had just truncated.
- Passing more namespace IDs than the wiki accepts (50, unless the account holds `apihighlimits`) is now reported as invalid input rather than as an upstream failure. This affects `get-category-members`, `get-links-here` and `get-recent-changes`.
- A tool call to a wiki that stops answering now fails after 150 seconds, and a first call that cannot connect or sign in after 30 seconds. A timed-out write reports that the change may or may not have been applied and asks you to check the wiki before retrying; neither limit is configurable.
- `add-wiki` no longer hangs on a URL whose host accepts the connection and then goes quiet. It now gives up after 30 seconds and reports a timeout, instead of suggesting the URL may be wrong.
- `add-wiki` now registers a wiki whose `$wgServer` is protocol-relative, such as `//example.org`, instead of producing an unusable entry.

## [0.17.0] - 2026-08-13

### Breaking changes

- `update-page` no longer creates sections: `section='new'` and `sectionTitle` are removed. Add a section with `mode='append'` and a source that begins with the heading, as in `"\n\n== History ==\n\nBody."`. A call still sending `section='new'` is refused with a message naming the replacement.
- `update-page` now refuses a `section=N` replace whose source would delete the subsections nested under that section, which MediaWiki replaces along with it. Include the subsections in `source` to keep them, or pass `removeSubsections: true` to remove them deliberately. Appends, full-page replaces, and sections with no subsections are unaffected.

### Added

- Five tools for wikis running [Wikibase](https://www.mediawiki.org/wiki/Extension:Wikibase_Repository): `wikibase-search-entities` finds items and properties by label or alias, `wikibase-get-entity` reads one entity's terms and statements, `wikibase-query` runs SPARQL against the wiki's query service, and `wikibase-edit-entity` and `wikibase-add-statement` write. Auto-detected from `siteinfo`: registered on wikis that are a Wikibase repository, with `wikibase-query` limited to a repository that also publishes a query service endpoint. Entities are returned as compact text with referenced IDs resolved to labels, never as raw entity JSON, and the statement list is capped at 50 properties and, unless the call names one property, 10 values per property.

### Changed

- An outbound fetch refused for resolving to a private or loopback address now names `MCP_TRUSTED_HOSTS` in the error — the setting that would allow it. This affects the siteinfo probe and wiki discovery. Only an operator can lift such a refusal, and the message reaches tool output as well as the log, so it now says so rather than leaving the remedy to the deployment guide.

### Fixed

- A host correcting its clock no longer changes what the server does with elapsed time: rate-limit allowances, the shutdown grace window, the readiness and extension-detection caches, and the window a sign-in has to finish. Measured against the wall clock, a backwards NTP step could refuse a caller that had barely touched its rate-limit allowance with a `Retry-After` of up to an hour, and a forwards step could end a graceful shutdown early, aborting the tool calls it was waiting for.
- Following a redirect no longer holds a connection open for every hop it followed, no longer drops from `https` to `http` without saying so, and no longer treats a `300` or a `305` as an address to follow. This affects the siteinfo probe, wiki discovery and the `*-from-url` tools; a wiki whose published URL redirects to an `http` address is now reported rather than quietly used, and `upload-file-from-url` and `update-file-from-url` now refuse a source URL that redirects to `http` instead of fetching it.
- `upload-file-from-url` and `update-file-from-url` no longer leak a connection when they refuse a source URL whose declared size is over `MCP_UPLOAD_MAX_BYTES`. Each refused call held one connection open for as long as the server ran.
- `update-page` no longer advertises itself as idempotent: in `mode='append'` and `mode='prepend'` it never was, so a client replaying a call whose result never arrived, with no `latestId` to catch the conflict, adds the content a second time. A replace resends the same content rather than adding to it.
- `delete-page` no longer sends an empty deletion reason when the wiki sets `attributeEdits: false` and the call gave no comment. MediaWiki recorded that empty reason verbatim, leaving a blank deletion log entry; with no reason sent at all it can autogenerate its own `content was: …` reason instead.
- NeoWiki subject writes now carry the `(via <tool> on MediaWiki MCP Server)` edit-summary suffix, as every other write already did. A wiki that sets `attributeEdits: false` sees no change.

## [0.16.0] - 2026-07-30

### Security

- A refresh token issued by the hosted OAuth sign-in can no longer be redeemed by a different client. A request presenting a `client_id` other than the one the token was issued to is refused with `invalid_grant` and has to sign in again. Requests that send no `client_id`, and tokens issued before this release, keep working.
- The HTTP transport did not validate the `Origin` header on any bind other than loopback, leaving it open to DNS rebinding: an attacker who re-points a domain at a server the victim's browser can reach could call tools and read the results, without having to reach that server themselves. The Docker image binds to `0.0.0.0` by default, so this affected container deployments unless `MCP_ALLOWED_ORIGINS` or `MCP_ALLOWED_HOSTS` was set.

### Breaking changes

- The HTTP transport now rate limits `tools/call`: each caller signed in through hosted OAuth gets its own allowance (default 30 per second, burst 60), all callers forwarding their own wiki token share one allowance of that size between them, and anonymous callers share a third (default 100 per second). A request over the limit is refused with `429` and a `Retry-After` header. Raise `MCP_RATE_LIMIT` / `MCP_RATE_LIMIT_BURST` / `MCP_RATE_LIMIT_ANONYMOUS` if you run high-throughput automation, or set `MCP_RATE_LIMIT=0` to disable.
- The HTTP transport no longer forwards a caller's `Authorization: Bearer` header to MediaWiki; such a request is refused with `401`. Use [hosted OAuth sign-in](docs/deployment.md#hosted-oauth-sign-in), or set `MCP_ALLOW_BEARER_PASSTHROUGH=true` to keep the old behaviour while you migrate. That option is deprecated and will be removed.
- The server no longer advertises the wikis' own authorization servers, so a client can no longer discover where to mint a token to send here. `list-wikis` now reports a wiki's `authorizationServer` only while `MCP_ALLOW_BEARER_PASSTHROUGH=true`, and `/.well-known/oauth-protected-resource` answers `404` unless hosted OAuth sign-in is enabled. The document a hosted sign-in publishes there is unchanged.
- The `Origin` header is now validated on every bind, and a request carrying an unlisted origin is refused with `403`. If you serve a browser-based client from a public bind, set `MCP_ALLOWED_ORIGINS` before upgrading. Clients that send no `Origin` header, which is most of them, are unaffected.

### Added

- Metrics: `/metrics` now reports `mcp_rate_limited_total`, a counter of `tools/call` requests refused with `429`, labelled by whether the caller was authenticated.

### Removed

- The server no longer sends log messages to connected MCP clients and no longer advertises the `logging` capability, following the feature's deprecation in the 2026-07-28 MCP revision. All logging goes to stderr, unchanged; `MCP_LOG_LEVEL` still controls it.

### Changed

- Cacheable results (tool and resource lists, wiki resource reads, discovery) now carry a 60-second freshness hint instead of `ttlMs: 0`, so clients on the 2026-07-28 revision can cache them between polls. Change notifications are unaffected.
- The hosted OAuth sign-in's approval page is shorter and now names the address you will be returned to, including for a local application, where it previously said only "an application on this device". It no longer promises a permissions step the wiki does not always show.
- The HTTP transport's own `401`, `503` and `413` replies carry new JSON-RPC error codes: `-31001`, `-31002` and `-31003`. Clients read the HTTP status for these conditions, so no change is expected; anything matching on the old codes `-32001` and `-32000` needs updating.

### Fixed

- A tool result that renders a long or multi-line value, such as a page's wikitext, now closes it with a blank line before the next field. Previously the next field's label was the only cue the value had ended, so content containing a line like `Summary: …` read as a field of the result.
- An error during hosted OAuth sign-in is now reported back to the application that started it, instead of only shown on a page the application never sees, so a client no longer waits indefinitely for a callback that never arrives. This covers a missing or non-S256 PKCE challenge and a `resource` naming another server.
- A sign-in request asking for a response type this server does not support is now refused, instead of being answered with an authorization code it did not ask for.
- Cancelling a tool call, or disconnecting while one is still running, now stops the request the server had in flight to the wiki, instead of letting it run to completion. Cancelling a write is not an undo: an edit already committed by the wiki stays committed. Cancelled calls are logged as `cancelled` rather than counted as wiki failures.
- Reading an `mcp://wikis/{wikiKey}` resource for a wiki that is not configured now fails with a JSON-RPC `-32602` error naming the URI, as the protocol requires. It previously returned an empty document, which a client could not tell from a wiki with nothing to report.
- Wiki keys are now percent-encoded in the `mcp://wikis/` URIs the server publishes, and decoded when one is read or passed as a `wiki` argument, so a key containing a character that needs escaping, such as `%`, a comma or a non-ASCII letter, is now reachable. A key that is already a plain hostname, with or without a port, keeps the URI it had.
- A wiki key beginning with `mcp://wikis/` is refused at startup instead of being accepted and then resolving to the wrong wiki.
- The HTTP transport now answers errors with JSON, in the JSON-RPC or OAuth dialect the path calls for, instead of an HTML page that could carry a stack trace when `NODE_ENV` is not `production`. This covers a body that is not valid JSON, an unsupported charset or content encoding, and any error raised while serving a request.
- The HTTP transport's `401` and `503` replies now echo the id of the request they answer. Replies to a request whose id could not be read omit the field rather than sending `null`, which this protocol revision does not admit.

## [0.15.0] - 2026-07-28

### Security

- Reading an `mcp://wikis/{wikiKey}` resource no longer discloses the wiki's OAuth 2.0 client secret, previously served in plaintext to any client allowed to read resources. **If you run the HTTP transport with a confidential OAuth consumer, rotate that secret.** The resource now publishes only `sitename`, `server`, `articlepath`, `scriptpath`, `private` and `readOnly`.

### Breaking changes

- The HTTP transport no longer creates sessions: no session id is issued and `GET /mcp` answers `405`. Clients on protocol revisions before 2026-07-28 no longer receive notifications between requests, so a tool-list change after `add-wiki` or `remove-wiki` reaches them on their next connection. Tool calls are unaffected, and stdio is unchanged.
- `MCP_SESSION_IDLE_TIMEOUT` is obsolete; remove it from the environment. The server warns while it is still set.
- The `mcp_active_sessions` metric is replaced by `mcp_inflight_requests` and `mcp_subscription_streams`.
- Reading NeoWiki subjects now requires NeoWiki from 2026-07-27 or later, which renamed a Statement's property type to `propertyType` (ProfessionalWiki/NeoWiki#1169). Against an earlier NeoWiki the type now reads as empty, so update the wiki before upgrading the server.

### Added

- The server now speaks MCP protocol revision 2026-07-28 on both transports. Clients on earlier revisions are served as before.
- Plugin installs can now be pointed at your own wiki: Claude Code prompts for a configuration file, and the Codex plugin forwards `CONFIG` from the shell it is launched from. Previously both were stuck on English Wikipedia.
- The server now warns at startup when `CONFIG` points at a file that does not exist, instead of silently falling back to English Wikipedia.

### Changed

- The server now runs on version 2 of the MCP TypeScript SDK. No configuration changes are needed. Tool input schemas are now published as JSON Schema 2020-12 instead of draft-07, which matters only to a client that validates against a draft-07-only validator.
- Over HTTP, event streams now carry a keep-alive every 15 seconds, so a reverse proxy that drops idle connections no longer cuts a waiting client's notification stream.
- Calling a tool the server is not offering now fails the call outright, instead of returning the error as the tool's result. Clients that call only what the server advertises are unaffected.
- `MCP_ALLOWED_ORIGINS` is now matched on hostname rather than whole origin, so `https://wiki.example.org` also admits other schemes and ports on that host; enforce those at your reverse proxy if you need to. In exchange, a trailing slash, a path, an explicit `:443` or a bare hostname all work now, where each previously rejected every browser request.
- `tool_call` telemetry lines no longer carry `session_id`, and shutdown events no longer report `sessions_at_signal` / `sessions_closed`. The hashed `caller` field remains.

### Fixed

- The HTTP server no longer exits when a `GET /ready` probe finds the default wiki slow or unreachable; it answers the documented `503 not_ready` instead.
- Readiness probes arriving while an earlier one is still running now share its result, so a slow wiki is asked once rather than once per waiting probe.
- A wiki added with `add-wiki` to a deployment where every wiki is read-only is now read-only itself. It was previously writable, which revealed all the write tools.

## [0.14.0] - 2026-07-23

### Breaking changes

- Hosted OAuth proxy: the upstream OAuth consumer must now be **confidential**. Set `oauth2ClientSecret` (or the `MCP_OAUTH2_CLIENT_SECRET` environment variable) for the default wiki; the proxy refuses to start without it. A confidential consumer is what lets the proxy refresh the upstream token, so users stay signed in past the wiki's OAuth2 access-token lifetime (one hour by default). A deployment using a public or PKCE consumer must register a confidential one and supply its secret.

### Added

- Edit attribution can now be turned off per wiki. Set `"attributeEdits": false` in a wiki's `config.json` entry to drop the `(via <tool> on MediaWiki MCP Server)` suffix from page and file edit summaries. It stays on by default.
- Claude Code and Codex can now install the server as a plugin. Add the repository as a plugin marketplace once, then install from it, instead of writing configuration by hand. See the README install section.
- Hosted OAuth proxy: verified first-party MCP clients now work out of the box. Their OAuth callbacks are trusted by default, with no `MCP_OAUTH_ALLOWED_REDIRECTS` configuration.
- Hosted OAuth proxy: the `MCP_OAUTH_ALLOWED_REDIRECTS` environment variable lets a deployment admit further MCP clients beyond the trusted defaults. List exact redirect URIs, or use an `https://…/*` prefix pattern. Loopback, claude.ai, and the verified first-party clients always remain allowed.
- Hosted OAuth proxy: support for Client ID Metadata Documents (CIMD). A CIMD-capable client connects using a stable, vendor-hosted identity, so there is no per-client redirect entry to curate. The proxy trusts the verified first-party document hosts by default; add more with `MCP_OAUTH_CIMD_ALLOWED_HOSTS`.
- Hosted OAuth proxy: the consent page now shows where the user will be sent after approving, either the client's callback host or "an application on this device" for a local client.
- Hosted OAuth proxy: IPv6 loopback (`http://[::1]:…`) redirect URIs are now accepted at client registration, per RFC 8252.
- Metrics: the `/metrics` endpoint now reports the hosted OAuth proxy store's size and flush cost, so operators can watch the store grow, see how long each persistence write takes, and alert when one fails. The new series are the `mcp_proxy_store_upstream_tokens` and `mcp_proxy_store_clients` gauges, an `mcp_proxy_store_flush_duration_seconds` histogram, and an `mcp_proxy_store_flush_failures_total` counter.

### Changed

- The documented install configurations and one-click install badges now pass `-y` to npx, matching the bundled plugin manifests. This avoids an install-confirmation step for anyone whose npm is configured to require one.
- Hosted OAuth proxy: sign-in state now survives server restarts and deploys. Registered clients and upstream tokens are persisted to a local, encrypted file, so users are no longer signed out on every upgrade. In Docker, mount a volume at the store path (`/app/data`); see the deployment guide.

### Removed

- The Gemini CLI extension has been retired, because Gemini CLI stopped serving consumer Google AI tiers in June 2026. Use Antigravity instead, which offers to import an existing Gemini CLI configuration. If your licence keeps Gemini CLI (for example a Code Assist Standard or Enterprise licence), add the standard configuration to its `~/.gemini/settings.json`.

### Fixed

- Clients no longer show a spurious `Expected ',' or ']' after array element in JSON` warning next to otherwise successful requests.
- The HTTP server now logs a clear message and exits cleanly when it cannot bind its port, for example because the port is already in use or permission is denied, instead of terminating with an uncaught exception and a raw stack trace.
- Hosted OAuth proxy: a client that identifies by a vendor-hosted URL (Client ID Metadata Document) is now rejected if any redirect URI in its document is not an `https`, loopback-`http`, or custom-scheme (for example `vscode://`) URL. A cleartext `http` redirect to a non-loopback host would let a network attacker on that path intercept the authorization code.
- Hosted OAuth proxy: clients that use a loopback callback on a variable port, including those that register a portless `http://127.0.0.1/` URI, now complete the flow instead of failing with "redirect_uri not registered", per RFC 8252.
- Hosted OAuth proxy: an upstream token refresh the wiki rejects with `invalid_client` (client authentication failed) is now reported as an authentication failure, so the client prompts for sign-in again instead of looping on a retryable "temporarily unavailable".
- Hosted OAuth proxy: a momentary wiki outage while refreshing a near-expiry token on an active connection no longer forces the client to sign in again. The request continues with the still-valid token, or gets a retryable response, instead of a sign-in challenge triggered by a transient failure. Concurrent requests that both trigger a refresh now share one upstream refresh rather than racing.

## [0.13.1] - 2026-07-09

### Fixed

- Trying to create, edit, or move a page in a protected namespace without the required right is now reported as a permission error rather than a generic upstream failure.
- An expired or invalid OAuth access token is now reported as an authentication error rather than a generic upstream failure, so an OAuth-aware client can tell the token needs to be refreshed.

## [0.13.0] - 2026-06-17

### Added

- **Hosted OAuth proxy (HTTP transport).** Opt-in mode in which the server signs each user into MediaWiki as themselves, so an OAuth-aware client pointed at `https://<wiki>/mcp` needs no manual tokens. Anonymous read still works; writes require sign-in. Enable it by running the HTTP transport with `MCP_PUBLIC_URL` and `MCP_OAUTH_JWT_SIGNING_KEY` set and an `oauth2ClientId` on the default wiki. See [docs/deployment.md — hosted OAuth sign-in](docs/deployment.md#hosted-oauth-sign-in).
- New per-wiki `publicServer` field: the browser-facing base URL, used when it differs from the internal `server` (e.g. a Docker-network alias). Defaults to `server`.
- New hosted-proxy environment variables: `MCP_PUBLIC_URL` (the server's public URL), `MCP_OAUTH_JWT_SIGNING_KEY` (≥32 characters), `MCP_OAUTH2_CLIENT_ID` (the default wiki's OAuth2 client id — overrides `config.json`, so a deployment can supply the value its wiki generates at registration time), `MCP_OAUTH_TOKEN_TTL` (default `55m`), and `MCP_OAUTH_CONSENT_TTL` (default `30d`). Durations accept forms like `55m`/`1h`/`30d` or bare seconds.
- **`private` wikis require sign-in over HTTP.** A wiki configured `private: true` (its MediaWiki disallows anonymous reads) now challenges every anonymous HTTP request — including the initial connection — with a `401`, so an OAuth-capable client prompts for login at connect instead of failing later. Public wikis are unchanged: anonymous reads still work, and only writes prompt for sign-in.

### Changed

- The OAuth sign-in and consent pages now have a styled layout instead of bare HTML, and a failed or cancelled authorization shows a readable page rather than a raw error.

### Fixed

- Extension-pack write tools (NeoWiki's `create-subject`, `update-subject`, `delete-subject`, and `set-main-subject`) are now hidden from `tools/list` and rejected by the per-call guard when the active wiki is configured `readOnly`, the same as core write tools. Previously the read-only gate covered only the core writes, so a read-only endpoint still advertised and dispatched extension-pack writes; an actual write was then stopped only by the wiki's own permissions. Write tools are identified by their `readOnlyHint: false` annotation, so future packs are covered automatically. (#411)

## [0.12.0] - 2026-06-11

### Added

- `MCP_TRUSTED_HOSTS` environment variable: a comma-separated allowlist of hosts exempt from the outbound SSRF guard's public-IP check, letting you deliberately point the server at an internal destination — such as a Docker-network alias like `mediawiki.svc` behind a reverse proxy. Without it, the anonymous siteinfo probe to a private address is refused, so extension-gated tools (Cargo, Semantic MediaWiki, Bucket, NeoWiki) never register and `get-site-info` reports no extensions. A bare host matches any port and `host:port` matches only that port; matching is exact, and a listed host is still DNS-resolved and pinned. Separate from the inbound `MCP_ALLOWED_HOSTS` Host-header allowlist. (#410)

## [0.11.0] - 2026-06-10

### Added

- NeoWiki integration: tools to explore a NeoWiki knowledge graph — list schemas, inspect a schema's properties, search subjects by name, fetch a subject or a page's subjects, and run read-only Cypher queries. Available on wikis with the NeoWiki extension installed.
- NeoWiki write tools: create a subject on a page (as a child or the main subject), replace a subject's label and statements, delete a subject, set or clear a page's main subject, and dry-run validate a proposed subject before writing. The four write tools require the `edit` right on the target wiki; validation is read-only. Available on wikis with the NeoWiki extension installed.
- `get-file-data` tool: returns a wiki file's image inline (base64) so clients that can't reach the wiki host can still send the image to the model for visual analysis. Returns a scaled rendition sized by `width`. Images and files MediaWiki can rasterize (SVG, PDF, DjVu) come back as an image; non-renderable types (audio, video, binaries) error and point to `get-file`.
- `MCP_FILE_DATA_MAX_BYTES` environment variable: a hard ceiling on the encoded size of a `get-file-data` response (default 1 MB).
- `whoami` tool: reports which account the current session is acting as on a wiki — the username, whether the session is anonymous, and the user groups it belongs to (optionally the full rights list). Use it to confirm who edits will be attributed to before writing, for example when creating a page under your own user namespace.
- `MCP_UPLOAD_MAX_BYTES` environment variable: caps the size the server buffers when fetching a URL for `upload-file-from-url` / `update-file-from-url` (default 100 MB). Larger files are handed to the wiki's own copy-upload.
- `update-page` and `create-page` accept a `bot` parameter that marks the edit as a bot edit. The flag takes effect only when the authenticated account has the `bot` right (bot group, or the high-volume grant on a bot password or OAuth consumer); the response reports whether the flag applied via `botMarked`.

### Changed

- List responses (`get-recent-changes`, `get-page-history`, `get-links-here`, `get-category-members`, `get-pages`) now omit default and empty fields to reduce response size: boolean flags appear only when `true`, empty comments and tag lists are dropped, recent changes report the size delta without the raw old/new lengths, a category member's `type` is omitted for ordinary pages, and `get-pages` omits `requestedTitle` when it matches the resolved title. Absent flags mean `false`.
- The `list-wikis` tool is now hidden when only a single wiki is configured, where it has nothing to list and every call already defaults to that wiki. It appears once a second wiki is configured or added.
- The timeout for an `exec`-backed credential command was raised from 10 to 30 seconds, giving an interactive unlock (such as a 1Password prompt) time to be approved. If the command still times out, the error now explains that approving the prompt and retrying re-runs it.
- `exec`-backed credential commands now run one at a time instead of concurrently. Resolving secrets for several wikis at once (for example when listing wikis) previously launched every command together, so an interactive unlock such as a 1Password prompt appeared once per wiki; now the first command's unlock is reused by the rest, so a single prompt covers them all.
- `list-wikis` no longer logs into or unlocks credentials for each configured wiki. It now reads each wiki's public site data anonymously, so listing wikis never triggers a credential prompt or a login — authentication happens only when you act on a wiki.
- `upload-file-from-url` and `update-file-from-url` now work on wikis without upload-by-URL enabled. The server fetches the file and uploads it directly, only asking the wiki to fetch the URL when the server cannot reach it (for example a private, server-unreachable address). Previously these tools failed unless the wiki had copy-uploads enabled and the account held the `upload_by_url` right.

## [0.10.0] - 2026-05-30

### Security

- Updated dependencies to resolve known advisories, including a high-severity issue in the HTTP client used for outbound wiki requests.

### Breaking changes

- Removed the `set-wiki` tool. Pass the `wiki` argument on each tool call instead.
- `remove-wiki` now refuses to remove the configured default wiki (it previously refused to remove the wiki that was currently selected).

### Added

- `get-site-info` tool: returns a wiki's MediaWiki version, content language, title case-sensitivity, maximum page size, namespace map, installed extensions, and content license; optionally page/article/user/edit statistics.
- `move-page` tool that renames a wiki page (and, by default, its talk page), optionally moving subpages and suppressing the redirect left at the old title.
- `get-links-here` tool that lists the pages referencing a target page — pages that link to it, embed it as a template, or display it as a file — including pages that reach it through a redirect.
- `list-wikis` tool reporting every configured wiki — its key, sitename, server, whether it is read-only or the default, whether it is reachable, which extension-gated tools work on it, and, for an OAuth-configured wiki, its authorization server.
- Optional `wiki` argument on every tool that operates on a wiki (all except the wiki-management and OAuth tools), naming the wiki that call acts on. Accepts a wiki key (e.g. `en.wikipedia.org`) or the full `mcp://wikis/{wikiKey}` URI.
- Tool responses now report the wiki the call ran against.
- `MCP_SESSION_IDLE_TIMEOUT` env var (default `1800` seconds) closes HTTP sessions that have been idle for the configured window. Any request resets the timer; setting it to `0` disables expiry.

### Changed

- URLs returned by the server — page links, and the `server` reported by `list-wikis` and the `mcp://wikis` resource — now use the wiki's own public address rather than the address configured for API access. This corrects links when the wiki is reached over an internal or Docker hostname. Links fall back to the configured address when the wiki is unreachable.
- Tool calls target a wiki named per call, defaulting to the configured default wiki, instead of a server-side selection that had to be set first.
- Extension-gated tools (`cargo-*`, `smw-*`, `bucket-query`) and the write tools are now offered whenever *any* configured wiki supports them, instead of only when the default wiki does. A call targeting a wiki that lacks the capability returns a clear error.
- Wiki credentials backed by an `exec` command are now fetched the first time that wiki is used, instead of when the server starts. A slow or failing credential command no longer delays startup or prevents the server from starting — the error now appears only when that wiki is used.
- The HTTP transport's OAuth discovery now covers every configured wiki: the `/.well-known/oauth-protected-resource` document advertises every OAuth wiki's authorization server, and a tokenless client is challenged only when no configured wiki is usable without a token — a deployment that mixes OAuth and non-OAuth wikis still serves tokenless clients.
- An HTTP client may now send a different `Authorization: Bearer` token per request, so one session can work with wikis on different authorization servers. A call targeting an OAuth wiki with no usable token returns a clear authentication error.

## [0.9.1] - 2026-05-13

### Changed

- Documented the `/mcp` endpoint path explicitly in `docs/deployment.md`.

### Fixed

- Startup failures (e.g. config-loading errors) now exit with code 1 instead of leaking a Node unhandled-rejection warning on stderr.
- Bot-password sessions are now renewed automatically when the MediaWiki session expires (default `$wgObjectCacheSessionExpiry` = 1 hour). Previously, write tools (e.g. `update-page`, `create-page`) failed with `permissiondenied` after the expiry and only a server restart recovered.

## [0.9.0] - 2026-05-01

### Breaking changes

- Bumped `engines.node` to `>=22.12.0` (was `>=18`). Node 20 reached EOL in April 2026; Node 22 LTS is supported through April 2027. Downstream consumers pinned to Node 18 or 20 must upgrade.

### Added

- Browser-based OAuth 2.0 login. Set `oauth2ClientId` (and, for MediaWiki, `oauth2CallbackPort`) on a wiki entry to opt in. HTTP transport uses standard OAuth discovery (RFC 9728) plus `WWW-Authenticate` headers so OAuth-aware MCP clients can drive auth-code+PKCE flows. On stdio, the server opens a browser the first time a tool needs a token, stores the result in `~/.config/mediawiki-mcp/credentials.json`, and refreshes it before expiry. Static credentials in `config.json` continue to work for wikis that don't opt in.
  - Two new stdio-only tools: `oauth-status` (lists wikis with stored tokens, scopes, and expiry — never the values) and `oauth-logout` (removes stored tokens, one wiki or all).
  - Three new env vars: `MCP_OAUTH_CREDENTIALS_FILE` overrides the token-store path; `MCP_OAUTH_NO_BROWSER=1` skips the browser launch and logs the auth URL to stderr (useful in headless environments); `MCP_PUBLIC_URL` overrides the request-derived public URL for awkward proxy setups.
  - Two new per-wiki config fields: `oauth2ClientId` (public-client identifier from `Special:OAuthConsumerRegistration/propose/oauth2`) and `oauth2CallbackPort` (loopback port for the OAuth callback URL — required for MediaWiki's Extension:OAuth, which exact-matches the redirect URI).
- `MCP_LOG_LEVEL` env var (default `debug`) sets the minimum severity for logger output, filtering both stderr telemetry and the `sendLoggingMessage` broadcast. Accepts the eight RFC 5424 levels plus `silent`.
- `smw-query` and `smw-list-properties` tools for [Semantic MediaWiki](https://github.com/SemanticMediaWiki/SemanticMediaWiki) — runs `#ask` queries and discovers SMW properties with copy-paste templates. Auto-detected from `siteinfo`; only registered on wikis that have SMW installed.
- `bucket-query` tool for the [Bucket extension](https://github.com/weirdgloop/mediawiki-extensions-Bucket) — runs Lua-style queries and returns row-shaped results. Same gating.
- `cargo-query`, `cargo-list-tables`, and `cargo-describe-table` tools for the [Cargo extension](https://www.mediawiki.org/wiki/Extension:Cargo). Each calls one Cargo API action (`cargoquery` / `cargotables` / `cargofields`); same gating, and also recognised under the rebranded name `LIBRARIAN` used by wiki.gg-hosted wikis.
- Optional `GET /metrics` Prometheus endpoint on the HTTP transport, enabled with `MCP_METRICS=true`. Exposes tool-call counters, duration histograms, upstream status totals, active sessions, and readiness-probe failures.
- Graceful shutdown — `SIGTERM` and `SIGINT` drain in-flight `/mcp` calls and close active StreamableHTTP sessions before exit, emitting `event: "shutdown"` / `event: "shutdown_complete"` on stderr. Configurable via `MCP_SHUTDOWN_GRACE_MS` (default `10000`). Stdio transport closes its single transport on the same signals.
- `MCP_MAX_REQUEST_BODY` env var (default `1mb`) caps HTTP request body size, replacing body-parser's silent 100 kB default that was rejecting long-form wikitext edits. Oversize requests return a JSON-RPC 413; the resolved value appears in the startup banner.
- Published Docker image at `ghcr.io/professionalwiki/mediawiki-mcp-server`. Multi-arch (`linux/amd64`, `linux/arm64`); release builds carry SLSA provenance, SPDX SBOM, and a cosign keyless signature; edge builds (`master` tip) carry attestations only. Tag conventions and verification command in [`docs/deployment.md`](docs/deployment.md).

### Changed

- Reorganised user-facing docs: extracted `docs/operations.md` for day-2 concerns (logs, `/health`/`/ready`, metrics, graceful shutdown); moved per-request bearer and reverse-proxy documentation from `docs/configuration.md` into `docs/deployment.md`; slimmed the README's authentication section; consolidated manual-token and bot-password instructions in `docs/configuration.md`; converted blockquote callouts to GitHub admonitions.
- Hardened the Docker image. Build context is now an allow-list (`src/`, `package.json`, `package-lock.json`, `tsconfig.json`, `server.json`) rather than the entire repo. Image labels follow OCI image-spec: dropped the deprecated `maintainer` and hand-maintained `image.version`; added `image.title`, `image.url`, `image.source`, `image.licenses`, and a per-build `image.revision` populated from a `GIT_SHA` build arg. Both build stages now install dependencies with `npm ci --ignore-scripts` so third-party postinstall scripts can't run during the SLSA-attested build. The `node:lts-alpine` base is pinned by digest, with Dependabot tracking digest updates so base-image patches reach published builds via auditable git history.
- Switched the dev toolchain to compiled tooling for substantially faster iteration: `tsgo` (Go-based TypeScript 7 native compiler) drives build/watch/type-check; oxlint and oxfmt (Rust-based) replace ESLint and Prettier. The new lint pipeline also runs type-aware checks, catching unawaited Promises, unbound methods used as callbacks, and accidental stringification of non-plain objects. Published packages are unaffected.

### Fixed

- The dispatcher OAuth gate no longer fires for `add-wiki`, `set-wiki`, `remove-wiki`, `oauth-status`, or `oauth-logout`. These tools operate on server-local state (the wiki registry, the OAuth token store) and don't need a token for the active wiki. Without this fix, a wiki whose OAuth had gone stale would render those five tools unreachable — leaving no way to switch away from it or clear its tokens.
- Read-only wikis now hide the `update-file` and `update-file-from-url` tools. They were previously left enabled because the read-only gate's tool list was missing the two `update-file*` entries.
- Markdown payload formatter no longer renders class instances and other non-plain objects as the bare `[object Object]`.

## [0.8.0] - 2026-04-28

### Added

- `update-file` tool for uploading a new revision of an existing file from local disk. (#304)
- `update-file-from-url` tool for uploading a new revision of an existing file from a URL. (#304)
- Structured per-tool-call logs on stderr (`event: "tool_call"`) capturing tool, wiki, target, outcome, duration, caller hash, session, upstream status, and truncation. Stderr-only — never forwarded to MCP clients. (#313)
- `GET /ready` readiness probe that calls the default wiki's `siteinfo` (3s timeout, 5s cache). Returns 200 `ready` or 503 `not_ready`. (#313)
- Structured startup banner (`event: "startup"`) on server boot capturing version, transport, auth shape, configured wikis, and HTTP allowlists. Tokens, usernames, and passwords are never included. (#313)

### Changed

- `set-wiki` and `remove-wiki` are hidden from `tools/list` when fewer than two wikis are configured: `set-wiki` has nothing to switch to, and `remove-wiki` would orphan the server. (#312)
- Logger output is now one JSON object per stderr line, replacing the previous `<level>: <message> {<json>}` text shape. Operators with stderr parsers must update them or pipe through `jq -R 'fromjson? // empty'` (or `humanlog`) for live reading. (#313)

### Fixed

- Docker image now includes `server.json`, so containers start instead of crashing with `Cannot find module '../server.json'`. (#322)

### Security

- HTTP transport refuses to start with static credentials in `config.json` unless `MCP_ALLOW_STATIC_FALLBACK=true` opts into a shared-identity deployment. (#311)

## [0.7.0] - 2026-04-25

### Breaking changes

- HTTP transport now binds to `127.0.0.1` by default and validates the `Host` header. Deployments that exposed the server externally must explicitly set the bind address and trusted hosts. (#291)
- Streamable HTTP transport now validates the `Origin` header on incoming requests. Browser clients without an allowed origin will be rejected.
- All tool output has been reshaped to plain prose with unified field names. Clients that parsed the previous structured output need to be updated. (#293)
- Tool error shapes have been standardised. Clients that pattern-matched the previous error strings need to be updated. (#287)
- Smithery integration has been removed. Use the documented stdio, MCPB, or HTTP transports instead.

### Added

- `compare-pages` tool for server-side wikitext diffs.
- `parse-wikitext` tool for previewing rendered output, including categories, links, templates, and display title.
- `get-pages` tool for batched page fetches.
- `get-recent-changes` tool. (#289)
- Section editing and append/prepend modes on `update-page`. (#284)
- Per-request OAuth2 bearer token passthrough for HTTP transport, allowing each client to act as its own wiki user. (#282)
- Per-wiki `readOnly` configuration and a hosted deployment recipe. (#274)
- `allowWikiManagement` config option to disable `add-wiki` and `remove-wiki`. (#270)
- Configurable change tag for MCP-originated edits. (#271)
- `exec` credential source and fail-fast environment variable resolution for config secrets. (#269)
- MCP logging capability with a structured logger.
- `MCP_CONTENT_MAX_BYTES` environment variable for tuning the byte cap on read-tool output.
- Environment variable substitution in config files.
- Gemini CLI extension manifest. (#290)
- Server title, description, and instructions surfaced over MCP.

### Changed

- All tools migrated from the MediaWiki REST API to the `mwn` Action API. (#235)
- Tool descriptions rewritten under a new style guide.
- `latestId` is now optional on `update-page`.
- Content model is auto-detected by MediaWiki on page creation.
- Truncation is now signalled by `search-page`, `search-page-by-prefix`, `get-page-history`, and `get-category-members` when results are capped.
- `get-category-members` caps at 500 results with opaque cursor pagination, applied after filtering.
- `search-page` forwards the `limit` parameter only when explicitly set.
- `@modelcontextprotocol/sdk` floor bumped to `^1.29.0`.
- Documentation reorganised by audience. (#280)

### Security

- HTTP transport binds to `127.0.0.1` by default with `Host`-header validation. (#291)
- Streamable HTTP transport validates the `Origin` header on incoming requests.
- HTTP sessions are bound to the bearer token used to initialise them. (#292)
- `add-wiki` blocks SSRF by validating discovery URLs.
- `upload-file` is gated behind a configurable upload-directory allowlist. (#288)
- `SECURITY.md` added with the disclosure policy.
- Transitive dependencies bumped to patched versions.

### Removed

- Smithery integration.

[Unreleased]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.27.0...HEAD
[0.27.0]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.26.0...v0.27.0
[0.26.0]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.25.0...v0.26.0
[0.25.0]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.24.0...v0.25.0
[0.24.0]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.23.0...v0.24.0
[0.23.0]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.22.0...v0.23.0
[0.22.0]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.21.0...v0.22.0
[0.21.0]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.20.1...v0.21.0
[0.20.1]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.20.0...v0.20.1
[0.20.0]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.19.0...v0.20.0
[0.19.0]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.18.0...v0.19.0
[0.18.0]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.17.0...v0.18.0
[0.17.0]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.16.0...v0.17.0
[0.16.0]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.15.0...v0.16.0
[0.15.0]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.14.0...v0.15.0
[0.14.0]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.13.1...v0.14.0
[0.13.1]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.13.0...v0.13.1
[0.13.0]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.12.0...v0.13.0
[0.12.0]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.11.0...v0.12.0
[0.11.0]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.9.1...v0.10.0
[0.9.1]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/ProfessionalWiki/MediaWiki-MCP-Server/compare/v0.6.5...v0.7.0
