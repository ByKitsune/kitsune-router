# Operate Kitsune Router

The [1.1.2 release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) runs the gateway on Bun with native SQLite. This guide also covers [reliability changes](audit/2026-12-25-upstream-reliability.md) and the [December 28 source changes](audit/2026-12-28-upstream-reconciliation.md) on `master` after that tag. Check the installed commit before relying on a new control. [Installation and upgrades](INSTALLATION.md)

Kitsune Router is a provider-neutral, local-first gateway maintained/sponsored by [ByKitsune](https://bykitsune.com), not a bundled hosted inference subscription. You control accounts, routing and exposure.

## Protect state

- Use an absolute `DATA_DIR`. Default paths are `~/.kitsune-router` or `%APPDATA%\kitsune-router`; containers default to `/app/data`. For a supported custom container path, mount the same existing volume at that exact effective `DATA_DIR`.
- Stop the gateway, tray and MITM/tunnel helpers before backups or migration. Keep SQLite plus secrets, machine identity, auth keys and certificates. In particular, a saved v2 MITM password needs the matching `DATA_DIR/auth/mitm-password.key`. A config export is not a complete backup.
- Keep owner-only permissions where supported. Do not use broad `chmod 755`, delete ownership locks blindly, raw-copy a live database, or replace a whole directory on top of active state.
- Keep operator secrets stable. `.env.example` documents current `KITSUNE_ROUTER_*` settings; unprefixed `JWT_SECRET`, `API_KEY_SECRET`, `MACHINE_ID_SALT` and `DATA_DIR` retain their meanings.
- Migration verifies copied state and keeps the source; existing destinations are never overwritten. Read [MIGRATION.md](MIGRATION.md) before resolving an ambiguous/busy/damaged source or attempting rollback. Existing encryption derivation constants and certificate subjects are intentionally retained.

Usage recording has its own per-process admission limits. Active and waiting events share `USAGE_ADMISSION_MAX_EVENTS` (default 4,096, maximum 100,000) and `USAGE_ADMISSION_MAX_BYTES` (default 16 MiB, maximum 128 MiB of serialized input). `USAGE_ACCEPT_BUSY` means the gateway could not accept that receipt. It does **not** mean the provider did no work. Keep the request ID and check storage, queue depth and provider history before sending another request. [Measured admission and drain times](audit/2026-12-04-native-sqlite-capacity.md)

### Automatic schema updates

The current target remains **schema 8, migration ledger 5**. The December 28 changes require no new conversion. When upgrading older state, stop every writer and allow time and disk space for a verified backup, conversion of usage records and the key-ID index. Keys in usage history, daily summaries and queued receipts become masked labels and non-secret identifiers. The configuration and old backups still contain credentials. Keep the same absolute `DATA_DIR` and installation secrets. Startup preserves dated pricing observations, original legacy files, overrides and settled charges. [Migration and rollback](MIGRATION.md#sqlite-schema-upgrades)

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
of both released changes and open PRs. [Original audit](audit/2026-12-03-upstream-followup.md) · [Two-tracker evidence](audit/2026-12-25-upstream-reliability.md#scope-and-counts)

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
production startup and migration to Bun. [Source installation](INSTALLATION.md#source-checkout)

Local-first describes state/control, not a firewall guarantee. The launcher can bind to all interfaces by default; use `kitsune-router --host 127.0.0.1` for local-only access and review actual listeners. For source deployments use their supported bind settings and network policy.

Before exposure, set a strong initial password, configure gateway API keys and use authenticated HTTPS. A trusted loopback reverse proxy must append the actual peer to `X-Forwarded-For`. The bundled server accepts only a valid rightmost address from that hop. A lone `X-Real-IP` or a client-supplied `x-kitsune-router-*` peer marker is not authority. Disable proxy buffering for SSE, choose bounded timeouts/body sizes, and do not publish optional Headroom/MITM control services to the Internet. Inspect the deployed proxy and authentication policy; a historical audit is not a live security certification.

Disabling **Require login** applies to direct loopback dashboard traffic through the bundled server. Remote dashboard pages and management APIs still require authentication. Turning off dashboard access through a configured tunnel also blocks login, SSO, and management endpoints on that tunnel hostname. The model APIs keep their separate gateway authentication.

Sign in to change the protected dashboard policy and proxy settings. Profile backup or restore also requires the dashboard password and an active gateway API key. After restoring a backup, sign in again to use the restored database. Keep downloaded backups private because they include stored credentials. [Dashboard administration](audit/2026-12-07-dashboard-administration.md)

## Transport budgets

Change the setting for the stage that actually timed out. Restart after changing the process environment. The [environment reference](../.env.example) lists the complete limits.

| Stage | Control on current source | Interpretation |
| --- | --- | --- |
| Client idle between requests | `KITSUNE_ROUTER_HTTP_KEEP_ALIVE_MS` | 65,000 ms by default, range 1,000–600,000. This does not limit a running response. |
| Upstream connection | `UPSTREAM_CONNECT_TIMEOUT_MS` | 10,000 ms by default, including applicable proxy tunnel setup. |
| Simultaneous cold connections | `KITSUNE_ROUTER_MAX_CONNECTING_PER_ORIGIN` | Optional. No larger than the connection pool. An established stream releases the dial slot but still occupies a connection. |
| Upstream headers | `FETCH_CONNECT_TIMEOUT_MS` | 60,000 ms by default. Separate overrides for a streaming wire request and MiniMax Code use `KITSUNE_ROUTER_STREAM_HEADERS_TIMEOUT_MS` and `KITSUNE_ROUTER_MINIMAX_CODE_HEADERS_TIMEOUT_MS`. An explicit provider timeout wins. |
| Before Chat or Google SSE headers | `KITSUNE_ROUTER_STREAM_PREFLIGHT_MS` | Off at 0 (default), capped at 1,000 ms. Inspect a bounded prefix for an empty reply or explicit failure before committing HTTP 200. This can delay the first event. |
| Streaming body | `STREAM_FIRST_CHUNK_TIMEOUT_MS`, `STREAM_STALL_TIMEOUT_MS` | Defaults of 200,000 and 360,000 ms. These are not a single deadline for the whole conversation. |
| Buffered Chat JSON | `KITSUNE_ROUTER_JSON_TIMEOUT_MS` | 360,000 ms after headers, with a 64 MiB decoded limit. A truncated, partial or invalid UTF-8 document is not a successful answer. |
| Managed shutdown | `KITSUNE_ROUTER_SHUTDOWN_DEADLINE_MS` | 15,000 ms for the drain and cleanup sequence. Allow at least five more seconds in Compose or the supervisor. |

A client or ingress timeout cannot establish whether the provider already accepted a POST. Even with preflight enabled, a stream can fail after HTTP 200. Read its terminal event. If an answer, tool call or charge might exist, check its status before sending it again. A response with `x-should-retry: false` must not be replayed automatically, even if another field suggests a delay.

The standalone HTTP listener rejects uploads over 128 MiB by default and limits encoded inference uploads to 32 MiB. A declared oversized body is rejected before Next.js dispatch. Streamed uploads are counted without adding another copy of the body, and the default absolute body-read deadline is 30 seconds. `KITSUNE_ROUTER_HTTP_MAX_BODY_BYTES` accepts 1–536,870,912 bytes and `KITSUNE_ROUTER_HTTP_BODY_DEADLINE_MS` accepts 100–120,000 milliseconds. Next.js and route-specific decoding may enforce lower limits. Configure equivalent request size and upload time limits on ingress proxies, especially when they buffer a request before forwarding it.

Authenticated inference routes using the shared JSON reader accept one `Content-Encoding`: `identity`, `gzip`, `x-gzip` or `zstd` when available. The reader allows up to 32 MiB on the wire and 64 MiB expanded within 30 seconds, with an 8 MiB maximum zstd window. Individual routes can set lower limits. Unsupported or stacked encodings return 415, malformed compressed input returns 400 and a size or window violation returns 413.

To bound simultaneous uploads, set `KITSUNE_ROUTER_HTTP_MAX_IN_FLIGHT_BODY_BYTES` to a positive byte count on the standalone server. Zero or unset disables this additional limit. The process reserves declared bytes or counts chunks as they arrive, plus 8 MiB per zstd body or 256 KiB per gzip/x-gzip body. Reservations last until the response finishes or closes, including during streaming. A full budget returns 503 with `Retry-After: 1`. This is an admission limit, not a ceiling on process memory.

The bundled server downgrades legacy h2c upgrades to HTTP/1.1. This path defaults to a 16 MiB request body and a 30-second absolute body-read deadline, with a shared 64 MiB in-flight reservation per listener. Operators can adjust `KITSUNE_ROUTER_H2C_MAX_BODY_BYTES` and `KITSUNE_ROUTER_H2C_READ_DEADLINE_MS` within 1–67,108,864 bytes and 100–120,000 milliseconds. The standalone body size cap also applies to h2c.

## Token Saver scope

On current source, create an exclusion in **Token Saver**, name the rule, select the affected chat combos and choose the savers to skip. For example, skip Caveman and Ponytail for a structured-output evaluator without disabling RTK for the rest of the gateway. All matching rules apply, including outer and inner combo selections. A client opt-out still wins. Rules cannot turn on a disabled saver. Renaming a combo keeps its membership. If a rule changed elsewhere, reload and compare before saving again.

Inspect the destination before enabling a compression service: it can receive prompt and tool data. Only a trusted host operator may manage local helper processes and change the Headroom endpoint. Opening the dashboard does not authorize installation or a paid provider call. Stopping PXPIPE disables its compression path. A remote read-only view is not evidence that a local service is missing.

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

### Catalog and connection checks

A connection check tests a particular credential and route. **Test All** on saved compatible connections checks catalogs, not generations. A timeout, missing read permission, temporary overload or incomplete catalog can leave the result inconclusive. It does not clear an existing lock. A successful read does not prove that a model or speed is included in a plan.

**Test model**, an explicitly selected inference fallback and the Translator's **Send** action can submit real, billable input. The chat test in **Edit Connection** targets one eligible saved account and model, without trying a sibling account. Check the selected account and save edits first. A model denial is not a reason to try another gateway key.

Use the exact provider, service and model ID from discovery. Two keys can expose different models. For GitHub Copilot, endpoint support and capabilities are tied to the credential and network route that supplied them. A new discovery result cannot redirect a prepared request to an arbitrary URL. A private Vertex deployment must use the correct project, region and approved origin. The provider validation envelope is limited to 1 MiB, with a 64 KiB limit for a Vertex credential document.

A custom chat model on an OpenAI-compatible node can use Chat, Responses or **Match**. Match keeps the native API for Chat and Responses clients. Other clients keep the node default. This does not change the destination or credentials. Clear the override to restore the node default for that model.

When editing a combo, check the effective context, input and output limits separately. An unknown value is not an unlimited allowance. Renaming a route updates dependent combo members and named routing settings. If deletion is refused, check parent combos, judges and capability adapters first. On a 409, reload and compare the saved node or combo before editing again. Rearranging the combo list in your browser does not change fallback order.

### OpenCode rate limits

Check the route first. `oc/` selects Free, `ocg/` selects Go and `opencode-zen/` selects paid Zen. [Free chat requires an eligible OpenCode client](https://opencode.ai/docs/console/api/inference/#authentication). A dashboard **Test model** request is a separate conversation. To check an actual OpenCode session, select the same route in [OpenCode V2](INTEGRATIONS.md#opencode).

| Result | What to do |
| --- | --- |
| `free_usage_limit` | Wait for `Retry-After` if supplied. Kitsune shares this pause across Free models and relays. “No new request was sent upstream” means the gateway answered from its stored cooldown. Without a reset, the local pause is 30 seconds; the provider's reset time is unknown. |
| `inference_overloaded` | The service explicitly reported overload. The Free adapter allows up to eight sends including the original, with about 20 seconds of backoff in total. A provider deadline, cancellation or a shorter operator budget can end this earlier. |
| `rate_limit_exceeded` | The request was throttled. This alone does not identify a spent Free allowance. Check the request ID in the gateway logs and respect any retry time. |
| `free_limit_go_active` | The service reported an active subscription. Choose a covered Go model if you intend to use it. Kitsune does not switch billing products automatically. |
| `plan_usage_limit`, `model_budget_limit`, `workspace_budget_limit` | Check the Go allowance or the applicable Console spend limit. A working API key can still be out of quota. |

If a request encounters an OpenCode throttle and ends in HTTP 429, Kitsune returns `x-should-retry: false` so the CLI can stop its retry loop. This happens after any eligible independent combo routes have been considered. `Retry-After`, when present, still tells you when to start a new request.

**Test connection** reads [Go usage](https://opencode.ai/docs/console/go/#usage) or the [authenticated Console model list](https://opencode.ai/docs/console/api/models/#console-model-list). It sends no generation. A Zen service account needs Models Read permission. A successful read proves access to that endpoint only. Use **Test model** deliberately because it sends inference traffic.

## Per-key usage reports

Open **Usage → Select API key** to compare configured keys for the selected period. Choose a row to filter the breakdowns, chart and activity. **Endpoint → API Keys → Show usage** shows today, 30 days and all retained history together. Use the **Key ID** shown there or `keys[].keyId` from the first request below. This is a non-secret identifier. Names and masks can repeat. **Never put the `/v1` secret in a URL.**

**Access.** These are dashboard management requests. Sign in and use the session's `auth_token` cookie. The examples use `COOKIE_JAR`, an owner-only curl cookie file from a login to the same host. Use HTTPS off the gateway host. The local CLI can instead supply its valid `x-kitsune-router-cli-token` header. Keep both credentials private. An inference bearer key does not grant management access. If **Require login** is off, only a verified direct loopback dashboard request through the bundled server can omit authentication, not a proxied or remote request.

```bash
gateway=http://127.0.0.1:20128

# All configured keys, including disabled and unused keys
curl -fsS -b "$COOKIE_JAR" "$gateway/api/usage/keys?period=7d"

# One key: replace a with a keyId returned above
key_id=a
curl -fsS -b "$COOKIE_JAR" --get "$gateway/api/usage/keys" \
  --data-urlencode "period=7d" --data-urlencode "keyId=$key_id"

# Today, 30 days and all retained history for every configured key
curl -fsS -b "$COOKIE_JAR" "$gateway/api/usage/keys?view=summary"

# One key's statistics and breakdowns
curl -fsS -b "$COOKIE_JAR" --get "$gateway/api/usage/stats" \
  --data-urlencode "period=30d" --data-urlencode "keyId=$key_id"

# One key over a completed calendar month
curl -fsS -b "$COOKIE_JAR" --get "$gateway/api/usage/keys" \
  --data-urlencode "startDate=2026-11-01" --data-urlencode "endDate=2026-11-30" \
  --data-urlencode "keyId=$key_id"
```

**Choose one window.** `GET /api/usage/keys` and `GET /api/usage/stats` default to `7d`. `today`, `7d`, `30d` and `60d` count calendar days including today in the gateway's time zone. `24h` rolls back exactly 24 hours. `all` has no lower cutoff. `GET /api/usage/history` defaults to `all`; `GET /api/usage/chart` defaults to `7d` and rejects `all`. All four accept `keyId`.

For a custom window, send both `startDate` and `endDate` as `YYYY-MM-DD` **instead of** `period` or `view`. Choose 1–60 consecutive gateway-local dates, inclusive, ending no later than today. Older months are valid; today stops at the current instant. The key report returns `period: "custom"`, both dates and `keys`.

**Read the response.** `GET /api/usage/keys` returns an object with a `keys` array, even when it contains only one key. This sanitized seven-day example includes one measured zero-token request and one reporting only a total of 72 tokens:

```json
{
  "period": "7d",
  "keys": [
    {
      "keyId": "a",
      "keyName": "Team",
      "lastUsed": "2026-11-03T17:00:00.000Z",
      "requests": 2,
      "promptTokens": null,
      "completionTokens": null,
      "totalTokens": 72,
      "cost": null,
      "costCoverage": {
        "totalCost": { "knownCost": 0, "unknownRequests": 1 }
      }
    }
  ]
}
```

- `cost` is the complete recorded estimate, not an invoice. It is `null` if any request is unpriced. `costCoverage.totalCost.knownCost` is only the known subtotal when `unknownRequests` is positive. Here the subtotal is zero, **not** evidence that both calls were free. Input and output counts cannot be recovered from the total alone. Provider-reported charges, API-equivalent estimates and subscription credits remain separate. [Usage and price examples](audit/2026-12-25-upstream-reliability.md#usage-and-prices)
- A configured key with no requests in the window returns 200, zero requests, tokens and cost, and `lastUsed: null`. Check `period=all` to distinguish an idle window from a key never used in retained history. An unknown or deleted `keyId` returns 404 (`{"error":"Unknown keyId"}`), never global data. Missing required credentials return 401 before lookup. Blank IDs, repeated or unknown filters and conflicting windows return 400.
- Only `/api/usage/keys` accepts `view=summary`, optionally with `keyId`. Omit `period` and dates. The response has `view: "summary"` and `keys`; each row has `keyId`, `keyName`, an all-history `lastUsed` and separate `today`, `30d` and `all` measurement objects.
- `/api/usage/stats` returns a snapshot with `totalRequests`, `totalTokens`, `totalCost`, `costCoverage` and breakdowns such as `byModel`, not a `keys` array. The key report and key-filtered totals use retained, attributable requests. Unfiltered calendar totals can include older daily summaries with no surviving per-key history. Global pending requests are not attributed to one key.

[Report scope and limits](audit/2026-12-28-upstream-reconciliation.md#usage-and-prices) · [Upstream usage request](https://github.com/decolua/9router/pull/6184) · [Report examples request](https://github.com/decolua/9router/issues/6228)

## Opt-in route headers

Set `KITSUNE_ROUTER_ROUTE_HEADERS=1` and restart only if every inference client may see routing names. Successful Chat, Messages and Responses requests can include `x-kitsune-router-provider` (alias or configured prefix), `x-kitsune-router-model` (selected route, not proof of the upstream's wire ID), `x-kitsune-router-combo` (outer combo, when applicable) and `x-kitsune-router-attempts`. Names that are unsafe in headers are omitted. The count includes account attempts and Fusion seats started by the chat router, not internal HTTP retries or token refreshes. An SSE response reports the selected route when its headers are sent, not a guarantee the stream will finish. The default is off. [Upstream routing diagnostics](https://github.com/decolua/9router/pull/5313)

For a known window, current source can also include `x-kitsune-router-context-window`. It is the context size in tokens, not the input allowance, output limit or remaining space. The router filters upstream copies of its own route labels.

## Provider access decisions

A status code alone cannot diagnose a ban. In **Providers**, check the selected connection and the exact reason. A refusal after streaming starts can be the final outcome even when the HTTP status is 200.

| Evidence | What to do |
| --- | --- |
| Verification required, confirmed suspension, terms, organization or security restriction | Stop sending traffic. Use the official provider portal or organization administrator to review access. The affected registration stays disabled. A successful older request or an enable switch cannot clear it. Reenroll only after the provider authorizes access. |
| Revoked or irrecoverable credential | Sign in again or replace the affected API key. A valid access-token refresh and an operator-issued replacement are different actions. |
| Prompt refusal, such as `invalid_prompt`, `cyber_policy` or `content_policy_violation` | Review the request. Chat and image requests return 400, or a terminal error if chat is already streaming. The router does not replay the prompt or put the account on cooldown. Usage already reported by the provider still counts. |
| Official-client-only, channel check or regional denial | Use a supported client or contact the provider. Do not switch identities or proxies to repeat the denial. It is not proof of a permanent account suspension. |
| Google permission failure for a model without a verified account-wide policy | Check the model, project, account and relay. A temporary model hold does not establish a permanent ban. Generic model holds are local to the worker. |
| Quota exhausted or overloaded | Respect a confirmed reset. A mixed quota and capacity failure can be HTTP 503, not a blanket quota diagnosis. A separate model entitlement refusal is not a quota reset. |
| Delivery uncertain or usage recording failed | Keep the request ID. Check provider history and the local usage queue. Do not assume the missing response or local record makes the request free to repeat. |

**Google OAuth remains opt-in.** Third-party Antigravity or Gemini CLI access can result in suspension or permanent loss of the account. `KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED` at launch affects every saved and new connection of the selected profile. A copied `DATA_DIR/.env` cannot opt in. This is not permission from Google. Prefer a supported client or a separately authorized Gemini API key. [Risk and controls](audit/2026-12-22-js-router.md#google-oauth-risk) · [Location troubleshooting in Indonesian](antigravity-location-error.md)

For Code Assist, check the grant's permissions, provider-confirmed project and license separately. A missing permission, a temporary discovery failure or a third-party model restriction is not proof of account suspension. A generic `RESOURCE_EXHAUSTED` without a usable deadline can stop one request with 429 and no automatic retry. A paid-credit refusal does not authorize a switch to paid usage. [Google authorization limits](audit/2026-12-28-upstream-reconciliation.md#google-authorization)

The first-party Claude Code path distinguishes an account hold, an organization policy, expired authorization and a temporary request refusal. A generic 401 or 403 from a compatible host is not automatically a Claude account decision. For Codex, a confirmed workspace block is distinct from a ChatGPT plan that lacks one specific model. A failed login requires action even when a previous quota read succeeded.

## Limit retries and reserve account quota

**Providers → Edit Connection → Pause routing until** uses a future time in your browser’s local time zone. Clear it to resume early. Expiry lifts only that pause, not a disabled switch, provider restriction, cooldown, model selection or usage cap. It does not cancel work already submitted. This is a manual control, not a rule that evaluates provider error messages.

**Settings → Routing Strategy → Chat attempt limits** sets the maximum number of account selections and the time allowed to start new attempts per model. Provider and combo limits apply together. Disable transient retries in the same editor for faster failover. Active responses keep streaming.

Two optional process settings default to off. `KITSUNE_ROUTER_COMPUTED_COOLDOWN_MAX_MS` caps only calculated quota or transient backoff, never an explicit provider deadline or access hold. `KITSUNE_ROUTER_POOL_WAIT_MS` lets direct Chat wait once before its first send for a known opening, up to 30 seconds and 64 waiting requests per process. It rechecks eligibility and respects cancellation and attempt deadlines. Combos and dashboard probes do not wait here.

For a pool blocked entirely by confirmed usage limits with the earliest eligible reset more than five minutes away, Chat, Responses and Messages can return 429 with `x-should-retry: false` and no `Retry-After`. Do not loop on the missing header. Short throttles and mixed failures can have different outcomes. [Routing and retries](audit/2026-12-28-upstream-reconciliation.md#routing-and-retries)

**Providers → Codex or Claude Code → Edit → Account usage limits** sets separate percentages of usage for five-hour and weekly windows. Empty fields leave the corresponding window unrestricted. At 50%, the router stops selecting that account once a fresh observation shows half the allowance used. The router also skips capped accounts when it cannot verify the configured windows. An unavailable usage endpoint can therefore prevent routing. Concurrent requests and delayed provider reports can exceed the observed threshold. Background auto-ping skips capped accounts.

For Claude OAuth, **Require Claude usage credits to be off** (`requireExtraUsageOff`) skips the account unless a fresh observation explicitly says extra usage is disabled. Change billing in Claude. The gateway cannot turn off credits, reserve capacity or guarantee zero charges. A confirmed shared five-hour or weekly rejection can affect sibling models; an overage-only model refusal does not establish a shared reset.

Auto-ping is opt-in for eligible Claude and Codex OAuth accounts and can send a billable generation. It checks up to four accounts at a time. Codex uses the account's current catalog and rechecks availability before sending. A completed ping does not prove a new window opened or redeem a reset credit. Simultaneous quota selectors can share an observation, but one caller's cancellation does not cancel a sibling. Claude, Codex and OpenRouter quota reads reject incomplete or oversized responses rather than treating missing counters as available quota. [Examples, API payloads and limitations](audit/2026-12-22-reliability.md)

To spread scheduled OAuth renewals, set `KITSUNE_ROUTER_BACKGROUND_REFRESH_MAX_PER_MINUTE` (1–60,000 starts per minute per process) or `KITSUNE_ROUTER_BACKGROUND_REFRESH_JITTER_SECONDS` (1–3,600 seconds of earlier scheduling). Both are optional. Neither changes foreground renewal or extends credential validity. An interrupted rotating-token exchange may have consumed the old credential. Check **Providers** before attempting another login; the replay guard is process-local, not a shared renewal journal.

## Managing large connection pools

Provider connections display up to 40 rows per page. Filter by status, recorded HTTP error or redacted diagnostic before using Shift-click or Shift-Space to select a visible range. Changing the page or view clears selection. Review the selected rows before confirming a bulk action. An old 401 or 403 alone is not a reason to delete an account. Pagination bounds displayed rows, not the initial account list.

Return to priority order to move accounts. Priority arrows use the order of the whole pool, including paused accounts, so an account at a page boundary can move to the adjacent page. If another operator moved either neighbor first, the dashboard refreshes the order instead of replaying the move against a different account. Check the refreshed positions before trying again.

## Quota Tracker and Codex reset credits

Quota Tracker distinguishes an account you turned off from one that requires a new credential or provider review. A previous positive balance is not evidence of permission. A held account is excluded from quota polling, credit lookup and bulk activation. You can still turn off an existing auto-ping. Resolve the cause in **Providers** before using the connection again.

**Hide connection** removes a row from this browser's Quota Tracker, including refreshes and bulk actions. Open **Hidden connections** to restore it. Hiding is not deactivation: the router and background auto-ping can still use the account. If local storage is blocked, the preference lasts only until you leave the page. [Upstream request](https://github.com/decolua/9router/pull/6258)

A reported Codex credit balance is an amount, not a reset credit, a percentage or a dollar estimate. The tracker can show a relative countdown when no absolute reset is available. Refreshing cached data does not restart that countdown. Neither the countdown nor a positive balance unlocks an account.

**Using a Codex reset credit is irreversible.** On confirmation the router reads the account's credit list and selects the usable credit that expires first. A pause or manual disablement prevents spending. If the registration changes during the lookup, review the account before trying again. A missing credit ID, expired selection or unavailable list never authorizes a substitute credit.

Workers sharing one local SQLite database reject overlapping actions for the same connection or workspace. Without workspace metadata, distinct connections can only be matched by an identical access token. This lock cannot establish whether a remote operation completed. If the outcome is uncertain, check the current usage and credit list before deciding whether to try again. [Upstream request](https://github.com/decolua/9router/issues/6088)

## Image references

Antigravity accepts up to 16 reference images. Each decoded reference is
limited to 10 MiB and the combined limit is 32 MiB. Antigravity and Cloudflare
AI fetch independent references in input order with at most three downloads
in progress per request. A failed download or client cancellation stops the
remaining downloads before generation. Use inline data when an account proxy
prevents a direct, address-validated download. Cloudflare multipart routes
reject unsupported references instead of silently generating from text alone.

Use `/v1/images/edits` only for a route supporting edits. Supported routes accept JSON and multipart input. Repeating a remote image does not require multiple downloads of the same URL in a batch, but the repeated inputs still count toward the occurrence and decoded-size budgets. Unsupported masks and parameters can fail before submission.

## Diagnose safely

### Trace a failed request

1. Keep the server's `x-request-id`, endpoint and time. Do not paste keys or signed URLs into a search field. In **Console log**, use a request link to open **Usage → Details**. The exact, case-sensitive request ID links related attempts, not different concurrent calls that happen to use the same model.
2. Clear the nonzero-token filter to see early denials and failed attempts. Narrow the time, provider, model, serving account, HTTP status or minimum measured duration. Suggestions come from recorded attempts, not the live model menu. Historical records without a request ID cannot be reconstructed.
3. Compare the requested combo, selected provider/model, status, timing and any upstream request ID. With `KITSUNE_ROUTER_REQUEST_TIMING=1` the detail can include preparation and upstream-header latency. These are not semantic time to first token. Missing measurements differ from measured zero.
4. For a provider review, share the upstream ID only through its official support channel. Requests may be rejected before any provider generated an ID. An HTTP 200 stream can still fail after a tool call or partial output. [Reporting guidance](../SECURITY.md#reporting-a-vulnerability)

Request details must be enabled before the incident. An explicit `OBSERVABILITY_ENABLED` overrides `ENABLE_REQUEST_LOGS` for detail collection, then the saved setting applies. File logging is separate. A database usage row can exist without a detail row and vice versa. Check pending, retrying and dropped detail writes on the serving instance. The footer totals matching retained records across pages, not the entire usage ledger. A latency sample count can be smaller than the request count.

For a streaming incident, `KITSUNE_ROUTER_STREAM_DIAGNOSTICS=1` adds an INFO-level `STREAM` exit summary for live SSE/NDJSON pipelines. Compare frame progress and timing with the cancellation, timeout or protocol outcome. No event contents, headers or upstream IDs are included in this summary. Enqueuing a final event does not prove the client received it. The Codex `WIRE` line describes dispatched tier, reasoning effort and HTTP status, not the delivered tier or charge.

With `ENABLE_TRANSLATOR=true` the operator can inspect translations in **Translator**. Start with synthetic data. Preview does not use a saved provider credential. Send does, and can incur charges. The live diagnostic inspects the reply before exposing it and records measured usage, including on failures. Its input and provider capture are bounded to 4 MiB each. It does not bypass an account pause, model lock or quota cap. Do not resend an interrupted diagnostic automatically. Store downloaded examples privately. Earlier shared server captures are not automatically erased.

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

The [Codex wire version](../open-sse/config/clientVersions.js) is independent of the gateway release and the latest published client. It supplies `User-Agent`, `version`, the `/models?client_version` gate and native image headers. Prompt-cache TTLs (`30m`, `12h`), encrypted reasoning continuity, Responses tool declarations, web search and image input remain separate contracts. A version string cannot grant account access.

The [November 17 source audit](audit/2026-11-17-dependency-runtime-audit.md) records
new bounded OAuth/SQLite work and video response/cancellation handling. OAuth
`TOKEN_REFRESH_CAPACITY_EXCEEDED` is transient capacity backpressure for new
grants, not evidence that an account needs reauthentication. Let active refreshes
settle before retrying; do not rotate credentials as a cache troubleshooting step.

Video submission can incur a charge even when its response is interrupted.
A malformed/truncated successful response is an upstream error, not an empty
success; do not automatically resubmit it or switch accounts. For asynchronous
xAI jobs, retain a caller's idempotency key and poll the returned job ID on the
creating connection. Successful job metadata is capped at 1 MiB, error diagnostics at 8 KiB, and
`VIDEO_FETCH_TIMEOUT_MS` defaults to 120,000 ms inside the video core across its
authorization-refresh retry, fetch and body work. Application proactive refresh
precedes that timer and observes caller cancellation; it is not included in a
single 120-second application-wide bound.
Caller cancellation remains terminal and does not mark a provider account unhealthy.

The separate paid Gemini API-key route `POST /v1/videos/generations` with `gemini/gemini-omni-1.2-flash` returns a completed inline MP4 in `data[0].url` (4 MiB decoded, 6 MiB JSON limit). It does not accept an idempotency key or support hosted files, job polling or automatic replay. Retired Veo 3.1 Developer API preview IDs return 410 rather than selecting this model. `store: false` is not a provider retention guarantee.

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

`ENABLE_REQUEST_LOGS=true` opts into request files under `DATA_DIR/logs`. They record metadata such as payload presence, selected protocol headers and HTTP status, not conversation bodies. A credential retry has a separate target record. `KITSUNE_ROUTER_LOG_OMIT_SENSITIVE_HEADERS=1` omits redacted header names from new files. It does not change the wire request or old files. Interactive stderr uses severity colors unless `NO_COLOR` is set. The launcher's `--no-logs` discards worker stdout and stderr, not database or file diagnostics.

| Store | Limits and behavior on current source |
| --- | --- |
| Request files | Queue of at most 1,000 records and 2 MiB per process. Records over 16 KiB are dropped. Appended stream-size and error files stop at 64 KiB each. Writes are grouped by file. |
| Optional file budget | Set `KITSUNE_ROUTER_REQUEST_LOG_MAX_BYTES` to a positive integer in bytes. On the first drain each process counts existing regular files under `DATA_DIR/logs`, including nested sessions. Only complete records that fit are admitted. Blank or unset gives no aggregate ceiling; zero, invalid nonblank input or an incomplete inventory blocks new writes. |
| SQLite request details | Separate queue of up to 1,000 records and 2 MiB. Fresh installations default to collection off, 1,000 retained rows, batches of 20, a 5-second flush interval and 5 KiB per serialized detail. Page size is at most 100. Invalid dates, reversed ranges and unsafe paging are rejected. |

The file budget never prunes or rotates old sessions. After private archival or cleanup, restart to recount. For multiple workers or external writers, enforce a filesystem quota too. Disabling diagnostics does not delete prior records. Neither queue limits durable usage history. Logs are best-effort telemetry, not the billing ledger.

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

Preserve the effective data directory and installation secrets. Stop the old process, take a verified full backup, upgrade, then check login, model discovery and usage before restoring traffic. An installed package, source build and container can have different provenance. [Installation](INSTALLATION.md) · [Docker](../DOCKER.md) · [1.1.2 release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2)

Compare the installed launcher with the running server before acting on an update notice. Replacing a package does not replace a running process. `KITSUNE_ROUTER_DISABLE_UPDATE_CHECK=1` suppresses optional registry lookups and notices, not local version reporting. Containers skip npm notices; check the image you deployed separately.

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
