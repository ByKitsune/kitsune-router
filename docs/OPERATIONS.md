# Operate Kitsune Router

Version 1.1.1 runs the production gateway on Bun with native SQLite. New managed relays can follow the gateway’s built-in provider endpoint catalog. [Upgrade and installation](INSTALLATION.md) · [1.1.1 release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1)

Kitsune Router is a provider-neutral, local-first gateway maintained/sponsored by [ByKitsune](https://bykitsune.com), not a bundled hosted inference subscription. You control accounts, routing and exposure.

## Protect state

- Use an absolute `DATA_DIR`. Default paths are `~/.kitsune-router` or `%APPDATA%\kitsune-router`; containers default to `/app/data`. For a supported custom container path, mount the same existing volume at that exact effective `DATA_DIR`.
- Stop the gateway, tray and MITM/tunnel helpers before backups or migration. Keep SQLite plus secrets, machine identity, auth keys and certificates. A config export is not a complete backup.
- Keep owner-only permissions where supported. Do not use broad `chmod 755`, delete ownership locks blindly, raw-copy a live database, or replace a whole directory on top of active state.
- Keep operator secrets stable. `.env.example` documents current `KITSUNE_ROUTER_*` settings; unprefixed `JWT_SECRET`, `API_KEY_SECRET`, `MACHINE_ID_SALT` and `DATA_DIR` retain their meanings.
- Migration verifies copied state and keeps the source; existing destinations are never overwritten. Read [MIGRATION.md](MIGRATION.md) before resolving an ambiguous/busy/damaged source or attempting rollback. Existing encryption derivation constants and certificate subjects are intentionally retained.

For measured usage-admission limits, queue drain times and the workload used for each figure, see the [native SQLite capacity report](audit/2026-12-04-native-sqlite-capacity.md).

### Automatic schema updates

The current source upgrades SQLite to **schema 8**. Stop every writer before upgrading. Allow time and disk space for a verified backup, conversion of usage records and the new key-ID index. Keys in usage history, daily summaries and queued receipts become masked labels and non-secret identifiers. The configuration and old backups still contain credentials. Keep the same absolute `DATA_DIR` and installation secrets. Startup preserves dated pricing observations, original legacy files, overrides and settled charges. [Migration and rollback](MIGRATION.md#sqlite-schema-upgrades)

Integrity checks run before mutation. Schema changes require a verified pre-change
backup. Startup stops if it cannot create that backup. Keep a separately verified
full-state backup, including auth keys/certificates. Fresh legacy JSON import
refuses invalid/unreadable sources before stamping its one-time marker. Preserve
and repair that source, then retry; an adapter initialization failure no longer
requires restarting the process after the prerequisite has been repaired.

See the [deep stability audit](audit/2026-11-17-deep-stability-audit.md) for actual
old-schema upgrade, retained-data, backup and query-plan verification boundaries.

Valid historical timestamps with an explicit zone are adapted for indexed UTC
queries automatically, with the original changed literal retained in nullable
`sourceTimestamp`. Invalid/missing/zone-unknown values remain stored, excluded
from date-window matches rather than guessed. Existing daily totals, monetary
history and frozen quotes are not repriced. The migration is paged for large
histories; it does not require loading complete request payloads.

## Source repository and upstream updates

Kitsune tracks `origin/master`. Configure the two comparison remotes once in a fresh clone. Remote names are local Git configuration. [Kitsune](https://github.com/ByKitsune/kitsune-router) · [9Router](https://github.com/decolua/9router) · [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)

```bash
git remote add --no-tags 9router https://github.com/decolua/9router.git
git remote add --no-tags cliproxyapi https://github.com/router-for-me/CLIProxyAPI.git
```

Refresh upstream branch references and inspect recent changes with:

```bash
git fetch --multiple --jobs=2 9router cliproxyapi
git log -20 --oneline 9router/master
git log -20 --oneline cliproxyapi/main
git log --oneline cliproxyapi/main..cliproxyapi/dev
```

Inspect an individual change with `git show <commit>`. For compatible changes,
run `git cherry-pick -x <commit>` on a working branch to preserve the source SHA.
CLIProxyAPI implements its gateway in Go. For protocol fixes, port the behavior
to the corresponding Kitsune handler, exercise the relevant public route and
cite the source SHA in the commit or audit. The December audit includes examples
of both released changes and open PRs. [Upstream audit](audit/2026-12-03-upstream-followup.md)

Keep the deployed service's existing absolute `DATA_DIR` and secrets when preparing an upgrade. Never replace or merge an existing active database with a legacy directory just to align names. Back up and verify all state during a planned maintenance window before changing the deployment or moving data; see [MIGRATION.md](MIGRATION.md).

## Local and remote access

The dashboard and API share port **20128**.

For a fresh checkout, provision a stable `JWT_SECRET` of at least 32 characters before starting the development server. The CLI generates secrets for its own launch path. Existing installations must keep their effective secrets and absolute `DATA_DIR`. [Source installation](INSTALLATION.md#source-checkout) · [Migration](MIGRATION.md)

From the checkout root, start the Bun development server on loopback with the private environment file you prepared.

```bash
bun --env-file=/absolute/private/kitsune-router.source.env run dev --hostname 127.0.0.1
```

Keep the runtime file outside the checkout when building a standalone server.
Bun reads it as data and expands unescaped `$NAME` references. Export values
that contain literal dollar signs before starting. The source guide also covers
production startup and Node.js compatibility. [Source installation](INSTALLATION.md#source-checkout)

Local-first describes state/control, not a firewall guarantee. The launcher can bind to all interfaces by default; use `kitsune-router --host 127.0.0.1` for local-only access and review actual listeners. For source deployments use their supported bind settings and network policy.

Before exposure, set a strong initial password, configure gateway API keys, and use authenticated HTTPS. Place a reverse proxy on the reviewed trust boundary. Append the actual peer to `X-Forwarded-For` rather than forwarding a client-controlled value verbatim; untrusted `x-kitsune-router-*` fields are not authority. Disable proxy buffering for SSE, choose bounded timeouts/body sizes, and do not publish optional Headroom/MITM control services to the Internet. Inspect current source proxy/auth behavior; a historical audit is not a live security certification.

Disabling **Require login** applies to direct loopback dashboard traffic through the bundled server. Remote dashboard pages and management APIs still require authentication. Turning off dashboard access through a configured tunnel also blocks login, SSO, and management endpoints on that tunnel hostname. The model APIs keep their separate gateway authentication.

Sign in to change the protected dashboard policy and proxy settings. Profile backup or restore also requires the dashboard password and an active gateway API key. After restoring a backup, sign in again to use the restored database. Keep downloaded backups private because they include stored credentials. [Dashboard administration](audit/2026-12-07-dashboard-administration.md)

The standalone HTTP listener rejects uploads over 128 MiB by default and limits encoded inference uploads to 32 MiB. A declared oversized body is rejected before Next.js dispatch. Streamed uploads are counted without adding another copy of the body, and the default absolute body-read deadline is 30 seconds. `KITSUNE_ROUTER_HTTP_MAX_BODY_BYTES` accepts 1–536,870,912 bytes and `KITSUNE_ROUTER_HTTP_BODY_DEADLINE_MS` accepts 100–120,000 milliseconds. Next.js and route-specific decoding may enforce lower limits. Configure equivalent request size and upload time limits on ingress proxies, especially when they buffer a request before forwarding it.

The bundled server downgrades legacy h2c upgrades to HTTP/1.1. This path defaults to a 16 MiB request body and a 30-second absolute body-read deadline, with a shared 64 MiB in-flight reservation per listener. Operators can adjust `KITSUNE_ROUTER_H2C_MAX_BODY_BYTES` and `KITSUNE_ROUTER_H2C_READ_DEADLINE_MS` within 1–67,108,864 bytes and 100–120,000 milliseconds. The standalone body size cap also applies to h2c.

Token Saver includes JavaScript RTK filters based on `v1.2.1` with selected `v1.3.0` fixes, plus Caveman `v5.1.0` and Ponytail `v5.4.0` prompt projections. Optional PXPIPE installation and repair use `pxpipe-proxy@0.18.4`. Managed Headroom uses `v0.46.0` in a local Python environment or the optional Docker sidecar. In **Setup**, use **Update Headroom** for an older managed profile, then restart the proxy. [Docker sidecar](../DOCKER.md#optional-headroom-sidecar) · [Component release review](audit/2026-12-12-token-saver-components.md)

For a local installation, open **Token Saver → Setup → Install managed Headroom**. The installer requires Python 3.11 or newer with `venv` support and creates an isolated environment under `DATA_DIR/headroom`. Add or remove compression extras in the managed profile, then restart Headroom to use the selected environment. Kitsune retains the prepared profile environments for reuse, including the previous one while a running proxy may still need it. Existing externally installed Headroom remains usable and its packages stay under the operator's package manager.

## Health and model discovery

```bash
curl http://localhost:20128/api/health
curl http://localhost:20128/v1/models \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY"
```

Health can fail with 503 when storage is unavailable. A catalog rebuild can query up to four live providers concurrently per process. The published order does not depend on which probe finishes first. Ordinary discovery and cancelable interactive requests share matching reads separately. An explicit refresh or configured proxy uses a separate request. Admission limits can reject excess work rather than publish an incomplete list. Neither health nor discovery proves entitlement. Inspect the installed `/api/metrics` output and its current authentication policy before writing alerts; historical metric names may differ. Do not apply `rate()`/`increase()` to rolling-window snapshots. Alert on storage failure, positive reauthentication counts and scoped latency samples, keeping unknown prices separate from complete costs.

The startup scheduler and manual models.dev refresh share one active fetch per process and catalog path. Manual refresh joins a refresh already in progress, and shutdown cancels the shared job. [OmniRoute #22427](https://github.com/cheaper-inference/OmniRoute/issues/22427)

The bundled models.dev snapshot compares exact provider products and model IDs. Its compatible text-token estimates have a 24-hour observation window. New validated refreshes append observations to SQLite. Historical usage retains the tariff recorded at acceptance. Public API, Codex and ChatGPT plan pricing remain separate. [Catalog and pricing review](audit/2026-12-22-model-pricing.md)

Usage Overview also estimates recorded requests at the rates available now. The comparison uses the latest catalog observations and saved overrides, then applies the original request's delivered tier, token counts and cache counters. It rechecks prices while the dashboard is open. The comparison uses individual request histories because a daily legacy total cannot establish each request's tier or token thresholds. Incomplete quotes remain unknown. Recorded cost and provider-reported charges stay available separately. The authenticated `/api/usage/current-pricing` endpoint supports `today`, `24h`, `7d`, `30d`, `60d` and `all` through its `period` query parameter.

## Per-key usage reports

Open **Endpoint → API Keys → Show usage** to see today, 30 days and all retained history for each key. The **Key ID** is the identifier to use in filters. It is not the secret key you send to `/v1`. Keep the dashboard cookie jar private. Use a signed-in dashboard session or the local CLI's `x-kitsune-router-cli-token`, not an inference bearer key, for these management calls.

```bash
gateway=http://127.0.0.1:20128
curl -fsS -b "$COOKIE_JAR" "$gateway/api/usage/keys?period=7d"
curl -fsS -b "$COOKIE_JAR" --get "$gateway/api/usage/stats" \
  --data-urlencode "period=30d" --data-urlencode "keyId=$key_id"
```

`GET /api/usage/keys` returns a `period` and a `keys` array. Each row has `keyId`, `keyName`, `requests`, `promptTokens`, `completionTokens`, `cost` and `lastUsed`. Add `keyId` to either URL to filter by one current key. An unknown ID returns 404. Invalid or repeated filters return 400. Authentication runs before lookup. The default period is `7d`; `today`, `7d`, `30d` and `60d` use calendar days in the server's time zone, `24h` is a rolling window and `all` has no lower cutoff.

For the dashboard's three windows in one request, use `/api/usage/keys?view=summary` without `period`. These reports use retained, attributable requests, not legacy daily totals. Zero requests and a zero cost differ from an incomplete cost (`null`). Costs are recorded estimates, not a provider invoice. [Upstream usage request](https://github.com/decolua/9router/pull/6184) · [Report examples request](https://github.com/decolua/9router/issues/6228)

## Opt-in route headers

Set `KITSUNE_ROUTER_ROUTE_HEADERS=1` and restart only if every inference client may see routing names. Successful Chat, Messages and Responses requests can include `x-kitsune-router-provider` (alias or configured prefix), `x-kitsune-router-model` (selected route, not proof of the upstream's wire ID), `x-kitsune-router-combo` (outer combo, when applicable) and `x-kitsune-router-attempts`. Names that are unsafe in headers are omitted. The count includes account attempts and Fusion seats started by the chat router, not internal HTTP retries or token refreshes. An SSE response reports the selected route when its headers are sent, not a guarantee the stream will finish. The default is off. [Upstream routing diagnostics](https://github.com/decolua/9router/pull/5313)

## Limit retries and reserve account quota

**Profile → Routing Strategy → Chat attempt limits** sets the maximum number of account selections and the time allowed to start new attempts per model. Provider and combo limits apply together. Disable transient retries in the same editor for faster failover. Active responses keep streaming.

**Providers → Codex or Claude Code → Edit → Account usage limits** sets separate percentages of usage for five-hour and weekly windows. Empty fields leave the corresponding window unrestricted. At 50%, the router stops selecting that account once a fresh observation shows half the allowance used. The router also skips capped accounts when it cannot verify the configured windows. An unavailable usage endpoint can therefore prevent routing. Concurrent requests and delayed provider reports can exceed the observed threshold. Background auto-ping skips capped accounts.

Both settings are optional. Auto-ping checks up to four eligible accounts at a time. Simultaneous quota selectors can share an observation, but one caller's cancellation does not cancel a sibling. Claude, Codex and OpenRouter quota reads reject incomplete or oversized responses rather than treating missing counters as available quota. [Examples, API payloads and limitations](audit/2026-12-22-reliability.md)

## Managing large connection pools

Provider connections display up to 40 rows per page. Priority arrows use the order of the whole pool, including paused accounts, so an account at a page boundary can move to the adjacent page. If another operator moved either neighbor first, the dashboard refreshes the order instead of replaying the move against a different account. Check the refreshed positions before trying again. Pagination bounds the displayed rows, not the size of the initial account list.

## Quota Tracker and Codex reset credits

**Hide connection** removes a row from this browser's Quota Tracker, including refreshes and bulk actions. Open **Hidden connections** to restore it. Hiding is not deactivation: the router and background auto-ping can still use the account. If local storage is blocked, the preference lasts only until you leave the page. [Upstream request](https://github.com/decolua/9router/pull/6258)

Using a Codex reset credit is irreversible. On confirmation the router reads the account's credit list and targets the usable credit that expires first. An unavailable list, missing credit ID or expired selection does not authorize a default or substitute credit. Workers sharing one local SQLite database reject overlapping actions for the same connection or workspace. Without workspace metadata, distinct connections can only be matched by an identical access token. This local lock cannot establish whether a remote operation completed. If the outcome is uncertain, check the account's current usage and credit list before deciding whether to try again. [Upstream request](https://github.com/decolua/9router/issues/6088)

## Image references

Antigravity accepts up to 16 reference images. Each decoded reference is
limited to 10 MiB and the combined limit is 32 MiB. Antigravity and Cloudflare
AI fetch independent references in input order with at most three downloads
in progress per request. A failed download or client cancellation stops the
remaining downloads before generation. Use inline data when an account proxy
prevents a direct, address-validated download. Cloudflare multipart routes
reject unsupported references instead of silently generating from text alone.

## Diagnose safely

### Codex image requests

Use `cx/gpt-image-2` for the native Codex Images route. Existing
`cx/gpt-5.5-image`, `cx/gpt-5.4-image` and `cx/gpt-5.3-image` are explicit gateway
aliases to that image model. They no longer submit a text model to Responses,
and saved routes need no destructive database rewrite.

```bash
curl http://localhost:20128/v1/images/generations \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY" \
  -d '{"model":"cx/gpt-image-2","prompt":"A small red square","n":1,"size":"auto","quality":"auto","background":"auto","output_format":"png"}'
```

The gateway sends generation/edit JSON to the native Codex Images endpoints
using the selected account's existing proof. Reference images use the edit
endpoint and retain guarded remote-input rules. Client `Accept:
text/event-stream` can receive a final `done` event; it does not make the native
upstream JSON request a Responses-tool stream. Account/model entitlement errors
remain terminal, without a guessed alternative model or automatic paid replay.
Exact image usage is recorded and returned when reported. JSON and SSE `done`
payloads carry `usage`. Binary responses expose `X-Usage-Prompt-Tokens`,
`X-Usage-Completion-Tokens` and `X-Usage-Total-Tokens` when counts are available.
For legacy Responses streams, those counts describe the wrapping Responses call.
They cannot establish how much image quota the account consumed.

Old recipes may retain `image_detail` as a deprecated compatibility hint; the
native Images request does not forward it or use it to change image processing.
The dashboard omits that control and hidden fields. Binary output is for one
image; `n > 1` with binary delivery is refused before any generation is submitted.
OpenAI GPT Image 2/2.5 routes also retain applicable native image controls instead
of dropping them from the outgoing request. Native Codex GIF output is accepted,
while non-null `frame_count` and `frame_duration_ms` are unsupported and rejected
before image submission. Use `image` or `images` for references. An invalid
reference or an unsupported `reference_images` field fails before submission.
An existing proactive credential check may precede adapter input validation.

The source contract does not prove availability for every account or rollout.
Inspect the real sanitized provider diagnostic and account feature access rather
than assuming a gateway alias grants entitlement.

The Codex request identity pin is official stable `rust-v0.170.0` (`codex_cli_rs/0.170.0`). It supplies `User-Agent`, `version`, and the `/models?client_version` gate, plus the native image header builder. Prompt-cache TTLs (`30m`, `12h`), encrypted reasoning continuity, Responses tool declarations, web-search capability, and image input remain separate contracts; do not infer them from the client version or add undocumented headers/signatures.

The [November 17 source audit](audit/2026-11-17-dependency-runtime-audit.md) records
new bounded OAuth/SQLite work and video response/cancellation handling. OAuth
`TOKEN_REFRESH_CAPACITY_EXCEEDED` is transient capacity backpressure for new
grants, not evidence that an account needs reauthentication. Let active refreshes
settle before retrying; do not rotate credentials as a cache troubleshooting step.

Video submission can create a billable job even when its response is interrupted.
A malformed/truncated successful response is an upstream error, not an empty
success; do not automatically resubmit it or switch accounts. Retain a caller's
idempotency key and use the returned job ID to poll when available. Successful
video metadata is capped at 1 MiB, error diagnostics at 8 KiB, and
`VIDEO_FETCH_TIMEOUT_MS` defaults to 120,000 ms inside the video core across its
authorization-refresh retry, fetch and body work. Application proactive refresh
precedes that timer and observes caller cancellation; it is not included in a
single 120-second application-wide bound.
Caller cancellation remains terminal and does not mark a provider account unhealthy.

Media operations carry the selected account's routing policy explicitly through
STT/TTS/image requests and polls. This does not make every guarded operation
proxy-capable: dedicated search, web fetch and remote HTTP image input must keep
their pinned-DNS, private-address and redirect checks. When the configured
account proxy/relay cannot preserve those checks, the operation fails closed
before authenticated dispatch. Inline/data-URI image input does not need a remote
image fetch. Do not interpret this local transport limitation as invalid provider
credentials or expect an automatic direct/account fallback around the policy.
Remote/generated image asset reads retain the secure image helper's size, type,
DNS and address restrictions.

Compatible provider nodes use an absolute HTTP(S) base URL with the route prefix
in its path, such as `http://localhost:11434/v1`. Configure authentication in
the connection fields. Query strings, fragments and URL user information are
rejected on save and before requests, including for previously stored nodes.
Correct those saved values in the dashboard to resume routing. Saved compatible
catalog checks use the configured account transport with a ten-second deadline
and an 8 MiB response limit, and refuse redirects.

### Network workspace and managed relays

Under **Dashboard → Proxy pools → Deploy relay**, select Cloudflare, Deno or
Vercel. Choose the destinations the relay can reach.

| Relay destinations | What to enter |
| --- | --- |
| **Provider catalog (automatic)** | Leave **Additional HTTPS origins** empty for services in Kitsune's built-in endpoint catalog. Kitsune selects the origin for each request, including known inference and OAuth refresh hosts. Add up to 32 exact origins for tenant-specific, regional or custom endpoints that the catalog does not cover. |
| **Custom origins only** | Enter 1–32 exact origins, separated by commas. Include any separate refresh, usage or model-discovery hosts your connection uses. For example, a Codex connection uses `https://chatgpt.com, https://auth.openai.com`. |

Use the upstream's public HTTPS origin, such as `https://api.openai.com` for
OpenAI's API or `https://api.anthropic.com` for Anthropic's API. Omit paths,
query strings and custom ports. Each entry covers the paths on that exact
hostname. Add each required subdomain separately. The relay refuses redirects.
In automatic mode the gateway authorizes each catalog request for its method,
origin and path. Updating the gateway's bundled catalog can therefore add
supported provider hosts to an existing automatic relay.
Cursor's native HTTP/2 agent and Ollama Local embeddings reject managed relay
routing. Their connection checks retain the transport requirements of each
provider.

Use **Test proxy** to check a pool before assigning it to a provider
connection. For managed relays, a passing check measures the authenticated
round trip between Kitsune and the relay. Check the provider connection
separately to verify its credentials and route. The dashboard displays the
last completed diagnostic and its duration. Running a check preserves the
operator's enable/disable setting. The bulk action lets the operator disable
enabled pools with a completed, failed check.

If Kitsune reports a relay destination rejection, check the destination list.
A relay authentication error means the configured pool and deployed relay
credentials need to match. Kitsune can identify these configuration failures
before charging them against provider account health. A provider can also
deny a request with HTTP 403. On an older relay, a bare 403 alone cannot
identify who rejected the request. Successful token refresh verifies the
refresh endpoint only. A Codex HTTP 400 that explicitly says the model is
unsupported for the ChatGPT account calls for a model available to that account.

The templates stream HTTP uploads and responses, including SSE. Their upload
ceiling is 32 MiB and the five-minute deadline includes reading the final
response bytes. Hosting limits can be lower. Vercel Edge accepts requests up
to 4.5 MB and requires a response to begin within 25 seconds. A provider's
429 and `Retry-After` are available to Kitsune over the relay.
[Platform limits and local streaming measurements](audit/2026-12-03-network-workspace.md)

Relays deployed with Kitsune 1.1.0 keep their original allowlist when the
gateway is upgraded. To switch to automatic destinations, deploy a new relay
under a new name, test the pool, assign a provider connection to it and check
that connection. Move the remaining assignments before retiring the previous
deployment in the cloud console. Use the same migration steps to change the
explicit origins embedded in a deployment. If deployment times out, inspect its
state in the hosting dashboard before creating another one.

The optional Compose Headroom host mapping is `127.0.0.1:8787:8787`; its internal
Docker URL remains `http://headroom:8787`. Keep the unauthenticated helper on the
reviewed host/network boundary rather than publishing it remotely. If a native
tray fails readiness, the source launcher keeps the gateway available and refuses
Hide; inspect the tray startup error instead of assuming an invisible icon is
working. Native desktop behavior still needs verification on the target OS.

| Symptom | Check |
| --- | --- |
| Port in use | Identify the owning process; stop it gracefully or select a distinct port/state. Avoid broad `pkill` and `kill -9` recipes. |
| Empty dashboard after upgrade | Check the absolute `DATA_DIR` and mounted volume before creating accounts; don't delete either state directory. |
| Migration refuses startup | Stop the old source/helpers, inspect permissions/integrity and source selection. Do not bypass verification or remove locks without confirming ownership. |
| 401 | Use an issued gateway key for clients; reconnect an upstream only when its own credentials require it. |
| 404/410 | Check the exact enabled route and scheduled retirement; don't infer global retirement from one account's denial. |
| 429/503 | Respect `Retry-After`, quota/reset scope, provider terms and cancellation. Adding accounts or proxies is not permission to evade limits. |
| Unsupported parameter/document | Choose a supporting route or change the request explicitly; don't silently drop user intent. |
| Unknown cost | Inspect known subtotal/unpriced counts and upstream billing. Unknown is not free; API reference tariffs are not subscription invoices. |

### Logging bounds and sharing

Use `LOG_LEVEL=INFO` for normal request summaries, `WARN` for warnings and
errors or `ERROR` for failures only. `DEBUG` includes detailed request and
stream diagnostics. The request logger writes warnings and failures to stderr.
The live console in **Dashboard → Console log** labels entries by severity.
Scroll up to read an earlier entry and scroll back to the bottom to follow new
lines. The connection indicator shows when live updates are interrupted.

After server instrumentation starts, console output and dashboard history both
use the bounded formatter. It redacts recognized credentials, URL user info,
fragments and structured payload fields. Console history retains at most 200
lines and 512 KiB, with an 8 KiB formatted-line cap. Reconnecting sends the
current snapshot followed by new lines. Clearing the console also clears pending
replay. The server drops a slow stream so it can reconnect to current history.

Opt-in request diagnostics use the resolved `DATA_DIR/logs` and store metadata.
New appended stream/error files stop at 64 KiB and count dropped records.
Queued writes are grouped per file.

Request details reject invalid dates, reversed ranges and unsafe paging; page
size is bounded to 100. Empty/unknown usage and failed durable acceptance retain
their existing accounting meanings. Logs are best-effort telemetry, not the
durable billing ledger.

Historical request-log sessions remain operator-managed; this source change
does not silently delete their directories. Existing MITM dump cleanup is
restricted to recognized managed metadata files, retaining operator files,
directories and links. Redaction is not encryption or a guarantee about arbitrary
third-party captures. Keep logs/state private, enable diagnostics deliberately,
and share only version, source SHA, sanitized model/error and reproduction steps
in [issues](https://github.com/ByKitsune/kitsune-router/issues).

Inbound request limits remain process-local. At tracking capacity, new caller
identities share a bounded overflow window while active caller budgets remain
intact. A 429 during a high-cardinality flood can therefore affect a new caller;
respect `Retry-After` rather than rotating identities to evade it.

## Upgrades and verification

Preserve the effective data directory and installation secrets when upgrading to 1.1.1. [Installation](INSTALLATION.md) · [Docker](../DOCKER.md) · [1.1.1 release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1)

### Recover an accepted npm upload

If the release workflow uploaded a package and then timed out waiting for npm, record its run ID and stable tag. GitHub Actions retains the original package under `npm-release-<version>-<commit>`. The normal publication workflow allows about two hours for registry metadata to become visible.

From the default branch, dispatch the [npm release recovery workflow](../.github/workflows/npm-release-recovery.yml) with the stable tag and the original release run ID. Recovery verifies the tagged commit, its CI results and the archived package before publishing the versioned GitHub Release assets. While registry confirmation is pending, the release notes identify GitHub as the available download.

Recovery compares the public npm tarball to the original package before promoting `latest`. A newer release keeps its existing tag. If GitHub reports a conflicting asset or npm serves different bytes, inspect the run and the archived artifact before taking further action.

**Historical 1.0.2 distribution readback:**

**1.0.2 source verified; container published privately; npm blocked.** Runtime tag stays at `65c8b97d783becab3f1e1210d2ab9ce67992e13b` (9,041 passed, 100 skipped, zero failures). Recovery `40485038668` published and promoted GHCR, with independent authenticated digest/provenance/SPDX readback and published-image smoke passed. The package remains private at last read; owner-selected Public visibility is not confirmed and anonymous grants return HTTP 401. Keep both independently smoke-tested npm tarballs distinct from the container; npm acceptance/readback remains blocked. Preserve all immutable tags. See [distribution evidence](CHANGELOG_v1.0.2.md), [installation](INSTALLATION.md) and [Docker](../DOCKER.md) for authorized access and digest pinning.

Production ownership checks still fail closed for unreadable same-UID state. On restricted Linux, stop and back up the old installation and keep it in place with explicit `DATA_DIR` (no relocation), or obtain privileged ownership review. Do not ignore permission errors or remove locks to force migration. Bounded Linux evidence is not general non-root support; native Windows/macOS migration is unverified.

This docs pass ran no expensive build/test or live-provider check. The source checks cited above were recorded separately; archived audit counts retain their original scope. Rollback means stopping the new writer and returning to original state; post-migration writes are not automatically merged back.

### Publication recovery without moving the tag

The authorized recovery kept release source **`65c8b97d783becab3f1e1210d2ab9ce67992e13b`** separate from tooling. After PR #4 merged, [run 40485038668](https://github.com/ByKitsune/kitsune-router/actions/runs/40485038668) used tooling **`802c61bfcf3c6e23efc6643ce429b7f188caeeaa`**, passed the exact runtime gate (9,041 passed, 100 skipped, zero failures), built/pushed, verified revision labels/SLSA v1/SPDX and promoted `latest`. Both tags have authenticated index digest **`sha256:7abd76eee998d516020cbe015e6989394085dbfc7c330559e945a2c21494d45b`**, with no overwrite of the versioned artifact. Independent registry-image smoke verified all 16 compressed layers/rootfs diff hashes and six real SSH start/restart scenarios, healthy at 1.0.2 with stable mode-0600 keys. Tooling counts are not runtime counts; this is not a tag move, version bump or production deployment.

Earlier failures stay recorded: GHCR `40469972099` passed gates/login but stopped before build/push when preflight misclassified `not found`; authenticated readback then showed HTTP 404 / `MANIFEST_UNKNOWN` and an empty inventory. First recovery `40483141695` failed before registry work because caller `GITHUB_SHA` identified tooling rather than runtime. Explicit API source verification, not an environment substitution, fixed that context error. Successful recovery does not erase either earlier failure.

#### Private publication and pending Public visibility

The [GitHub container package](https://github.com/orgs/ByKitsune/packages/container/package/kitsune-router), ID `16308407`, remains **private** at last read. The owner selected making it Public, but completion is not confirmed and anonymous grants still return **HTTP 401**. Authorized private readers can use the digest in [Docker](../DOCKER.md); anonymous users must wait for confirmed Public visibility and unauthenticated registry readback. The official REST API has no supported visibility write for this operation: the owner must complete it in the package-settings web UI. Never treat a selected intention, an authenticated pull or a successful smoke as anonymous availability.

npm run `40469972263` passed source/docs/pack gates but publish was denied with **E403**: `Two-factor authentication or granular access token with bypass 2fa enabled is required to publish packages.` The user prefers to replace the limited granular `NPM_TOKEN` directly in GitHub's Actions-secret UI; completion is **not confirmed**. Do not request the token in chat or put it in source/logs. After confirmation, retain original-artifact and provenance guards and require accepted publication/readback. Do not infer this cause for the truncated 1.0.1 npm logs.

No GitHub Release 1.0.2 was created; the existing Create GitHub Release step was not reached after npm failed. Do not collect OTPs or change two-factor policy. The docs preview still serves source `74583402` / deployment `d3544c04`, not a fresh 1.0.2 deployment. See the main-owned [rebranding ledger](REBRANDING.md) for subsequent visibility/npm evidence; authenticated container publication/readback/smoke is complete, anonymous access and npm publication are not. No production deployment occurred.
