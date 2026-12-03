# Operate Kitsune Router

**Version 1.0.8 is published on npm, GitHub Release and canonical GHCR.** The
[publication receipt](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) records original-byte integrity, provenance and successful actual public-package
installation/runtime checks. GHCR publication/runtime verification is authenticated;
an anonymous pull grant returned HTTP 401, without establishing the visibility
setting. This patch fixes the managed-dependency retention issue recorded for
1.0.7 (`b7f77d07`). For npm 11.17, follow the [exact CLI lifecycle review guidance](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INSTALLATION.md#npm-1117-script-review).

Kitsune Router is a provider-neutral, local-first gateway maintained/sponsored by [ByKitsune](https://bykitsune.com), not a bundled hosted inference subscription. You control accounts, routing and exposure.

## Protect state

- Use an absolute `DATA_DIR`. Default paths are `~/.kitsune-router` or `%APPDATA%\kitsune-router`; containers default to `/app/data`. For a supported custom container path, mount the same existing volume at that exact effective `DATA_DIR`.
- Stop the gateway, tray and MITM/tunnel helpers before backups or migration. Keep SQLite plus secrets, machine identity, auth keys and certificates. A config export is not a complete backup.
- Keep owner-only permissions where supported. Do not use broad `chmod 755`, delete ownership locks blindly, raw-copy a live database, or replace a whole directory on top of active state.
- Keep operator secrets stable. `.env.example` documents current `KITSUNE_ROUTER_*` settings; unprefixed `JWT_SECRET`, `API_KEY_SECRET`, `MACHINE_ID_SALT` and `DATA_DIR` retain their meanings.
- Migration verifies copied state and keeps the source; existing destinations are never overwritten. Read [MIGRATION.md](MIGRATION.md) before resolving an ambiguous/busy/damaged source or attempting rollback. Existing encryption derivation constants and certificate subjects are intentionally retained.

### Automatic schema updates

The current Unreleased source upgrades existing SQLite state at startup through
additive schema synchronization; declarative schema/backup target 4 adds the provider/auth/name lookup index. Keep the same
absolute `DATA_DIR` and installation secrets. No empty replacement database,
manual model-name rewrite or historical usage repricing is required.

Integrity checks run before mutation. Schema changes attempt a pre-change
backup automatically; generic backup failures retain the existing best-effort
policy, while unsafe backup permissions stop startup. Keep a separately verified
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

Dashboard and API share port **20128**. Do not assume a second dashboard at 3000. A typical source invocation is:

First follow [source installation](INSTALLATION.md#source-checkout) to provision a private stable `JWT_SECRET` (at least 32 characters) and review the other secrets/state path. `next dev` does not run the CLI's secret generator; missing/short JWT secrets make dashboard login fail. Existing installations must keep their effective values via [migration](MIGRATION.md), not generate replacements at each restart.

```bash
node --env-file=/absolute/private/kitsune-router.source.env -e '
const result = require("node:child_process").spawnSync(process.execPath,
  ["node_modules/next/dist/bin/next", "dev", "--port", "20128", "--hostname", "127.0.0.1"],
  { env: process.env, stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
'
```

Keep that runtime file outside the checkout when producing standalone builds;
the build correctly rejects copied secret/state files. Generate fresh secrets
only for a new installation. Existing deployments preserve their effective
secret values and absolute `DATA_DIR`; see [source installation](INSTALLATION.md#source-checkout).
The data-only parent avoids propagating `--env-file` into Next development
workers' `NODE_OPTIONS`; do not execute the JSON-quoted env file as shell code.

Local-first describes state/control, not a firewall guarantee. The launcher can bind to all interfaces by default; use `kitsune-router --host 127.0.0.1` for local-only access and review actual listeners. For source deployments use their supported bind settings and network policy.

Before exposure, set a strong initial password, configure gateway API keys, and use authenticated HTTPS. Place a reverse proxy on the reviewed trust boundary. Append the actual peer to `X-Forwarded-For` rather than forwarding a client-controlled value verbatim; untrusted `x-kitsune-router-*` fields are not authority. Disable proxy buffering for SSE, choose bounded timeouts/body sizes, and do not publish optional Headroom/MITM control services to the Internet. Inspect current source proxy/auth behavior; a historical audit is not a live security certification.

Disabling **Require login** applies to direct loopback dashboard traffic through the bundled server. Remote dashboard pages and management APIs still require authentication. Turning off dashboard access through a configured tunnel also blocks login, SSO, and management endpoints on that tunnel hostname. The model APIs keep their separate gateway authentication.

The bundled server downgrades legacy h2c upgrades to HTTP/1.1. This path defaults to a 16 MiB request body and a 30-second absolute body-read deadline, with a shared 64 MiB in-flight reservation per listener. Operators can adjust `KITSUNE_ROUTER_H2C_MAX_BODY_BYTES` and `KITSUNE_ROUTER_H2C_READ_DEADLINE_MS` within 1–67,108,864 bytes and 100–120,000 milliseconds.

Token Saver integration versions in this dev checkout: RTK `v1.2.1`, Caveman `v4.2.0`, Ponytail `v5.3.3`, and Headroom `v0.45.0`. The gateway does not install upstream binaries or Python packages automatically; the JavaScript RTK filters and prompt adapters are vendored, while Headroom remains an optional separately managed sidecar.

## Health and model discovery

```bash
curl http://localhost:20128/api/health
curl http://localhost:20128/v1/models \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY"
```

Health can fail with 503 when storage is unavailable. Successful health/catalog responses do not make a live provider call or prove entitlement. Inspect the installed `/api/metrics` output and its current authentication policy before writing alerts; historical metric names may differ. Do not apply `rate()`/`increase()` to rolling-window snapshots. Alert on storage failure, positive reauthentication counts, and scoped latency samples, keeping unknown prices separate from complete costs.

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
Exact image usage is recorded when reported; an absent counter is unknown.

Old recipes may retain `image_detail` as a deprecated compatibility hint; the
native Images request does not forward it or use it to change image processing.
The dashboard omits that control and hidden fields. Binary output is for one
image; `n > 1` with binary delivery is refused before any generation is submitted.
OpenAI GPT Image 2/2.5 routes also retain applicable native image controls instead
of dropping them from the outgoing request. Native Codex GIF output is accepted,
while non-null `frame_count` and `frame_duration_ms` are unsupported and rejected
before image submission. Invalid supplied image-reference values fail before
image submission instead of silently turning an edit request into a generation.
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
Vercel. Enter the exact HTTPS origins needed by the account, including its
token refresh endpoint when applicable. For example, an OpenAI API key uses
`https://api.openai.com`, Anthropic's Messages API uses
`https://api.anthropic.com`, Gemini's Developer API uses
`https://generativelanguage.googleapis.com`, and OpenCode Zen and Go share
`https://opencode.ai`. OAuth products and regional endpoints can use different
origins from the same vendor. Each deployment gets its own gateway credential
and accepts up to 32 origins. The generated handler refuses redirects.

Use **Test proxy** to check a pool before assigning it to a provider
connection. For managed relays, a passing check measures the authenticated
round trip between Kitsune and the relay. Check the provider connection
separately to verify its credentials and route. The dashboard displays the
last completed diagnostic and its duration. Running a check preserves the
operator's enable/disable setting. The bulk action lets the operator disable
enabled pools with a completed, failed check.

The templates stream HTTP uploads and responses, including SSE. Their upload
ceiling is 32 MiB and the five-minute deadline includes reading the final
response bytes. Hosting limits can be lower. Vercel Edge accepts requests up
to 4.5 MB and requires a response to begin within 25 seconds. A provider's
429 and `Retry-After` are available to Kitsune over the relay.
[Platform limits and local streaming measurements](audit/2026-12-03-network-workspace.md)

An update to Kitsune changes the templates used by the next deployment. To
upgrade an existing relay, deploy under a new name, test it, move its account
assignments, then retire the previous deployment in the cloud console. If a
deployment times out, inspect its state in the host's dashboard before creating
another one. Vercel deployment protection stays under the operator's control.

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

**Current stable target: 1.0.8.** Confirm each GitHub Release, npm and GHCR outcome in the [publication receipt](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) before using a corresponding artifact. Follow the current [installation](INSTALLATION.md) and [Docker](../DOCKER.md) guides; a successful source gate does not establish registry publication or anonymous access.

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
