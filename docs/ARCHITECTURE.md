# Kitsune Router Architecture

_The original architecture review is dated October 19, 2026. The later 1.0.2 distribution record documents a private container and an October 27 npm readback. [1.0.2 release evidence](CHANGELOG_v1.0.2.md)_

**Kitsune Router — Your models. Your routes.** Maintained and sponsored by [ByKitsune](https://bykitsune.com), without a mandatory account or provider order. The [changelog](../CHANGELOG.md) tracks release status. The [November 5 publication record](audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) includes the 1.0.8 registry checks. The architecture checks below retain their original measurements and scope. See also [installation](INSTALLATION.md), [migration](MIGRATION.md) and [client integration contracts](INTEGRATIONS.md).

## Executive Summary

Kitsune Router is a local AI routing gateway and dashboard built on Next.js and Bun.
It exposes client-specific APIs under `/v1/*` and `/v1beta/*`. The endpoint sets the public response protocol. The selected provider, exact model and authorized transport determine what goes upstream.

This guide describes `master` after the 1.1.2 tag. The [December 25 reliability review](audit/2026-12-25-upstream-reliability.md) and [December 28 reconciliation](audit/2026-12-28-upstream-reconciliation.md) distinguish local checks from live provider behavior and published artifacts.

Core capabilities:

- OpenAI-compatible API surface for CLI/tools
- Request/response translation across provider formats
- Model combo fallback (multi-model sequence)
- Account-level fallback (multi-account per provider)
- OAuth + API-key provider connection management
- Local persistence for providers, keys, aliases, combos, settings, pricing
- Usage/cost tracking and request logging
- Optional tunnels for access to the same local gateway instance

Primary runtime model:

- Next.js app routes under `src/app/api/*` implement both dashboard APIs and compatibility APIs
- A shared SSE/routing core in `src/sse/*` + `open-sse/*` handles provider execution, translation, streaming, fallback, and usage

## Scope and Boundaries

### In Scope

- Local gateway runtime
- Dashboard management APIs
- Provider authentication and token refresh
- Request translation and SSE streaming
- Local state + usage persistence
- CLI packaging and optional tunnel lifecycle

### Out of Scope

- Legacy cloud-sync implementation (removed; residual URL/settings fields are not a scheduler)
- Provider SLA/control plane outside local process
- External CLI binaries themselves (Claude CLI, Codex CLI, etc.)

## High-Level System Context

```mermaid
flowchart LR
    subgraph Clients[Developer Clients]
        C1[Claude Code]
        C2[Codex CLI]
        C3[OpenClaw / Droid / Cline / Continue / Roo]
        C4[Custom OpenAI-compatible clients]
        BROWSER[Browser Dashboard]
    end

    subgraph Router[Kitsune Router Local Process]
        API[Compatibility APIs\n/v1/* and /v1beta/*]
        DASH[Dashboard + Management API\n/api/*]
        CORE[SSE + Translation Core\nopen-sse + src/sse]
        DB[(SQLite data.sqlite)]
        UDB[(SQLite usageHistory)]
    end

    subgraph Upstreams[Upstream Providers]
        P1[OAuth Providers\nClaude/Codex/Gemini CLI/GitHub/Kiro/Cursor/Antigravity]
        P2[API Key Providers\nOpenAI/Anthropic/OpenRouter/GLM/Kimi/MiniMax]
        P3[Compatible Nodes\nOpenAI-compatible / Anthropic-compatible]
    end

    C1 --> API
    C2 --> API
    C3 --> API
    C4 --> API
    BROWSER --> DASH

    API --> CORE
    DASH --> DB
    CORE --> DB
    CORE --> UDB

    CORE --> P1
    CORE --> P2
    CORE --> P3

```

## Core Runtime Components

## 1) API and Routing Layer (Next.js App Routes)

Main directories:

- `src/app/api/v1/*` and `src/app/api/v1beta/*` for compatibility APIs
- `src/app/api/*` for management/configuration APIs
- Next rewrites in `next.config.mjs` map `/v1/*` and `/v1beta/*` to their `/api/` counterparts. The short `/responses` and registered `/codex` aliases cover generation only, not arbitrary subpaths.

Important compatibility routes:

| Public request | Dispatch and reply |
| --- | --- |
| `POST /v1/chat/completions`, `/v1/messages`, `/v1/responses` | Shared chat pipeline; JSON or the requested endpoint's SSE dialect. Chat defaults to non-streaming. The upstream may stream even when the client wants JSON. |
| `POST /v1/api/chat` | Ollama Chat bridge through the same admission path. NDJSON by default, one JSON object with `stream: false`. No root `/api/chat` alias or model-loading operation. |
| `POST /v1/messages/count_tokens` | Local text estimate, including supported tool content. `x-kitsune-router-token-count: local-text-estimate` distinguishes it from a provider measurement. It cannot establish media charges or cache hits. |
| `POST /v1/responses/input_tokens` | One native count on a supported direct OpenAI API-key route. Accepts inline text/messages, instructions and supported function controls. No media, stored references, hosted tools, generation settings, Codex, combos or compatible nodes. Returns the count or an error, never a generation or estimated substitute. |
| `POST /v1/responses/compact` | Single submission for a replacement transcript on supported Codex, OpenAI, xAI and compatible Responses routes. JSON only. A final `compaction_trigger` instead stays on ordinary `/v1/responses`, including SSE, and requires exactly one completed encrypted compaction item. |
| `GET /v1/models`, `/v1/models/info?id=…` | Discovery and passive detail. A named chat combo advertises common capabilities, intersecting reasoning choices and separate conservative context, input and output limits where known. Detail lookup does not start an account probe. |
| `GET /v1beta/models`, `/v1beta/models/{model}` | Native Google list and resource detail. Supported methods and known limits belong to that resource. |
| `POST /v1beta/models/{model}:generateContent` or `:streamGenerateContent` | The final action selects JSON or SSE. Chat uses the shared pipeline; registered native speech uses the selected Gemini Developer API key. |
| `POST /v1beta/models/{model}:countTokens`, `:embedContent`, `:batchEmbedContents` | Native Developer API JSON with a configured Gemini API key, not Code Assist OAuth, Vertex or Chat. Batch embedding is synchronous. Unsupported actions return 404. |
| `/v1/embeddings`, `/v1/images/*`, `/v1/videos/*`, `/v1/audio/*`, `/v1/search`, `/v1/web/fetch` | Service-specific handlers own request validation, billing, cancellation and any permitted fallback. Chat retry settings do not make these operations replayable. |

Both explicit compaction operations stop after submission, including on timeout, invalid output or an authorization error. An incompatible translation or Fusion panel cannot replace encrypted state with a text summary. Retain the original conversation on failure. These are HTTP contracts, not a WebSocket proxy.

Management domains:

- Auth/settings: `src/app/api/auth/*`, `src/app/api/settings/*`
- Providers/connections: `src/app/api/providers*`
- Provider nodes: `src/app/api/provider-nodes*`
- OAuth: `src/app/api/oauth/*`
- Keys/aliases/combos/pricing: `src/app/api/keys*`, `src/app/api/models/alias`, `src/app/api/combos*`, `src/app/api/pricing`
- Usage: `src/app/api/usage/*`
- CLI tooling helpers: `src/app/api/cli-tools/*`

## 2) SSE + Translation Core

Main flow modules:

- Entry: `src/sse/handlers/chat.js`
- Core orchestration: `open-sse/handlers/chatCore.js`
- Provider execution adapters: `open-sse/executors/*`
- Format detection/provider config: `open-sse/services/provider.js`
- Model parse/resolve: `src/sse/services/model.js`, `open-sse/services/model.js`
- Account fallback logic: `open-sse/services/accountFallback.js`
- Translation registry: `open-sse/translator/index.js`
- Stream transformations: `open-sse/utils/stream.js`, `open-sse/utils/streamHandler.js`
- Usage extraction/normalization: `open-sse/utils/usageTracking.js`

### Cursor AgentService input and tool handoff

Cursor chat execution uses the bidirectional HTTP/2 `agent.v1.AgentService/Run` transport, not the retired outgoing ChatService route. The request translator detaches mutable caller-owned containers and retains typed media, tool-call IDs, arguments and results. Native history is rebuilt from the supplied conversation on each API request, so client-side compaction does not depend on an older cached transcript.

- Current user images use `UserMessage.selected_context` → `SelectedContext.selected_images` → `SelectedImage.data` **bytes**, with MIME and UUID. Remote images use the shared hardened image fetch helper before serialization; an unresolved image fails rather than becoming prose or a missing attachment. Inline images require no upload service. The official client does not require dimensions on this path.
- Prior user/tool images use the distinct `ConversationHistoryImageContent` image variant: its `data` field is a **string** carrying base64, with a separate MIME field. This is native typed image content, not text containing base64. Assistant calls and tool results retain their original IDs and native roles. Calls/results after the last user turn travel in `trailing_conversation_history`.
- Declared client tools are advertised as native MCP tools. An MCP execution request is handed to the requesting client as Chat `tool_calls`, with `finish_reason: "tool_calls"`; an announced parallel batch is collected before ending the response. The upstream run closes without a fabricated MCP success/error. A subsequent API request supplies the actual client-executed results through typed history. Context and MCP allowlist-precheck replies preserve native execution correlation; prechecks allow only this request's declared tool names for the gateway's MCP provider. The gateway does not execute IDE tools, and unsupported IDE requests remain explicit errors.
- `tool_choice: "none"` disables native tool declarations, precheck authorization and execution handoff; omitted/`"auto"` retains automatic selection. Required/named choices have no verified native mapping and return `unsupported_parameter` before dialing. The same explicit error applies to output-token caps, sampling/penalty controls, stop sequences, seed and multiple completions listed in `config/cursorConstants.js`. `RequestedModel.parameters` contains provider-defined ID/value strings, not verified OpenAI parameter names. There is no implicit 32,000-token floor, guessed parameter mapping or local output truncation.
- Ordinary response success requires the final JSON `EndStreamResponse` mandated by the [Connect protocol](https://connectrpc.com/docs/protocol/#error-end-stream). A native `turn_ended` protobuf update alone is not transport success: terminal errors preserve their code/message, and missing terminal envelopes fail as protocol errors. The deliberate client-tool handoff is the exception: it closes the waiting native run without expecting a normal terminal envelope.
- Native HTTP/2 retains the existing Cursor headers and Node TLS validation. It currently cannot implement the configured proxy/relay transports, so a resolved per-account/environment proxy, relay or `strictProxy` requirement fails **before any direct dial**, without exposing proxy credentials. The shared per-account `noProxy`, environment `NO_PROXY` and loopback exclusions still govern non-strict requests. There is no direct fallback around a required proxy.

Field numbers/types are pinned to the generated descriptors in the [official Cursor CLI `2026.10.16-e3cb207`](https://downloads.cursor.com/lab/2026.10.16-e3cb207/linux/x64/agent-cli-package.tar.gz), archive SHA-256 `3aa3f48cd7a3909a98c9b3f2a4085f0c021088bf826690b22c61f424c843e552`. [Official `@cursor/sdk@1.0.7`](https://registry.npmjs.org/@cursor/sdk/1.0.7) independently corroborates current-image/MCP-image fields, but predates the history fields used here. Offline regressions use an independent wire reader, pinned synthetic server frames and a real loopback HTTP/2 stream. These private-protocol source and loopback contracts do not establish live-provider acceptance, image understanding, model entitlement or a provider SLA.

### Provider access and attempt ownership

Account selection is provisional. The [selector](../src/sse/services/auth.js) serializes selection per provider within a worker, reserving the chosen account before the next waiter chooses. Up to four quota probes run outside that lock with a 1.5-second selection budget. Independent requests can overlap; the router does not race billable requests across accounts to find the fastest answer. An open stream retains one reservation through completion, cancellation or error.

Slow setup, media preparation and credential refresh can change eligibility. Before a new send, the router rechecks cancellation, budget, pause, activation, locks and the applicable grant, model, quota and proxy restrictions. A stale result cannot switch the attempt to a new destination. A configured proxy pool cannot silently become direct traffic. Virtual `noauth:` routes identify a request's proxy choices, not saved accounts with writable health.

A request ID correlates logs. A conversation key ranks eligible accounts for **Session Sticky**. A usage event ID identifies an incurred attempt. None substitutes for a credential. Explicit conversation or session identifiers take precedence over rotating request IDs; a child agent is scoped to its conversation. Kiro requires explicit session evidence for reusable continuity. Synthesized Antigravity session IDs are scoped to the selected registration; a valid explicit native root remains the caller's value. Affinity does not guarantee a cache hit or authorize transferring opaque history between accounts.

Typed provider evidence and replay eligibility are independent. A confirmed account hold can require an operator action even after a billable response. A filtered prompt or unsupported client can end the request without penalizing the account. Error classification uses actual envelopes, not quoted parameters, assistant text or tool output. A private marker passes trusted account decisions through the engine, never a field copied from a provider or a caller. A stale write must fail if an import, grant replacement or a different route has taken ownership.

**Third-party Antigravity or Gemini CLI OAuth can lead to suspension or a permanent ban.** Both profiles default to off. The server's [Google risk decision](audit/2026-12-22-js-router.md#google-oauth-risk) applies to every saved and new account of each selected profile. It does not confer Google permission. Gemini API keys and Vertex credentials are independent.

Code Assist checks the selected registration, token expiry and declared Cloud Platform scope even on cache hits. Absent legacy scope information still requires provider verification. Dispatch needs a current authorized tier, matching provider-issued project and the exact wire model in a complete account catalog. Neither an onboarding offer nor a saved project proves access. Passive reads never enroll an account. Failed verification stops that request, not just that account's turn in a rotation.

A trusted restriction may arrive through a probe, quota read, RPC batch or late stream failure. An account decision can survive bearer renewal on the same grant, but cannot transfer to another registration. An ordinary model-specific 403 can temporarily block that credential, project and model across proxy changes without suspending the account. [Google authorization](audit/2026-12-28-upstream-reconciliation.md#google-authorization) · [Operator actions](OPERATIONS.md#provider-access-decisions)

### Antigravity native Argon routing and quota

Native Argon base/high/medium/low definitions and the effective output ceiling live in `open-sse/config/antigravity.js`. The base wire ID deliberately has no thinking preset: an explicit API thinking request must not be replaced by a default medium suffix. Named tiers retain their explicit level.

Reviewed metadata distinguishes the unified 1,048,576-token context from this gateway's 65,536-token output ceiling. Continuation decode is not implemented. The independent input ceiling and per-token Antigravity subscription rates remain unknown; protected operator declarations may supply an input cap or tariff, but cannot raise the gateway's output ceiling.

`getAntigravityUsage` combines per-model quota with real `retrieveUserQuotaSummary` windows. Argon bucket hints take precedence over generic Gemini group labels. Session windows exist only when supplied by upstream; the 1000-point UI normalization represents a percentage, not a token allowance.

The account prefilter and quota-error handler share an exact-model/tier plus family selector. They use the latest applicable exhausted reset, keeping third-party five-hour and weekly windows distinct. A partial or already-expired observation cannot erase a known future deadline; expired or unusable zero readings cannot suppress fresh strike counting. Alias/wire-name success clears only equivalent synthesized blocks and partial strikes, retaining genuine exhaustion and unrelated tiers.

A generic `RESOURCE_EXHAUSTED` without quota evidence or a usable deadline ends the request with 429, not a quota probe or strike. A typed Antigravity paid-credit refusal returns `insufficient_credits` without enabling paid fallback. Neither is proof of account suspension.

Public Argon documentation verifies published capabilities and eligible surfaces, not the authenticated Cloud Code model catalog. The base/tier wire IDs and raw quota-summary schema still require credential-redacted responses from an entitled account. `authenticatedRouteVerified: false` records that boundary; local fixtures do not change it.

### Ollama Local speech and embeddings — 2026-10-29 source follow-up

- The public speech and embedding routes require an active registered Ollama Local connection; its API key is optional. They use its configured HTTP(S) endpoint, including a reverse-proxy path prefix where configured. The caller cannot supply the upstream endpoint in the inference body.
- Public `/v1/audio/speech` defaults to WAV for Ollama Local. It also accepts raw PCM or JSON containing base64-encoded WAV; an explicit MP3 request is rejected. A `response_format` query parameter takes precedence over the body field. The route forwards the caller's `voice`, `speed`, `instructions` and cancellation signal to the adapter. Listed Phonon tags are selectable candidates, not evidence that they are installed.
- `/v1/embeddings` forwards the resolved Ollama model ID literally, including namespaces and tags. `/v1/models/embedding` can list operator-declared embedding models and recognizable IDs from a connection's `enabledModels` whitelist, but is not an installed-model inventory. The whitelist filters discovery candidates; custom declarations and aliases may also appear, and this is not a universal request-admission guarantee.
- Both adapters refuse upstream redirects. They honor the connection's applicable proxy policy, but reject configured relay paths that cannot guarantee redirect refusal instead of silently sending inference data through them or falling back directly.
- The public speech route dispatches Ollama directly to its adapter. A direct internal `handleTtsCore` call is different: it defaults to MP3, which Ollama rejects, and does not pass the public route's voice, signal, speed or instructions options. Internal callers must explicitly request WAV for the tested WAV path; this is not equivalent to the public route.


### Native Codex Images

The image path uses native JSON `/backend-api/codex/images/generations` or
`images/edits`, rather than selecting a text model and injecting a Responses
tool. `cx/gpt-image-2` is the canonical route; the three registered legacy
text-image aliases explicitly map to it without rewriting stored routes.
Native image/generation IDs and exact reported usage are retained. JSON,
single-image binary and client SSE delivery have separate contracts. This
transport does not establish account feature access or permit paid replay after
an accepted/ambiguous generation. See the
[deep audit](audit/2026-11-17-deep-stability-audit.md) for pinned source evidence.
Legacy `image_detail` is accepted as an unused compatibility hint, not a native
Images control; the dashboard excludes it and other hidden fields from payloads.
Binary requests with multiple outputs are refused before dispatch. Public OpenAI
GPT image routes retain applicable native parameters; `stream: true` and
`partial_images` are rejected before dispatch because that route returns JSON.

## 3) Persistence Layer

The [deep stability audit](audit/2026-11-17-deep-stability-audit.md) records
automatic additive schema 4 upgrade fixtures, initialization recovery, exact
pending/usage bookkeeping and transactional compatible-node mutations. Current
source uses [schema 8, migration ledger 5](MIGRATION.md#schema-8-client-keys-in-usage-records).
The earlier target numbers below identify when each change was introduced.

### Rebrand startup boundary

`cli/hooks/dataDirectory.js` resolves state before any database, runtime-secret or certificate initialization. Explicit `DATA_DIR` remains authoritative and is not relocated. Otherwise it can discover stopped `~/.zenrouter` or `~/.9router` state and migrate to `~/.kitsune-router` (Windows equivalents under `%APPDATA%`). It stages a private verified copy and a SQLite-consistent snapshot, then reserves the destination with a lock/incomplete marker until publication has been verified. Original state is retained, partial destinations cannot be opened, and unsafe/busy/ambiguous/damaged sources or destination overwrite are refused. This is distinct from the SQLite schema migrations below.

Keep `secrets.json`, `machine-id`, `auth/` and `mitm/` together with SQLite. Encryption derivation constants and trusted root subjects/keys intentionally retain their original values. Runtime caches are regenerated, not migrated as active binaries. Containers keep the same volume/mount at effective `DATA_DIR`, default `/app/data` or a supported custom absolute path; rollback does not merge subsequent writes backwards. See [MIGRATION.md](MIGRATION.md) for operator controls and refusal handling.

The process-isolated regression harness does not relax this production boundary: unreadable same-UID ownership still fails closed. Restricted Linux operators can stop/back up state and retain it with explicit `DATA_DIR` without relocation, or request privileged review. Bounded Linux evidence does not certify general non-root support; native Windows/macOS migration remains unverified. See [historical 1.0.2 release notes](../releases/RELEASE_NOTES_v1.0.2.md) for the timestamp-controlled cache test, source gates and private container publication; production ordering is unchanged.

Startup recognizes legacy-prefixed operator settings at the migration boundary without rewriting environment files; explicit current names win. Process-only trusted-peer proof tokens are never imported. An existing implicit legacy SAML entity ID is persisted when no custom issuer was saved; fresh installations use `urn:kitsunerouter:sp`. Do not replace an existing IdP configuration to make its name look new.

Primary state is **SQLite** under `src/lib/db/`, accessed exclusively through
Bun's built-in `bun:sqlite` driver (the gateway requires the Bun runtime; there
is no alternative engine). SQLite's native locks serialize writes. [SQLite ownership and recovery](MIGRATION.md#sqlite-engine-ownership-and-recovery)

Native `BEGIN IMMEDIATE` transactions acquire the write lock before
read-modify-write work. One transaction writes at a time, and WAL allows
readers to retain consistent snapshots. Processes must share the actual database
and sidecars on a local filesystem with SQLite locking and shared memory.
Native adapters use passive checkpoints. A long-lived reader can delay completion
and let the WAL grow. Statements and transactions run synchronously on the
gateway thread and can spend up to five seconds waiting on a busy lock.
[SQLite WAL](https://sqlite.org/wal.html) · [Shared deployment requirements](INSTALLATION.md#shared-sqlite-state-on-one-host)

Native runtime writes use WAL with `synchronous=NORMAL`. That preserves
committed transactions across an application-process crash, while abrupt system
failure or power loss can roll back recent commits. Native schema upgrade
transactions temporarily use `FULL`. [SQLite synchronous modes](https://sqlite.org/pragma.html#pragma_synchronous)

- file: `${DATA_DIR}/db/data.sqlite` (or `~/.kitsune-router/db/data.sqlite`)
- ⚠️ keep `DATA_DIR` ABSOLUTE for the standalone/bun build (it chdirs into
  `.next/standalone`; a relative path silently creates a fresh empty DB)
- entities: providerConnections, providerNodes, modelAliases, combos,
  apiKeys, settings, pricing, usageHistory/usageDaily/requestDetails
- startup integrity gate (`src/lib/db/integrity.js`): `PRAGMA quick_check`
  runs before any schema migration or backup pruning; on corruption boot
  throws `DatabaseCorruptionError` instead of starting with an empty
  accounts list, and the driver chain never falls through to another
  adapter. Recovery is manual — verify a candidate under
  `${DATA_DIR}/db/backups` with `PRAGMA quick_check`, then restore it.

Declarative schema/backup target 5 indexes `usageOutbox(acceptedAt)` for FIFO
projection. Ties use SQLite rowids. A partial index covers previously failed
events. One SQLite snapshot reads the trigger-maintained queue depth and bytes,
the oldest acceptance time, and the failure count. Under the SQLite writer
lock, the projector inspects the byte sizes of the first 128 eligible rows
in FIFO order. With fewer than 64 ready events, it projects at most 20 per
turn. At 64 or more it can project up to 128, subject to the same 256 KiB
payload limit and an approximate eight-millisecond work budget. At least
one eligible event can make progress. Serialization, commit and contention
can take longer. Remaining work resumes on the next event-loop turn.

Each batch reads and writes one daily summary per affected date and increments
the lifetime counter once. History, summaries, and removal from the outbox
commit in the same write. If the grouped savepoint fails, the projector retries
individual events in savepoints while it still holds the write transaction.
Concurrent pricing calls share an in-flight read of saved prices per database.
Each quote still checks scope revisions and resolves its own provider, node,
model, service tier and timestamp. See [native SQLite measurements and queue
metrics](audit/2026-12-22-usage-throughput.md).

Usage stats aggregate recent requests by minute in SQLite and compute exact
latency ranks from grouped counts. Concurrent requests for the same period and
key can share a read before its SQLite snapshot begins. A subsequent call
opens a fresh snapshot. Display labels come from the same snapshot, without
loading connection metadata or credentials. Since [schema 8](MIGRATION.md#schema-8-client-keys-in-usage-records),
per-key reads seek by configured key ID, never by display mask or raw key.
Unregistered keys retain separate digest identities. Treat `byApiKey` map
keys as opaque; use the row's `keyId` for configured-key filters.
[Per-key usage reports](OPERATIONS.md#per-key-usage-reports) use attributable
retained requests. A custom range supplies both `startDate` and `endDate`
(`YYYY-MM-DD`), covering 1–60 inclusive gateway-local days through today,
without `period` or `view`. Do not infer key ownership from historical daily
totals or write a raw gateway key into a receipt.

The Usage dashboard subscribes to `/api/usage/stream?mode=activity` for
`pending`, `activeRequests`, `recentRequests` and `errorProvider`. This mode
never builds an all-time report. Concurrent listeners can share a recent-history
read. Both stream modes send `usage-updated` after a committed projection.
The dashboard refreshes the selected period's statistics and chart in parallel.
Omitting `mode` retains the full snapshots expected by older subscribers.

Per adapter, up to 256 admissions can obtain pricing and await persistence.
SQLite serializes their write transactions.
Additional arrivals wait in FIFO order. The default combined capacity is 4,096
pending event IDs and 16 MiB of serialized input snapshots per adapter.
`USAGE_ADMISSION_MAX_EVENTS` and `USAGE_ADMISSION_MAX_BYTES` can raise these
ceilings up to 100,000 IDs and 128 MiB respectively. The byte count measures
serialized snapshots. Process memory also includes JavaScript objects,
promises, active pricing results, open HTTP connections and SQLite caches. Duplicate IDs
share a pending operation. The gateway acknowledges an admission only after
durable insertion or confirmation of its existing event ID. The durable
outbox has its own 100,000-row and 128 MiB capacity limits.
[Upgrade procedure](MIGRATION.md#sqlite-schema-upgrades)

Declarative schema/backup target 4 adds the `(provider, authType, name)` lookup
index through additive synchronization. Upgrades from older schema targets or
migration ledger versions require a complete verified rollback snapshot.
Startup rechecks the schema under the write lock and can reuse a matching
completed migration by a worker running the same release. Fresh legacy JSON
sources are staged and validated together before schema/import stamps. SQLite
imports the same generation that was saved for rollback. Once SQLite is
authoritative, obsolete JSON is not parsed on every restart. A rejected adapter
initialization can retry after repair; close/reopen serialization prevents a new
consumer from receiving the closing handle.
Native upgrade snapshots include committed WAL changes and pass SQLite's
integrity check before publication.
Retention keeps the newest three completed generations with their expected
files present. Backups from older versions without completion metadata remain
available for manual review. Additive schema changes and version stamps are
committed together on initial setup and upgrade.
The independent versioned migration ledger is separate from that backup target;
neither field should be manually rewritten to force an upgrade.
Versioned migration 3 adds nullable `usageHistory.sourceTimestamp`, canonicalizes
valid explicit-zone historical index timestamps in <=500-row ID-keyset pages,
and retains changed originals. Invalid/zone-unknown values remain stored and are
excluded only from date-window matches; bare range bounds retain `idx_uh_ts`.
Daily aggregates, monetary history and frozen quote provenance are not rebuilt.
Fresh legacy absent/null timestamps stay unknown rather than becoming now;
missing/null costs become SQL NULL, with explicit zero retained.

Compatible-node endpoint/account propagation and owned deletion are
transactional, with revision invalidation. Discovery hides older orphan
declarations under reserved node IDs without deleting their raw KV/export data;
unrelated aliases, combos, pricing and historical usage remain independent.

Dashboard and CLI combo edits send the reviewed `updatedAt` in
`x-kitsune-router-combo-updated-at` using `encodeURIComponent`. The
[repository](../src/lib/db/repos/combosRepo.js) rechecks the row inside the
SQLite write transaction. A rename updates nested references, judge and
capacity selections, strategy and attempt-budget keys together. Affected
parents get new revisions even for same-millisecond edits. Stale edits,
conflicting routing settings and deletion of a referenced combo return 409.
A suggested preset also checks aliases and saved policies before insertion.
Browser-local display order never changes the saved fallback sequence.

Usage and request logs use the same SQLite layer:

- `src/lib/usageDb.js` re-exports the `usageHistory`, `usageDaily`, log and request-detail repositories
- State follows the absolute `DATA_DIR`; `usage.json` is a legacy import source, not the active usage database
- Configuration mutations advance persisted scope revisions in the same transaction. Bounded per-adapter node/combo/connection/key/settings/pricing caches include access/filter parameters and reject stale in-flight snapshots across native SQLite workers. Runtime rotation counters use separate views. Full imports additionally advance the process-local generation and refresh dependent connection/project/quota/MITM state. Pending requests, account-selection mutexes and in-flight OAuth refresh deduplication are process-local. An active dashboard usage stream polls for committed usage from other workers. Use a separately supervised production server for each deliberate same-host replica.
- Native prepared statements retain a 256-template LRU working set. All adapters
  reject transaction callbacks that return a Promise or thenable and roll back
  synchronous writes before commit or nested savepoint release.
  Asynchronous continuations must run outside transactions. The only supported
  database implementation is the runtime’s `bun:sqlite`. An unavailable
  driver or a damaged database is a startup failure, not permission to create
  an unrelated empty database.
- Usage acceptance freezes event identity, token snapshot, recorded timestamp, delivered tier and resolved quote in `usageOutbox`. A unique event index prevents replay duplication. Each bounded projection batch commits history, daily totals, lifetime counts and queue removal together. Individual savepoints keep a failed event queued for retry while other events in the batch can commit. `enqueueRequestUsage` acknowledges the outbox commit under the runtime's SQLite durability policy. `saveRequestUsage` waits for history-query visibility.
- Usage statistics read recent attempts, chart rows, totals and latency from one deferred SQLite snapshot and aggregate those results after the read transaction closes. New quotes and daily summaries include measured nested cache tokens. Usage history keeps the provider payload and the quote recorded at acceptance. Imported daily summaries can contain totals with no corresponding history rows, so their recorded historical totals are retained.
- New indexed record/outbox timestamps with verified explicit zones normalize
  offsets to UTC while accepted frozen quote timestamps retain their literal
  provenance. Valid zone-less accepted timestamps remain literal unknowns,
  without an invented daily bucket or known quote. The existing
  60-second latest-activity pending watchdog remains tuple-scoped; sibling or
  unmatched completion and another account's expiry cannot erase its contribution.
- An incurred attempt retains its usage even on an upstream error or disconnect. `usage_acceptance_failed` is a local accounting failure, not provider unavailability: HTTP responses carry `x-should-retry: false`, without account cooldown, account/combo fallback or a fabricated retry time. The ByKitsune relay preserves that terminal header and does not repeat inference. An error after streaming headers remains a failed stream, not a success terminator.
- Recorded token costs and component costs use `number | null`: an unknown used tariff is `null`, not a zero-dollar charge
- Real free tariffs and zero token usage remain numeric zero; historical recorded costs are not repriced during endpoint backfill
- Daily/live groups, minute buckets and charts propagate unknown totals; Prometheus omits an unknown cost sample rather than publishing zero
- Cache-write totals include five-minute and one-hour subsets once; canonical TTL counters and the distinct hourly rate survive translation, persistence and pricing overrides
- Native OpenAI cache writes retain independent 30m/12h counters and tariffs. They never become Anthropic 5m/1h writes, and writes remain subsets of inclusive input.
- Supplemental `costCoverage` preserves known recorded subtotals and exact unpriced row counts. A nullable complete total stays nullable; old daily null snapshots cannot manufacture missing coverage from current prices.
- Live `today`/`24h` statistics read standard or native input/output counters, then legacy persisted token columns. Native `prompt_cache_hit_tokens` remains consistent with daily summaries; key grouping still uses non-secret IDs or digests.
- The usage stream emits `usage-updated` after projection commits. The dashboard debounces those events and refetches both `/api/usage/stats` and `/api/usage/chart` for the selected period; it also refreshes on stream open/reconnect. Failed or delayed refreshes retain the last successful snapshots with their original period labels; failures offer retry. Active/recent requests, pending state and error-provider fields are streamed independently, not treated as period totals. The original cause observed in the user's browser remains unconfirmed.

## 4) Auth + Security Surfaces

- Dashboard cookie auth: `src/proxy.js`, `src/app/api/auth/login/route.js`
- API key generation/verification: `src/shared/utils/apiKey.js`
- Provider secrets persisted in `providerConnections` entries
- Optional proxy support for upstream calls via env proxy variables (`open-sse/utils/proxyFetch.js`)
- Account-level strict proxy policy also applies to model catalogs, delegated token refresh, and credential/project caches. Cache and in-flight identities include the effective transport policy.
- A video operation shares one upstream deadline across selection, proactive
  refresh, any permitted fallback, dispatch and body reads. Each attempt keeps
  its selected proxy policy. Invalid pools and relays fail closed without direct
  fallback or a health write. Success requires complete bounded UTF-8 JSON.
  Ambiguous submissions never trigger another billable job.
- xAI video polling stays on the creating connection. If the local binding is
  missing and multiple accounts exist, supply the original
  `x-kitsune-router-connection-id` as `x-connection-id` or expect 409. Repeated
  observations of a job share its receipt. The separate paid
  `gemini/gemini-omni-1.2-flash` route uses one Developer API-key submission
  to `POST /v1/videos/generations` and returns a completed inline MP4.
  No job polling, editing, idempotency key or retry. `store: false` is not a
  retention guarantee. Retired Veo previews are not upgraded to this route.
- `open-sse/utils/accountTransport.js` snapshots a request-local account routing
  policy and carries the caller/deadline signal through media fetches and polling
  waits. STT/TTS/image paths pass this transport explicitly; they do not replace
  global fetch or a shared global account context. Independent requests therefore
  cannot borrow another account's proxy or credentials through a context swap.
- Dedicated search, web-fetch and remote HTTP image readers retain their secure
  DNS/private-address/redirect boundary. If a configured account proxy/relay
  cannot preserve that boundary, these paths reject the operation before
  authenticated dispatch rather than using an unguarded proxy or direct fallback.
  This is an explicit supported-transport limitation, not general proxy support
  for every guarded operation. Inline/data-URI image input remains a separate
  local decode path. Generated image asset downloads also use the secure image
  retrieval helper rather than an unbounded arbitrary URL fetch.
- OAuth single-flight retains every active grant within its 500-entry bound;
  new keys receive capacity backpressure when no completed result can be evicted.
  Diagnostics record allowlisted codes/status/error types, not raw credentialed
  payloads. Dashboard login tracking is bounded at 4,096 addresses plus one
  shared overflow bucket, preserving active locks during cardinality floods.
- SAML callbacks require a one-use, signed request correlation bound to browser state. Use HTTPS for cross-site POST callbacks (`SameSite=None; Secure`). The outstanding-request cache is process-local; route login start and callback to the same process. Restarts invalidate pending logins.
- OIDC supports public HTTP(S) issuers. Discovery issuer and advertised endpoints are validated; vetted DNS answers are pinned to each outbound socket. Token requests reject redirects. Draft tests reuse a stored secret only for the configured issuer/client pair.
- CLI status aggregation returns installation/configured booleans, not host credentials. Cowork configuration access requires the existing local-only/CLI-token authorization. If an older deployment exposed a privileged CLI token, rotate it and reapply local MCP configuration.
- `fetchPublic` uses direct Undici connections so environment proxies cannot bypass DNS pinning. `fetchTrustedLocal` shares that transport and validates metadata exclusions across the complete DNS snapshot and redirects. Callers must establish socket-derived local trust before selecting private-network access. If an environment proxy applies, local MCP fails closed; use an explicit `NO_PROXY` exemption.
- GitLab PAT verification requires the existing dashboard authorization. Remote probes accept only public targets; trusted local peers retain private self-hosted access, never metadata. Every redirect is rejected before forwarding `Private-Token`. The eight-second limit covers DNS, connection and body consumption. Unsupported proxy transport fails closed, and upstream bodies/exceptions never reach responses or logs. Explicit HTTP URLs retain their existing behavior; use HTTPS for credential confidentiality.
- Dependency cleanup (source change, 2026-10-18): root and CLI no longer depend on `node-forge`. MITM certificate generation uses WebCrypto and `@peculiar/x509`; existing unexpired roots remain unchanged and legacy PKCS#1/PKCS#8 private keys are imported through Node's crypto APIs. The asynchronous root/leaf API is awaited by startup and SNI. This does not change already-published npm/Docker artifacts or install a new root in a system trust store.
- Provider-node validation and suggested model catalogs use the same DNS-pinned public/trusted-local boundary. Private access requires `isLocalRequest`, metadata remains forbidden, each redirect is revalidated, and cancellation spans DNS, connection and bounded JSON reads. Credentialed error bodies are not returned to the dashboard.
- Remote-image requests use the engine's independent public-address policy, not the app helper. Literal IPs bypass DNS only after validation; every DNS record must be well formed and public. Mapped/NAT64 IPv4 is checked against the IPv4 ranges, and local-use, multicast, benchmark and documentation ranges are rejected.
- The standalone HTTP wrapper bounds inbound body size and upload time, including requests that Next.js has to inspect for routing. Optional `KITSUNE_ROUTER_HTTP_MAX_IN_FLIGHT_BODY_BYTES` reserves wire bytes and decompression headroom through response completion. Exhaustion returns 503 with `Retry-After: 1` before dispatch. It is not a process memory limit.
- Chat, Responses, Gemini, search, embeddings, Images, Speech and token counts apply authentication policy and the shared inference budget before bounded JSON decoding. The shared decoder accepts one coding: `identity`, `gzip`, `x-gzip` or supported `zstd` (8 MiB maximum window). Unsupported or stacked codings return 415. The outer bounds are 32 MiB on the wire, 64 MiB expanded and 30 seconds; individual routes may be stricter. Multipart and video uploads have separate contracts.
- Dashboard sessions use a persisted SQLite epoch and per-session revocation. The gateway API key and local CLI secret have independent lifecycles. The Usage, Console Logs and MCP management streams close before HTTP drain, leaving time for inference completion, accounting and SQLite teardown.
- MITM interception trust does not imply upstream trust. Outbound ALPN, HTTP/2, and HTTPS connections validate upstream certificates and hostnames; failures return 502 without insecure retry. For an operator-managed CA, use Node's explicit startup trust contract (`NODE_EXTRA_CA_CERTS`); never disable TLS verification or add the interception root implicitly to upstream trust.

Current source also preserves multipart byte/field boundaries by serializing
STT forms through matching Undici FormData/Request objects before sending their
streams through the existing fetch/proxy route. Fal credential validation is a
bounded read-only catalog GET, shared by new and saved connection checks; HTTP
429/5xx remain inconclusive rather than being classified as valid credentials.
Qoder catalog visibility includes returned `enable:false` rows as an explicit
display-policy change, not a provider entitlement decision. These selected
upstream adaptations and their remaining boundaries are recorded in the
[November 17 reconciliation](audit/2026-11-17-upstream-reconciliation.md).

### Client release and protocol identities

`open-sse/config/clientReleases.json` records publisher releases for reference. `open-sse/config/clientVersions.js` holds separately reviewed transport identities. An app release does not establish its bundled SDK or signed protocol, grant access or authorize presenting a different client identity. Antigravity IDE, CLI and Hub are separate release lines.

Native Antigravity uses its established CLI transport profile for inference, usage, project discovery and probes. The IDE has its own profile for opt-in MITM compatibility. The December 2 Antigravity product matrix lists Argon and Gemini 3.8 Flash for Gemini Enterprise. Authenticated account availability remains independent. [December 2 provider review](audit/2026-12-02-provider-contracts.md)

OpenCode Free (`oc/`) selects the published API and limits from the [bundled catalog](../open-sse/providers/metadata/opencodeCatalogData.js). Saved IDs without a published route use the matching `/inference/v1/` compatibility path. The Free executor sends OpenCode's [signed-out public credential](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/plugin/provider/opencode.ts#L502-L507) and requests SSE. The gateway aggregates the result for JSON callers. A downstream gateway key never becomes the upstream credential.

[OpenCode V2](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/session/model-request.ts#L537-L550) can use a parent or fork source for cache affinity while the child has its own session ID. Kitsune preserves the native user agent, the two distinct values and the caller's tools. Other Free requests identify Kitsune Router. Go accepts other coding agents: explicit conversation identifiers are scoped to the connection and gateway key before transmission. Go and paid Zen use their own configured keys.

The [9Router v0.6.5 executor](https://github.com/decolua/9router/blob/e6214d74f5830fb8f2301cdf449d471031f0e154/open-sse/executors/opencode.js#L478-L507) distinguishes a temporary inference overload from free quota exhaustion. Kitsune applies that backoff only to a complete, recognized overload with no reset, replay veto or evidence of work. Each retry uses the same session and network route and checks the caller signal, attempt window and Free cooldown. Confirmed usage limits stop implicit retries. A configured sequential combo can still select an independent destination when replay is safe. [Troubleshooting OpenCode 429s](OPERATIONS.md#opencode-rate-limits)

Devin initializes ACP with integer major version `1` and `clientCapabilities`; incompatible peers terminate through the subprocess cleanup path.


## 5) Legacy Cloud Sync

The cloud-sync implementation was removed in commit `3cca2252`. There is no
current sync scheduler or `/api/sync/cloud` route. Legacy settings and UI URL
fields remain for compatibility; they do not provide state synchronization.
`BASE_URL` / `NEXT_PUBLIC_BASE_URL` still participate in SSO callback construction.

## Request Lifecycle (`/v1/chat/completions`)

```mermaid
sequenceDiagram
    autonumber
    participant Client as CLI/SDK Client
    participant Route as /api/v1/chat/completions
    participant Chat as src/sse/handlers/chat
    participant Core as open-sse/handlers/chatCore
    participant Model as Model Resolver
    participant Auth as Credential Selector
    participant Exec as Provider Executor
    participant Prov as Upstream Provider
    participant Stream as Stream Translator
    participant Usage as usageDb

    Client->>Route: POST /v1/chat/completions
    Route->>Chat: handleChat(request)
    Chat->>Chat: assign request ID, authenticate, rate-limit, decode once
    Chat->>Model: resolve requested model, alias or combo

    opt Combo model
        Chat->>Chat: order eligible members or schedule a bounded Fusion panel
    end

    Chat->>Auth: select within model and parent budgets
    Auth-->>Chat: reserve eligible account and snapshot transport
    Chat->>Auth: renew if due, verify applicable provider access
    Chat->>Core: handleChatCore(body, modelInfo, credentials)
    Core->>Core: validate and translate to selected wire format
    Core->>Exec: execute(provider, transformedBody)
    Exec->>Auth: recheck admission, cancellation and attempt window
    Exec->>Prov: upstream API call
    Prov-->>Exec: SSE/JSON response
    Exec-->>Core: response + metadata

    opt Proven uncharged rejection and renewable grant
        Core->>Exec: refreshCredentials()
        Exec-->>Core: refresh result
        Core->>Auth: recheck account, transport and attempt window
        opt Same eligible credential and no replay veto
            Core->>Exec: retry within budget
        end
    end

    Core->>Stream: inspect eligible stream prefix or parse JSON
    opt Live output
        Stream-->>Client: translated deltas
    end
    opt Incurred work, including failed or cancelled work
        Stream->>Usage: enqueue frozen receipt with attempt event ID
        Usage-->>Stream: durable acceptance or local failure
    end
    Stream-->>Client: terminal outcome or JSON reply if still connected
```

### Response transport contracts

- The hot path reads native streams incrementally, with bounded per-event framing and demand-aware cancellation. Invalid UTF-8 cannot be repaired into an executable tool argument. For buffered replies the body deadline and decoded-byte limit are distinct from connection and header deadlines. The authenticated Translator workbench is separate: it holds a bounded diagnostic capture until it has checked the provider's response and accepted observed usage. [Transport budgets](OPERATIONS.md#transport-budgets)
- Responses item identity, call identity and output index serve different purposes. An argument fragment cannot authorize execution, nor can it be paired to a different pending call merely because the names match. Failed streams cannot synthesize completed tools. Typed native media and opaque signatures remain attached to their original turn and part.

- PDF/document admission happens before upstream dispatch, including native
  passthrough and CLI warmup shortcuts. A route with `pdf: false` returns HTTP 400
  `unsupported_parameter` and the original source-part location instead of sending
  omitted-file prose. Literal JSON tool data is not parsed as an attachment.
  Native Codex/ChatGPT transport has no supported document input variant; this
  restriction does not apply to the separate public OpenAI PDF API. Working
  Gemini document serializers retain typed bytes, not text summaries invented by
  the gateway.
- Response handling uses the executor's actual response format and the selected per-model transport, not the provider's default format. Same-format streams retain native Messages/Responses/Google envelopes; only Chat and Responses use the OpenAI `[DONE]` sentinel.
- Tool-name compression/cloaking is reversed for both SSE and JSON, including forced-SSE aggregation. Fragmented Chat names are restored with request-local state keyed by choice/tool identity; native tool starts are emitted once with complete names. Only request-map entries are renamed: literal `_ide` suffixes or `proxy_` prefixes are not evidence of cloaking. Tool argument deltas remain exact strings, without guessing cumulative snapshots from shared prefixes. Responses calls are paired by native item/output identity, including custom freeform input represented as a JSON `input` parameter for function-tool clients.
- Reasoning/opaque continuity and actual terminal usage remain independent of tool/media conversion. Incomplete or refusal terminals must not become ordinary successful tool completions.
- Generated image bytes stay in typed response channels: Chat `message.images` / `delta.images` and Gemini `inlineData` / `fileData`. Each Gemini-derived Chat image has a response-local occurrence `index`; its opaque signature stays on that image's [documented `extra_content.google.thought_signature` extension](https://ai.google.dev/gemini-api/docs/generate-content/thought-signatures) and returns to the corresponding Gemini part's `thoughtSignature`, never a later tool. These channels are never manufactured markdown, JSON prose, or base64 text. Native Messages has no generic generated-image response block, and Responses needs a real image-generation tool result; those shapes cannot be invented to claim lossless conversion.
- DeepSeek native Responses replay preserves representable input and continuity fields without adding fabricated reasoning placeholders. A declared repository transport is not proof of current hosted endpoint availability; provider catalog support must be verified separately.
- The public response `model` echoes the exact requested route ID, including aliases, review/tier/context suffixes and combo names. It is not a claim about the upstream implementation. Normalization never rewrites the dispatched upstream model. Chat JSON and SSE use Chat-shaped IDs with one ID per stream; native Responses retains native IDs/events. Endpoint format, not a Droid/Codex user-agent, owns framing.
- Chat and Responses errors use `message`, `type`, string `code` and `request_id`, with matching HTTP `x-request-id`. Messages and GenerateContent use their own error dialects; native Google errors normally carry a numeric HTTP code and RPC status. `open-sse/utils/clientErrors.js` redacts secrets and private diagnostics. Quoted rejected input cannot supply quota evidence or lock siblings. Typical outcomes include 429 for quota, 503 for capacity or credits, 404 for a missing model and 410 for a confirmed retirement. Never infer a provider reset from a local wait.
- Numeric thinking constraints are conditional. Ordinary enabled Claude thinking requires an output cap above its selected budget (minimum budget 1024), not a universal 2048-token output minimum. Only supported native interleaving allows the documented exception. Explicit budgets are preserved or rejected; generated defaults can fit the unchanged cap. Supported native Gemini levels remain usable; unsupported or conflicting efforts fail explicitly. Structured output is preserved only for representable destination controls; bounded non-strict Gemini schemas do not imply a strict-generation guarantee.
- Ordinary model discovery omits explicitly rejected built-ins and private audit/build provenance. Saved registry resolution and deliberate same-kind custom declarations remain; full provenance stays on the authenticated `/api/models` surface. Discovery cannot promise account quota, entitlement or live acceptance. Unknown independent input ceilings and Antigravity subscription tariffs remain unknown.
- Codex default instructions are injected when absent; upstream input/cache counters include the transmitted prefix and may reflect a shared cache on a client's first request. No constant token offset is subtracted. USD API reference tariffs, subscription credits, cache-write lifetimes and inclusive/exclusive tier thresholds are distinct facts; optional cache/tier fields are not manufactured when unreported.

## Combo + Account Fallback Flow

```mermaid
flowchart TD
    A[Incoming model string] --> B{Combo name?}
    B -- Yes --> C[Load ordered combo members]
    B -- No --> D[Single model]
    C --> E[Try model N]
    E --> F[Resolve provider and model]
    D --> F
    F --> G[Check budget and select eligible account]
    G --> H{Admitted?}
    H -- No --> S{Safe to advance a configured combo?}
    H -- Yes --> J[Prepare, recheck and dispatch]
    J --> K{Valid response or live handoff?}
    K -- Yes --> L[Deliver and settle this attempt]
    K -- No --> M{Uncharged and safe to retry?}
    M -- No --> N[Settle observed work and return error]
    M -- Yes --> O{Account retry allowed?}
    O -- Yes --> G
    O -- No --> S
    S -- Yes --> Q{Combo has another model?}
    S -- No --> N
    Q -- Yes --> E
    Q -- No --> R[Return final error]
```

The diagram covers sequential fallback. `checkFallbackError` uses `FALLBACK_SCOPE.ACCOUNT` by default. The combo boundary passes `FALLBACK_SCOPE.COMBO` and retains structured error codes. A destination-specific failure such as a confirmed invalid model ID can advance a combo without rotating or cooling healthy accounts. Generic client failures, policy refusals and cancellation remain terminal.

`providerAttemptBudget` and `comboAttemptBudget` limit new selections and sends, not the lifetime of an admitted stream. Declared aliases, nested members and parallel seats share the matching resolved-model counters. Every applicable rule must allow the attempt. Fusion shares four panel slots across the entire tree. Each panel answer and the final turn can incur usage; an empty judge answer or an abandoned seat cannot authorize replay of an already submitted panel. [Controls and examples](LOAD-BALANCING.md) · [Routing and retries](audit/2026-12-28-upstream-reconciliation.md#routing-and-retries)

A canonical Codex HTTP 400 ChatGPT-plan denial naming the attempted wire model keeps cooldown 0 without writing credential health. `auth.js` stores at most 500 process-local routing hints for `CODEX_ENTITLEMENT_DENIAL_MS` (30 minutes). Hashed keys bind the database, selection import generation, actual credentials/account/workspace and normalized model family; entries retain only expiry and persistent import revision. Preference applies after quota/lock/exclusion eligibility, and a denied-only eligible pool still probes upstream and returns its real error. Attempt context, cancellation checks and import/credential fences prevent stale callbacks from changing replacement hints or health. A matching current success clears its hint; callers without attempt context retain zero-cooldown fallback without learning or clearing hints. These observations do not establish catalog entitlement or live provider acceptance.

Canonical account-specific entitlement denials reset, rather than increment, the generic consecutive-systemic-error circuit breaker. This lets a later eligible account answer after three denied accounts; other systemic failures retain their fast-fail threshold.

Each Codex request snapshots its initial active account IDs. Retries re-read current activation, locks and credentials, but newly added IDs wait for a new request, keeping entitlement fallback finite. Typed quota/billing evidence retains its availability cooldown rather than matching the zero-cooldown account-restriction rules.

The nonstream handlers reject zero-output, nonfinal Chat completions as HTTP 502 `empty_response`, including SSE aggregation. A complete, uncharged empty shell can yield to a configured alternative. Generated content in any choice, opaque reasoning, tools, refusals, media, incurred usage and valid terminal no-ops prevent empty-response replay. Missing response bytes are not proof of an empty generation.

## OAuth Onboarding and Token Refresh Lifecycle

```mermaid
sequenceDiagram
    autonumber
    participant UI as Dashboard UI
    participant OAuth as /api/oauth/[provider]/[action]
    participant ProvAuth as Provider Auth Server
    participant DB as localDb
    participant Test as /api/providers/[id]/test
    participant Exec as Provider Executor

    UI->>OAuth: GET authorize or device-code
    OAuth->>ProvAuth: create auth/device flow
    ProvAuth-->>OAuth: auth URL or device code payload
    OAuth-->>UI: flow data

    UI->>OAuth: POST exchange or poll
    OAuth->>ProvAuth: token exchange/poll
    ProvAuth-->>OAuth: access/refresh tokens
    OAuth->>DB: save grant against matching provider identity
    DB-->>OAuth: committed connection
    OAuth-->>UI: save result for originating flow

    UI->>Test: POST /api/providers/[id]/test
    Test->>Exec: supported credential check or renewal
    Exec-->>Test: evidence or inconclusive result
    Test->>DB: conditionally persist matching result
    Test-->>UI: validation result, not inference entitlement
```

Proactive checks in `src/sse/services/tokenRefresh.js` queue by connection through the database reread, upstream refresh and persistence attempt. Each caller retains its own `force`, transport policy and contextual fields. Newer persisted access/expiry state is adopted even when the refresh token does not rotate.

GitHub Copilot service-token freshness uses its own expiry, independently from the OAuth `lastRefreshAt`. Adoption copies only service-token fields and synchronizes top-level/nested carriers. It does not overwrite caller proxy metadata or mark the OAuth grant refreshed. Existing policy-aware single-flight and ten-second result caches remain intact.

The proactive per-connection queue is process-local. The default executor also uses the common provider refresh service for reactive renewal. Concurrent consumers of the same eligible rotating grant and policy share an acquisition. One cancelled waiter does not revoke the result for its peers. Credential commits compare the original account and import revision. This is not a distributed lock: supervising two workers against the same database does not serialize their remote token exchanges.

Browser callback, polling, cancellation and credential writes belong to the originating flow. A closed popup is not proof of a save. For supported browser flows, authorized `POST /api/oauth/{provider}/poll-status` with the original state, verifier and redirect URI can confirm the committed connection ID and provider. State alone does not return the ID. Receipts expire with the login and are process-local. Google uses a one-use S256 challenge; an ambiguous exchange requires a new login, not resubmission of the code.

- `lastRefreshAt` describes grant acquisition, not a label edit, last use or service-token refresh. An inconclusive early renewal need not invalidate a still-valid bearer. A known expiry or confirmed revocation stops use. Claude's provider-issued refresh deadline is separate from access expiry; Codex can shorten its scheduling window using the access token's expiry, not the ID token's.
- A transient token-endpoint failure backs off separately from model health. An unconfirmed rotating-token POST or incomplete successful reply can leave the old refresh token consumed. A bounded process-local guard prevents automatic reuse across routes; it is not a durable refresh journal.
- Scheduled renewal runs up to four workers per process. `KITSUNE_ROUTER_BACKGROUND_REFRESH_MAX_PER_MINUTE` and `KITSUNE_ROUTER_BACKGROUND_REFRESH_JITTER_SECONDS` optionally spread starts. `DISABLE_BACKGROUND_TOKEN_REFRESH` stops scheduling, not foreground renewal. None extends a token's lifetime.
- A confirmed rejected grant sets `needs_reauth`; a valid new matching grant can resolve it. A confirmed account or organization restriction sets `restricted` and takes precedence over reauthentication. Neither a routine renewal nor a new login clears that restriction. A matching reconnect preserves operator controls, including manual disablement, pauses, proxy settings, model selections, caps and independent cooldowns. Codex workspaces sharing an email stay separate.

## Removed Cloud Sync Boundary

There is no cloud-sync scheduler, enable/sync/disable route, or active outbound
cloud-sync lifecycle. Historical diagrams describing those calls are not a
deployment contract. Cloudflare/Tailscale tunnels expose this local gateway;
they do not replicate its database or OAuth state. Residual cloud URL/settings
fields are compatibility data, not an implemented synchronization service.

## Data Model and Storage Map

```mermaid
erDiagram
    SETTINGS ||--o{ PROVIDER_CONNECTION : controls
    PROVIDER_NODE ||--o{ PROVIDER_CONNECTION : backs_compatible_provider
    PROVIDER_CONNECTION ||--o{ USAGE_ENTRY : emits_usage

    SETTINGS {
      boolean cloudEnabled
      number stickyRoundRobinLimit
      boolean requireLogin
      string password_hash
    }

    PROVIDER_CONNECTION {
      string id
      string provider
      string authType
      string name
      number priority
      boolean isActive
      string apiKey
      string accessToken
      string refreshToken
      string expiresAt
      string testStatus
      string lastError
      string rateLimitedUntil
      json providerSpecificData
    }

    PROVIDER_NODE {
      string id
      string type
      string name
      string prefix
      string apiType
      string baseUrl
    }

    MODEL_ALIAS {
      string alias
      string targetModel
    }

    COMBO {
      string id
      string name
      string[] models
    }

    API_KEY {
      string id
      string name
      string key
      string machineId
      boolean isActive
    }

    USAGE_ENTRY {
      string provider
      string model
      number prompt_tokens
      number completion_tokens
      string connectionId
      string timestamp
    }
```

Physical storage files:

- main state: `${DATA_DIR}/db/data.sqlite` (or `~/.kitsune-router/db/data.sqlite`; legacy `db.json`/`usage.json` kept only for migration via `src/lib/db/paths.js:LEGACY_FILES`)
- usage stats: SQLite tables `usageHistory`/`usageDaily` + in-memory recent-requests ring (`src/lib/db/repos/usageRepo.js`)
- request details: SQLite `requestDetails` (`requestDetailsRepo.js`, payloads redacted)
- optional translator/request diagnostic sessions: `${DATA_DIR}/logs/...`

## Deployment Topology

```mermaid
flowchart LR
    subgraph LocalHost[Developer Host]
        CLI[CLI Tools]
        Browser[Dashboard Browser]
    end

    subgraph ContainerOrProcess[Kitsune Router Runtime]
        Next[Next.js Server\nPORT=20128]
        Core[SSE Core + Executors]
        MainDB[(SQLite data.sqlite)]
        UsageDB[(usageHistory/usageDaily)]
    end

    subgraph External[External Services]
        Providers[AI Providers]
    end

    CLI --> Next
    Browser --> Next
    Next --> Core
    Next --> MainDB
    Core --> MainDB
    Core --> UsageDB
    Core --> Providers
```

### Development worker mesh

The following is an **archived developer setup**, not the supported gateway runtime or current release runner. Its remote scripts still assume a host-specific Node environment. Use [the Bun verification guide](../tests/README.md#install-and-run) for this checkout. The SSH aliases are operational identities, not product names.

`scripts/worker-mesh.mjs` manages a development-only Mutagen 0.18.1 star: the local checkout is the hub and each isolated worker workspace is a leaf. There is no worker-to-worker sync cycle or production target. SSH aliases `zen-mesh-node1` and `zen-mesh-node2` must use their expected IPs, `User root`, `BatchMode yes`, `StrictHostKeyChecking yes`, and `ForwardAgent no`; verify host keys out-of-band first. Install the official Mutagen binary and agents archive under `~/.local/share/kitsune-router-worker-mesh/tools`, verifying the release SHA256SUMS, or set `WORKER_MESH_MUTAGEN`.

```bash
node scripts/worker-mesh.mjs create
node scripts/worker-mesh.mjs status
node scripts/worker-mesh.mjs conflicts
node scripts/worker-mesh.mjs flush
node scripts/worker-mesh.mjs job node1 deps
node scripts/worker-mesh.mjs job node2 deps
node scripts/worker-mesh.mjs job node1 test
node scripts/worker-mesh.mjs job node2 build
node scripts/worker-mesh.mjs follow node1 JOB_ID
node scripts/worker-mesh.mjs job-status node1 JOB_ID
node scripts/worker-mesh.mjs stop
```

- Two-way-safe sessions preserve divergent edits as conflicts; flush refuses reported conflicts or scan/transition errors. Resolve intentionally before retrying. A two-pass flush carries reverse edits through the hub; it is a synchronization barrier, **not** a source lock. Freeze edits during build/test/lint/audit verification.
- Secrets, `.env*` (including examples), DBs, logs, history, SSH keys, dependencies, build products, and symlinks are excluded. Treat every synchronized source file as readable by both worker administrators; filename exclusions are not a substitute for keeping secrets out of source.
- Worker state is isolated under `/root/kitsune-router-worker-mesh/{workspace,jobs,runtime}` with private permissions. Jobs use synthetic authentication values and private HOME/DATA_DIR, never production state. Per-node locking rejects concurrent jobs; node2 owns builds. Vitest selects the worker count automatically.
- `lint` and `audit` are additional fixed job types; audits cover the gateway, tests, and CLI packages. Machine-readable test/audit reports stay in the private job directory. Redacted stdout/stderr and exit status survive SSH disconnects; `follow NODE JOB_ID STDOUT_BYTES STDERR_BYTES` resumes from emitted byte offsets. Output is UTF-8-safe and bounded per frame.
- The Mutagen daemon persists independently of the CLI. `stop` pauses sessions without deleting archives; `create` resumes. After a workstation restart, run `create` again. No OS startup service, public listener, firewall change, or production deployment is installed.
- Network latency and availability remain finite; keepalives detect broken SSH sessions but cannot guarantee uninterrupted transport. Detached execution and persisted output allow recovery without replaying the job.


## Module Mapping (Decision-Critical)

### Route and API Modules

- `src/app/api/v1/*`, `src/app/api/v1beta/*`: compatibility APIs
- `src/app/api/providers*`: provider CRUD, validation, testing
- `src/app/api/provider-nodes*`: custom compatible node management
- `src/app/api/oauth/*`: OAuth/device-code flows
- `src/app/api/keys*`: local API key lifecycle
- `src/app/api/models/alias`: alias management
- `src/app/api/combos*`: fallback combo management
- `src/app/api/pricing`: pricing overrides for cost calculation
- `src/app/api/usage/*`: usage and logs APIs
- `src/app/api/cli-tools/*`: local CLI config writers/checkers

### Routing and Execution Core

- `src/sse/handlers/chat.js`: request parse, combo handling, account selection loop
- `open-sse/handlers/chatCore.js`: translation, executor dispatch, retry/refresh handling, stream setup
- `open-sse/executors/*`: provider-specific network and format behavior

### Translation Registry and Format Converters

- `open-sse/translator/index.js`: translator registry and orchestration
- Request translators: `open-sse/translator/request/*`
- Response translators: `open-sse/translator/response/*`
- Format constants: `open-sse/translator/formats.js`

### Persistence

- `src/lib/db/index.js` (+ repos): persistent config/state (`src/lib/localDb.js` is a compat shim)
- `src/lib/usageDb.js`: usage history and rolling request logs

## Provider Executor Coverage

### Model fact provenance

The complete October 17, 2026 catalog review is recorded in
`docs/audit/data/catalog-review-20261017.json`. It covers 120 providers, 1,165
explicit registry rows and 565 reviewed metadata records; 683 chat rows lack an
equivalent literal models.dev match and 42 compared fields remain unknown.
Zero actionable compared capability mismatches does not mean all routes were
verified. The historical snapshot is reconstructed from commit
`22dc88b304dd15ab1c1692794ead3696bc97994d`, separately from current API captures.

Gemini 4 Argon, Carbon, Hydrogen, and Neon share a 1,048,576-token window for
input, thinking, and output. Direct GenerateContent allows up to 65,536
streaming output tokens. The non-streaming ceiling is 32,768 on Argon and
Carbon and 65,536 on Hydrogen and Neon. Claude Opus 5.5 and Fable 5.2 have
1,000,000-token context windows and 128,000 synchronous output tokens.
Independent maximum input is unverified for these routes. [Google GenerateContent limits](https://aistudio.google.com/docs/long-decode?generate-content=true) · [Neon model guide](https://aistudio.google.com/docs/models/gemini-4-neon) · [Claude model overview](https://platform.claude.com/docs/en/models/overview)

Reviewed pricing fixes preserve literal provider tariffs, cache-write TTLs and
full model namespaces. Perplexity Agent's Grok tier begins inclusively at 200,000
cache-inclusive input tokens. Native OpenAI scheduled shutdown annotations do
not retire the same model on another provider. Future promotional rates are
dated metadata, not a background rewrite of historical request costs.

### Executor selection

The executable registry in `open-sse/executors/index.js` is authoritative.
Specialized adapters include Antigravity, Gemini CLI, GitHub, Kiro, Codex, Cursor,
Vertex, Qoder, CodeBuddy, OpenCode, Devin, Grok and other nonstandard transports.
Registered compatible routes without a specialized adapter use
`open-sse/executors/default.js`. Unknown names, object prototype properties
and compatible nodes without a valid destination cannot borrow a default
OpenAI URL. Engine modules share app logging/persistence
imports; this directory is a responsibility boundary, not a standalone package.

A custom chat model on an OpenAI-compatible node can set `caps.upstreamApi`
to `chat`, `responses` or `match`; `null` clears the override. `match` follows
Chat and Responses callers natively and leaves other formats on the node's
default. The setting chooses a protocol, never a different origin, key or
account. Concurrent calls on the same node can use different model settings.

Vertex selects a transport before translation. Native Gemini uses GenerateContent.
Reviewed Claude IDs use [Anthropic publisher RPCs](https://docs.cloud.google.com/gemini/platform/models/partner-models/claude/use-claude)
(`rawPredict` or `streamRawPredict`) with a Google Cloud bearer, not a raw API key.
Reviewed publisher-qualified Chat IDs use the [OpenAPI endpoint](https://docs.cloud.google.com/gemini/platform/models/maas/call-open-model-apis)
with their namespace intact. A slash alone does not select that endpoint on
`vertex`. The configured [location](https://docs.cloud.google.com/gemini/platform/resources/locations)
takes precedence over model defaults. Project discovery or token acquisition
does not bypass the final account check or grant model access.

## Format Translation Coverage

Detected source formats include:

- `openai`
- `openai-responses`
- `claude`
- `gemini`

Target formats include:

- OpenAI chat/Responses
- Claude
- Gemini/Gemini-CLI/Antigravity envelope
- Kiro
- Cursor

Recognized endpoints fix the client format; otherwise the gateway examines the payload. The resolved model and transport select the target. A registered direct translator takes precedence over conversion through the OpenAI Chat intermediate format.

### Request field contracts

| Intent | Chat Completions | Responses | Claude Messages | Gemini |
| --- | --- | --- | --- | --- |
| Sampling | `temperature`, `top_p` | `temperature`, `top_p` | `temperature`, `top_p`, `top_k` on supported legacy models | `temperature`, `topP`, `topK` on supporting models |
| Stops / seed | `stop`, `seed` | No native equivalent | `stop_sequences`; no seed | `stopSequences`, `seed` |
| Output limit | `max_completion_tokens` or legacy `max_tokens` | `max_output_tokens` | `max_tokens` | `generationConfig.maxOutputTokens` |
| Instructions | Ordered system/developer messages | `instructions` plus ordered system/developer input | Top-level `system` | `systemInstruction.parts` |
| JSON contract | `response_format` | `text.format` | `output_config.format` for native JSON Schema | `responseMimeType` plus `responseJsonSchema` or legacy `responseSchema` |
| Function choice | none / auto / required / named function | Same choices, flat named function | none / auto / any / tool | NONE / AUTO / ANY, optionally restricted names |
| Parallel choice | `parallel_tool_calls` | `parallel_tool_calls` | Inverse `disable_parallel_tool_use`, except the none variant | No equivalent disable control |

- Native structured-output schemas are not replaced by prompt instructions when the target supports them. Standard Gemini/Vertex function declarations use `parametersJsonSchema`; Cloud Code envelopes retain their restricted Schema cleaner. Legacy Gemini Schema types and nullable nodes are converted to JSON Schema on reverse requests. Names, descriptions and optional strict flags remain native where supported; Gemini has no per-function strict flag, and VALIDATED calling is not an identical cross-vendor guarantee.
- Every system/developer instruction survives Chat/Responses conversion, including structured text and later instruction turns. Opaque user attribution maps between Chat/Responses `user` and Claude `metadata.user_id`; arbitrary metadata is not an interchangeable Claude user identifier or Gemini label map.
- Stateful Responses `previous_response_id`/`conversation` references require a native Responses destination. Stateless destinations reject them with a request-scoped unsupported-parameter error rather than deleting inherited context or fetching unknown private history; null references are unset. Native tool/opaque continuity items stay on their supported native path.
- Generated assistant attachments remain typed media. Gemini model turns and supported Messages/Responses input retain the assistant role; strict Chat lifts assistant images into a user vision turn after the contiguous tool-result run. No bridge serializes image bytes as JSON prose or manufactured markdown.
- Google image signatures remain opaque metadata on their corresponding typed image blocks (`extra_content.google.thought_signature`) and replay as the same native image Part's `thoughtSignature`. Signed text, server tool invocations and client functions retain separate ownership across Google transports, even with reused IDs. Conflicting signatures fail validation rather than borrowing a neighboring proof. No session cache fabricates missing signatures. Ordinary Chat answer content is not changed into arrays for continuity transport.
- Hosted tools are not client functions. A partial argument, a server tool record or a missing safety verdict cannot authorize execution. Native Claude safeguards retain provider-returned results and their tool-use IDs on supported routes; other upstreams cannot supply an Anthropic authorization. [Translation and tools](audit/2026-12-28-upstream-reconciliation.md#translation-and-tools)
- On Core's owned request containers, recognized legacy media arrays in Gemini function results are normalized once into adjacent native Content media parts, including same-format/passthrough requests. Existing caller-native FunctionResponse.parts stay unchanged; newly created nested multimedia responses are not assumed supported on older models. Legitimate repeated images, parallel IDs, errors and sibling metadata survive; ordinary Structs and literal JSON/base64 prose are not scanned or parsed as images.
- Unsupported vendor-only controls are not fabricated: Responses has no seed/stop controls, Claude has no seed or general JSON-object switch, and Gemini has no parallel-disable switch. Legacy Claude JSON-object mode remains prompt-only, not a native schema guarantee. Newer Claude models reject sampling controls accepted by older models; Gemini 3.6 Flash and newer ignore top-p/top-k. Preserve provider/model restrictions rather than claiming universal losslessness.
- Gemini 4 documents `temperature`, `top_p` and `top_k` as ignored. Native Google routes return local HTTP 400 `unsupported_parameter` when the client explicitly supplies them, retaining the source parameter path instead of silently discarding intent. Other generation controls and unverified reseller routes retain their own contracts.
- Gemini 4 user Content keeps `functionResponse` Parts last after same-role merging, including native and already-merged histories. Stable ordering preserves relative media/text/opaque and parallel-response order. Pending native or translated tool calls do not acquire fabricated success responses; older model compatibility guards remain unchanged.

Primary contracts: [OpenAI Chat](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create), [OpenAI Responses](https://developers.openai.com/api/reference/resources/responses/methods/create), [Claude Messages](https://platform.claude.com/docs/en/api/messages/create), [Claude structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs), [Gemini generation](https://ai.google.dev/api/generate-content), [Gemini function controls](https://ai.google.dev/api/caching#FunctionCallingConfig), [Gemini signature replay](https://ai.google.dev/gemini-api/docs/generate-content/thought-signatures.md.txt), and [Vertex v1 discovery](https://aiplatform.googleapis.com/$discovery/rest?version=v1).


### Reasoning preservation and protocol limits

- Readable reasoning belongs in `reasoning_content`, Claude `thinking` blocks, Gemini thought parts, or Responses reasoning summaries—not visible answer text. Request histories, streaming responses, native JSON, and forced-SSE JSON must preserve ordered reasoning independently of final text and tool calls.
- Native Claude `redacted_thinking` blocks carry opaque `data`, not a thinking `signature`. Replay valid native blocks unchanged; do not apply signed-thinking validation to encrypted data. Non-native Chat bridges cannot replay Claude encrypted reasoning or signatures and must not fabricate them or expose them as text.
- The notice `[thinking block omitted: not supported on this route]` was generated by legacy request-history conversion, not an SSE warning. Ordinary thinking is handled before the unsupported-block fallback. Already-contaminated client history remains ordinary text; deleting that literal globally would corrupt legitimate input.
- Provider-requested summarized/omitted display and provider-specific history restrictions remain intentional. Preservation covers reasoning actually supplied by upstream; the gateway cannot recover reasoning an upstream withholds.
- `thinkingOffEffort` declares the effort an always-reasoning OpenAI-format route receives for disabled reasoning. Without it, the effort field is omitted and the upstream default applies.
- Visibility-only reasoning intent survives translation independently of execution mode. Gemini `includeThoughts`, OpenRouter `exclude`, and Responses summary controls do not invent effort, a thinking budget or Kiro adaptive thinking. Responses `summary: null`/`"none"` requests omitted reasoning, including across formats; `generate_summary` is a legacy alias. Claude's native thinking union requires an explicit mode/effort alongside display; a display-only translation returns `unsupported_parameter` instead of creating an invalid union or choosing a mode for the caller.
- Mistral's verified Chat transport uses `reasoning_effort`, not model-family native thinking flags or replayed `reasoning_content`/`reasoning` fields. Its recognized ThinkChunk/TextChunk arrays are normalized into separate reasoning and answer channels; unrelated multimodal/opaque arrays are not flattened. Other providers retain their native dialects; unverified reseller endpoint changes are not inferred from model names.
- OpenAI→Claude honors `max_completion_tokens` before `max_tokens`. Existing model ceilings still apply. A generated thinking budget can shrink to fit; an impossible explicit budget returns HTTP 400 rather than raising the cap or changing the requested budget. An omitted-cap default is not a verified ceiling for an unlisted model.
- Codex HTTP generation sends a valid explicit allowance as `max_output_tokens`. A cap below 16 returns `invalid_output_budget` before generation; omission stays omitted. This does not set a universal minimum for other providers or authorize increasing a client cap on retry.

### Usage accounting across formats

- A token snapshot is not a delta. Merge cumulative reports for the same response by observed field. A measured correction, including zero, can replace an earlier value; an omitted field cannot erase a known split. Estimates never supersede measurements. A total alone leaves both legs unknown, and a lone input count does not imply zero output.
- Each incurred attempt has one event ID across terminal callbacks, even on failure, cancellation or incomplete output. A charge-only receipt preserves the amount without inventing tokens or a tariff estimate. Provider credits, reported charges and estimated costs at the delivered tier remain distinct. Never repeat an uncertain delivery to improve accounting. [Earlier receipt examples](audit/2026-12-25-upstream-reliability.md#usage-and-prices) · [Current accounting boundaries](audit/2026-12-28-upstream-reconciliation.md#usage-and-prices)

- Claude prompt totals include uncached input plus cache reads and writes once. OpenAI usage details preserve supplied fields (including zero) and fill missing cache splits from native counters.
- Gemini thought tokens belong to completion/reasoning, not prompt. Missing totals derive from prompt plus completion; supplied numeric totals remain authoritative, including zero.
- CommandCode input totals remain cache-inclusive. Cache-write detail is exposed independently; read/write splits must not be added to inclusive prompt totals again.


### Multimodal translation and capability routing

- **Remote image URLs and inline base64**: Remote image URLs dispatched to Claude are prefetched and converted to inline base64 before reaching the Messages API. The translation downloader uses HTTP/1.1 to avoid an HTTP/2 teardown assertion when an error body is abandoned on Bun. DNS pinning, public-address checks, redirect restrictions, deadlines, byte limits and signature checks still apply. Claude requests with remote images preserve `OPENAI_BLOCK.IMAGE_URL` when bridging through OpenAI.
- **Multimodal tool outputs**: Screenshots and images remain typed media through the internal bridge. Destination serializers lower them after the corresponding contiguous tool replies, preserving order, occurrence ownership and raw call IDs. Native Gemini ingress retains explicitly supplied reused IDs; outbound Gemini serialization disambiguates wire IDs without changing ingress history. Image-only tool results must not become prose or an empty success.
- **Documents and video**: Claude PDF blocks map to supported OpenAI `file`/Responses `input_file` representations; Gemini retains supported typed `inlineData`/`fileData`. Unsupported destination mappings, unresolved opaque IDs and overlong signed IDs fail explicitly. Do not silently replace media with descriptive placeholders or base64 text. An operator-selected modality strip is a distinct explicit policy, not translation support.
- **Combo and fusion modality safety**: `detectRequiredCapabilities` scans the entire conversation, including earlier turns and tool results. Nested fallback prioritizes members that preserve all required media. Fusion filters the panel when capable members exist; a capable judge retains the media, while a text-only judge receives a copy with the media removed (Issue #3375). Panel-only tool-history changes do not rewrite the judge's conversation.
The 2026-09-27–2026-10-02 upstream audit adapted [#4143](https://github.com/decolua/9router/pull/4143), [#4533](https://github.com/decolua/9router/pull/4533), [#4481](https://github.com/decolua/9router/pull/4481), [#4523](https://github.com/decolua/9router/pull/4523), and [#4412](https://github.com/decolua/9router/pull/4412). Already-present streaming defaults, forced-Claude JSON conversion, Gemini system/schema fixes, and fork-specific security fixes were not duplicated. [Upstream insecure-TLS fallback](https://github.com/decolua/9router/commit/b58bd80406a24030acac6312fce519534c61947a) was rejected; certificate failures must not trigger unauthenticated TLS.

## Failure Modes and Resilience

## 1) Account/Provider Availability

- A failed dial before submission differs from a response-header timeout after an upload. Once delivery is uncertain, no alternate origin, account or combo member may repeat the POST. An idempotency key alone does not change that decision.
- Account or model cooldowns require applicable evidence. `KITSUNE_ROUTER_COMPUTED_COOLDOWN_MAX_MS` can shorten calculated quota or transient backoff only. `KITSUNE_ROUTER_POOL_WAIT_MS` can allow one bounded wait for a known opening before the first direct chat send. Neither bypasses admission.
- After eligible alternatives, a pool blocked entirely by confirmed usage limits with its earliest reset more than five minutes away returns a terminal 429 to Chat, Responses and Messages: `x-should-retry: false`, no `Retry-After`. Duration alone cannot turn an ordinary throttle, capacity problem or mixed pool into that decision. [Pool recovery](LOAD-BALANCING.md#limit-new-chat-attempts)
- upstream error text comes from `error.message`, `message`, a string `error`, or `detail` (a string, or `msg` with a short `loc` path from a list), after redaction and the public length limit
- a confirmed content rejection in a complete provider error becomes HTTP 400 before delivery, or one terminal error in the client's dialect after streaming begins. Use the provider's refusal code or narrowly matched wording when no specific code is present. Do not replay the request, change accounts, switch combo members, refresh credentials or apply cooldown. Record incurred usage once. A normal `content_filter` finish reason or an assistant refusal is not an error envelope.
- an error body without readable text keeps `HTTP <status>` for the client; the operator log adds its size, content type and top-level JSON key names, never values

## 2) Token Expiry

- Only eligible credentials can renew. A plain API key, suspended account, rejected scope or revoked grant does not justify a refresh loop.
- A 401 or 403 requires classification before renewal. Even a successful grant cannot authorize replay of an incurred, terminal or ambiguously delivered request.

## 3) Stream Safety

- disconnect-aware stream controller with Bun & Node socket-close bridge in `custom-server.js` to abort upstream work on client hangup and retain already-incurred usage; cancellation does not prove that the provider stopped charging
- incremental per-stream decoding handles split UTF-8, LF/CRLF/bare-CR lines, multiline SSE data, comments and fragmented events. Native Messages/Responses retain their own terminators; malformed or truncated EOF cannot fabricate successful completion.
- Valid deltas are emitted as soon as demand permits. Finalization waits for durable usage acceptance. Native Gemini finish candidates retain a bounded 3,000 ms grace period for a following usage-only trailer. Caller cancellation releases readers and listeners and retains observed usage.
- Chat Completions clients receive OpenAI order: the withheld `finish_reason` frame (with any usage the upstream put on it), then a requested usage-only chunk (`choices: []`), then `[DONE]`. A usage-only trailer that arrives while a finish is still withheld is held until that finish is released. Groq's `x_groq.usage` counts the request when no top-level `usage` is present.
- Missing usage metadata may require an explicitly marked estimate. Unknown or truncated accounting on an upstream HTTP error is not zero-cost success. A failure to accept measured usage is a terminal 503 even during cancellation. An aborted error-body read without measured usage returns 499 without retry or account-health changes.
- `KITSUNE_ROUTER_STREAM_PREFLIGHT_MS` optionally checks the beginning of **upstream Chat and Google SSE** before HTTP 200. Default off; bounded by 1,000 ms, the first-chunk timeout, 128 KiB of inspection and 1,024 reads. A clean empty `[DONE]` or eligible uncharged rejection can surface before handoff. A generation ID, work, invalid receipt, retry veto or ambiguous EOF prevents replay. At the limit, the live reader takes the buffered prefix and outstanding read once. After handoff a failure terminates the stream, not a second generation.
- Codex and Qoder inspect complete SSE events before committing response headers, bounded by 1000 ms and 256 KiB. Command Code applies the same time and byte limits plus a 1,024-chunk limit to its NDJSON preamble. Reaching a limit transfers the partial frame and any outstanding read to the live stream; it does not trigger a retry. Cancellation closes the upstream reader without waiting for transport cleanup.
- Qoder queue code `10605` returns HTTP 429 with available retry timing; quota codes `110`/`112` remain 403. Errors after output terminate in-band as structured SSE errors, never fabricated assistant text or a replayed request.

## 4) Legacy Services

Cloud-sync retries are not part of the current runtime; see the removal note
above. Tunnel availability does not imply database replication.

## 5) Data Integrity

- Versioned SQLite schema migrations and legacy-file import
- Corruption must stop startup instead of silently selecting a new empty database
- Configuration, usage and request details share the resolved absolute `DATA_DIR`

## Observability and Operational Signals

Model/token-price facts remain provider/product-specific. The configured pricing
view resolves every registered row plus operator-configured custom routes from
a captured pricing/node snapshot; unknown rates are visible rather than silently
missing. Runtime estimates select recorded-time native schedules and published
replacement rates before saved operator overrides. A metadata refresh preserves
previously recorded costs. See the
[client/model/pricing review](audit/18-client-model-pricing-refresh-2026-10.md).

Provider billing resolution does not use unscoped vendor-family fallbacks.
A public API price must not become a subscription or reseller tariff merely
because the model names match. Exact models.dev product/model observations are
references; only compatible public pay-as-you-go text-token rows can supply
catalog estimates. Reviewed route-specific conditions and operator overrides
remain separate. Unverified used components retain an unknown (`null`) cost.

The catalog scheduler attempts a fresh, bounded full models.dev response every
six hours. A successful complete response is validated and hashed before
publishing an immutable pricing observation to SQLite's
`catalogPricingObservations`. The old `DATA_DIR/model-pricing-observations/`
directory is a legacy import source. HTTP 304 does not extend an observation's
age. A catalog estimate is usable from its actual observation time until strictly
before 24 hours later; no rate is backdated. Newest-applicable observations are
selected by the original recorded request timestamp, preserving prior
observations for in-flight work. Missing rows in a newer observation do not revive
older tariffs. Unreadable observations or conflicting digests at the same
instant cannot establish a price. At startup and after each successful refresh, the database checks
retained requests with missing costs against the tariff valid at their recorded
time. It fills eligible costs and their daily totals in the same transaction,
using only persisted usage facts. Setting `MODEL_CATALOG_SYNC=off` keeps the
startup recovery and skips the scheduled network refresh.

Gemini Developer API quotes include separate Standard, Batch, Flex, and Priority
token rates where Google publishes them. Output includes thinking. Billed cache
storage uses token-hours, which are displayed as billing metadata. The estimator
selects the Argon, Carbon, and Flash promotion by request date. Quote displays
show unknown rates during the possible cutover interval when the publisher gives
only a civil date and the rates differ. From December 15, 2026, Google routes
the Argon API ID to Carbon. Google confirms identical Standard, Batch, Flex,
and Priority rates at that transition. Explicit Argon requests retain their
original model ID. [Google Gemini pricing](https://aistudio.google.com/docs/pricing) ·
[December 1 release notes](https://aistudio.google.com/docs/changelog#12-01-2026)

The pricing editor explains effective sources and reference-only, expired and
unmapped states. `GET /api/pricing?view=diagnostics` returns known and missing
fields, operator overrides, and the worker's exact models.dev reference for the
displayed provider and model. The editor uses this observation for the raw rates,
timestamp and source hash, including after a scheduled refresh or pricing reset.
PATCH accepts only writable pricing fields. Missing or invalid displayed costs remain unknown,
and known subtotals retain explicit unpriced coverage. The
[all-registry follow-up](audit/22-pricing-capability-localization-2026-10.md)
records the source pin, exact coverage and validation boundaries.

The Chat accounting path can retain numeric `usage.cost` separately from the
gateway estimate. That does not establish support for every `usage.opencode`
field or turn Go plan allowance consumption into a cash charge. A missing
amount is not zero. Even a reported amount is provisional: OpenCode says the
eventual charge can be lower. See its [inference cost contract](https://opencode.ai/v2/docs/console/api/inference/#cost).

Runtime visibility sources:

- console logs from `src/sse/utils/logger.js`
- per-request usage aggregates and recent status logs through the SQLite repositories
- optional metadata-only request/translation logs under `${DATA_DIR}/logs/` when `ENABLE_REQUEST_LOGS=true`; new appended stream/error files are capped at 64 KiB. `KITSUNE_ROUTER_REQUEST_LOG_MAX_BYTES` can limit writes per process, never deletes old files and does not replace a shared filesystem quota.
- `KITSUNE_ROUTER_STREAM_DIAGNOSTICS=1` emits a bounded live SSE/NDJSON exit summary without event data, headers, bodies or upstream IDs. Enqueuing the last frame does not prove the remote client received it.
- dashboard usage endpoints (`/api/usage/*`) for UI consumption
- `/api/metrics`: rolling usage/TTFT gauges and bounded process-lifetime terminal-failure counters. The latter count logged routed attempts, not every inbound HTTP request, and reset on process restart.

Console formatting is bounded to 8 KiB per line and capture to the existing
200-line/512-KiB limits. Formatting avoids executing getters/`toJSON`, redacts
known credential forms and isolates subscriber failures. Slow console-SSE
subscribers stop instead of retaining an unbounded queue; abort/cancel removes
listeners/timers, and clear discards pending replay. Request-detail queries
validate complete integer paging and date ranges before SQL. These diagnostic
paths are best-effort telemetry, separate from durable usage acceptance.

## Security-Sensitive Boundaries

- JWT secret (`JWT_SECRET`) secures dashboard session cookie verification/signing
- Source `next dev` is not the CLI's runtime-secret provisioning path. Source/standalone operators must supply and retain a strong `JWT_SECRET` of at least 32 characters; otherwise dashboard login fails. Fresh setup is documented in [installation](INSTALLATION.md); migrations preserve effective secrets instead of generating replacements.
- Source standalone CLI selection requires `custom-server.js` and its startup closure (`shutdown-lifecycle.cjs`, `cli/hooks/dataDirectory.js`) in addition to generated `server.js` and a build ID. Every required entry must be a file, not a directory. Incomplete source output is skipped; packaged `cli/app` retains its optional custom-wrapper fallback.
- Initial password fallback (`INITIAL_PASSWORD`, default `12345678`) must be overridden in real deployments
- API key HMAC secret (`API_KEY_SECRET`) secures generated local API key format
- Provider secrets (API keys/tokens) are persisted in local DB and should be protected at filesystem level
- Saved MITM passwords use versioned authenticated ciphertext and a random installation key at `${DATA_DIR}/auth/mitm-password.key`; legacy ciphertext stays readable without an automatic rewrite. Back up the matching key separately with the database. Losing/corrupting a v2 key requires restoring it or explicitly clearing/re-entering the password; no deterministic fallback is used for new writes. This does not encrypt ordinary provider credentials or disks.
- CLI authorization incorporates a persisted random secret; a machine identifier alone is not authorization
- Loopback proxies must append the actual peer to XFF. Only a valid rightmost IP is trusted; a lone `X-Real-IP` does not control login rate-limit attribution

## Environment and Runtime Matrix

Environment variables actively used by code:

- App/auth: `JWT_SECRET`, `INITIAL_PASSWORD`
- Storage: `DATA_DIR`
- Rebrand migration: `KITSUNE_ROUTER_MIGRATE_FROM`, `KITSUNE_ROUTER_MIGRATION`; project-specific settings use `KITSUNE_ROUTER_*` and extension headers `x-kitsune-router-*`. Unprefixed operator secret values remain stable. Client provider identifiers use `kitsunerouter`, not executable `kitsune-router`; standard protocol routes are unchanged.
- Security hashing: `API_KEY_SECRET`, `MACHINE_ID_SALT`
- Observability: `OBSERVABILITY_ENABLED`, `ENABLE_REQUEST_LOGS`, `KITSUNE_ROUTER_REQUEST_TIMING`, `KITSUNE_ROUTER_LOG_OMIT_SENSITIVE_HEADERS`, `KITSUNE_ROUTER_ROUTE_HEADERS`
- Management and transport: `ENABLE_TRANSLATOR`, `KITSUNE_ROUTER_HTTP_KEEP_ALIVE_MS`, `KITSUNE_ROUTER_JSON_TIMEOUT_MS` and the per-stage settings in [Operations](OPERATIONS.md#transport-budgets)
- SSO callback base URL: `BASE_URL`, `NEXT_PUBLIC_BASE_URL`; legacy cloud UI fields may still read `NEXT_PUBLIC_CLOUD_URL`
- Outbound proxy: `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY` and lowercase variants
- Platform/runtime helpers (not app-specific config): `APPDATA`, `NODE_ENV`, `PORT`, `HOSTNAME`

## Known Architectural Notes

1. `usageDb` re-exports the SQLite repositories and follows the same absolute `DATA_DIR` as configuration.
2. `/api/v1/route.js` re-exports the same dynamic catalog GET/OPTIONS as `/api/v1/models/route.js`.
3. The request logger masks headers and records payload metadata rather than an unrestricted full-prompt dump. Logs, SQLite, authorized exports and any operator-created captures must still be treated as sensitive; redaction is not encryption at rest.
4. Legacy cloud settings are not proof of an active sync implementation. Current verification and model/media limits are documented in `tests/README.md` and `docs/audit/14-vision-catalog-follow-up-2026-10.md`.

## Operational Verification Checklist

- Use a credential-free checkout and the isolated verification commands in `tests/README.md`; preserve an existing standalone build with `NEXT_DIST_DIR`.
- Build Docker images only from the intended verified source; building is not publication or container-runtime verification.
- Start service and verify:
- `GET /api/settings`
- `GET /api/v1/models`
- CLI target base URL should be `http://<host>:20128/v1` when `PORT=20128`
