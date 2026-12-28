# Kitsune Router changelog

Notable changes to Kitsune Router, the ByKitsune-maintained continuation of ZenRouter and its 9Router lineage, are documented here.
Format based on [Keep a Changelog](https://keepachangelog.com/) and Conventional Commits.

**History boundary:** 0.x entries retain their original ZenRouter names, package records, release URLs, evidence paths and dated verification. They are not Kitsune publications or proof about the current source. Use the [current installation guide](docs/INSTALLATION.md) and [migration guide](docs/MIGRATION.md), not archived upgrade commands.

## [Unreleased]

- Keep a conversation on a stable eligible account when Session Sticky is enabled. Recheck account restrictions, pauses and fresh quota evidence before another send. A verified long pool hold returns a terminal 429 instead of scheduling a rapid retry. [Routing and retries](docs/audit/2026-12-28-upstream-reconciliation.md#routing-and-retries)
- Stop rather than repeat a generation after an uncertain upload, consumed usage, a retry veto or caller cancellation. Distinguish prompt refusals from account restrictions, interrupted streams from successful handoffs, and a consumed terminal from early disconnect. Preserve real parallel tool IDs, argument snapshots and measured trailers.
- Offer a local Messages text estimate, direct OpenAI input counting, explicit compact requests and an Ollama Chat bridge under [the versioned API](docs/INTEGRATIONS.md). Reject unsupported routes and opaque state instead of silently generating text. Compatible models can select Chat, Responses or client-matched upstream dispatch.
- Validate compressed JSON and bound optional upload, preflight, background refresh and diagnostic work. See the [source settings](.env.example) before opting in. Installation secrets, SQLite schema 8 and existing prices in usage history do not need replacement.
- Filter connections, select only visible rows and preserve changes made in another editor. Choose a key and up to 60 local calendar days in [Usage](docs/OPERATIONS.md#per-key-usage-reports). A missing rate or malformed counter no longer erases the independently measurable part of a report.
- Retire direct Stability AI image generation and the three closed Gemini Veo 3.1 preview routes without substituting a paid service. Gemini Omni video is an [explicit, separate model](docs/audit/2026-12-28-upstream-reconciliation.md#models-and-availability). The [December 28 ledger](docs/audit/data/2026-12-28-upstream.json) distinguishes changed behavior, existing support and open gaps.

- Read the `detail` text or validation list that some upstream services return instead of `error.message`. Clients and logs now show that reason after the usual redaction and length limit. If an upstream error still has no readable message, the operator log records only its size, content type and top-level JSON key names.
- Treat a confirmed prompt rejection such as `invalid_prompt`, `cyber_policy` or `content_policy_violation` as a request error. Chat and image requests return HTTP 400 with a redacted reason. A chat stream already in progress sends a terminal error instead. The router does not refresh credentials, cool down the account or retry the prompt on another route. [How to distinguish refusals from account restrictions](docs/OPERATIONS.md#provider-access-decisions)
- Use HTTP/1.1 for remote image downloads during translation. On Bun, closing an unread HTTP/2 error or redirect response could trigger an uncaught assertion. Other provider traffic keeps its existing transport.
- Send the lowest supported reasoning effort to Groq GPT-OSS and Muse Spark Open when a client turns reasoning off, and keep other efforts within the levels Groq publishes for each model. Groq previously rejected `none` with HTTP 400.
- Stop automatic dispatch on verified account suspensions, Code Assist terms or verification denials, Claude account holds and revoked grants. Distinguish prompt, channel, model, quota and credential errors even inside HTTP 200 responses. [What to do next](docs/OPERATIONS.md#provider-access-decisions)
- Recheck account, budget and proxy eligibility after slow setup and before a retry. Honor terminal upstream instructions through refresh, URL fallback, combo and Fusion selection. Avoid resubmitting accepted or ambiguously delivered work.
- Let operators pause a connection until a specified time and resume only when all other checks allow it. Rotate through the entire eligible pool when request timestamps tie. Keep related credential refreshes together without blocking unrelated providers.
- Preserve tool-call IDs, partial arguments, reasoning, signatures and media on supported Chat, Responses, Messages, Gemini and Ollama paths. Reject incompatible instructions before dispatch rather than silently weakening them. Add supported Gemini API-key token-count and embedding actions.
- Accept repeated image references and multipart edits on supported routes. Bound parallel downloads and combined decoded bytes. An interrupted image or video submission is not proof that no job was created.
- Keep partial provider usage and estimated costs separate. Include cached input and reasoning once, retain corrected totals and display missing dimensions as unknown in reports, per-key views and charts.
- Link the Console to Usage details by server request ID. Filter recorded attempts by model or nonzero tokens before pagination. Optional phase timings and route headers remain off by default. [Tracing and privacy](docs/OPERATIONS.md#trace-a-failed-request)
- Keep combo drafts, aliases, budgets, judges and saver exclusions consistent through a rename. Reject stale changes and deletion of a referenced route. Show effective limits from discovery rather than inventing context or output defaults.
- Separate saved-credential checks from paid model tests. Restrict local helper controls, make server-side Translator access opt-in, and avoid saving new workbench payloads in a shared server directory. Review existing captures privately.
- Support supervised foreground launch without a tray or automatic respawn. Report an occupied port instead of terminating an unrelated process. [Update and shutdown](docs/INSTALLATION.md#updates-and-shutdown-on-current-source) now distinguish an accepted request from a confirmed result.
- Bind saved client credentials to the intended endpoint and refuse stale profile writes. Keep gateway keys out of [media command previews and ordinary copies](docs/INTEGRATIONS.md#gateway-keys-in-examples).
- Keep withdrawn MiMo Free routes out of discovery even when an operator previously saved an explicit declaration. Never submit those requests to a paid Xiaomi service. Distinguish an unavailable live Copilot catalog from confirmed model absence. A model that cannot honor a required tool selection now returns an explicit request error rather than switching to automatic choice.
- Preserve historical image-unit prices without reopening retired endpoints. For native Gemini speech, allow connection fallback only on positive evidence of a failed dial, not after a socket reset or ambiguous timeout. [Model and delivery rules](docs/CLIENT-MODEL-RECONCILIATION.md#images-speech-and-video)
- Keep [grounded-search tokens](docs/WEB-SEARCH.md#results-citations-and-usage) distinct from query charges. Record measured file-audio usage without applying text-only token pricing. Preserve aggregate-only image totals with unknown input and output.
- Scope the Azure environment key to the configured HTTPS resource. Require an explicit [host workspace for the optional local agent](docs/INTEGRATIONS.md#local-agent-permissions), and never grant tool permissions based on prompt text or an earlier call with the same name.
- For the preceding changes, see the [December 25 comparison](docs/audit/2026-12-25-upstream-reliability.md). Its test results and measurements belong to that revision.

## [1.1.2]

See the [technical changelog](docs/CHANGELOG_v1.1.2.md) and [release notes](releases/RELEASE_NOTES_v1.1.2.md).

- [Upgrade usage storage to schema 8](docs/MIGRATION.md#schema-8-client-keys-in-usage-records). Replace raw client keys in recorded and pending usage with masked labels and stable identities. Keep separate totals for retired keys with identical labels. Back up the entire private data directory before upgrading.
- Show [per-key usage](docs/OPERATIONS.md#per-key-usage-reports) on demand in Endpoint and prevent competing first-run tabs from creating extra keys. Make [route response headers](docs/OPERATIONS.md#opt-in-route-headers) optional and keep them off by default.
- List active and credential-free models instead of returning the whole paid catalog when no accounts are configured. Support [stream-only compatible nodes](docs/INTEGRATIONS.md#providers-that-require-streaming) and [Command Code session IDs](docs/INTEGRATIONS.md#command-code).
- Let operators [hide Quota Tracker rows locally](docs/OPERATIONS.md#quota-tracker-and-codex-reset-credits) and use the earliest eligible Codex reset credit. Isolate Claude's explicit extra-usage exhaustion to the affected account and model. Limit Qoder stream inspection and cancel abandoned reads.
- Run independent catalog probes, quota checks and Fusion panels with bounded concurrency. Stop queued work on cancellation and keep ordered fallback sequential. Preserve interleaved tool calls and measured usage on incomplete streams. [Concurrent routing](docs/LOAD-BALANCING.md)
- [Limit chat attempts and protect shared account quotas](docs/audit/2026-12-22-reliability.md) through optional routing settings. Complete TokenRouter discovery and scoped tool selection. Filter usage by key in SQLite and stream dashboard activity without recalculating all-time totals.
- [Adapt 9Router fixes and provider updates](docs/audit/2026-12-22-9router-ports.md) for nested media routing, tool selection, Claude cache totals, custom prefixes and live Usage. Add Jina Search, OpenRouter quota reporting and 54 speech models.
- Register [132 additional routes and aliases](docs/audit/2026-12-22-model-pricing.md) and refresh provider-specific prices, cache rates and context tiers. Preserve older quotes by observation time.
- Add [preview and confirmation for usage repricing](docs/audit/2026-12-22-price-history.md), optional Codex and Claude Code API comparisons, and a separate Codex purchased-credit subtotal.
- Keep the JS gateway on master and the [Rust alpha](https://github.com/ByKitsune/kitsune-router/tree/rust/gateway) on rust. Add a [Bun CLI](docs/audit/2026-12-22-js-router.md) for JSON profiles, route inspection, planning and native usage ledgers. Install from committed Bun lockfiles.
- [Distribute concurrent requests](docs/LOAD-BALANCING.md) across eligible accounts through stream completion and cancellation. Page large account lists and [batch SQLite usage projection](docs/audit/2026-12-22-usage-throughput.md).
- Update [client references](open-sse/config/clientReleases.json), including Claude Code 2.1.355 and Codex 0.179.0. Correct [provider schemas and streaming usage](docs/audit/2026-12-22-upstream-transport.md), preserve audio on custom Chat routes and honor quota deadlines. Require explicit server consent for [Google OAuth risk](docs/audit/2026-12-22-js-router.md#google-oauth-risk).
- Refresh the pinned models.dev catalog for December 16, 2026 (2,279 price references, 1,853 capability references, zero actionable catalog differences). Map Codex capability facts to the exact OpenAI product while keeping subscription credit billing separate, register the remaining OpenAI healthcare configurations and dated GPT-4o snapshots, the Copilot GPT-6 family, and Cerebras Inkling 2 Small, and fix the model inventory exporter. [December 16 refresh](docs/audit/2026-12-16-modelsdev-refresh.md) · [Inventory](docs/audit/data/2026-12-16-model-inventory.csv)
- Register Codex speed-variant model IDs (`<model>-fast` and `<model>-ultrafast`) following the OpenCode/models.dev mode synthesis: the ID implies its service tier, the wire model stays the base ID, Ultrafast variants exist only for eligible models, and the live Codex catalog synthesizes the same variants. [Processing speed](docs/PROCESSING-SPEED.md)
- Migrate validated catalog price observations into SQLite. Compare recorded usage at automatically refreshed rates in the dashboard. Record price coverage for each built-in service route. [Usage and pricing](docs/OPERATIONS.md#health-and-model-discovery) · [Pricing coverage](docs/audit/2026-12-12-registered-pricing-coverage.md)
- Add 50 publisher-confirmed service routes and remove models with verified shutdowns from active discovery and routing when their cutoffs arrive. [Model registrations](docs/audit/2026-12-12-registered-model-discovery.md) · [Retirement enforcement](docs/audit/2026-12-12-model-retirement-enforcement.md)
- Add GPT-6.3 Astra to Codex and OpenAI API discovery, with route-specific limits, processing modes, and billing. Refresh the models.dev catalogue for December 12 and retain earlier pricing observations. [Astra model reference](docs/audit/2026-12-12-gpt-6.3-astra.md) · [Catalog refresh](docs/audit/2026-12-12-modelsdev-refresh.md)
- Refresh reviewed publisher releases, including Codex 0.177.3, Claude Code 2.1.346, Gemini CLI 0.73.0, and the Copilot Chat extension bundled with VS Code 1.150.0. Honor `CLAUDE_CONFIG_DIR` in the dashboard. Requests to native public APIs identify Kitsune and omit unrelated client metadata. [Publisher releases](docs/audit/2026-12-12-client-releases.md) · [Integration guide](docs/INTEGRATIONS.md)
- Update locked npm dependencies, including Next.js 16.5.1, Playwright 1.66.0, JOSE 6.3.1, and Vite 8.4.2. CI runs Node 24.24.0 with Bun 1.4.5. [Test guide](tests/README.md)
- Update managed Headroom and its optional sidecar to 0.46.0. Record Ponytail 5.4.0 as the publisher source for the existing prompt content. [Operations](docs/OPERATIONS.md) · [Token Saver components](docs/audit/2026-12-12-token-saver-components.md)
- Preserve measured Kiro token counts across partial stream frames, keep typed custom models visible in the matching combo picker, and reduce allocations for single-line SSE events. [December 8 upstream review](docs/audit/2026-12-08-upstream-follow-up.md)
- Honor Codex quota and retry timing, validate legacy Codex image streaming, classify Claude and Antigravity access refusals, and serve consistent Gemini model metadata and Speech usage. Apply selected verified changes to the Token Saver components. [Provider routing](docs/audit/2026-12-08-upstream-follow-up.md#provider-routing) · [Token Saver sources](docs/audit/2026-12-07-token-saver-upstream.md)
- Protect dashboard policy writes and require a gateway key and password for browser database backups. Revoke dashboard sessions on logout, credential changes and restored state. [Dashboard administration](docs/audit/2026-12-07-dashboard-administration.md)
- Check inference admission before bounded decoding, keep credentialed search on its configured origin, and preserve OpenAI Speech voice and audio format. Share model catalog refreshes across startup, management and shutdown. [Web search](docs/WEB-SEARCH.md) · [Operations](docs/OPERATIONS.md)
- Preserve Kiro API-key catalog binding, Codex tool results and quota classification, and Antigravity measured token usage. [Upstream and client compatibility](docs/audit/2026-12-07-provider-compatibility.md)
- Close dashboard and MCP subscriptions before the managed HTTP drain. Preserve local usage timestamps and DST hours, and aggregate hourly charts through indexed SQLite ranges. [Performance](docs/PROCESSING-SPEED.md)
- Run managed Headroom extras in an isolated Python environment, preserve links in its dashboard proxy, and lock the Wrangler executable used to deploy GitBook. [Operations](docs/OPERATIONS.md)
- Project usage summaries once per committed SQLite batch. Aggregate recent stats in SQLite, share concurrent dashboard reads, and use cached account counts for health probes. Skip request-detail database work when collection is explicitly disabled and restore normal batching after a transient write error. [Runtime audit and benchmarks](docs/audit/2026-12-07-bun-runtime.md)
- Read plain JSON requests directly from the bounded Fetch stream and copy only the selected account. Respect verified Antigravity quota reset windows and allow configured model fallback on Groq's explicit per-request token budget response. [Upstream review](docs/audit/2026-12-07-bun-runtime.md#upstream-triage)
- Preserve explicit TTS voices and clear stale account health on successful speech. Keep tool schema branches and discriminator values on Claude and compatible Antigravity requests.
- Close Headroom log descriptors once, discover the managed Tailscale daemon without a shell and give Docker time to finish the application's shutdown drain. [Docker guide](DOCKER.md)
- Update Undici to 8.14.1 and refresh Motion, Radix, JOSE, Lucide and fonts. [Dependency review](docs/audit/2026-12-07-dependencies.md)
- Show 36 publisher release references across the integrations, including the documented Tencent CodeBuddy International IDE 5.0.0 release. Codex configuration honors `CODEX_HOME`, keeps credentials on disk and reuses a saved key only for its original endpoint. OpenCode preserves model variants, Continue uses its current YAML format, and Codewhale can use a named Kitsune profile. Cowork tool discovery supports the July 2026 MCP revision and negotiated legacy Streamable HTTP sessions. Direct OpenAI audio, image and embedding requests identify the gateway. [Client versions](docs/audit/2026-12-06-client-release-inventory.md) · [Integration guide](docs/INTEGRATIONS.md)
- Generate the base URL expected by Claude Code and keep older saved URLs routable. Limit Claude, Codex, Codewhale and OpenCode dashboard reads to their displayed settings. Automatically selected gateway keys stay bound to the configured gateway endpoint. Follow the public Gemini streaming request schema for Gemini CLI and Antigravity CLI using a gateway API key. [Client interoperability](docs/audit/2026-12-06-client-release-inventory.md#published-client-interoperability)
- Refresh models.dev pricing, capabilities and lifecycle data. Add 1,154 publisher-confirmed model registrations across seven gateways, filter batch-only results from chat, and route new OpenCode Free models to Responses. Keep publisher-specific retirement dates and account catalogs in discovery. [Gateway models](docs/audit/2026-12-06-gateway-models.md) · [Catalog sources](docs/audit/2026-12-06-modelsdev-observations.md)
- Add native Chat routing for GPT Audio 1.5 and GPT-5 Search API with audio responses, search citations and caller output limits. Correct Alibaba Coding Plan output budgets, Model Studio Kimi K3.1 Pro media and token limits, and NVIDIA Super VL video input and output limits. Publish Gemini Argon’s announced billing redirect and dated SiliconFlow model tariffs. [Model inventory](docs/audit/2026-12-06-modelsdev-observations.md)
- Route Fireworks US models to its US endpoint, apply NVIDIA hosted output limits, update Together and Kimchi defaults, and price Perplexity GPT-6.2 by context tier. Display the billing worker's selected catalog quote in the pricing editor and retain the previous price for older requests. [Provider changes](docs/audit/2026-12-06-hosted-provider-routes.md)
- Require native `bun:sqlite` for the Bun gateway and local SQLite credential imports. The Bun container excludes `better-sqlite3` and SQL.js. [Installation](docs/INSTALLATION.md)
- Group durable usage writes into bounded SQLite transactions. Requests receive their accounting receipt after commit. Metrics show batch sizes and failures. Preserve output-only Chat usage with an unknown tariff when the upstream reports no input count.
- Create a verified snapshot before repairing a compatible older SQLite layout, including databases whose recorded schema version is already current. Legacy JSON import accepts a UTF-8 byte order mark and preserves disabled records and zero counters. [Migration](docs/MIGRATION.md#sqlite-schema-upgrades)
- Keep assertions and unfamiliar diagnostics in compressed build logs, validate additional Gemini schema counts, and honor provider quota deadlines. Bound HTTP error reads and preserve provider-reported usage and confirmed policy denials. [December 5 upstream audit](docs/audit/39-upstream-runtime-and-storage-2026-12-05.md)
- Close finished SSE streams and release their readers even when an upstream cancellation acknowledgment stalls. Bound Copilot error inspection to 8 KiB and cancel abandoned responses before switching routes.
- Release completed Claude tool state, emit valid JSON arguments for tools with omitted input, and accept Gemini's camel-case and snake-case wire fields. Preserve provider-issued thought signatures on their original parts and lower legacy Claude reasoning fields to native Messages controls.
- Preserve provider-reported chat costs separately from Kitsune tariff calculations. Record measured usage on failed and cancelled requests with the corresponding terminal status. Return measured Codex image usage in JSON, SSE and binary response headers. [Upstream audit](docs/audit/38-upstream-streaming-accounting-and-provider-compatibility-2026-12-04.md)
- Allow up to two hours for npm to expose an accepted upload. The release recovery workflow can publish the original GitHub assets while npm propagates and promote the verified package once the public registry serves matching bytes. [Publication recovery](docs/OPERATIONS.md#recover-an-accepted-npm-upload)
- Stream Chat usage in OpenAI order: the `finish_reason` frame first, then the requested usage-only chunk, then `[DONE]`. Before, a usage trailer overtook the withheld finish frame, so clients that accept usage only after every choice finished (ByKitsune Free billing) saw none from Groq routes. Count Groq `x_groq.usage` when the client did not request `stream_options.include_usage`. [Stream safety](docs/ARCHITECTURE.md#3-stream-safety)

## [1.1.1] — 2026-12-04

- Deploy managed Cloudflare, Deno and Vercel relays that follow the gateway's built-in provider endpoints, including inference and OAuth refresh hosts. Add up to 32 exact HTTPS origins for custom services or select **Custom origins only**. Existing 1.1.0 deployments can move to automatic routing by deploying a new relay and reassigning their connections. [Relay setup and troubleshooting](docs/OPERATIONS.md#network-workspace-and-managed-relays)
- Report confirmed relay authentication and destination rejections separately from provider responses. An unmarked HTTP 403 can still come from the hosting platform or provider. Keep relay credentials and request signatures out of console logs, request diagnostics and dashboard metadata. [Technical changelog](docs/CHANGELOG_v1.1.1.md) · [Release notes](releases/RELEASE_NOTES_v1.1.1.md)

## [1.1.0] — 2026-12-04

### Changed

- Upgrade the dashboard and documentation to Next.js 16.5.0 and Lucide React 1.87.0. Refresh transitive dependencies and CI tooling. [Dependency review](docs/audit/2026-12-04-dependency-refresh.md)
- Use ordered, indexed reads to drain the durable usage queue on native Bun SQLite. Add the indexes automatically when opening older databases. [Technical changelog](docs/CHANGELOG_v1.1.0.md)
- Apply console redaction to terminal output and dashboard streams. Respect the configured log level on the request path and prevent duplicate entries when reconnecting.
- Document operator environment variables, their defaults and deployment scope. Refresh the installation, Docker and configuration guides. [Environment reference](.env.example)
- Fix managed relays that returned 502 from Cloudflare for ordinary requests.
  Stream uploads and provider responses across Cloudflare Workers, Deno Deploy
  and Vercel Edge. Carry the request method, headers, body and cancellation
  through the gateway. Preserve provider rate-limit responses. [Network review](docs/audit/2026-12-03-network-workspace.md)
- Check deployment status and hostname before activating a hosted relay pool.
  A dashboard health check records round-trip time, preserves the operator's
  routing setting and discards cancelled or stale observations. [Operator guide](docs/OPERATIONS.md#network-workspace-and-managed-relays)
- Configure Kitsune in OpenCode V1 and V2 with the correct gateway path and
  register both the primary model and the explorer model. The OpenCode Free
  executor forwards the caller's actual tool list. OpenCode throttles stop
  retries across keys for the same request. [Client setup](docs/INTEGRATIONS.md#opencode)
- Refresh OpenCode's published Zen and Go chat catalogs. Zen lists nine models
  with zero text input and output rates. Go adds MiniMax M4 with a one-million-token
  context window. Go's reference rates measure plan allowance. [Catalog observation](docs/audit/2026-12-03-model-inventory.md)

- Refresh the bundled models.dev observation on December 3. Publish an
  inventory by provider and model with independent input/output limits, cache
  rates, native billing units and lifecycle evidence. Preserve the December 2
  prices for historical requests. [Model inventory](docs/audit/2026-12-03-model-inventory.md)
- Register the documented Healthcare models on OpenAI Responses, additional
  Vertex and Claude routes, regional MiniMax M4, OpenCode routes, Jina dense
  embeddings and additional hosted gateway models. Update published tariffs,
  account requirements and retirements for the corresponding products.
- Use built-in SQLite first on Bun. The CLI checks the interpreter selected for
  the server and skips SQLite dependency provisioning when Bun's built-in
  driver works. Native adapters use passive checkpoints. Node and opt-in,
  single-process SQL.js remain supported. [Shared SQLite deployment](docs/INSTALLATION.md#shared-sqlite-state-on-one-host)
- Project durable usage in bounded batches with per-event savepoints. Commit
  history, daily and lifetime totals, and outbox removal in the same write
  transaction. Active dashboard streams refresh when another worker commits.
- Rebuild bundled catalog and pricing references from the December 2 models.dev
  observation. Retain the November price observation for historical lookups.
  Reconcile current provider model IDs, pricing tiers, capability limits, and
  retirement dates with publisher evidence.
- Publish a production roadmap with 274 linked reports spanning routing,
  protocol, identity, signatures, media, persistence, and model catalogs.
  [Production roadmap](docs/audit/2026-12-02-production-roadmap.md)

- Pin Bun 1.4.5 for the source container, installer provisioning and current CI.
  Verify the h2c compatibility path in Bun and keep the Node compatibility check.
- Refresh locked dependencies for the app, tests and docs, including React Flow
  13.0.3, Undici 8.14.0, better-sqlite3 13.2.0, SQL.js
  1.17.0, ESLint 10.16.0, Vitest 5.1.2 and Vite 8.4.1. Declare directly
  imported tooling and keep the managed CLI SQLite versions aligned.
- Record the November 1–December 2 review of 9Router and CLIProxyAPI releases,
  commits and issues in the [upstream reconciliation](docs/audit/2026-12-02-upstream-reconciliation.md).
  Cross-check the 6,971-issue inventory snapshot by state. The subsequent issue
  check counted 6,972 visible issues and updated the relevant dispositions.
  [Issue inventory](docs/audit/2026-12-02-upstream-issue-inventory.md) ·
  [Issue delta](docs/audit/2026-12-02-production-roadmap.md#source-refresh)
- Index and triage all 1,168 November issues and link the publisher notes for every
  November release. [Issue triage](docs/audit/2026-11-upstream-issue-triage.md) ·
  [Release artifacts](docs/audit/2026-11-upstream-release-artifacts.md)
- Record publisher releases for Codex CLI 0.173.0, Claude Code 2.1.334,
  Antigravity IDE 2.9.0 and CLI 1.5.22, and Gemini CLI 0.72.0. Refresh public
  model and plan metadata using the [provider contract review](docs/audit/2026-12-02-provider-contracts.md).
- Add Claude Fable 5.2 to the Anthropic API-key catalog and Gemini 4 Neon
  to the Gemini Developer API catalog with documented capabilities and rates.
- Accept the published `2026-10-21` Anthropic Messages API version as an
  explicit request option on the first-party API-key endpoint.
- Identify verified first-party API-key requests and catalog probes with the
  installed Kitsune version. Pair the documented Anthropic Fast preview flag
  with the explicit Opus 5 Fast request and scope beta handling to the official
  HTTPS Messages endpoint.
- Upgrade existing state through additive synchronization to declarative schema/backup target 4, including an
  indexed provider/auth/name lookup, while retaining existing credentials,
  usage history and backup/integrity safeguards. The schema upgrade requires
  a verified rollback snapshot for established state.
- Use the native Codex Images generation/edit JSON endpoints with `gpt-image-2`.
  Explicitly retain old text-image gateway aliases as compatibility routes to
  that image model, without rewriting saved configurations or granting entitlement.

- Migrate routing-map fit padding to React Flow 13 percentage units while
  preserving the previous graph margin.
- Keep source runtime secrets outside the checkout and standalone build in
  current installation examples, generate fresh secrets only once, and use an
  absolute private state path. Existing installations retain their effective
  credentials and data directory.

- Route Caveman and Ponytail instructions into Claude's top-level `system`
  field when the final body also contains `messages`, avoiding invalid
  synthetic system turns in the Anthropic wire format.

- Synchronize Token Saver adapters with the latest stable upstream releases reviewed on 2026-11-22: RTK `v1.2.1`, Caveman `v4.2.0`, Ponytail `v5.3.3`, and Headroom `v0.45.0`. RTK TOML filters now follow the stable replace, guarded `match_output`, head/tail, and truncation stages; style prompts retain the gateway's supported levels and fail-open wire handling.

### Fixed

- Skip tray setup for explicit headless Linux CLI startup so a healthy server starts without a tray warning.
- Preserve Google’s location error and request ID, and direct operators to check account eligibility and the official client using the same host and model. [Antigravity diagnostics](docs/antigravity-location-error.md)
- Use current exact-product metadata after a catalog refresh. Align model lists,
  detailed embedding lookups and dashboard defaults. Publish the minimum known
  input limit for a combo when every selectable member declares one.
- Preserve the caller's native Claude cache lifetimes and keep numbered file
  content intact during tool-output compression. [Upstream issue evidence](docs/audit/2026-12-03-upstream-tracker-evening.md)
- Remove the extra 2,000 input tokens from fallback usage estimates. Responses
  still mark these counts as estimates when the provider omits usage.
- Prevent repeated text and refusals when a Codex Responses stream sends an
  unkeyed delta followed by a full snapshot of its only open message.
- Keep parallel Gemini tool calls distinct when the provider reuses a call ID.
  Each result can be matched to its call even when results arrive out of order.
- Preserve documented Anthropic API rate-limit counters and reset times on
  the final native Messages API-key 429 response.
- Honor Ollama Cloud and Local HTTP 503 retry deadlines. A healthy account can
  serve the request immediately while the rejected account cools down.
  [Upstream issues, source commits and regression tests](docs/audit/2026-12-03-upstream-followup.md#kitsune-changes)
- Preserve `allowed_tools` and valid Chat controls when translating to Claude.
  Reject tool policies and explicit output caps the destination cannot represent.
- Reject saved-state references on the stateless Codex HTTP route and guide
  clients to resend the complete conversation.
- Preserve ordered Chat text, thought, and media parts on Gemini and
  Antigravity responses, including when aggregating SSE into JSON.
- Honor typed Google retry deadlines across both field spellings. Keep
  Antigravity on the provider's deadline after the same-account retry budget
  runs out, and skip credential refresh for a verified Google quota response.
  [Provider reconciliation](docs/audit/2026-12-03-provider-ports.md)
- Verify a complete SQLite rollback snapshot before upgrading established
  state. Include committed WAL changes and import the same staged legacy JSON
  generation that was saved for rollback.
- Allow several Bun processes to initialize the same local SQLite database.
  Recheck the migration under the write lock, recognize a peer's completed
  upgrade, and retry transient contention during Bun WAL initialization.
  Coordinate native ownership and the SQL.js fallback before opening files.
  [Migration and recovery](docs/MIGRATION.md#sqlite-engine-ownership-and-recovery)
- Show distinct committed usage attempts in the dashboard, including reported
  zero-token failures and available timing, cache, and endpoint details.
  Read each usage summary from one SQLite snapshot and count newly reported
  nested cache tokens in usage totals and quotes. Preserve historical quotes
  and imported daily totals.
- Wait for terminal stream evidence before clearing account cooldowns. Preserve
  a newer lock written during the stream and retain measured usage when an
  accepted Chat result has fewer choices than requested.
- Honor operator-declared Claude output limits across Responses translation.
  Return a request error for malformed Antigravity instruction parts before
  dispatch.
- Validate Codex inline image references and label binary responses using their
  detected MIME type. Record unsuccessful binary delivery with the observed
  usage and error status.
- Authenticate and rate-limit audio uploads before parsing, bound buffered
  audio and transcription responses, and join independently encoded OpenRouter
  audio chunks without losing bytes. Stop account fallback after an accepted
  transcription when its response body fails.

- Require dashboard authentication on remote connections even when local login
  is optional. Apply the configured tunnel policy to the dashboard and its
  management and SSO routes. Treat the published initial password as a default
  even when configured explicitly.
- Bound h2c compatibility body reads by bytes and elapsed time. Use the
  request-body stream delivered by Bun when downgrading the request to HTTP/1.1.
- Authenticate newly deployed managed relays and restrict them to configured
  HTTPS origins. Keep relay credentials private and enforce upload and time
  limits. Existing external relays require redeployment to use this protection.
- Share disabled-model matching across discovery and execution, including
  legacy alias records. Apply Claude and Codex quota windows to the relevant
  model. Bound advisory quota reads outside the account rotation lock and
  recheck the original account before its immediate transient retry. Reuse
  current account and proxy lookups on cache hits and release cancelled
  queue waiters promptly.
- Forward complete Codex Responses SSE startup frames as they arrive.
  Classify startup overloads before committing a response and send failures
  after startup on the same stream.
- Serialize native Gemini SSE failures with numeric codes and canonical
  Google RPC statuses. Preserve observed usage and sanitize client messages.
  Parse combo startup frames once and trim per-token stream processing.
- Carry bounded UTF-8 inline text from Gemini and Antigravity across
  request formats. Keep MIME type, bytes and signatures on Google-shaped
  targets and return a validation error for invalid encodings.
- Route native Gemini requests by the final operation suffix while preserving
  the complete model alias. Default role-less prompts to user input and
  filter blank enum members from the legacy Google tool schema.
- Send official Gemini media credentials in the Google API-key header.
  Strip caller credential parameters from native audio URLs while forwarding
  permitted request options such as response field selection.
- Preserve ordered Codex Images references from both `images` and `image`
  arrays and validate the combined reference limit before dispatch.
- Recover verified Codex quota cooldowns for the same active account and
  model after a provider quota check. Guard the write against a newer lock.
- Preserve definitive Codex billing errors before stream commitment. Keep
  usage-bearing events and failures after accepted output on the existing stream.
- Apply saved dashboard OIDC and SAML choices consistently to login and
  callback routes. Authenticate changes to the selected sign-in settings and
  test the OIDC draft without persisting it.
- Bind xAI discovery and exchange endpoints to the official issuer. Bound
  saved model catalog fetches and reject redirects during catalog discovery.
- Validate compatible base URLs consistently across connection settings,
  discovery, tests and inference. Serialize Cloudflare Worker upload
  multipart explicitly and start using the relay only after enablement succeeds.
- Use the server-side voice catalog from the public TTS route, support a
  separate ElevenLabs voice with its model ID, and accept the Web Fetch
  selector advertised by model discovery.
- Preserve input instruction positions when bridging Chat to public GPT-6.2
  Responses. Keep signed Gemini tool history attached to its originating call.
  Derive Claude Fast billing from the speed actually reported by the provider.
- Retain complete SQLite backups, verify schema synchronization before
  recording the upgrade, and keep the previous Docker container available
  until the replacement passes health. Run container publication probes on
  Bun for current images and make the pinned Headroom sidecar opt-in.
- Keep GitBook content links under its deployment prefix, disambiguate
  repeated heading anchors, and use Node-compatible commands in the Node
  installation examples.
- Resolve the Windows development-tool advisory by locking ESLint's
  `cross-spawn` dependency to a patched 7.x release. Pin times in the
  Gemini Argon pricing fixtures to exercise introductory and standard rates.

- **fix(token-saver): keep the Claude Code identity block at `system[0]` when Caveman or Ponytail injects into a single cached Claude system block.** OAuth-backed Opus/Sonnet routes otherwise receive a bare 429. Regression covers issue #5756 from 9Router.

- **fix(codex): strip `uniqueItems` from tool schemas on the Codex dispatch path.** Codex GPT 6.2 rejects this valid JSON Schema keyword with HTTP 400; the original caller schema remains unchanged for other providers. Regression covers 9Router issue #5750.
- Recover after repaired database initialization failures, refuse incomplete
  legacy JSON imports before publishing migration markers, and keep parallel
  pending-request expiry consistent. Automatically canonicalize valid historical
  index timestamps to UTC in bounded migration pages while retaining original
  literals, frozen quotes and monetary history; missing legacy costs remain unknown.
- **fix(codex): align the client identity pin with official OpenAI Codex `rust-v0.170.0`.** `User-Agent`, `version`, `/models?client_version`, image headers, prompt-cache TTL provenance, Responses tools, web-search tool capability, image input, and encrypted reasoning continuity remain separate contracts; only the verified client/version pin is bumped.
- Validate native image bytes and output cardinality before committing buffered
  success usage; preserve binary output when the caller also accepts SSE. Retain
  applicable OpenAI image controls and reject unsupported progressive-stream
  controls before dispatch.
- Preserve repeated STT timestamp-granularity multipart fields in order and
  use Firecrawl's verified v2 scrape contract with strict result/format validation.
- Keep selected chat routing policy through refresh/project lookup and actual
  dispatch; trusted local routing failures terminate without alternate-account
  fallback, direct egress or account-health penalties.
- Keep compatible-node endpoint updates and owned deletion changes atomic,
  including account/runtime/custom-model state, without deleting unrelated history.
- Preserve cross-format empty tool inputs, terminal Ollama content/tools,
  caller cache markers and accurate/unknown usage counters; lower only legacy
  Gemini Schema annotations and select modern output caps for supported families.
- Refuse credential-bearing redirects, preserve caller cancellation and discard
  late/rejected bodies without waiting indefinitely for cleanup acknowledgments.
  Scope refresh/catalog/usage caches to complete credentials and account policy.
- Bound and redact console/request diagnostics, isolate failed/slow log
  subscribers, prevent post-clear replay, validate detail-query paging/dates,
  and write opt-in metadata logs below the resolved `DATA_DIR`.
- Preserve active inbound rate-limit budgets under identity floods and separate
  credentials that collided under the former short hash.

- Preserve active OAuth single-flight grants at cache capacity; new work receives
  bounded backpressure instead of starting duplicate rotating-token refreshes.
- Bound native SQLite prepared-statement caches and reject asynchronous
  transaction callbacks before commit, retaining rollback behavior.
- Bound dashboard login attempt tracking while preserving active lockouts;
  untracked addresses share an overflow bucket under a high-cardinality flood.
- Keep OAuth failure diagnostics to allowlisted codes, statuses and error types
  instead of raw provider payloads or parser excerpts that can contain secrets.
- Treat caller cancellation as terminal throughout video account selection,
  token refresh and response reads. Reject truncated, oversized or malformed
  success metadata instead of reporting an empty successful video job.
- Keep video submission, polling and token refresh on the same frozen account
  proxy route. Missing/inactive pools and relay failures fail closed without
  another account, direct fallback or an account-health mutation.
- Carry request-local account transport policy and cancellation through STT,
  TTS and image requests/polling. Guarded search, web-fetch and remote-image
  readers reject account proxy routes that cannot preserve their pinned-DNS,
  private-address and redirect protections instead of silently dialing directly.
- Load optional native SQLite through the shared runtime resolver so a missing
  addon no longer prevents webpack from building the built-in SQLite fallback;
  retain installed native binaries in standalone tracing and close Cursor's
  read-only credential database on query failure.
- Serialize STT multipart through matching FormData/Request implementations
  before using the existing fetch/proxy transport, preserving file bytes,
  fields and a fresh stream for each account attempt.
- Show keyless SearXNG in the Web Search picker through its declared free-tier
  policy, and share bounded read-only Fal key validation across new and saved
  connections without creating paid generation requests.
- Discover exact Kimi Code models for both OAuth/API-key connections and retain
  positive safe-integer `limit.context` metadata. Empty live catalogs and unknown
  limits remain explicit; no blanket static 1M limit or pricing is inferred.
- Preserve a due Claude auto-ping cycle through request failures and cooldowns;
  mark only accepted cycles. Keep provider-returned Qoder `enable:false` catalog
  rows discoverable with their exact names/configs; visibility is not entitlement.
- Acknowledge native tray readiness before reporting success, reject Hide when
  no tray is ready, and dispose failed owned tray children while leaving the
  gateway available. Bind the optional Headroom host port to loopback.
- Normalize empty streamed tool placeholders consistently in streamed and
  forced-SSE-to-JSON responses without emitting ghost tool calls.
- Preserve explicit Codex `prompt_cache_options.ttl` (`30m` or `12h`) on the
  verified Responses transport; reject invalid values before dispatch and
  avoid injecting a cache-lifetime default.
- Preserve standalone reasoning visibility across Gemini, OpenRouter and Responses without inventing effort or a token budget. Claude requires an explicit thinking mode/effort alongside visibility; reject unsupported display-only requests before dispatch instead of sending an invalid thinking object.
- Exclude canonical Codex account entitlement denials from the generic circuit breaker so later eligible accounts can answer; other systemic errors still fast-fail.
- Bound each Codex request to its initial account pool while rechecking current activation and locks, and preserve quota/billing cooldowns when typed availability evidence accompanies account-restriction text.
- Keep Kiro explicit disable above separate reasoning effort in both native fields and prompt prefixes, and prevent generic top-level thinking fields from leaking into its request envelope.
- Require the custom server and its startup closure before selecting source standalone builds, retaining packaged CLI fallback behavior.
- Run Bun-selected source and global CLI launchers with the selected Bun executable, and verify the user-facing launcher directly instead of bypassing its Node shebang.
- Run NodeSource setup directly under root; preserve `sudo -E` only when sudo is actually needed.
- Make Bun launcher replacement repeatable without `EEXIST`, restore the previous managed wrapper when package installation fails before replacing its bin, install wrappers with mode `0755`, and reject directory destinations.
- Resolve the installer tests' Bash executable before replacing their subprocess PATH, so the full CI suite executes the installer assertions.
- Reject directories masquerading as required standalone runtime files rather than reporting a complete installation.

See the [PR #9 review and operator handoff](docs/audit/2026-11-08-pr9-review.md) for reasoning limits, installer recovery, and verification scope.

See the [November 17 dependency and runtime audit](docs/audit/2026-11-17-dependency-runtime-audit.md)
for current dependency, protocol-source, regression and verification boundaries.
The [upstream reconciliation audit](docs/audit/2026-11-17-upstream-reconciliation.md)
records fetched refs, commit/actual-issue triage, selective adaptations and
deliberately retained differences instead of merging diverged histories wholesale.
The later [deep stability audit](docs/audit/2026-11-17-deep-stability-audit.md)
records old-state upgrade, native Images, logging and cross-format repairs with
a separate expanded actual-issue review and validation receipt. Final source
verification passed 12,346 tests with 99 skips and zero failures, 51 browser
cases, production/docs builds, native and absent-native standalone runtimes,
fresh CLI installation and forced SQL.js persistence/restart. These local
checks do not publish the new source or replace existing release artifacts.

## [1.0.8] — 2026-11-05

Runtime retention and registry-readback follow-up; see the [1.0.8 notes](releases/RELEASE_NOTES_v1.0.8.md)
and [actual publication/known-issue receipt](docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md).

- Atomically retain exact optional SQLite/tray runtime pins before fast paths,
  adopt old unsaved states and validate installed versions. Saved exact installs
  preserve siblings; N-API paths avoid native build tools without changing the
  reviewed dependency graph, including Undici 8.12.4.
- Deny the exact managed N-API native build lifecycle under npm 11.17, preserving
  unrelated script decisions and invalid manifest bytes without filtering warnings.
- Keep a one-time global npm script approval within its original transaction;
  local runtime installs retain their own policy, parent configuration and transport.
- Extend bounded registry visibility checks to 24 reads / 571 seconds of total
  read-only backoff, with no repeated publish/tag writes. Preserve original bytes
  on exhaustion and terminal auth/network/malformed response handling.
- Record 34 focused retention/script-policy tests under npm 11.17, including real
  npm retention/upgrade, policy preservation and invalid-manifest checks, plus
  54 publisher tests. Invalid-manifest and policy-only cases intentionally avoid
  package installation. A normal-install/two-start working-tree local
  precheck passes on Node 22.19.0; it is not the final CI candidate or release.
  Exact committed-source CI and a normally installed final candidate must pass
  before tagging/publication. Keep published 1.0.7 and its known issue below.

- Verify immutable `v1.0.8` source `1314af7b` through both full-source CI runs:
  11,042 tests passed, 99 gated skips, zero failures across 866 files and 32 browser
  cases without retries each. Fresh normal global-install candidates pass both
  Node 22.19 and Node 24.19/npm 11.17 lanes and all four offline CLI starts.
  Candidate and actual per-channel release outcomes remain distinct in the receipt.

- Publish npm, GitHub Release and canonical GHCR 1.0.8 from immutable `1314af7b`.
  Original/public npm bytes and provenance match; actual public-registry global
  installation on Node 24.19/npm 11.17, help/version and two offline CLI starts pass
  with retained state, zero warning/error diagnostics and no observed startup npm.
  All three actual GitHub assets match. Authenticated Docker default/custom-data
  runtime/latest pass; anonymous grant HTTP 401 remains a separate access observation.
  See the [final verification aggregate](docs/audit/data/publication-108-final-verification-20261105.json)
  and [central receipt](docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md).

## [1.0.7] — 2026-11-05

Production publication follow-up. See the [1.0.7 notes](releases/RELEASE_NOTES_v1.0.7.md)
and [publication evidence](docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md).

- Install the locked Playwright Chromium in both publication runners after state
  isolation and dependency installation. Require browser coverage and run the
  synthetic Usage browser prerequisite before the full source gate.
- Give one real SQLite/filesystem migration fixture a bounded 30-second harness
  budget. Preserve its complete assertions and all production migration,
  ownership and clock behavior.
- Carry forward the 1.0.6 provider/account, catalog, translator, packaging and
  dependency refresh, including Undici 8.12.4. Synchronize current installation
  guides and localized documentation to the 1.0.7 target.
- Preserve immutable tag `v1.0.6` at `f9d4c50c`: its original publication runners
  stopped before publishing any artifacts. A new patch keeps the corrected
  workflow and published source/provenance under one consistent release tag.

- Record exact-source 1.0.7 CI, the published/runtime-verified canonical Docker
  digest and later successful public npm readback with original archive integrity
  and signatures.
  Preserve the initial bounded npm readback timeout and original release bytes
  separately from the CI candidate. GitHub Release and remaining package/access
  checks are recorded separately in the publication receipt above.

- npm, canonical GHCR and GitHub Release actually published 1.0.7 from immutable
  `b7f77d07`. Continuation 42080159497 was cancelled overall after Release creation
  succeeded; original assets and tarball remain unchanged.
- Record the real CLI installer defect: sequential `--no-save` SQLite/tray
  installs prune siblings. A contained offline launch did not reach health in
  30 seconds during synchronous npm self-heal; the final driver/outcome was not
  observed, so this is not a proven hard database failure. Docker entrypoint
  success is separate; the new 1.0.8 source follow-up addresses retention.

## [1.0.6] — 2026-11-05

Source follow-up after the exact pre-bump CI gate passed. See the
[1.0.6 notes](releases/RELEASE_NOTES_v1.0.6.md) and
[review evidence](docs/audit/32-pr6-codex-entitlement-and-106-readiness-2026-11-05.md).
Source versioning is separate from artifact publication and deployment.

Tag `v1.0.6` remains at `f9d4c50c`. Both original publication attempts stopped
at source verification before producing artifacts; 1.0.7 repairs the runner
prerequisites without changing this tag.

### CLI packaging and runtime installation

- Include the matching locked SQL.js WebAssembly binary in the CLI package and
  reject missing or mismatched JS/WASM. Candidate and release workflows verify
  the actual packed fallback with native drivers disabled, persistence and
  restart. See the [packaging follow-up](docs/audit/28-cli-sqljs-fallback-2026-11-01.md).
- Force nested CLI runtime repair installs into their local runtime project even
  when parent npm uses global mode or a different prefix. Preserve the parent
  environment, proxy, TLS, registry authentication and user configuration.

### Provider request, signature and OAuth safety

- Reject malformed/noncanonical Claude signature envelopes while preserving valid
  opaque signatures, redacted content and complete signed tool continuations.
  Remove captured fallback signatures, fabricated account/device identities,
  random billing suffixes, injected application prompts and unavailable decoy
  tools. Missing signed continuity returns an explicit terminal validation error.
- Keep Google thought signatures attached to their original Parts, including
  native thoughts and image-edit inputs. Preserve current-turn and parallel-call
  rules; do not reuse a preceding Part's signature or inject a migrated-history
  marker to replace missing history.
- Require Antigravity/Gemini CLI accounts' actual project binding. Bound
  onboarding and polling, stop on definitive denials, validate OAuth refresh and
  Kiro response/region data, and refuse credential-bearing redirects. Local
  signature/project failures return HTTP 400 with `x-should-retry: false` without
  cooling healthy accounts or replaying incomplete history through other accounts.
- Isolate Codex session identity per request/account and preserve explicit
  `parallel_tool_calls` and `include[]`. Keep native Responses namespace tools;
  reject lossy conversion to Chat before dispatch or account-health changes.
- Refresh verified Claude Code, CodeBuddy CN and Kimchi client identities while
  preserving separate SDK, OAuth/API and provider identities. Gemini quota/project
  calls share the reviewed auth-library and executing-runtime metadata. See the
  [account/request review](docs/audit/29-upstream-account-request-consistency-2026-11-03.md)
  and [provider request-safety review](docs/audit/30-provider-request-safety-and-catalog-refresh-2026-11-04.md).

### Credential checks and dashboard consistency

- Bind credential Check/Save probes to the configured endpoint, region and
  selected proxy/relay used by the connection. Refuse unavailable routes and
  credential-bearing redirects; retain bounded deadlines and cancellation.
- Keep Add/Edit Check results scoped to the exact draft that was tested. Editing
  credentials or destinations clears stale validity, late responses cannot
  certify another draft, and saved-connection checks do not validate unsaved
  changes. Retain selected pools during bulk validation and refresh acknowledged
  partial imports after cancellation.
- Render structured response content in the Usage request drawer as escaped JSON
  instead of passing objects to React as children.

### Catalog and web-fetch fidelity

- Review all 121 registered provider catalogs, adding 52 verified rows and marking
  59 newly deprecated rows. Exclude deprecated built-ins from public suggestions,
  defaults and dashboard/media/CLI selectors while retaining historical routes,
  explicit custom models/aliases and usage/pricing provenance. Public catalog
  membership does not establish account, subscription or region entitlement.
- Route OpenAI web search through Responses with required `web_search`,
  `store: false` and normalized citations, retaining proxy/deadline policy.
  Citation URLs are not fetched automatically.
- Send web-fetch format intent to Jina/Tavily through their native request fields.
  Validate Jina `markdown|text|html` and Tavily `markdown|text` before credentials,
  refresh or fallback; unsupported formats return terminal HTTP 400. Preserve
  native returned text/HTML and the existing SSRF/proxy/transport checks.

### Translation and streaming performance

- Reduce request-translation work with impossible-JSON prefix rejection, stable
  `allOf.required` deduplication, indexed Gemini tool-history queues and removal
  of a redundant copy after OAuth tool cloaking. Preserve borrowed-input
  isolation, attempt/account ownership, tool aliases, media and signed provenance.
- Scan SSE framing by delimiters and track keepalive boundaries from trailing
  bytes, retaining lazy event delivery, mixed CR/LF framing, split UTF-8,
  event-size limits, cancellation and backpressure. Claude response lowering
  tracks pending tool starts and active argument deltas while preserving block
  order, fragmented names, `Read` sanitation, terminal events and usage accounting.
- Add reproducible synthetic request/stream benchmarks with output, alias and
  accounting equivalence checks. Measured CPU gains depend on workload; local
  measurements do not establish provider/network latency or paid service speed.
  See the [performance and upstream follow-up](docs/audit/31-translator-performance-and-upstream-followup-2026-11-04.md).

### Dependency installation and verification

- Review all 67 direct dependency declarations (56 unique packages) against the
  November 5 publisher stable snapshot. Update 18 declarations across 14 packages,
  including Next/third-parties 16.4.5, Undici 8.12.4, Vite 8.3.6, Vitest 5.1.0 and compatible
  UI/build tooling; the remaining direct dependencies already match that snapshot.
- Refresh 165 of 885 locked package locations: 108 patch, 55 minor and two
  publisher-authorized `magic-string` major-version locations required by the
  updated Tailwind dependency range. Retain Recharts' exact `reselect` 5.2.0
  requirement, reviewed native/runtime pins and publisher-bundled WASM internals.
- Advance the scoped `minimatch` override to 11.0.4 while retaining the existing
  lint-plugin compatibility adapter, audit threshold and assertion coverage.
- Verify all four locked installs and installed dependency checks, with zero
  findings in all four low-threshold audits. Focused compatibility checks pass;
  these checks do not establish final whole-source release verification.
- Standardize verification runners on Ubuntu 24.04 and Node 24.19.0 while keeping
  the Node >=22.19.0 runtime floor. Replace typeless-module warnings with narrow
  scopes, retain unexpected warning visibility, normalize Playwright color inputs
  before workers start, and make legacy fixtures own their cleanup.
- Approve only reviewed exact-version `better-sqlite3`/`esbuild` install scripts
  for their owning packages instead of suppressing lifecycle policy globally.
  Existing dependency locks and runtime pins were unchanged by that approval.

### Codex model-plan routing

- Remember only canonical HTTP 400 ChatGPT-plan denials that name the requested
  Codex wire model. Keep hints for 30 minutes in bounded process memory, with a
  500-entry cap, without writing credential health or blocking other models.
- Scope hints to the database/import revision, actual credential, account/workspace
  and wire-model identity using hashed keys. Retain no raw credentials or upstream
  error bodies in the cache. Apply hint preference after quota, lock and exclusion
  eligibility; a denied-only eligible pool still probes upstream and returns its
  real error. Expiry permits another probe and a current success clears the hint.
- Keep entitlement-hint updates and Codex success health cleanup scoped to the
  attempt across imports and credential/account replacement. Stale or cancelled
  entitlement failures cannot publish hints for replacement credentials, and late
  successes cannot clear their hints or health; a transactional fence also guards
  cleanup against import/reauth races. Generic failure-health semantics remain
  unchanged. Legacy callers without attempt context keep
  zero-cooldown fallback without caching a hint. This routing uses observed denials,
  not inferred catalog entitlement.


### Stable publication safeguards

- Refresh the November 5 publisher snapshot before tagging: Undici 8.12.4
  supersedes the morning's 8.12.3 selection without changing the Node >=22.19.0
  floor or adding dependency lifecycle scripts.
- Use authenticated structured GHCR manifest evidence for canonical release
  preparation, verification and latest promotion. A successful grant followed by
  `MANIFEST_UNKNOWN` HTTP 404 is required to plan an absent version; generic
  Buildx `not found`, authentication failures and missing child evidence cannot
  authorize a rebuild or overwrite.
- Verify the actual immutable container with its default entrypoint before
  latest promotion, using isolated synthetic state and no provider network.
  Retain source labels, provenance, SPDX, persistent sessions/API keys and runtime
  secrets. See the [publication review](docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md).

## [1.0.5] — 2026-10-31

October closing source revision. This consolidates the source changes below;
versioned source and local verification do not establish npm/GHCR publication
or production deployment. See [1.0.5 notes](releases/RELEASE_NOTES_v1.0.5.md).

### Security and error handling

- Document private reporting options and the existing project support contact
  in `SECURITY.md`, without claiming an enabled private-reporting setting or SLA.
- Verify the OIDC nonce explicitly after signature, issuer and audience checks;
  reject missing or mismatched nonces when the login flow requires one.
- Bound Kiro catalog resource lifetime and cache state, including cancellation
  during response consumption and invalidation of credential-scoped entries.
- Extend lifecycle/cache isolation fixes to Copilot, Cursor and Qoder; honor
  Cursor proxy settings, DB-import fences and actual dashboard cancellation.
  Keep Kiro/Qoder native token limits directional without fabricated defaults.
- Preserve terminal CommandCode stream failures as structured errors rather
  than successful assistant prose. Preserve Cloudflare image content through
  parameter normalization instead of silently dropping non-text parts.
- Repair the failed dependency-security CI gate with patched `minimatch` 11.0.3
  and a scoped compatibility adapter for the existing lint plugins. Preserve the
  audit threshold and actual lint rules; all four full audits now pass.

### Stable npm dependency refresh

- Review every owned direct dependency against publisher stable npm releases:
  67 entries across four packages, 56 unique names, with 28 version updates.
  Refresh compatible transitive dependencies and managed runtime pins.
- Align Next 16.4.3, React/ReactDOM 19.3.1 and the updated UI/build toolchain.
  Keep native input/output, provider identities and recorded-price history intact.
- Migrate SAML 5.2 request consumption and verified bearer proof; validate x509 3
  without mixing its global DI registrations with a legacy fixture generation.
  Replace the two `selfsigned` consumers with existing certificate helpers and
  remove that unused development dependency.
- Load ESM-only x509 through a cached async import in the existing async PKI
  helpers so native Node, the MITM bundle and the production Next build agree.
- Complete standalone runtime/static/public assets beside the generated server
  in both flat and workspace layouts, retaining private-state rejection and
  making workspace builds directly usable by production browser checks.
- Verify Ora 10 on supported Node versions, SQL.js 1.15.2 export/transaction
  behavior and existing CLI runtime ownership. See the
  [dependency/CI review](docs/audit/27-dependency-upgrade-and-ci-repair-2026-10-31.md).

### Client compatibility and provider catalog sync

- Refresh eleven independently verified client/editor release pins while
  retaining separately verified SDK/API and signed wire identities. Align
  Qoder's unsigned User-Agent and Claude's runtime/OAuth production surfaces.
- Unify bounded native and OAuth model discovery across dashboard/public
  catalogs, preserving account/project/proxy isolation, explicit whitelists and
  authoritative empty results. Fix disabled-account and passthrough picker
  inconsistencies, including discovered ByKitsune models.
- Add 11 CodeBuddy INTL and 17 OpenCode documented model routes without
  changing existing defaults; remove eight explicitly retired Copilot fallback
  entries while retaining operator/live selections and historical evidence.
- Refresh the pinned reference catalog and preserve the previous complete
  pricing observation for historical/in-flight instants. See the
  [compatibility review](docs/audit/25-client-compatibility-and-catalog-sync-2026-10-31.md)
  for exact sources, blocked pins and validation boundaries.

### Recorded usage accuracy and dashboard motion

- Retain accepted native numeric-string usage counters, explicit zeroes and
  estimated-token provenance through normalization and durable recording.
- Keep account/model/provider identities separate across live and daily
  statistics, including identically named connections and local requests.
- Expose consumed dynamic models in pricing configuration and resolve annotated
  catalog identities at the same timestamp as their recorded price.
- Display recorded cost components without inventing a token-proportional
  breakdown for legacy totals; explain missing prices and preserve known
  subtotals alongside unpriced counts.
- Distinguish measured zero, unavailable counters and estimated/invalid usage
  in Request Details, and identify redacted content explicitly.
- Animate dashboard navigation while retaining its shell, and add smooth
  connection flow and activity motion to the routing map with reduced-motion
  and visibility controls.

### Stability and translator latency

- Reconcile parallel tool IDs and merge Claude tool-history runs with linear
  work, preserving signed IDs, caller ownership, media and wire output. Local
  matched-input benchmarks and exact reproduction commands are recorded in the
  [31 October follow-up](docs/audit/23-upstream-stability-and-translator-latency-2026-10-31.md).
- Drop empty streamed tool placeholders while preserving native terminal/usage
  framing; retain adaptive thinking for verified native Anthropic Haiku 5.5.
- Drain the launcher's owned server before exit/replacement, with bounded force
  escalation and a private Windows IPC path; support isolated alternate build
  directories in browser fixtures.
- Persist observability through an authenticated dedicated action and display
  its effective environment-controlled state. Complete official ByKitsune UI
  localization and current translated setup instructions.

### Official ByKitsune provider

- Add ByKitsune API-key connections using `https://api.bykitsune.com/v1`, with
  authenticated live model discovery and JSON/SSE chat transport. Validate keys
  through the models endpoint without making an inference request.
- Highlight ByKitsune as the primary official provider in the provider library,
  with official artwork, a connection shortcut, and first position in API-key
  provider listings. Existing routing remains controlled by the user's settings.

Source follow-up dated 2026-10-29: the eleven local commits from `e006f374`
through `80d33268` after `d1d36d3c`, and the scoped worktree changes below, are
separate from the immutable 1.0.2 artifacts. They do not establish a release,
deployment, live-provider acceptance or invoice accuracy. See the [dated upstream
review and follow-up](docs/audit/21-upstream-9router-2026-10-29.md#2026-10-29-source-follow-up).

### Catalog, pricing and localization audit

- Enumerate all 1,302 configured registry rows against a complete default
  models.dev view reconstructed from official source commit
  `91395aca0144ed1a54cdd527dc9d7eb682e1e4cd`. Preserve exact product/model
  identity, separate non-chat units, primary-source overrides and unresolved
  references. The API request was proxy-blocked; the report records a source
  reconstruction, not an original HTTP capture.
- Remove unsupported generic 200,000-token context and 64,000-token output
  defaults from 97 registry rows. Add 397 exact provider/model capability
  references covering 400 rows; correct 20 wrong Boolean fields, fill 454
  unspecified Boolean fields and refresh 24 stale secondary-catalog claims
  that had been incorrectly treated as primary. Keep 174 unknown fields and
  22 unresolved primary-reference conflicts explicit, with per-field evidence. This is metadata validation, not account
  entitlement or live inference verification.
- Align five CommandCode advertised output limits with the existing shared
  200,000-token executor ceiling. Compute combo UI output limits conservatively
  from member limits, matching public discovery instead of taking the largest
  member's output allowance.
- Import a fresh immutable pricing observation with 1,411 exact reference IDs
  across 30 products and 297 matching registry rows. Keep public token-estimate
  eligibility separate from subscription, modality, conditional and quote-only
  billing; known input/output rates do not establish every incurred component.
  Keep three material conflicts with older primary quotes unresolved rather than
  certify those prices as current.
- Refresh validated whole pricing observations with the six-hour catalog
  scheduler. Preserve 24-hour applicability, recorded-time selection, prior
  observations for in-flight work and fail-closed handling of removed or corrupt
  rows. Failed or 304 responses do not renew rates, and saved history is not
  repriced.
- Resolve exact Ollama Cloud DeepSeek usage-credit estimates at the recorded
  peak/off-peak instant, preserving the separate native DeepSeek schedule,
  explicit overrides and frozen accepted history.
- Keep the full before/after row reports and source provenance in the
  [pricing, capability and localization follow-up](docs/audit/22-pricing-capability-localization-2026-10.md).
- Keep undefined, non-finite, negative and nonnumeric cost values unknown rather
  than formatting them as `$0.00`. Preserve known subtotals and explicit
  unpriced coverage without changing genuine zero rates.
- Add a read-only pricing diagnostics view and explain effective source,
  operator override, catalog reference, expiry and unmapped states in the pricing
  editor. Keep diagnostics separate from writable rates, show reset/save errors
  without losing edits, and use native dialog focus handling. Paginate the editor
  without losing edits across pages/search; refresh the parent after reset and
  before closing a successful save so keyboard focus returns correctly.
- Inventory 137 October upstream commits and 295 October-created issues visible
  at collection, with selected issue-level dispositions. Reuse existing Kitsune
  fixes instead of duplicate cherry-picks; the inventory is not a claim that
  every issue was reproduced or resolved.
- Repair runtime translation of React text changes and accessible attributes,
  stale dictionary races, template parameters and nested code/identifier
  protection. Register 1,868 measured UI literals and supply Indonesian entries
  for that full scope. Expand shared pricing/navigation vocabulary in all 34
  non-English dictionaries; other locales retain explicitly measured English
  fallbacks rather than being advertised as fully translated.

### Provider and protocol updates

- Add `gpt-6.1-terra` to the public OpenAI and Codex catalog entries. The public
  API reference specifies **1,050,000 total context**, **922,000 maximum input**
  and **128,000 maximum output**. The gateway routes the OpenAI model through
  Responses so Chat and Responses tool requests retain their tool definitions;
  the upstream Chat endpoint also supports requests without tools. Codex CLI
  catalog values do not establish account entitlement or backend limits.
- Record separate native OpenAI Standard, Fast and Flex token estimates for Terra.
  The higher context tier applies to the entire request only above 272,000 input
  tokens. The documented regional processing uplift is **not automatically
  applied** by the estimator. API USD rates are not Codex subscription invoices;
  unconfirmed or unsupported tier prices remain unknown. See [processing speed](docs/PROCESSING-SPEED.md#gpt-61-terra-public-api-reference).
- Align CommandCode headers with the upstream CLI 1.88.0 identity and keep the
  project/session headers consistent with the outbound body. Translated requests
  get a fresh request-local thread ID, reused for its retries; native thread IDs
  are retained. No cross-request conversation continuity or live compatibility is
  inferred.
- Adapt upstream Gemini schema predicates and preserve valid legacy Google array
  bounds when converting to JSON Schema; reject invalid bounds locally without
  treating quoted input as a quota error. Preserve the existing non-strict schema
  compatibility boundaries.
- Normalize the specific observed GitHub Copilot context-window error without
  rotating or locking healthy accounts. Explicit context errors can still advance
  to an eligible configured combo member; ordinary validation errors remain
  distinct from quota and context failures.
- Preserve opaque LLM bulk credentials, add CodeBuddy channel request headers,
  retain the DeepSeek V4.1 Flash compatibility alias, and apply the reviewed
  GitHub Copilot Claude 5.5 thinking/tool-choice rules. Keep provider identities,
  aliases and account-specific eligibility separate.
- Preserve numeric-string upstream SSE error statuses. A synthetic Codex Core
  regression observes a text delta before upstream EOF; it does not establish
  behavior through a deployed server, reverse proxy or live provider.
- Preserve explicit terminal no-retry decisions across combo error normalization,
  including empty streams and known accounting-terminal codes. This guard does not
  repair separate retry or cancellation gaps before the combo boundary; see the
  [upstream follow-up](docs/audit/21-upstream-9router-2026-10-29.md#2026-10-29-source-follow-up).
- Expose the no-retry header on the native Gemini TTS HTTP error returned when
  local usage acceptance fails, without changing its status or native error body.
  A failure after successful streaming headers remains a failed stream.
- Add Ollama Local speech and embedding adapters requiring an active connection
  with an optional API key. Public speech defaults to WAV, also supports PCM and
  JSON-wrapped WAV, and rejects explicit MP3. Embeddings preserve literal model
  IDs; selectable Phonon tags and embedding discovery are not installed-model
  inventories. Redirects and unsafe relay configurations are refused. A stalled
  cancellation acknowledgment no longer holds TTS requests open; interrupted
  audio is not returned as success, and upstream error classification is retained.
- Adapt the Ollama Cloud quota migration with bounded read-only balance fallback
  when legacy windows are missing or removed. Validate finite observations and
  keep plan allowances distinct from purchased balances; unknown quota data is
  not a full allowance.
- Preserve native Ollama cached-prompt counters through NDJSON conversion,
  accounting, client JSON/SSE and request details. Input remains cache-inclusive
  and totals are unchanged; invalid counters do not establish a definite cost.

### Usage and pricing

- Debounce committed usage updates into selected-period statistics and chart
  refreshes, retaining stale snapshots with their actual period labels and offering
  retry on failure. Live request fields continue to stream independently. Changed
  legacy stream aggregates or breakdowns can trigger a selected-period refresh
  without replacing those totals. Tabs opened before an upgrade must be reloaded
  to use the new client; the original production browser issue's root cause is
  not confirmed.
- Remove unscoped vendor-family price fallbacks from provider billing resolution.
  This avoids cross-product prices but reduces future coverage: some previously
  numeric Kiro, CodeBuddy and gateway subscription routes now resolve unknown.
  Historical stored costs are unchanged. Selected exact provider/product and
  model catalog references are not invoices; only a narrow text-only subset can
  provide input/output estimates for recorded times within 24 hours of capture,
  not before or after. Unknown components remain `null`. Final pricing coverage
  is still under review.
- OpenCode's provider-reported cost and Go allowance fields are not yet captured
  by the usage ledger. Missing fields remain unknown; subscription allowance and
  local estimates must not be treated as a settled cash invoice.

### Packaging and branding

- Include the required `reflect-metadata` runtime dependency in standalone
  packaging and align dashboard, tray and documentation branding with ByKitsune.

The MiniMax **desktop lease**, OpenCode **TLS/fingerprint integration**, and
Nace Drex provider remain outside the reviewed source scope as of this follow-up;
this does not remove existing MiniMax or OpenCode integrations.

These changes describe the current source checkout. They do not change the
immutable 1.0.2 tag or establish a new npm package, container image, GitHub
Release, documentation deployment or production deployment.

### Dashboard and navigation

- Redesign the dashboard shell, grouped sidebar, page headers, shared controls
  and principal page layouts with warm neutral surfaces, ember accents and
  paired light/dark themes. Use locally bundled variable DM Sans, Lucide icons
  and Motion for supported interactions; application font loading no longer
  requires Google Fonts during a build.
- Add mobile quick navigation for Gateway, Providers and Usage, with the full
  navigation available through More. Respect device safe areas, maintain a
  keyboard-accessible drawer and keep the navigation outside scrolling content.
- Replace flag-based language controls with language icons, locale codes and
  searchable native/English language names across 35 supported locales. Support
  diacritic-insensitive search, RTL labels, keyboard choice navigation and a
  mobile sheet; retain persisted preferences and show apply errors for retry.
- Refine borders, elevation, translucent surfaces, touch targets and keyboard
  focus across navigation, forms, cards and dialogs. Add Radix UI tooltips with
  keyboard interaction and viewport-aware placement. Honor reduced motion and
  keep server-rendered page content visible before animation initialization.

### Usage and analytics

- Reorganize consumption metrics, charts, recent activity and routing details.
  Animate metric changes from the previous displayed value, preserve stable
  request rows and avoid redrawing the chart for unrelated stream updates.
- Retain the previous chart during period changes, cancel stale requests and
  prevent a late success or failure from replacing a newer period. Report
  fetch errors clearly. Keep unknown prices, known subtotals and genuine zero
  costs distinct; estimates remain separate from upstream billing.

### Brand and agent skills

- Replace the former custom routing-fox artwork in app, favicon, PWA, tray and
  social assets with the official ByKitsune character already preserved in the
  repository. Make asset generation reproduce that artwork. The live site was
  proxy-blocked; this is reuse of the documented official source, not a newly
  downloaded or redrawn vector logo.
- Review all nine project agent skills against the gateway handlers. Improve
  authenticated capability discovery, request examples, response handling,
  bounded retries and polling, file/output handling and credential guidance.
  The entry skill and index explain which capability to choose and distinguish
  local gateway health from upstream account/model availability.
- Document the current design system and review workflow in
  [UI-DESIGN.md](docs/UI-DESIGN.md). Existing release evidence remains below.

## [1.0.2] — Private container published; anonymous pull pending; npm blocked

Immutable tag `v1.0.2` is **`65c8b97d783becab3f1e1210d2ab9ce67992e13b`**; PR #2 merged to master at `23375bf121e926f2d2b1330d3c2b8c124a639b40`. Exact-source SSH verification: **9,041 passed, 100 skipped, zero failed assertions/suites**; strict lint had zero warnings/errors, and 18 docs tests, docs static export, app build and pack passed. [CI 40468830176](https://github.com/ByKitsune/kitsune-router/actions/runs/40468830176) was green on `641d13efc407e302bddce69d984a8660e2286b03`, whose tree matches the tag. Local tarball/container/browser checks passed within their recorded scope; they are not published registry artifacts.

- Make the cross-process SQLite cache regression deterministic by mocking only child-writer `Date`, covering equal timestamps and a 1 ms difference with real cache/repository writes. Exact 1.0.1 diagnostics ordered same-millisecond writes `first, third, sibling`, different milliseconds `third, first, sibling`. Both timestamp scenarios exposed the committed credential and active-state updates to the parent cache. Production priority/`updatedAt` ordering is unchanged. Targeted checks passed 29 cases (14 cache plus 15 readback); eight repeats of the 14-case suite passed, not final-source/full-suite gates.
- Make npm publish failures readable with warning-level `npm publish` logging; pack output is unchanged. Keep exact-SHA, original-artifact and provenance guards; do not assume an authorization or two-factor cause from incomplete logs.
- [npm 40469972263](https://github.com/ByKitsune/kitsune-router/actions/runs/40469972263) passed exact-source/docs/pack gates, then publication was denied with **E403** requiring two-factor authentication or a granular token with bypass 2fa enabled. Public readback remained HTTP 404. Original CI artifact `12718343077`, tarball SHA-256 `a52d736ade6b8cbcf17ba114c9b55018956a7f1b35c4280edcae2912de8a3114`, is distinct from locally built bytes; both independently passed install/runtime/upgrade smoke. The user will replace `NPM_TOKEN` through GitHub's UI, but has not confirmed completion. Do not retroactively assign this cause to 1.0.1.
- [GHCR 40469972099](https://github.com/ByKitsune/kitsune-router/actions/runs/40469972099) passed source gates/login but stopped before build/push on missing-manifest classification. First recovery `40483141695` also stopped before registry work on caller `GITHUB_SHA` context. These failures remain historical; PR #4 merged at `802c61bf` with explicit API source verification.
- [Recovery 40485038668](https://github.com/ByKitsune/kitsune-router/actions/runs/40485038668) used tooling `802c61bf`, built unchanged runtime `65c8b97d` (9,041 passed, 100 skipped, zero failures), published and verified SLSA v1/SPDX, then promoted `latest`. Independent authenticated readback verified both tags at index **`sha256:7abd76eee998d516020cbe015e6989394085dbfc7c330559e945a2c21494d45b`**, with runtime revision labels. Registry image `af6416b6` independently passed layer/rootfs verification and six real SSH start/restart/secret-preservation scenarios. The package is **private**, anonymous grants return HTTP 401 at last read, and the owner's selected Public change is not yet confirmed. See [full identities/evidence](docs/CHANGELOG_v1.0.2.md); tooling counts, local images and npm tarballs remain separate.
- No GitHub Release 1.0.2 was created (the existing Create GitHub Release step was not reached), no production deployment occurred, and the existing docs preview has not been updated to this tag. Current pins remain 1.0.2; all earlier tags and 0.x history stay immutable.
- ByKitsune integration PR #6 merged at `73a14982`; no production deployment. Provider-neutral routing, user keys, migration safety and Linux restrictions remain unchanged; native Windows/macOS migration is unverified.
- See [1.0.2 notes](releases/RELEASE_NOTES_v1.0.2.md), [technical changelog](docs/CHANGELOG_v1.0.2.md) and the main-owned [release ledger](docs/REBRANDING.md).

## [1.0.1] — Attempted release; immutable tag, publication not established

Tag `v1.0.1` remains at **`745834026a5a9f55dffce40c0ad01bf3106e8237`**; PR #1 merged to master at `ce752a9f`. It is a source tag, not proof of a published package/image. The next authorized version is 1.0.2; do not move either old tag.

### Follow-up scope

- Isolate migration regressions to owned synthetic process inventories, with **58 total cases including eight denials**. Production ownership checks remain fail-closed for unreadable same-UID state. A bounded UID 65534 Linux check refused an open source, migrated a closed source and refused uninspectable host-wide ownership; this is not general non-root support.
- Wrap mobile endpoint API-key rows without removing key content or controls. Recorded source tests do not independently certify every responsive layout.
- Target installation/release guidance to 1.0.1 at that attempt, preserving v1.0.0 and historical 0.x identities and artifacts. Current guidance now targets 1.0.2.

### Publication and evidence

- **Do not move v1.0.0:** it remains at `390a65677c06a30084386d2a2adf8b0c48709281`. That attempt failed on the non-root ownership scan before npm/GHCR publication; no npm 1.0.0 package or canonical GHCR 1.0.0 image exists from the attempt.
- SSH suite: **9,039 passed, 100 skipped, zero failures**; [CI 40463259397](https://github.com/ByKitsune/kitsune-router/actions/runs/40463259397) passed. These are 1.0.1 evidence, not final 1.0.2 counts. The 1.0.0 candidate's 9,029-pass result remains separate.
- On restricted Linux, stop and back up legacy state, then keep it in place with explicit `DATA_DIR` (no relocation) or obtain privileged ownership review. Do not ignore permission denials or assume the harness change authorizes non-root migration. Containers retain the same volume at the effective absolute `DATA_DIR`, `/app/data` by default or a supported custom path.
- [GHCR workflow 40465152324](https://github.com/ByKitsune/kitsune-router/actions/runs/40465152324) failed its exact-source gate: **9,038 passed, one failed** at `db-scoped-cache:216`, before login/push. No canonical GHCR 1.0.1 image was published.
- [npm workflow 40465152995](https://github.com/ByKitsune/kitsune-router/actions/runs/40465152995) passed the exact-source gate, docs build and pack, then its publish command failed. Original CI artifact **`12716498091`** was saved; tarball SHA-256 **`f00e2f581631065a9afa4719999487bf2f5eba31c096393d2a9141fb13bd55e8`**. The final error was obscured by truncated verbose output; cause is not yet known, not an established E401/E403/two-factor error. Public npm readback after failure on **2026-10-27 returned HTTP 404**.
- No GitHub Release 1.0.1 was created. The [documentation preview](https://rebrand-candidate.kitsune-router-docs.pages.dev/en/) and npm authentication as `bykitsune` do not establish registry publication or production deployment.
- See [1.0.1 attempt record](releases/RELEASE_NOTES_v1.0.1.md), [technical changelog](docs/CHANGELOG_v1.0.1.md), [migration](docs/MIGRATION.md) and the [rebranding ledger](docs/REBRANDING.md).

## [1.0.0] — Attempted tag retained; npm/GHCR not published

**Attempt status:** immutable tag `v1.0.0` points to `390a65677c06a30084386d2a2adf8b0c48709281`. The workflow failed on the non-root process-ownership scan; this is not a successful package/image release. The candidate's recorded 9,029 passing tests do not change that result or verify later versions. The release draft below is preserved as historical scope; see [current 1.0.2 guidance](releases/RELEASE_NOTES_v1.0.2.md), pending publication.

First breaking rebrand release attempt: **Kitsune Router — Your models. Your routes.** Maintained and sponsored by [ByKitsune](https://bykitsune.com), with neutral multi-provider routing and no mandatory ByKitsune account or provider ordering.

### Breaking identity changes

- Target GitHub repository: `ByKitsune/kitsune-router`; npm package: `@bykitsune/router`; executable: `kitsune-router`; canonical image: `ghcr.io/bykitsune/kitsune-router`.
- New external-tool provider key: `kitsunerouter`, distinct from the hyphenated executable. Re-apply presets without discarding unrelated client settings; old binary/provider-key aliases are not required.
- Project-specific environment names use `KITSUNE_ROUTER_*`; extension headers use `x-kitsune-router-*`. Standard `/v1/*`, `/v1beta/*` and port **20128** remain unchanged.

### State preservation

- Before opening runtime state, discover a stopped legacy `~/.zenrouter` or `~/.9router` installation and migrate to `~/.kitsune-router` (corresponding `%APPDATA%` paths on Windows). Explicit `DATA_DIR` stays authoritative.
- Keep originals, verify copied files and a SQLite-consistent snapshot, and refuse busy, unsafe, ambiguous or damaged state and existing destination overwrite. Preserve secrets, auth keys, machine identity and certificates; runtime caches are regenerated.
- Keep encryption derivation constants and existing trusted certificate roots. Renaming a product is not permission to break stored credentials or replace installed trust.
- Keep a destination lock/incomplete marker until migration publication is verified; preserve original state and support native Node/Bun SQLite snapshots without unsafe raw-file fallback. Recognize legacy-prefixed operator settings only at startup, with explicit current names taking precedence and no imported process-only peer-proof token.
- Retain an existing implicit legacy SAML entity ID when no custom issuer was stored; use `urn:kitsunerouter:sp` only for fresh installations.

### Documentation and release limits

- Reconcile installation, Docker, integration and multilingual docs; remove unqualified unlimited-access, fixed-savings and free-forever promises. Preserve historical evidence and upstream copyright attribution.
- Make fresh source recipes provision a private strong `JWT_SECRET` once; `next dev` is not the launcher's generator. Upgrades keep effective existing secrets and absolute state paths rather than rotating them for a brand change.
- The tag exists, but the failed workflow did not publish npm/GHCR artifacts. Historical candidate checks are not current verification; release permission and artifact readback must be established separately for each follow-up.
- See the [attempt record](releases/RELEASE_NOTES_v1.0.0.md), [historical technical changelog](docs/CHANGELOG_v1.0.0.md), [migration](docs/MIGRATION.md) and [rebranding checklist](docs/REBRANDING.md).

## Historical pre-rebrand source work — formerly [Unreleased]

The source work below predates the rebrand release proposal. Dated counts and legacy identities describe the original implementation checks; they do not certify the renamed source or imply publication.

### Next.js upstream transport recursion fix

- Keep proxy-aware upstream dispatch below Next.js's enclosing fetch wrapper,
  preventing recursive fetch calls and `Maximum call stack size exceeded` errors
  across chat, OAuth refresh, usage and model-catalog requests. Retain managed
  pooling, selected proxy/relay policy and caller-owned dispatchers.
- Exercise the real Next.js fetch/dedupe wrapper around the transport, including
  background calls, request-scoped POSTs, module re-evaluation and stream aborts.
- Fail source build/test checks when installed direct dependencies differ from
  their committed lockfile, instead of packaging stale Next.js/Undici installs.
  Use `npm ci` to reconcile application, test, CLI and documentation dependencies;
  optional native packages may remain absent on unsupported platforms.
- Keep generated verification reports out of Git and document safe standalone
  smoke checks with disposable state. See the [transport recovery follow-up](docs/audit/20-fetch-transport-recovery-2026-10.md).

### High-throughput streaming, translator fast path, and connection pooling

- Implement pass-through and minimal-copy fast paths for compatible request/response
  pairs across OpenAI, Claude, Gemini, and Responses API formats, eliminating redundant
  JSON serialization and recursive schema conversions.
- Refactor SSE stream parsing into an incremental zero-copy chunk framing engine with
  resilient split-UTF8, multi-event chunk, and CRLF handling; stream deltas immediately
  through low-latency TransformStream controllers.
- Add in-memory caching layer for `nodesRepo.js`, combo models, provider nodes, and
  connection lookups with granular trigger invalidation and multi-worker safety.
- Introduce durable background usage outbox processing with idempotent delivery,
  preserving exact transaction accounting and unblocking first-token latency.
- Implement reusable upstream connection pooling using `undici.Agent` dispatchers
  with configurable per-origin limits, keep-alive reuse, and socket drain on shutdown.
- Add unified runtime shutdown lifecycle management for Next.js instrumentation,
  draining active requests, terminating background writers, and cleaning up MITM helpers.

### Framework security maintenance

- Refresh the transitive editor DOMPurify override to 3.4.17 after newly indexed
  shadow-root/template and in-place hook advisories. Keep the scoped lock update
  separate from claims of application-specific exploitability; do not suppress
  GitHub dependency alerts merely because an npm audit snapshot lags behind.
- Update the gateway/docs Next.js runtime and matching third-party integration
  package to stable 16.4.2. Refresh only their locked dependency closures after
  GitHub CI identified newly indexed Next.js advisories GHSA-2464-fhr4-w9xw
  (image optimization) and GHSA-p3m5-59mp-jv5r (Server Actions). Keep the
  dependency-security gate enabled; earlier clean audit results are dated
  snapshots, not a guarantee against subsequently published advisories.

### Public document-routing safety

- Reject PDF/document input before upstream dispatch on transports that cannot
  preserve it, including native Codex requests and the Antigravity Claude bridge.
  Return HTTP 400 `unsupported_parameter` with the source part location instead
  of replacing the document with omitted-file prose or allowing a paid empty
  response. Typed tool-result documents follow the same admission policy.
- Keep Codex/ChatGPT-backed document capability separate from public OpenAI PDF
  support. Codex routes no longer advertise `pdf: true` from public model-family
  metadata; a custom capability checkbox cannot add an unsupported native wire.
  Document-bearing requests are not answered by text-only CLI warmup bypasses.

### Public gateway contract consistency

- Reconcile Luna reasoning-effort discovery and local admission with fresh native
  account-route rejections: `ultra` is no longer offered on Codex Luna/base-review
  routes. Keep `max`, original parameter diagnostics and summary controls; do not
  silently remap the rejected effort or confuse a CLI enum with live acceptance.
- Remove Python traceback headers and frames from public upstream error messages,
  including arbitrary runtime paths and trailing debug payloads. Keep preceding
  actionable validation guidance, parameter diagnostics and request correlation.
- Normalize public inference errors to `message`, `type`, a string `code` and a
  correlated `request_id`. Preserve actionable validation details while redacting
  credentials, account identifiers, private paths and upstream debug payloads.
  Exact validation diagnostics remain authoritative over quoted quota-looking
  input; malformed requests cannot create account locks or rotate healthy siblings.
- Return evidenced quota exhaustion as 429 and credit/capacity unavailability as
  503 with known retry deadlines. Preserve actual missing-model 404 and retirement
  410, matching combo status/body, and separate review/tier quota identities.
- Echo the exact requested model ID in JSON/SSE, including review, tier, alias and
  combo names. Keep Chat IDs Chat-shaped and native Responses framing intact;
  the endpoint, not a CLI user-agent, selects framing. Preserve readable upstream
  reasoning summaries and nested measured cache usage without inventing reasoning.
- Preserve explicit output caps and numeric thinking budgets; impossible budgets
  report their request-specific minimum and disable alternative. Generated provider
  defaults retain cap-fitting behavior. Reject unsupported or conflicting effort
  controls instead of silently clamping them; retain supported native Gemini levels
  and Claude disabled-thinking controls.
- Preserve the bounded, non-strict Gemini structured-output subset or reject
  unsupported constraints locally. Do not claim strict guarantees or silently
  discard Claude-on-Antigravity output intent. Literal Gemini tool-result records
  are not attachments, even when their JSON resembles a document block.
- Hide explicitly rejected Codex built-ins from discovery while retaining saved
  resolution and deliberate custom declarations. Correct Reserve tools, Argon
  vision/effort facts and search surfaces; keep independent input ceilings unknown
  where unverified. Public model metadata no longer exports private build/evidence
  paths or hashes; full provenance remains on the authenticated dashboard.
- Explain Codex default-instruction/cache accounting without subtracting real
  upstream tokens. Separate USD API references from subscription credits; keep
  Antigravity subscription prices unknown rather than borrowing public API rates.
  Preserve cache lifetimes and price-tier inclusivity instead of lossy conversion.
- Verify 8,285 assertions on both Node 22 and Node 24 with zero failed cases or
  suites and 100 optional/live skips across 691 files. Lint, baselines, identity,
  HTTP/2 compatibility, app/docs builds and four dependency audits pass. Native
  loopback and packed-CLI checks cover 29 scenarios, all 45 configured Codex/AG
  model routes and 600 concurrent-client health requests. These are synthetic
  transport checks, not live entitlement, file-understanding or invoice proof.
  See the [public contract audit](docs/audit/19-public-contract-audit-2026-10.md).
  No push, publication or production deployment is included.

### Upstream client, model and pricing refresh

- Refresh publisher-verified stable client identities and their consuming transport/catalog/OAuth headers without conflating app releases, bundled SDKs, extensions or host runtime versions.
- Audit provider-scoped model catalogs and token/media billing facts. Preserve unknown prices, operator overrides, accepted compatibility aliases and account-specific entitlement limits rather than treating every new ID as universally available.
- Expose effective or explicitly unknown pricing for every registered model, with provider/model search that preserves hidden edits and avoids per-model SQLite reads.
- Apply native DeepSeek peak/off-peak estimates using recorded usage timestamps and a finite reviewed holiday calendar before operator overrides. Resellers and already recorded costs remain unchanged.
- Reject contradictory canonical token counters as incomplete estimates instead of producing negative, infinite or falsely complete costs. Preserve separate native cache-write families.
- Record Antigravity plan/surface requirements and scheduled removals without quota-based plan inference or premature retirement. See the [dated audit](docs/audit/18-client-model-pricing-refresh-2026-10.md) for evidence and boundaries.

### October consistency, pricing and verification

- Resolve the two documented never-billed TokenHarbor routes by their exact HTTPS origin and literal model IDs, including custom-compatible nodes. Do not infer free pricing from display names or a global `:free` suffix; saved zero/unknown operator overrides retain precedence.
- Keep confirmed delivered OpenAI processing-speed tariffs independent from Standard and from Codex subscription billing. Preserve native OpenAI 30-minute/12-hour cache writes separately from Anthropic 5-minute/1-hour writes. Returned `auto` remains unconfirmed, not an invented Standard charge.
- Retain known recorded subtotals and unpriced request counts alongside nullable totals in live/daily statistics and the usage UI. Show positive sub-cent estimates distinctly from free zeroes; never silently reprice historical usage.
- Reconcile process-capable Headroom authorization, MITM setting persistence, disabled-model configuration imports, private SQLite file boundaries and aggregate failure metrics. Rolling-window exports are gauges; logged terminal failure events are process-lifetime counters, not a complete HTTP audit ledger.
- Extend request-local transport, cancellation and inference rate-limit contracts beyond the shared chat path. Fusion discards cancel their owned panel attempts; cancelling a request does not establish that an upstream stopped billing.
- Preserve compact routing on the current Codex attempt rather than a shared previous-request flag. Repair Ollama-compatible JSON output, fragmented SSE, terminal deduplication and error/status forwarding; neither adapter reads an unbounded cloned body before authentication.
- Adapt verified October upstream fixes selectively: native Anthropic API-key beta identity, readable reasoning aliases, Kimi deferred tools, project-scoped Vertex API-key routing, CLI prototype-safe groups and truncated-body settlement, and bounded compressed request decoding. Open PRs remain proposals, not released-upstream guarantees.
- Align source-verification gates and state isolation across CI, npm and Docker publication. Preserve original npm tarballs and Docker version digests, require attached Docker provenance/SBOM for guarded promotion, and bound publication subprocesses. Upgrade the test-only Vite dependency to the patched 8.3.3 release.
- See the [October reconciliation](docs/audit/17-october-reconciliation-2026-10.md) for pinned sources, verification evidence and explicit native/operational limits. This source batch does not publish a release or deploy production.

### Antigravity lifecycle and selected upstream fixes

- Stop advertising four confirmed retired Gemini 3.5/agent aliases while retaining saved alias resolution. Reject their public chat requests before account selection with HTTP 410 `model_retired`; do not rotate accounts, fabricate usage or scan generated prose. Keep the working `gemini-3-flash` route and attach the documented 2026-11-02 removal schedule to Claude 4.6/GPT-OSS as metadata, not an early shutdown.
- Strip inherited native chat `requestType` from the outbound copy without changing caller input, image generation or dedicated search ([9Router `5798b308`](https://github.com/decolua/9router/commit/5798b308419d3798a706b2756e39d59dda9d8a29)).
- Adapt empty tool enum/const sanitization and homogeneous tuple `items` from [#4973](https://github.com/decolua/9router/pull/4973) and [#4798](https://github.com/decolua/9router/pull/4798). Reject heterogeneous tuples locally with HTTP 400 `unsupported_parameter` instead of silently selecting a variant; preserve Zen's schema walker and document its non-strict legacy semantics.
- Record pinned history/issue coverage, selective dispositions and unverified native/timeout boundaries in the [Antigravity follow-up](docs/audit/16-antigravity-upstream-2026-10.md). No identity bump, entitlement workaround, quota/reset change or production deployment is included.

### Release tooling

- Retry npm registry/version and `latest` readback with bounded backoff after an accepted write. Verify the original tarball only once metadata is visible; retain immutable-artifact checks, fail closed on authentication/network errors, and never repeat publication or overwrite a newer `latest` during verification.

## [0.9.13] - 2026-10-19

[GitHub release](https://github.com/ZenRouter/ZenRouter/releases/tag/v0.9.13) · [Technical changelog](docs/CHANGELOG_v0.9.13.md) · [Release notes](releases/RELEASE_NOTES_v0.9.13.md)

### Thinking probes and processing speed

- Fix false HTTP 400 results when the dashboard tests Antigravity Claude models: the internal probe now leaves room for the selected thinking preset within the model/bridge output ceiling. Explicit client caps remain enforced.
- Persist provider thinking defaults through both HTTP and SQLite allowlists, rejecting malformed mode maps without weakening protected settings.
- Add separate OpenAI/Codex processing-speed controls and native `service_tier` requests. Fast and Ultrafast are not reasoning levels or invented model suffixes; preserve explicit Standard/Auto choices and account/model restrictions. See [processing-speed guidance](docs/PROCESSING-SPEED.md).
- Retain requested and delivered speed in usage/request details. Until tier-specific tariffs are implemented, mark premium or unconfirmed cost estimates unknown instead of applying Standard prices.

## [0.9.12] - 2026-10-19

[GitHub release](https://github.com/ZenRouter/ZenRouter/releases/tag/v0.9.12) · [Technical changelog](docs/CHANGELOG_v0.9.12.md) · [Release notes](releases/RELEASE_NOTES_v0.9.12.md)

This release collects the complete post-0.9.11 security, native Argon, vision,
thinking, catalog and import-consistency fixes below. Earlier published artifacts
remain unchanged. Publication is tracked separately from local verification.

### Vision, model metadata and audit follow-up

- Extend retained tool-image lowering to Ollama and CommandCode, preserving text, real tool replies and image-only screenshots rather than silently dropping the image on secondary translation routes.
- Reject inherited object-property names as thinking suffixes, preventing values such as `(constructor)` or `(__proto__)` from becoming native effort enums.
- Invalidate authentication, settings, pricing, model catalogs, observability and quota caches after committed database imports. Reject stale in-flight results for replaced credentials, synchronize MITM aliases before reporting success, and retain caches on rollback. Imported keys and model limits now take effect without waiting for old cache TTLs.
- Make caller cancellation terminal before dialing, after transport errors, and during retry backoff. Ordinary `Error` abort reasons no longer trigger repeated network retries or delayed URL fallback.
- Add bounded, request-local failover between explicitly configured no-auth provider proxy pools. Revalidate pool availability, keep proxy-only egress, and never persist synthetic accounts. Quota, billing, authentication, client and cancellation failures do not rotate proxy identity; intentionally direct routes keep their existing behavior.
- Preserve screenshots in parallel/nested tool results across Chat, Responses, Claude and Gemini. Keep binary data in typed media fields instead of JSON prose, prevent synthetic duplicate tool replies, and retain ordinary JSON records inside mixed Gemini results. Repeated normalization preserves image counts, retained history and explicit output caps; a real-socket regression uses a valid 2172×724 PNG.
- Audit all 120 provider definitions and 1,165 explicit registry rows against a pinned models.dev October 17 snapshot and separate current captures. Fix reviewed Claude version-spelling pricing and Perplexity Agent's inclusive 200K Grok pricing tier; annotate dated promotions and scheduled retirements without deleting unverified/active routes. Preserve endpoint-specific 1M-class context windows separately from input and output limits.
- Normalize explicit thinking choices through native passthrough as well as translated requests. Zero-budget suffixes stay off, unsupported ordinal effort tiers map only to the resolved endpoint's supported set, and Claude disabled thinking remains independent of native effort. Preserve output caps, visibility controls and explicit model-tier precedence.
- Preserve OpenCode JSONC configuration, comments and unrelated provider/agent settings across dashboard edits. Resolve `opencode.json` or `opencode.jsonc` under the configured XDG directory, reject malformed/unreadable or ambiguous files, and serialize atomic writes with external-change checks instead of overwriting after a failed parse.
- Reconcile current architecture, test and agent guidance: SQLite owns active usage data; legacy cloud sync is removed; provider execution and translation coverage are broader and more conditional than older summaries claimed. Correct the provider-key hint to describe local storage without claiming encryption at rest.
- Make the test-report gate reject collection failures, unsuccessful or empty runs, and inconsistent counts. Normal CI now runs the independent CJS compatibility test plus provider identity/baseline checks, isolates application state, disables live/background work, and retains SHA-bound test JSON.
- Use only a valid rightmost `X-Forwarded-For` address from a loopback proxy for client attribution. Ignore a lone `X-Real-IP`, remove untrusted forwarding fields, and retain the proxy marker so an unusable address cannot grant local privileges. Regression tests exercise real HTTP requests and login lockout across rotating forged headers.

### Security dependency cleanup and gateway follow-up

- Remove the vulnerable `node-forge` dependency chain from the application and CLI. MITM certificate generation now uses WebCrypto and `@peculiar/x509`; existing unexpired roots and PKCS#1/PKCS#8 keys are retained. Leaf generation and SNI startup await the asynchronous certificate API. No system trust-store migration is performed by this change.
- Preserve Next.js lint policies using Oxlint alongside ESLint without the vulnerable legacy plugin dependency chain. Both engines run through `npm run lint`; CI audits the application, CLI, tests and documentation dependencies without dismissing advisories. Internal dashboard links use Next.js navigation rather than disabling their lint rule.
- Preserve complete native Claude SSE event frames when restoring compressed or cloaked tool names, and emit Chat tool-call IDs only once. Fragmented/parallel tool calls retain their original identity, argument bytes and per-request alias ownership.
- Resolve only declared Antigravity reasoning tiers for the base Gemini 3.8 alias; explicit model presets retain precedence. Keep the hosted OpenCode free-GLM dialect override scoped to its actual provider/model endpoint.
- Calculate combo limits conservatively across selectable members, nested combos, aliases and custom declarations. Unknown limits are not promoted to invented maxima, and inactive configured providers do not trigger bootstrap-catalog fallback.
- Pin DNS for provider-node validation and suggested-model catalogs, including redirect targets and trusted-local metadata checks. Bound response bodies and the request deadline, and never reflect credential-bearing upstream error bodies. Public providers and authorized loopback/self-hosted providers retain their supported paths.
- Complete remote-image private/reserved IPv4 and IPv6 checks, including mapped/NAT64 addresses and URL literals. Reject malformed or mixed public/private DNS records before HTTP, while preserving valid public-address downloads.

### Selective upstream security and gateway fixes

- Guard GitLab PAT verification with DNS-pinned transport, metadata denial and socket-derived local trust ([9Router #4953](https://github.com/decolua/9router/pull/4953)). Reject redirects and unsupported proxy transport. Bound DNS, connection and body reads; never reflect upstream bodies or credential-bearing exceptions. Reuse the guarded private transport for local MCP probes.
- Serialize proactive credential reads, refresh and persistence per connection ([#4948](https://github.com/decolua/9router/pull/4948)). Adopt newer access credentials without requiring refresh-token rotation. Compare Copilot service-token expiry independently from OAuth age, synchronizing token carriers without replacing caller proxy policy.
- Advance combos on explicit context overflow or `unsupported_parameter` while preserving request intent ([#4879](https://github.com/decolua/9router/pull/4879), [#4886](https://github.com/decolua/9router/pull/4886)). Keep those failures separate from account faults. Malformed requests and cancellations still stop.
- Reject zero-output, nonfinal Chat JSON and aggregated SSE with HTTP 502 `empty_response` ([#4750](https://github.com/decolua/9router/pull/4750)). Preserve generated reasoning, tools, refusals, media, positive incurred usage and valid terminal no-ops instead of replaying them.
- Route GitHub Copilot embeddings through its service endpoint and token ([`51a1827e`](https://github.com/decolua/9router/commit/51a1827e2d1e5170eb5e13e421dcca3409245d78), [#4951](https://github.com/decolua/9router/pull/4951)). Normalize scalar input without nesting existing batches; keep ordinary OpenAI authentication and input unchanged.
- Count native input/output tokens, legacy persisted columns and native prompt-cache hits in `today`/`24h` statistics ([`813a0121`](https://github.com/decolua/9router/commit/813a0121b09c4181712a902e47e1ed418a88c473)). Retain ZenRouter's non-secret key identities and nullable costs instead of importing upstream's raw-key grouping.
- Exercise 23 HTTP scenarios against the locally packed runtime with synthetic loopback upstreams. Verify concurrent refresh, account health, JSON/SSE and Messages/Responses fallback, PAT/MCP boundaries, embedding batches and usage APIs. No production state or real provider account is used.

### Antigravity Argon native CLI integration

- Adapt the Argon transport/quota work from [9Router #4934](https://github.com/decolua/9router/pull/4934) and Gemini 4 request compatibility from [`eb373017`](https://github.com/decolua/9router/commit/eb3730170ce4cd5d999566e7b4873c0f523cf0ea) without replacing ZenRouter's customized codecs or routing.
- Use the separate `antigravity/cli/1.4.0` identity for native chat, usage, project discovery, search and provider probes. Preserve the real IDE release line and opt-in MITM version override; do not relabel an App/Hub release as an IDE version.
- Add native Argon base/high/medium/low entries and CLI/MITM model slots. The base wire ID has no forced thinking preset, so explicit API thinking survives; named tiers retain their selected level. Existing free-compatible default model selection is unchanged.
- Advertise the unified 1,048,576-token context independently from the gateway's 65,536-token output ceiling. Do not advertise continuation decode or invent a separate input allowance. Preserve smaller operator caps and explicit input declarations without allowing an output override to exceed the transport ceiling.
- Keep Antigravity subscription tariffs explicitly unknown instead of inheriting Flash or public Gemini API prices. Saved operator pricing overrides remain available.
- Fetch real per-model and summary quotas with the same resolved proxy policy. Keep Argon weekly/session windows independent from ordinary Gemini; emit a session only when upstream supplies one. Missing/invalid fractions stay unknown, explicit zero stays zero, and summary failures preserve known future exhaustion.
- Resolve quota and strike state across equivalent model aliases and native tier spellings. Respect the latest relevant exhausted reset, ignore stale deadlines for new strikes, and clear only synthesized blocks on success without erasing genuine quota or another tier.
- Apply Gemini 4 function-response-last ordering to translated, native, already-merged and passthrough histories. Preserve signed typed images, repeated media, errors and parallel tool ownership; never manufacture pending client-tool success for Gemini 4.
- Return local HTTP 400 `unsupported_parameter` for explicit Gemini 4 sampling controls that the native API documents as ignored. Preserve the original parameter path; do not silently delete intent or impose this restriction on unverified reseller routes.
- Verify packaged JSON/SSE routing, reasoning, large PNG tool histories, independent quota fallback and dashboard rows with synthetic loopback upstreams. These checks do not establish native Cloud Code model-ID acceptance, live-account entitlement, inference quality or upstream billing.

## [0.9.11] - 2026-10-17

[GitHub release](https://github.com/ZenRouter/ZenRouter/releases/tag/v0.9.11) · [Technical changelog](docs/CHANGELOG_v0.9.11.md) · [Release notes](releases/RELEASE_NOTES_v0.9.11.md)

### Corrections after 0.9.10

- Fix persisted latency windows: `24h` previously produced an invalid SQLite date modifier and no TTFT metrics; calendar periods now use matching parameterized ISO boundaries, with unknown/future samples excluded. Add real SQLite tests through the authenticated metrics route.
- Increment the schema-backup version before additive latency-column upgrades. A version-one database is backed up before ALTER operations, its settings/usage survive, and reopening does not repeat the backup.
- Add a network-free lifecycle inventory for all 120 active providers and 1,570 source/model/voice/reference rows after the October 17 reconciliation. Exact missing catalog matches remain unknown. The report distinguishes source aliases, account restrictions, scheduled deprecation and shutdown; it does not certify every provider's live availability.
- Correct the alerting recommendations: notify on positive reauthentication counts, separate probe failures, match target labels explicitly for TTFT rules, and stop recommending `rate`/`increase` over rolling-window exports or incomplete failure-log series.
- Preserve `gemini-2.5-pro` and `gemini-2.5-flash-lite` for existing eligible API projects. Google's official deprecation page says they are **not deprecated**, limits new users, and announces no shutdown date. A project-specific 404 must not hide either model globally. Discovery behavior tests cover chat, transcription and vision, and CLI metadata keeps API eligibility reference-only.
- Correct the 0.9.10 retirement claims below: those describe the behavior shipped in that tag, not verified global shutdowns. The fixes on `master` are not in immutable npm/Docker 0.9.10 artifacts.

### Multimodal routing, reasoning and model metadata

- Preserve typed image/file blocks across Chat, Responses, Messages and Google formats, including parallel tool results and compacted histories. Never stringify encoded media into tool-result prose. Each routing attempt owns its mutable request containers.
- Compress text without replacing image payloads, tool identity or error traces. Usage estimates exclude recognized encoded media, not literal JSON, schemas or user text.
- Preserve API reasoning aliases, native display/summary controls and model-specific budgets across request/response translation. Thinking suffixes no longer bypass exact native or operator-declared constraints.
- Preserve sampling, instructions, structured-output schemas, function choice and parallel-tool identity where the target supports them. Stateful Responses references and known unsupported native controls fail explicitly instead of silently losing intent.
- Restore request-local tool names in JSON, SSE and forced-SSE aggregation. Preserve exact argument deltas, refusals, incomplete terminals and opaque image signatures.
- Route native Gemini chat through the shared codecs instead of a text-only request converter and fragment-unsafe SSE wrapper. Preserve namespaced model IDs and Google SDK client-key authentication.
- Send Cursor vision/history/tool data through the verified AgentService schema. Propagate Connect terminal errors and unexpected EOF; do not invent client tool results. Unsupported generation/forced-choice controls return `unsupported_parameter`, replacing the unused 32,000-token floor.
- Render and replay typed generated images in Basic Chat. Preserve distinct image occurrences, reconcile identified snapshots, restore persisted history after hydration, and surface malformed or unrecognized streams.
- Reconcile exact provider/model metadata with the complete 2026-10-17 models.dev snapshot and endpoint-specific primary sources. Keep context, input and output independent. Preserve scheduled retirement and account eligibility distinctions.
- Introduce catalog schema v4 for exact ceilings and explicit negative capabilities. Preserve full namespaces and declared upstream aliases; remove inferred bare-leaf compatibility matching and cross-product joins.
- Resolve media-only model tables from registry aliases rather than requiring a chat transport. Preserve published route aliases while exposing embedding dimensions and speech character limits independently from token ceilings.
- Use scoped token tariffs, saved override precedence and separate five-minute/one-hour cache-write rates. Explicit unknown rate/tier overrides round-trip through the pricing API. Unknown used charges remain `null` through persistence, aggregates, metrics and UI; genuine free zeroes remain numeric zero.
- Use the same canonical usage extractor for native JSON and SSE, including cache-inclusive input and separate cache-write TTLs. Save only edited pricing overrides; inherited reasoning rates and tiers must not become explicit overrides after an unrelated edit.
- Harden remote-image downloads against global proxy overrides of pinned DNS, including IPv6 unspecified/mapped-private targets. One deadline covers DNS and HTTP; cancellation stops remaining downloads and upstream inference. Native Cursor egress fails closed for unsupported proxy/relay policy, and cancellation settles pre-header waits without retaining caller listeners.
- Keep structured HTTP/SSE diagnostics and native failure usage while neutralizing routing details and excluding upstream debug payloads from public errors. Native Responses failures after partial output remain terminal errors, not successful assistant text; flat error events retain their framing and sequence. Native invalid-request failures retain HTTP 400 without cooling down healthy accounts.
- Exclude the generated CLI build HOME from copied standalone artifacts. Build-only machine IDs, SQLite databases and telemetry settings must not ship in the npm package; a real filesystem-copy regression protects this boundary.

Version 0.9.11 includes these corrections without rewriting immutable 0.9.10 artifacts. Catalog and protocol verification do not establish live-provider availability, account entitlement or upstream invoices.

### Security and verification

- Local release verification: 5,240 Vitest cases passed across 559 files, zero failed cases or suites, with 100 live/opt-in cases skipped. Four text-only workflow assertions were removed; executable tag/ref/SHA guard tests and the build-state packaging regression remain. Documentation tests/build, HTTP/2 compatibility, lint, CLI pack and provider/alias/OAuth baselines passed.
- Isolated runtime checks covered 24 multimodal JSON/SSE combinations, 10 structured error paths, native Google client keys, cache-write TTL persistence and override-only pricing edits.
- The root and CLI lockfiles retain the high-severity node-forge advisory [GHSA-86w9-cpqp-85rv](https://github.com/advisories/GHSA-86w9-cpqp-85rv). GitHub lists no patched release. This version is not vulnerability-free.

## [0.9.10] - 2026-10-16

[GitHub release](https://github.com/ZenRouter/ZenRouter/releases/tag/v0.9.10) · [Complete changelog](CHANGELOG.md)

Patch release for changes made while re-verifying the audit findings against the code,
after 0.9.9 had already been published. npm versions are immutable, so these were in no
released version until now; 0.9.9 remains a valid release and this supersedes it.

No breaking API change. Two schema columns are added automatically on first boot.

### Fixed

- **Models marked `deprecated` were still advertised** (`src/app/api/v1/models/route.js`): fifteen model-level `deprecated: true` entries exist across clinepass, codebuddy-cn, deepseek and perplexity, each with a written reason ("no longer available on ClinePass", "Standalone Sonar ended September 27, 2026"). The flag was consumed only by the dashboard UI — no filter existed on the API path at all. Reproduced with one active deepseek connection: `/v1/models` returned `deepseek/deepseek-v4-flash` and `deepseek-v4-flash-vision-exp`, both retired compatibility aliases. They are now skipped, while the id stays in the registry so a stored combo resolves into a clear failure instead of a 404. An operator's explicit custom declaration is never filtered, and a **provider-level** `deprecated: true` (which means RISK_NOTICE for claude, codex, antigravity, gemini-cli, github and kiro) is deliberately not treated as a model retirement — filtering those would hide all 19 `cx/` models.
- **`gemini-2.5-pro` was advertised but retired** (`open-sse/providers/registry/gemini.js`): Google answers 404 *"This model models/gemini-2.5-pro is no longer available to new users"*, reproduced 5/5 on both the chat and transcription routes. Now flagged with a notice naming replacements, and `routeAvailable: false` in metadata with the reference figures kept for provenance.
- **`gemini-2.5-flash-lite` was also retired**, found by reading 30 days of production logs. Distinguished from quota on purpose: `gemini-3.5-flash-lite` and `gemini-2.5-flash` returned **200**, and `gemini-3.1-pro-preview` returned only **429 (quota)** — it is in fact the model Google's own retirement message recommends. Flagging any of those would have hidden a working model.
- **Gemini context windows were withheld rather than published** (`open-sse/providers/metadata/coreModels.js`): eleven records declared `unverifiedCapabilityFields: ["contextWindow"]`, which nulled the field — and because `/v1/models` only emits `context_length` when the value is finite, those models reached clients with **no context window at all**. Reproduced against production 0.9.7: **17 of 334 models** had no numeric `context_length`, including `gemini/gemini-2.5-pro` and `gemini/gemini-2.5-flash`. The original reasoning ("Google does not document a combined window") is true but was the wrong call: models.dev's official google entries publish 1,048,576 for every one of these ids, and the routes are served. After the fix, models without a numeric window drop from 17 to 12 — and the remaining ones are either genuinely rejected upstream (`cx/gpt-5.4`, `cx/gpt-5.4-mini`, `cx/gpt-5.3-codex-spark`) or genuinely unverified (`grok-build`, the morph routes).
- **Two silent-data-loss defects in translation fixed** (`openai-to-cursor.js`, `openai-to-commandcode.js`), both re-verified from the `it.fails` known-bug markers. `openai-to-cursor` overwrote the client's `max_tokens` with a hardcoded 32000 — reproduced: a client asking for 200 received 32000. That constant is now a **floor**, not an override. `openai-to-commandcode` turned malformed tool arguments into `{}` with no signal, so the model received a tool call with no parameters and nothing indicated the loss; the fail-open fallback is kept deliberately (throwing would fail the whole request, and partial JSON is routine from weaker models) but is now logged rather than silent. Both tests flip from `it.fails` to real assertions. The remaining `it.fails` markers were not re-verified and are not claimed fixed.

### Added

- **TTFT and latency are now persisted and queryable** (`src/lib/db/schema.js`, `src/lib/db/repos/usageRepo.js`, `open-sse/handlers/chatCore/requestDetail.js`, `src/app/api/metrics/route.js`): the streaming handler already computed `ttftAt - requestStartTime` and printed it, but never stored it — so P04's questions ("TTFT median? p90?") could only be answered by parsing journald, which is how the audit itself obtained its 5,471 ms median. `usageHistory` gains nullable `ttftMs`/`totalMs` (added to an existing database automatically by the `ALTER TABLE` pass in `migrate.js`, verified on a fresh `DATA_DIR`), written as **NULL rather than 0** when unmeasured so the median is not dragged down by rows that were never timed. `getUsageStats()` reports min/mean/median/p90/max plus a sample count, filtering `ttftMs IS NOT NULL` throughout, and `/api/metrics` exposes them as `zenrouter_ttft_ms{quantile=...}` — emitted only when at least one sample exists, so a scrape never records a misleading 0.

### Verification

- Full isolated suite: **1,454 files, 4,594 cases — 4,493 passed, 0 failed**; `npx eslint .` clean with zero warnings.
- Registry baselines byte-for-byte equal (82 providers, 117 alias tokens, OAuth URLs).
- Runtime-verified on isolated `DATA_DIR`s: Gemini windows published (17 → 12 models without one), deprecated ids hidden while all 19 `cx/` models remain, both retired Gemini ids hidden while `gemini-2.5-flash` and `gemini-3.5-flash-lite` remain listed, and TTFT aggregates with a NULL row correctly excluded (samples=3, median 210, p90 340).

### Caveats

- **0.9.9 remains valid.** This release is additive; nothing in 0.9.9 was wrong, it simply did not contain these six changes.
- The remaining `it.fails` known-bug markers in `tests/translator` were **not** re-verified and are not claimed fixed.
- Catalog work remains metadata: it does not establish account entitlement or live availability.

## [0.9.9] - 2026-10-15

[GitHub release](https://github.com/ZenRouter/ZenRouter/releases/tag/v0.9.9) · [Technical changelog](docs/CHANGELOG_v0.9.9.md) · [Release notes](releases/RELEASE_NOTES_v0.9.9.md)

This release answers the external audit (`/root/zen-audit-prompts`, 11 prompts) plus a
full catalog verification against models.dev. Every finding below was reproduced against
the running gateway before being changed, and each fix ships with a regression test.
No breaking API change.

### Security
- **Inbound rate limiting on `/v1`** (`src/lib/rateLimit/v1Limiter.js`, `src/sse/handlers/chat.js`): the `apiKeys` table had **no quota column at all** and `validateApiKey()` returned a plain boolean, so nothing bounded what a client consumed — one leaked key could drain every paid provider quota. Requests are now limited per API key (600 RPM, 120/s burst, env-tunable via `V1_RATE_LIMIT_RPM`/`V1_RATE_LIMIT_BURST`), with hashed bucket keys so the raw key never sits in memory, a bounded counter table, `Retry-After` plus `x-ratelimit-limit/remaining/reset` on 429, and the same advisory headers on successful responses. Defaults were chosen from measured production traffic (peak ~246 req/min → ~30x headroom). The limiter runs after authentication and before dispatch.
- **Internal routing detail no longer leaks to clients** (`src/shared/utils/clientErrors.js`): production returned `{"message":"No active credentials for provider: openai"}`, naming the upstream provider. The same phrasing existed in the image, video, search, tts, stt, embeddings, fetch and Gemini-native handlers. Clients now get a neutral, actionable message; the specific reason stays in the operator log. Machine-readable diagnostics Zen itself produces (`type`/`code`/`param`, e.g. `output_budget_exhausted`) are still forwarded — they are actionable and reveal nothing about routing.
- **Baseline security headers + explicit CORS allowlist** (`next.config.mjs`, `src/shared/utils/cors.js`): added `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy` and HSTS to every rule, and replaced `Access-Control-Allow-Headers: *` with the explicit list the handlers actually read. Not cosmetic: the gateway is published through a Cloudflare tunnel (`zen.hlcyn.xyz` → `127.0.0.1:20128`, confirmed in `/etc/cloudflared/config.yml`).
- **Account emails no longer written to journald** (`src/shared/utils/accountRedaction.js`): production carried 589 log lines with 27 unique account emails, because `connectionName` resolves to `displayName || name || email || id`. Identities are now a salted short hash — still distinguishable and greppable for debugging, not reversible. Operator-authored names are kept verbatim.
- **Revoked OAuth tokens are treated as permanent, not transient** (`open-sse/config/errorConfig.js`, `open-sse/services/accountFallback.js`, `src/sse/services/auth.js`): `token_revoked` matched no rule and fell through to the generic 401 cooldown, so a dead account was retried every 2 minutes forever — production logged 31 events across 8h, retrying one account 16 times. New 1h revocation cooldown plus a `needs_reauth` connection status so the dashboard stops showing a dead account as a temporary cooldown. Deliberately separate from `PERMANENT_AUTH_DENIAL_TEXTS`: an org-policy denial provably cannot be healed by refreshing, but a revoked token may be, so these keep one refresh attempt and only change the cooldown once that also fails.

### Fixed
- **Context overflow returned HTTP 502 instead of 400** (`open-sse/executors/codex.js`): an over-long prompt produced `context_length_exceeded` inside a 200-OK SSE stream, and the generic `response.failed` branch turned it into 503 → 502. ByKitsune treats 502 as retryable, so a prompt that could never succeed was retried while every healthy account was locked for 30s in turn, then the circuit breaker fast-failed the whole model. Client-scoped SSE failures are now detected before the generic pattern and surface as 400 with `invalid_request_error`.
- **GPT context windows were under-reported by up to 778k tokens** (`open-sse/providers/metadata/coreModels.js`, `open-sse/providers/capabilities.js`): `/v1/models` published the Codex CLI configuration ceiling (872,000 for GPT-6, the 272,000 CLI default for GPT-5.6) as `context_length`. Measured live: 402,486 tokens accepted for a model advertised at 272,000 and 902,486 for one advertised at 872,000, with the true ceiling at `apiMaxInput` (922,000). All GPT-6/GPT-5.6 routes now report the API specification (1,050,000 / 922,000 / 128,000), cross-checked against models.dev, Griphub and 9router. The CLI ceilings stay recorded under `limits.cliDefaultContext`/`cliMaxContext` with their existing client-scoped meaning. `[1m]` variants no longer report a **smaller** window than their base id.
- **Five catalog windows corrected** (`open-sse/providers/capabilities.js`): `gpt-4.1*` published a rounded 1,000,000 where the vendor's exact figure is 1,047,576; `command-a-translate-08-2025` inherited the Command A family's 128,000 when its official window is 8,000 (a 16x over-promise); the three `ministral-*` sizes all inherited 128,000 (vendor: 131,072 for 3B, 262,144 for 8B/14B); `codestral-latest` used 128,000 where the vendor reports 256,000. Found by comparing against models.dev's official vendor entries after excluding unit-convention and route-scoped false positives — a naive comparison reported 206 differences, of which 5 were real.
- **Codex routes the ChatGPT account rejects are flagged** (`open-sse/providers/metadata/coreModels.js`): `cx/gpt-5.5`, `cx/gpt-5.4`, `cx/gpt-5.4-mini` and `cx/gpt-5.3-codex-spark` were listed with no indication they cannot be served ("not supported when using Codex with a ChatGPT account", reproduced live). They now carry `routeAvailable: false` with a machine-readable reason, so a consumer like ByKitsune can filter them. The ids are retained so stored combos resolve into a clear "not available" instead of a 404.
- **Translation silently dropped sampling parameters** (`open-sse/translator/request/openai-to-claude.js`, `claude-to-openai.js`, `openai-to-gemini.js`): `top_p`, `stop`/`stop_sequences`, `seed` and `metadata.user_id` were lost on several hops. A client setting `stop: ["</end>"]` for deterministic truncation received untruncated output whenever the gateway routed to Claude — including mid-request combo failover. `stop` ⇄ `stop_sequences`, `top_p`, `user` ⇄ `metadata.user_id` and Gemini `stopSequences`/`seed` now map explicitly; `presence_penalty`/`frequency_penalty` stay dropped on purpose (Anthropic has no equivalent, and inventing one would change sampling unverifiably).
- **A failed tool result was invisible to the model** (`open-sse/translator/request/claude-to-openai.js`): `is_error` was pushed as a field on OpenAI tool messages, which have no such field — a strict upstream ignores or rejects it, so the receiving model could conclude the tool **succeeded** and continue from a false premise. The flag is now an explicit `[tool_error]` marker inside the content the model reads.
- **A mid-stream failure never marked the account** (`open-sse/handlers/chatCore/streamingHandler.js`, `src/sse/handlers/chat.js`): `markAccountUnavailable` was only called on the pre-stream error path, so an account that consistently failed after the 200 header stayed in rotation — every request returned 200 with truncated content and no failover, invisible to status-based monitoring. Mid-stream failures now mark the account so the next request uses another one. A client disconnect cannot reach that branch (the abort path claims persistence first).
- **Provider `Retry-After` was discarded** (`open-sse/utils/error.js`, `open-sse/services/combo.js`): `checkFallbackError` accepted a `Response` to read the header, but no caller passed it, leaving the whole precise-reset branch dead. A provider answering `Retry-After: 3600` was retried after seconds. Extraction now covers every reset-bearing status, malformed values no longer produce a literal `Retry-After: NaN` header, and the combo path validates before use.
- **Unexpected exceptions were swallowed** (`src/sse/handlers/chat.js`, `src/app/api/v1/responses/route.js`): a bare `catch {}` collapsed every failure into a generic 500 while still handing the client a `serverRequestId` that appeared nowhere in the logs. The error name, message and stack are now logged with that id, via `errorLine()` which is always printed regardless of `LOG_LEVEL`. Prompt and response content are never logged.
- **Four process-local caches grew without limit** (`open-sse/utils/boundedCache.js`): `rejectedBetaByConnection`, `usageCache`, `oauthCooldown` and `providerMutexes` had no eviction and are keyed by values that rotate (OAuth tokens, connections, providers). They now write through a size-capped helper; the token caches also sweep expired entries.
- **Remote images were not prefetched on the passthrough path** (`open-sse/handlers/chatCore.js`): a native passthrough request carrying an HTTP image URL was forwarded to a target that cannot fetch URLs, producing a confusing upstream 400. The no-op-when-unneeded helper now runs on both paths; modality stripping deliberately stays translation-only so a body sent in the provider's own format is never silently altered.
- **Self-update could never detect an update** (`src/app/api/version/route.js`, `src/shared/constants/config.js`, `src/lib/appUpdater.js`, `src/app/landing/components/GetStarted.js`): the code queried npm under the **unclaimed** bare name `zenrouter`, which returns 404, so `/api/version` always answered `latestVersion: null` — reproduced against production 0.9.7. The updater's `npm i -g zenrouter` would have exited 404 instead of installing, and the landing page advertised the same broken command to users. The scoped `@joyccn/zenrouter` is now a single exported constant that the version route, the updater and the landing page all derive from, with the i18n literal keys moved to match (a stale key would have silently fallen through to English). Verified at runtime: `latestVersion` resolves from the real registry.
- **Four dead functions removed** (`open-sse/services/accountFallback.js`): `applyErrorState`, `resetAccountState`, `getEarliestRateLimitedUntil` and `parseRetryAfter` had zero callers and were misleading — editing `applyErrorState` would look like changing the live account-health path, which is actually `src/sse/services/auth.js`. The two `extractResetsAtMs` implementations were **not** merged: they were measured to handle different inputs (only the accountFallback copy parses compound durations like "reset after 1m 51s") and both are live.

### Added
- **Deep health probe** (`src/app/api/health/route.js`): previously a constant `{"ok":true}` that the tunnel watchdog read, so it reported healthy even with storage unreachable. It now performs a real database read, returns 503 on failure, and reports uptime, version, and the counts that made operators blind — locked accounts and how many need re-authentication. Counts only; no email, token or key is serialised.
- **Prometheus metrics** (`src/app/api/metrics/route.js`): answers questions that previously required grepping journald by hand (which models are used, failures per HTTP status, in-flight requests). Token-gated because it reveals traffic shape, and strictly aggregate — the per-account rows that carry emails are deliberately not read.
- **Catalog verification script** (`scripts/verify-catalog-against-modelsdev.mjs`): compares every published window against models.dev's official vendor entries, with the methodology for excluding unit-convention and route-scoped false positives documented inline. Run against models.dev it now reports **0 actionable mismatches** (from 5) with 386 models agreeing.

### Verification
- Full isolated suite: **1,441 files, 4,539 cases — 4,438 passed, 0 failed**; `npx eslint .` clean with zero warnings.
- Registry baselines byte-for-byte equal (82 providers, 117 alias tokens, OAuth URLs).
- Runtime-verified on an isolated `DATA_DIR`: deep health JSON, all five security headers, the explicit CORS allowlist, `429` with `Retry-After` and `x-ratelimit-*`, and `/api/metrics` returning 401 unauthenticated.
- Live model probes (production account, small token caps): all 8 working `cx/` routes return 200; the 4 rejected ones are now flagged; tool calling works over `/chat/completions` at `reasoning_effort` none/low/high, including a chained call.

### Caveats
- **Not a vulnerability-free release.** The `node-forge` advisory (GHSA-86w9-cpqp-85rv) still has no upstream fix; its affected signature-verification path is unreachable from this codebase, which is asserted by a test rather than assumed. Dev-graph advisories do not ship in the production install.
- Catalog verification covers what models.dev publishes. **448 rows have no official reference** and are reported as such, not treated as verified; route-scoped bridge caps (kiro 272k, antigravity 250k for Claude) are intentional and were not "corrected".
- Rate-limit defaults are a guard rail, not billing: counters are in-memory and reset on restart.
- Upstream Tier-2/Tier-3 items from `docs/audit/07-upstream-sync-2026-10.md` remain open.

## [0.9.8] - 2026-10-13 — **backfilled on 2026-10-16**

> This batch was prepared on 2026-10-13 but was not published at the time: no `v0.9.8` tag,
> GitHub release or npm publication was made, and npm `latest` stayed 0.9.7. It was
> **published later, on 2026-10-16**, so the version history is complete and the critical
> dependency-advisory fix is installable. npm `latest` was **not** moved back — 0.9.9
> remains the recommended release.
>
> If you are upgrading from 0.9.7, note that **0.9.9 already contains everything below**
> (45 commits between `v0.9.7` and `v0.9.9`). Installing 0.9.8 is only useful if you
> specifically need the advisory fix without the later changes.


[GitHub release](https://github.com/ZenRouter/ZenRouter/releases/tag/v0.9.8) · [Technical changelog](docs/CHANGELOG_v0.9.8.md) · [Release notes](releases/RELEASE_NOTES_v0.9.8.md)

This release clears the critical dependency advisory, then ports the Tier-1 batch from the
9router upstream sync analysis (`docs/audit/07-upstream-sync-2026-10.md`): 20 verified fixes
and provider/catalog additions, each with its own tests. No breaking API change.

### Security
- **Remove the critical `proxy-addr` advisory by dropping the unused `express` dependency** (`package.json`, `package-lock.json`): `express` was declared in `dependencies` but imported nowhere in the repository — it was the sole path for `proxy-addr` (GHSA-jqcg-44mw-7w3h, **critical**: IP spoofing via an IPv4-mapped IPv6 trust subnet). A declared-but-unused production dependency is removed rather than patched. Production audit drops from 2 advisories (1 critical + 1 high) to 1 high; the lockfile loses 40 transitive packages.
- **Remove the orphaned `marked` dependency** (`package.json`, `next.config.mjs`): it was added for the changelog modal, which was deleted when changelog rendering migrated to `react-markdown`. Nothing imported it; the `optimizePackageImports` entry that referenced it is gone too.
- **Move `selfsigned` to `devDependencies`** (`package.json`): its only consumer is the SAML test fixture (`tests/auth/saml.test.js`), so it must not ship in the production install graph.
- **Document the remaining advisory honestly**: `node-forge` GHSA-86w9-cpqp-85rv (high) has **no patched release** upstream (1.4.0 is the newest published version). It stays reachable only for certificate issuance in `src/mitm/cert/rootCA.js`, which parses, generates, signs and serializes certificates but never calls a signature-verification API — the vulnerable RSA PKCS#1 v1.5 verification path is not reachable from this codebase. A regression test asserts that stays true rather than suppressing the finding.

### Added
- **Dependency-hygiene regression gate** (`tests/unit/dependency-hygiene.test.js`): asserts no phantom production dependency (only the one documented intentional pin, `react-is`), that `express`/`proxy-addr` cannot return, that no `node-forge` consumer calls a signature verifier, and that the unpatchable advisory stays documented in this changelog.
- **feat(chat): `x-connection-id` account pinning** (`src/sse/handlers/chat.js`, 9router #4718): the chat endpoints now honor the same opt-in pinning header as the image/video endpoints. The pinned id is passed to `getProviderCredentials` as `preferredConnectionId` — tried first, automatic fallback to the provider's other accounts when unavailable. Security: pinning only selects within the resolved provider's active selectable set (unknown/cross-provider ids are ignored), and single-model, combo, fusion and capacity-adapter paths all inherit it because it is applied at the account-selection layer.
- **feat(antigravity): Claude Sonnet 5.5 and Opus 5.5 support** (`open-sse/providers/registry/antigravity.js`, `open-sse/providers/capabilities.js`, `open-sse/providers/pricing.js`, `open-sse/services/usage/google.js`, `src/mitm/config.js`, `src/shared/constants/cliTools.js`, `open-sse/translator/concerns/thinkingUnified.js`, 9router #4600/#4548/#4555): register the eight Antigravity2 tiered ids (unsuffixed ids ride the `high` upstream tier), resolve capabilities (1M ctx / 128K out / adaptive thinking; Opus 5.5 rejects disabled thinking and forced tool choice, Sonnet 5.5 uses `between_tools`) and pricing at the base model rates, expose the aliases in the MITM tool config, and add MITM synonym/pattern entries (dashed + dotted spellings, `-thinking` normalised to the base id) ahead of the 4.6 fallbacks. Also maps an always-on Claude model's clamped `minimal` effort to `low` on the Anthropic wire, which has no `minimal` level.
- **feat(capabilities): LongCat 2.5 pattern** (`open-sse/providers/capabilities.js`, 9router #4514): Meituan LongCat 2.5 (seen via OpenCode free tier) reasons but matched no pattern, so it resolved to the default floor (~32k ctx). New `*longcat-2.5*` entry declares reasoning + the verified ~650k context window. The qwen3.8 half of the same upstream PR is already present in Zen.
- **feat(providers): ParalonCloud** (`open-sse/providers/registry/paraloncloud.js`, `src/app/api/providers/[id]/models/route.js`, `src/app/api/providers/validate/route.js`, `src/app/api/providers/[id]/test/testUtils.js`, 9router #4740): OpenAI-compatible API-key provider (`qwen3.8-27b`, `qwen3-3b`, plus the `multilingual-e5-small` embedding entry) served by the generic DefaultExecutor — no executor file needed. Key validation, the live model list and the connection test follow the Hyperbolic/Nebius pattern; a 128×128 provider icon is included. Baseline snapshots (`providers-baseline.json`, `alias-baseline.json`) gain the one deliberate provider entry each.

### Fixed
- **perf(pricing): cache compiled glob regexes in `matchPattern`** (`open-sse/providers/pricing.js`, 9router #4628): `getPricingForModel` walks the whole `PATTERN_PRICING` table per lookup and `matchPattern` built a fresh `RegExp` per pattern per call — measured ~32x slower than the cached form. Compiled patterns are now memoized on the function (avoids the module-scope TDZ hazard in bundled chunks) with identical match semantics, locked by a whole-table equivalence test.
- **fix(executors): request `include_usage` on streaming OpenAI-compatible chat calls** (`open-sse/executors/default.js`, 9router #4633): streaming requests to `openai-compatible-*` chat nodes never set `stream_options.include_usage`, so gateways like Alibaba MaaS omit the final usage chunk and the stream path falls back to chars/4 estimation — inflating `prompt_tokens` and dropping `cached_tokens` entirely (cache hits billed at full input rate; verified live on `kimi-k3`: estimated `{prompt 50116, no cache}` became real `{prompt 34349, cached 32256}`). Injection is gated to streaming + chat api-type + `messages[]` present + no caller-provided `stream_options`; providers that reject the field (codex, grok-cli, antigravity) delete it in their own executors.
- **fix(fallback): try the next combo member when credits run out on HTTP 400** (`open-sse/config/errorConfig.js`, 9router #4715): credit exhaustion can ride on a 400 instead of 402. New `insufficient credit` text rule (exponential backoff, account-scoped) lets the combo advance to the next model while the ordinary bad request still stops the request.
- **fix(combos): normalize model identifiers at the API boundary** (`src/app/api/combos/modelIds.js`, 9router #4584): legacy clients stored model objects (`{provider, model}` / `{fullModel}`) in `combo.models`, which crashes the Combos dashboard on render. POST/PUT `/api/combos` now normalize entries to stable `provider/model` strings and return 400 for malformed model lists instead of persisting objects. Security: rejects malformed request data before persistence; existing malformed database rows are not migrated.
- **fix(translator): preserve explicit strict tool declarations** (`open-sse/translator/request/claude-to-openai.js`, `open-sse/executors/codex.js`, 9router #4607 + #4543): the claude→openai request translator and the Codex tool flattener rebuilt function tool declarations without copying `strict`, silently losing both `true` and `false` (losing `strict:false` let upstream defaults change optional-argument behavior; observed as failed OpenCode subagent sessions upstream). Omitted strict stays omitted in all directions; openai→claude and openai↔responses already preserved it. Security: preserves caller-specified tool schema enforcement; no credentials or header handling changed.
- **fix(responses): map Chat Completions `response_format` to `text.format`** (`open-sse/translator/request/openai-responses.js`, 9router #4547, fixes #2896): a Chat request with `response_format` reached the Codex Responses API without it — the translator did not map the field and the Codex allowlist strips `response_format` — so the model answered in free text instead of the requested JSON. `json_schema` keeps its name, strict flag and schema (strict defaults to true when absent, as Chat Completions treats it on Codex); `json_object` maps straight through; already-Responses bodies are untouched.
- **fix(translator): drop the Responses-only `text` field on the Responses→Chat hop** (`open-sse/translator/request/openai-responses.js`, 9router #4637): every other Responses-only field was stripped, but `text` (verbosity + structured-output format) leaked into chat bodies and strict backends rejected the whole request — OpenCode Go's `glm-5.3-flash` answers HTTP 400 `unknown field "text"`. The field is now removed, and its structured-output intent is carried over as `response_format` (json_schema / json_object) so the Chat→Responses→Chat round trip keeps the requested JSON mode.
- **fix(commandcode): clamp max_tokens to the 200k upstream schema limit** (`open-sse/translator/request/openai-to-commandcode.js`, `open-sse/executors/commandcode.js`, `open-sse/config/runtimeConfig.js`, 9router #4691): clients send the advertised model ceiling as the output cap (e.g. 384000 for `cmc/deepseek/deepseek-v4-pro`, 1000000 elsewhere) and CommandCode's `/alpha/generate` rejects anything above 200000 with a 400. Every output-cap spelling is now clamped in the translator, plus a defensive clamp in `CommandCodeExecutor.transformRequest` for bodies that already skip the translator. The limit lives in `runtimeConfig.js` (`COMMANDCODE_MAX_OUTPUT_TOKENS`), not inline.
- **fix(github): strip unsupported temperature on Responses requests** (`open-sse/executors/github.js`, `open-sse/translator/concerns/paramSupport.js`, 9router #4706): GitHub Copilot's `/responses` route bypassed the unsupported-parameter filter, letting `temperature` through for `gpt-6.1-sol` and newer models (HTTP 400). `executeWithResponsesEndpoint` now runs `stripUnsupportedParams` after Responses translation, and the GitHub rule is widened from `gpt-5.4` to the actual unsupported range `gpt-5.4+`/`gpt-6.x` with exact version boundaries (`gpt-5.3` and below, `gpt-4.x`, `gpt-7` keep temperature; other providers untouched; the caller's body object is never mutated).
- **fix(pricing): price effort-annotated model ids at the base model rate** (`src/lib/db/repos/pricingRepo.js`, 9router #4635): usage rows keep the thinking suffix in the model id (`gpt-6.1-sol(xhigh)`), and resolving that id verbatim missed the base model's exact entry — GPT-6 variants resolved to `$0` and `gpt-5.6-sol(xhigh)` fell through to the cheaper family glob. `getPricingForModel` now strips the suffix and resolves the base id, with precedence preserved: a user override on the exact annotated id wins over a base-id override.
- **fix(usage): track exact Codex image token usage** (`open-sse/handlers/imageProviders/codex.js`, `open-sse/handlers/imageGenerationCore.js`, `src/sse/handlers/imageGeneration.js`, 9router #4643): Codex image generation reports tokens on the Responses stream, but the image path never entered the usage pipeline — image requests and their input/output tokens were missing from usage history, provider/model statistics and request counts. `parseStream` now captures usage from `response.completed`/`response.done` (streaming and buffered paths), the core threads an `onUsage` callback, and the handler persists it via `saveRequestUsage` with provider/model/account/API-key/endpoint attribution plus cached/reasoning breakdowns. Upstream usage that is absent or non-integer is never fabricated into `0/0` rows.
- **fix(codebuddy-cn): resync catalog with the 2026-09-30 server config** (`open-sse/providers/registry/codebuddy-cn.js`, `open-sse/providers/capabilities.js`, `open-sse/providers/thinkingLevels.js`, 9router #4614): add `kimi-k2.8-preview` (opt-in-gated 300k window / 131072 output / switchable thinking) and `deepseek-v4.1-flash` (393216 output, efforts low/high/max), correct `maxOutput` for glm-5.2/glm-5.3/glm-5.3-flash (131072), minimax-m3 (524288), kimi-k3-1 (1048576) and deepseek-v4-pro (393216), and fix the thinking-level glob shadowing that stopped provider-qualified `deepseek-v4*` entries from firing for dotted ids. Models absent from the server list since 2026-09-30 (glm-5v-turbo, kimi-k2.7, kimi-k2.6) are marked `deprecated` (Zen convention) instead of deleted, so old combos still resolve instead of 404ing.
- **fix(dashboard): stop the model picker offering providers the router refuses** (`src/shared/utils/modelPickerFilter.js`, `src/shared/components/ModelSelectModal.js`, 9router #4681): the picker built its provider groups from the raw `/api/providers` payload, so a provider whose connections were all disabled was still listed with its full model list (a saved combo member then 404s at dispatch with "No active credentials for provider: X"), and the no-auth shortcut listed registry-`hidden` entries. The picker now filters to connections with `isActive !== false` and excludes hidden no-auth providers; an errored-but-enabled connection stays selectable because the router retries and refreshes tokens before dispatch. Filter logic lives in a pure, unit-tested module.
- **fix(mitm): align the Antigravity synonym map with the 3.8 catalog** (`src/mitm/config.js`, 9router `24034f69`): the IDE's `gemini-default` slot and every 3.5-era tier still resolved to the old 3.5 slots while the catalog had moved to the 3.8 generation. `gemini-default` now maps to `gemini-3.8-flash-medium`, each 3.5 tier folds onto its 3.8 counterpart (`extra-low` → `3.8-flash-low`), the 3.6 tier is addressable, and the flash patterns route unmatched variants to the 3.8 generation. Pro and Claude routing unchanged.

### Verification
- Full isolated Vitest suite: **1,386 files, 4,335 cases — 4,234 passed, 100 skipped, 1 todo, 0 failed** on Node 24.19.0; `npx eslint .` clean with zero errors and zero warnings.
- Baseline gates after the registry/catalog changes: `verify-providers.mjs` (82 providers), `verify-alias.mjs` (117 tokens) and `verify-oauth-urls.mjs` all byte-for-byte equal; `verify-no-regression.mjs` reports no regression against the committed baseline.
- Production build (`next build --webpack`) succeeds after the dependency removals, and a standalone smoke run on an isolated `DATA_DIR` serves `/login` 200 and `/v1/models` 200 with the SQLite driver migrated. No live provider inference, billable request or production account was used.
- `node scripts/check-release-version.mjs v0.9.8` passes: app, CLI, tests and docs manifests/lockfiles are all 0.9.8.

### Caveats
- **Not a vulnerability-free release.** The `node-forge` GHSA-86w9-cpqp-85rv advisory has no upstream fix; its affected signature-verification path is unreachable from this codebase (asserted by test), and the finding is documented rather than suppressed. Dev-graph advisories (`braces`, via `eslint-config-next`) remain and do not ship in the production install.
- Upstream sync items in Tier 2/Tier 3 of `docs/audit/07-upstream-sync-2026-10.md` remain open; the OpenCode free-tier 403 cluster still requires re-verifying the unmerged upstream PRs before porting.
- Catalog additions are metadata and routing declarations. They do not establish account entitlement, upstream availability or live-verified limits.

## [0.9.7] - 2026-10-06

[GitHub release](https://github.com/ZenRouter/ZenRouter/releases/tag/v0.9.7) · [Technical changelog](docs/CHANGELOG_v0.9.7.md) · [Release notes](releases/RELEASE_NOTES_v0.9.7.md)

### Changed
- Bind manual npm/Docker publication to real stable tag refs and bind npm provenance to the dispatch SHA. Preserve the original tarball for integrity-checked release recovery; serialize publication across versions and prevent historical retries from replacing newer `latest` targets.
- Preserve explicit output caps across the repaired reasoning/tool request paths instead of silently raising them to a universal floor. Keep nullable OpenAI aliases, native provider thinking modes and unsupported OAuth cap semantics distinct; document the contract in `docs/REASONING-BUDGETS.md`.
- Research and reconcile upstream client identities and model metadata. Update Claude Code, Kiro CLI, Kimchi, CodeBuddy CN, and Command Code pins; preserve distinct IDE/CLI and regional profiles. Correct Gemini OAuth and Copilot endpoint-specific API headers without adding beta entitlements.
- Add 120 documented provider/model entries across chat, image, embedding and TTS routes. Attach provider-scoped factual metadata, source URLs, API-versus-CLI limits and billing-unit caveats; preserve compatibility IDs and mark documented retirements. See `docs/CLIENT-MODEL-RECONCILIATION.md` and `docs/model-catalog-coverage.json` for explicit unverified/deferred coverage.
- Upgrade the app, CLI, independent test suite, and documentation app dependency manifests and lockfiles to researched npm stable releases. Align React/React DOM/React Is to `19.3.0`; migrate to ESLint `10.12.0`, Vitest `5.0.3`, Vite `8.3.2`, and Undici `8.11.2` with compatible tooling and runtime changes.
- Require Node.js `>=22.19.0` across all four packages and target Node 22 in the CLI MITM bundle. Update the SQL.js runtime-install pin to `1.14.2`; keep native SQLite optional and preserve the existing driver fallback order.
- Use the installed test-package Vitest runner with repository-anchored discovery for both root and test-package commands. Remove unused `http-proxy-middleware`/`socks-proxy-agent` dependencies and stale overrides whose consumers are no longer present.

### Fixed
- Separate web-search provider/service selectors from explicit grounding models. Preserve provider/model and combo-member ownership, reject malformed selectors before account dispatch, and use defaults for bare provider names or advertised `provider/search` IDs instead of sending `gemini`/`search` as upstream models.
- Align Antigravity dedicated grounded search with its sandbox endpoint and real project/session/request envelope; retain the search-specific Gemini model, resolve explicit model/thinking aliases, preserve Google Search tools and citations, and honor per-account proxy/relay/strict-proxy policy. Keep returned thought parts out of grounded answer text and citation context without disabling reasoning.
- Treat the specific Gemini model-not-found response as request-scoped; bound the ambiguous Antigravity resource-not-found response to three account attempts without writing healthy-credential cooldowns. Preserve other auth/quota fallback behavior and clear only the successful web-search scope. Fix chat-search logger tag/message calls that produced `undefined` diagnostics.
- Retain modern output caps through Gemini/Kiro/Ollama/CommandCode translation and final GitHub/Antigravity serialization. Preserve Responses-native reasoning fields and client reasoning intent before provider defaults; reconcile Claude manual thinking against effective outbound interleaving support, including rejected-beta retries.
- Persist actual usage for exhausted attempts and Gemini reasoning tokens without double counting. Preserve incomplete Responses terminals, partial output and refusals; remove context-reserve inflation from actual usage and prevent terminal-then-cancel callbacks from recording the same attempt twice.
- Keep combo stream-content detection consistent so paid reasoning or valid terminal events are not replayed as empty transports.
- Unify provider aliases and declared upstream pricing aliases; preserve native model namespaces and paid/free catalog identities. Keep coding-plan catalog joins separate from direct API products, and invalidate old normalized model-catalog caches.
- Preserve live and operator-declared capabilities, separate input/context/output limits, intentional cross-kind IDs and no-auth discoverability across dashboard and public listings. Scope runtime custom capabilities to the provider instead of a global model-name cache.
- Correct long-context reasoning rates, inclusive provider thresholds, partial custom pricing merges and unknown-price display. Keep non-token billing units out of the token-rate fields; unsupported or undocumented maxima remain explicitly unknown.
- Select the matching upstream transport for per-model translation targets, including Responses-only API models, while retaining native-format precedence and clearing stale per-request transport state.
- Adapt Undici 8 dispatchers to Node 22 native fetch at the proxy, pinned web-fetch, and remote-image seams. Preserve CONNECT proxy tunneling, DNS pinning, cancellation, and strict-proxy no-direct-fallback behavior. Keep proxy diagnostics on CONNECT for plain-HTTP test targets as well, preventing false failures with CONNECT-only relays.
- Align the official installer with Node `>=22.19.0` before package/build operations. Retain the validated Node/npm or Bun selection through provisioning, sudo, user-prefix/source fallback, and CLI verification; use the published `@joyccn/zenrouter` package and fail clearly when no supported runtime is available. Verify the newly linked source CLI explicitly so an older global CLI cannot shadow it or turn a fresh CLI failure into installation success.
- Load the installed Monaco `0.57.0` ESM release with explicitly bundled same-origin JSON/editor workers instead of the wrapper's stale CDN default. Preserve the existing CSP and verify real editor input and worker message round trips.
- Retain the docs markdown wrapper when migrating to react-markdown 10, and fix the language-switcher runtime crash so the exported docs render and the language modal opens/closes.
- Resolve all nine existing React lint warnings in Codex/Claude CLI settings and OAuthModal without disabling lint rules. Preserve unsaved form drafts and placeholder-key fallback; use a hydration-safe browser-location snapshot for OAuth.
- Declare narrow ESM package boundaries for `open-sse/`, `src/lib/oauth/utils/`, and `src/sse/` to eliminate ambiguous module-type warnings. Leave root, CLI, custom-server, MITM, updater, and MCP CommonJS scopes unchanged.

### Security
- Remove the MITM test fixture's process-wide `NODE_TLS_REJECT_UNAUTHORIZED=0` setting. Limit self-signed certificate opt-outs to explicit fixture requests, with a real HTTPS control confirming default rejection remains enabled.
- Document unresolved upstream `node-forge` and `braces` audit advisories; the dependency refresh does not claim a vulnerability-free graph or apply forced downgrades.

### Verification
- Web-search acceptance exercises real loopback relay/CONNECT transport and the production standalone server with 16 disposable SQLite connections: correct defaults/model aliases, grounding/citation extraction, hidden thought-part exclusion, search-only health clearing, one-attempt Gemini model 404 and at-most-three Antigravity resource 404 attempts without locking the 15-account pool. No production account or live Google inference is used; upstream availability and account entitlement remain unverified.
- Reasoning-budget acceptance additionally checks real loopback HTTP payloads and the production standalone SQLite usage table: explicit/nullable caps, reasoning-only exhaustion, and terminal-then-cancel each preserve actual usage exactly once. No live provider inference or automatic spending retry is used.
- Final 0.9.7 release verification on Node `22.23.2`: the full isolated Vitest suite passes across 494 files with 4,091 passed, 100 skipped, 1 todo, zero failed tests or suites. Release guards cover consistent package/lock versions, literal stable tags, publication inputs and all five localized changelogs. Full ESLint passes with zero errors/warnings and `--max-warnings=0`; deliberate rule-violation controls remain active. Installer runtime tests evaluate real Bash function bodies in mock-only harnesses without running the installer or host package operations.
- App/CLI production builds, docs static export, native SQLite, h2c, Undici SSE/abort/strict-proxy transport, authenticated missing-model API checks, CLI packaging, and real browser form/hydration/editor checks pass without billable provider inference.
- Node 22's genuine `node:sqlite` experimental-status warning remains visible when the suite exercises the fallback driver; no warning suppression or coverage removal is used to hide it.

## [0.9.6] - 2026-10-02

### Fixed
- **fix(sse): short-circuit client abort without locking accounts or triggering fallback** (`src/sse/handlers/chat.js`): When a client disconnects or aborts (`client_aborted`, status 499, `request.signal.aborted`), return immediately without invoking `markAccountUnavailable`. Prevents healthy provider accounts from receiving erroneous 30-second `modelLock_*` locks and stops redundant account/combo failover when the client is no longer listening.
- **fix(proxy): prevent client abort from tripping 15-minute MITM direct-IP bypass cooldown** (`open-sse/utils/proxyFetch.js`): Ignore `AbortError` and aborted signals in `proxyFetch` catch handlers, ensuring direct IP routing to upstream endpoints (`daily-cloudcode-pa.sandbox.googleapis.com`, `cloudcode-pa.googleapis.com`) remains active and is not suppressed for 15 minutes by client-side cancellations.
- **fix(fallback): compound duration parsing and multi-status reset extraction** (`open-sse/services/accountFallback.js`): Added robust parsing for compound duration reset patterns (`1m 51s`, `4m22s`, `99h31m0s`, `41.67s`) and enabled reset extraction across 429, 403, and 503 statuses (e.g. gateway wrappers returning `HTTP 503 [403: reset after 1m 51s]`), accurately respecting upstream reset timing.
- Added regression test suite in `tests/unit/client-abort-and-compound-reset.test.js` (3 cases, passing).
## [0.9.5] - 2026-10-02
### Fixed
- Preserve ordered readable thinking across Claude/Gemini and hybrid Chat histories, streamed vendor reasoning details, native JSON, and forced-SSE JSON. Keep reasoning separate from answer text; retain every Responses summary segment and native Claude encrypted-block/signature replay without exposing opaque continuity on Chat bridges.
- Add an encrypted development-only worker mesh with two-way-safe conflict handling, strict SSH host validation, secret/state exclusions, detached per-node jobs, private isolated test data, and resumable UTF-8-safe stdout/stderr. Measured bidirectional synchronization and disconnect recovery; initial reasoning regression gate passes 268 tests with zero failed tests/suites.
- Reconcile the dependency lock with existing operator-selected `brace-expansion` security overrides so clean worker installs succeed without changing the operator's manifest settings.
- Adapt nonduplicated upstream fixes #4143/#4533/#4481/#4523/#4412: Mistral native reasoning/text chunks and strict wire dialect; explicit OpenAI→Claude output caps with pre-dispatch HTTP 400 for impossible enabled budgets; cache-inclusive Claude usage, CommandCode cache-write details, and Gemini thought/total accounting. Reject insecure-TLS fallback and leave already-fixed fork behavior intact.
- Allocate distinct Responses output-item indexes and retain complete reasoning/text/tool items in terminal output across both live implementations, including reopened transitions and custom-tool arguments.
- Enable upstream TLS certificate/hostname verification in MITM ALPN, HTTP/2, and HTTPS forwarding; certificate failure returns 502 without insecure fallback or forwarding credentials/body. Native loopback smoke covers untrusted, explicitly trusted, wrong-host, and certificate-change cases for both protocols.
- Fix `AntigravityExecutor` tool result role and terminal turn bug: set `functionResponse` role to `"user"` instead of `"model"` to prevent multi-turn tool calling histories from collapsing into a model turn and Google Cloud Code / Gemini API rejecting with `400: Requests ending with a model turn are not supported`. Enforce a guaranteed trailing user turn whenever contents end with a model turn.
- Echo client-requested model names in Claude `message_start` events for routed streams (`open-sse/handlers/chatCore/streamingHandler.js`, `open-sse/utils/stream.js`, `open-sse/translator/response/openai-to-claude.js`), preventing client CLI tools from rejecting mismatched model identifiers (upstream PR #4513).
- Preserve `reasoning_tokens` across format pivots, Responses stream-to-JSON conversion, and canonical usage tracking (`open-sse/transformer/streamToJsonConverter.js`, `open-sse/translator/response/openai-responses.js`, `open-sse/translator/response/openai-to-claude.js`, `open-sse/utils/usageTracking.js`), ensuring accurate reasoning token accounting (upstream PR #4536).
- Enhance multimodal translation and capability routing across all supported formats:
  - **Remote Image URLs to Claude**: Added `FORMATS.CLAUDE` to `TARGETS_NEED_BASE64` in `open-sse/translator/concerns/prefetch.js` so remote HTTP image URLs are automatically prefetched and converted to base64 data URIs before dispatching to Anthropic's `/v1/messages` endpoint (Anthropic strictly requires `source.type: "base64"` and rejects `source.type: "url"` with HTTP 400).
  - **Tool Result Multimodal Preservation**: In `open-sse/translator/request/claude-to-openai.js`, preserved images returned within `tool_result` content arrays, emitting them as structured `OPENAI_BLOCK.IMAGE_URL` blocks alongside text rather than silently discarding them or stringifying into raw JSON text. Preserved `is_error` flag on tool result messages.
  - **Responses API File Preservation**: In `open-sse/translator/request/openai-responses.js`, mapped `OPENAI_BLOCK.FILE` and `RESPONSES_ITEM.INPUT_FILE` to structured `input_file` items with `file_data` and `filename`, preventing document inputs from falling back to raw JSON strings.
  - **Video Input Support**: Added `OPENAI_BLOCK.VIDEO_URL`, `OPENAI_BLOCK.INPUT_VIDEO`, and `CLAUDE_BLOCK.CONTAINER_UPLOAD` to `open-sse/translator/schema/blocks.js`, included in `VALID_OPENAI_CONTENT_TYPES`, mapped video blocks to Gemini `inlineData`/`fileData` in `open-sse/translator/formats/gemini.js`, and added `videoInput` capability stripping in `open-sse/translator/concerns/modality.js`.
  - **Combo Modality History Awareness**: In `open-sse/services/combo.js`, updated `detectRequiredCapabilities` to scan the entire conversation history (including earlier user turns and tool results) for required modalities (`vision`, `pdf`, `audioInput`, `videoInput`), preventing combos from falling back to text-only models on subsequent follow-up turns.
  - **Fusion Judge Multimodal Safety (Upstream #3375)**: In `handleFusionChat`, stripped media blocks from `judgeBody` so text-only judge models (e.g. DeepSeek, Qwen Coder) evaluate clean text answers without crashing on unsupported image/PDF inputs, and filtered panel fan-out by required capabilities.
  - **Model Capabilities Matrix Updates**:
    - Added explicit text-only rule for `*o3-mini*` before `*o3*` in `open-sse/providers/capabilities.js`, preventing `o3-mini` from erroneously inheriting vision and PDF capabilities.
    - Enabled `pdf: true` across all Kimi models (`*kimi*k3*`, `*kimi*k2.7*`, `*kimi*k2.6*`, `*kimi*for-coding*`), preventing document stripping on 200k/2M document models.
    - Enabled `pdf: true` and `videoInput: true` for `*qwen*vl*` models.
    - Added `*gemini-1.5*` pattern declaring native `audioInput: true` and `videoInput: true`.
    - Added `*pixtral*` pattern with `vision: true, pdf: true, contextWindow: 128000`.
    - Aligned context windows with official `models.dev/api.json` specifications:
      - Flagship Claude models (`claude-sonnet-4`, `claude-sonnet-4.5`, `claude-sonnet-4.6`, `claude-sonnet-5`, `claude-sonnet-5.5`, `claude-opus-4.6+`, `claude-opus-5+`, `claude-fable-5+`) natively resolve to 1,000,000 (1M) context window without requiring legacy `[1m]` suffix.
      - Codex and OpenAI GPT-6 models (`gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna`, `gpt-5.6-*`) resolve to official 1,050,000 (1.05M) context window, with `[1m]` suffix retained as a fallback.
      - DeepSeek (`deepseek-v4*`, `deepseek-flash`) and Qwen (`qwen3*`, `qwen*max*`, `qwen*plus*`) models aligned to 1,000,000 (1M) context window.
      - Added dynamic reasoning budget auto-floor (`REASONING_MIN_OUTPUT_FLOOR = 65536`) in `open-sse/translator/formats/maxTokens.js` and `thinkingUnified.js`: automatically bumps small client `max_tokens` (e.g. 1000, 2000) up to 65,536 tokens when reasoning effort (`medium`, `high`, `max`, `ultra`) or adaptive thinking is active, preventing blank outputs from budget exhaustion while maintaining standard 64k non-reasoning contracts.
- Document the unresolved `node-forge` GHSA-86w9-cpqp-85rv advisory honestly: no official patched release exists; current MITM issuance/parsing uses do not reach the affected signature verifier. Root/CLI dependency audits remain high severity rather than suppressing the finding.
- Bound Codex and Qoder preheader SSE inspection to 1000 ms/256 KiB, preserve pending reads and split UTF-8, and cancel upstream transport on disconnect. Treat Qoder queue code `10605` as 429 with retry timing; retain quota 403s and structured late errors across every client format and Responses JSON collection.
- Pair duplicate Gemini tool-call IDs by occurrence, retain thought signatures, and recognize signed/raw result IDs before synthetic-result repair.
- Retry missing Qoder PAT identity without re-exchanging a valid job token; pass PAT credentials through live model discovery.
- Apply strict account egress policy to every catalog/delegated refresh path and partition model, token, project, and in-flight caches by transport policy.
- Prevent CLI status aggregation from disclosing host credentials or privileged CLI tokens; enforce local-only authorization inside Cowork handlers.
- Require browser-bound, one-use SAML correlation, including the signed confirmation selected by Node-SAML. Preserve legitimate alternative confirmations; document HTTPS and process-affinity requirements.
- Bind stored OIDC test secrets to the configured issuer/client, validate discovery destinations, pin vetted DNS answers to sockets, reject token redirects, and cancel failed discovery response bodies. Protect every remote MCP handshake; keep trusted private MCP access while blocking metadata and unsafe proxy bypass.
- Stop retaining arbitrary invalid API keys in authentication caches; preserve immediate positive-key revocation.
- Load optional native Zed SQLite credentials correctly in ESM and retain fallback coverage when the native binding is unavailable. Initialize Devin ACP with integer protocol version `1` and reject incompatible peers with subprocess cleanup.
- Align native OpenCode session/parent header aliases without accepting foreign-client fingerprint overlays.
- Update verified app releases: Claude Code 2.1.287, Codex 0.160.0, CodeBuddy 2.161.1, Grok 1.0.46, and Kimchi 1.5.0. Correct Antigravity IDE identity to 2.5.5 instead of its Hub release line; retain unverified SDK/runtime pins.
- Restore frontend files to release commit `db70834e` and remove the discarded new dashboard pages/assets and their unused summary endpoint. Backend/security fixes remain intact.
- Isolate remaining cached-token/model-routing fixtures, keep live MiMo tests explicitly opt-in, update the Xquik network fixture at the real transport boundary, and remove incidental version/source-copy assertions.
- Verify the restored release UI with an actual remote standalone production build and browser login/dashboard/provider/CLI/pricing smoke. Full remote regressions pass with zero failed tests/suites; backend/test lint and provider/alias/OAuth baselines pass. The exact restored frontend retains eight existing lint errors and two warnings, and its Analytics requests remain blocked by the existing CSP.
- Keep the alias regression gate focused on alias-to-provider and provider-to-alias behavior. Remove the unrelated model-catalog key snapshot that drifted when an existing provider gained catalog entries; provider and model behavior retain separate coverage.
- Wait for native tray teardown before exiting after a clean server close, avoiding orphaned Windows tray processes. Use a private readiness port in launcher regressions so a running gateway cannot affect fixture behavior.
- Control the clock in provider-priority regression tests so millisecond timestamp ties cannot make the move-to-front assertion driver-speed dependent.
- Retain strict-proxy policy across inactive/empty pools, legacy/no-proxy fallbacks, and lookup errors (`24664f2c`). Apply the configured policy to quota/reset-credit requests, credential probes, and delegated Codex/xAI token refresh; working relay refresh remains supported and TLS verification stays enabled.
- Use active advertised Anthropic models for credential-validation probes instead of retired Claude 3 Haiku, preserving explicitly configured models across validation and retest paths (#4528).
- Select Claude reasoning beta flags using the final outbound body, preserve client beta flags subject to the per-account rejection denylist, and forward OAuth session identity per request without leaking first-party headers to other providers (`90b06934`, `6aea3875`, `dc198dff`).
- Isolate database-mutating regression tests in disposable SQLite directories, remove order-dependent fixtures/destructive writes to the operator database, and close adapters/remove only test-added shutdown listeners before Windows cleanup (#4407 / upstream `57c04f00`).
- Attach server lifecycle listeners before the tray-mode early return so Windows startup can recover a crashed gateway or exit after a clean shutdown (#4509 / PR #4522). Add isolated launcher subprocess regressions.
- Apply Sonnet 5.5 request restrictions across native, translated, and passthrough paths: reduced-thinking `between_tools`, supported effort limits, and non-forced tool selection (`49ba54b2`). Preserve explicitly requested summarized/omitted reasoning display on mandatory-adaptive Claude models.
- Emit exactly one OpenAI `[DONE]` sentinel across translated and passthrough streams, including fragmented bytes and newline-free EOF (#4480/#4461/#4356). Close Responses reasoning items before text or tool items, retaining tool arguments, Unicode text, and late usage (`5d2cfbf3`).
- Use the shared terminal-turn/function-call normalizer on production Gemini, Gemini CLI, and Vertex request paths (#4345). Remove the shadowing merge-only helper; preserve Antigravity's intentional native tool-result roles.
- Preserve multimodal Responses tool outputs through both request bridges and Claude results (#4517 / PR #4518); lower final Chat tool content to text plus user image turns after parallel results. Retain native documents/search results, opaque file references, IDs/error flags, and image/PDF bytes without new fetches.
- Return a request-scoped `output_budget_exhausted` error when reasoning consumes the output budget before text/tool calls, instead of retrying identical payloads and locking healthy accounts for 30 seconds. Preserve structured diagnostics through account/combo exhaustion. Complete Responses output-item lifecycle statuses for validating clients (#4498 / PR #4499), including JSON and forced-SSE conversions.
- Categorize xAI Grok Imagine Image, Image 2.0, and Image Quality under Text to Image, and Imagine Video 1.5 variants under Video. Keep media generators out of the chat model list.
- Preserve model categories and output modalities from live provider catalogs. Correct the displayed category of registered media models previously saved as custom LLM models without changing stored data.
- Expose OpenRouter's declared image models in Text to Image and connect TokenRouter's image generation configuration to its adapter.
- Forward supported xAI image parameters, including aspect ratio and resolution, and restrict quality forwarding to Imagine Image 2.0. Add matching image controls to the dashboard.
- Add video/music model discovery mappings and correct media endpoint metadata.
- Add regression coverage for media classification, model lists, legacy custom rows, and image request dispatch. Relevant tests and lint pass; real-account image generation has not been verified.

## [0.9.0] - 2026-10-01

### Fixed
- **fix(upstream): cherry-pick high-value 9Router fixes (v0.5.95 line)** —
  - **fix(codex): stop refresh-token reuse that logs accounts out on auto-ping (`0bc7f86e`)**: Reduced `refreshLeadMs` from 5 days to 10 minutes and re-read latest connection tokens from DB before refreshing, preventing OpenAI from revoking active sessions due to stale token reuse.
  - **fix(responses): deferred completion usage trailer & 3s watchdog (`7111db35`, `fbcaa282`, `bbe7a0b3`)**: Made OpenAI Responses translation wait for the real usage trailer before emitting `response.completed` while bounding the wait with a 3s watchdog against hung upstreams. Fixed upstream bug where `state.targetFormat` was undefined.
  - **fix(claude): keep trailing user turn and preserve intentional prefill (`75834e96`, `5e9bd464`, `87d3bd5a`)**: Ensured cleanup passes append a user turn only when the turn was emptied, leaving client assistant prefill intact across messages, contents, and input source shapes.
  - **fix(claude): cache tool loop final tool results with 4th breakpoint (`49c761cd`, `87d3bd5a`)**: Added `markFinalToolResults` and `hoistToolResultImages` so screenshot/image tool results are cached for the follow-up step and hoisted into user messages for non-Anthropic endpoints (DeepSeek, OpenCode Go, GLM, MiniMax).
  - **fix(thinking): add xhigh to claude-adaptive thinking levels (`7894f3d3`)**: Enabled `xhigh` for Claude-adaptive models (Opus 4.7+, Sonnet 5, Opus 5/5.5, Fable) and passed it through to Kiro instead of silently clamping to high.
  - **fix(tools): dedupe same-name tools for DeepSeek models (`7f5bd155`)**: Resolved upstream DeepSeek 400 errors when tools with identical names are declared across multiple toolkits.
  - **fix(claude): inject unsigned thinking placeholders for opencode-go DeepSeek (`08b21fea`)**: Injected thinking blocks on tool turns for DeepSeek models routed through OpenCode Go `/messages`.
  - **fix(routing): strip thinking suffixes in `findModel` (`87d3bd5a`)**: Stripped thinking suffixes (`(max)`) during registry lookup so `getModelSupportedFormats` correctly identifies chat-only models.
- **feat(gemini): passive foundation for upcoming Gemini 4 Argon** — mapped pattern `*gemini-4*` to 1,048,576 context window and industry-leading **1,000,000 max output tokens**, full multimodality (vision, PDF, audio, video, reasoning, web search), and official introductory pricing at **$2.00 input / $10.00 output / $0.10 cache read (95% off)** per 1M tokens (verified from Google announcement 2026-09-30). Model is intentionally omitted from the active registry picker until Google begins public API rollout, ensuring zero dead 404 models in UI while guaranteeing immediate lossless routing for early testers.
  - Test: `tests/unit/gemini-4-argon-passive.test.js` (2 cases).
- **feat(antigravity,gemini-cli): add production fallback endpoints, TPU tool slicing, and Gemini CLI model catalog alignment** —
  - **Antigravity Fallback Base URLs**: Added official production endpoints `https://cloudcode-pa.googleapis.com` and `https://daily-cloudcode-pa.sandbox.googleapis.com` to `transport.baseUrls` in `registry/antigravity.js` for seamless failover during `daily-cloudcode-pa` maintenance or 503/429 outages.
  - **Tool Slicing**: Updated `transformRequest` in `open-sse/executors/antigravity.js` to slice declarations into individual `{ functionDeclarations: [decl] }` objects matching the Google TPU prefix-cache format captured in 100% of native packet traces.
  - **`gemini-pro-agent` Capabilities**: Added explicit canonical capabilities in `open-sse/providers/capabilities.js` with reasoning, multimodal inputs (image, audio, video, PDF), and 65,536 max output tokens.
  - **Gemini CLI Registry**: Added official models `gemini-3-pro-preview`, `gemma-4-31b-it`, and `gemma-4-26b-a4b-it` to `registry/gemini-cli.js`.
  - Test: `tests/unit/antigravity-refinements.test.js` (4 cases).
- **fix(claude,copilot): align native Claude billing header cch=00000, Stainless SDK 0.127.0, and preserve Copilot catalog limits** —
  - **Claude billing header**: Aligned `generateBillingHeader` in `open-sse/utils/claudeCloaking.js` to emit `cch=00000;` and `cc_entrypoint=cli;`, matching the exact literal string emitted by official Claude Code 2.1.286 native binary on first-party Anthropic endpoints. Previously generated random SHA256 hashes for `cch` and `sdk-cli`, introducing an anomalous fingerprint on first-party sessions.
  - **Stainless SDK version**: Updated `CLAUDE_STAINLESS.packageVersion` to **`0.127.0`**, matching the bundled `@anthropic-ai/sdk` version in Claude Code 2.1.286 (previously pinned to 0.80.0).
  - **Copilot catalog limits & vision**: Enhanced `expandCatalog` in `open-sse/services/copilotModels.js` to preserve `capabilities.limits` (`max_context_window_tokens`, `max_output_tokens`) and `supports.vision` returned by GitHub Copilot's live `/models` endpoint instead of discarding them.
  - Tests: `tests/unit/claude-billing-header-verified.test.js` (2 cases), `tests/unit/copilot-limits-preservation.test.js` (1 case); all passed.
- **feat(codex): align Codex CLI protocol headers, reasoning levels, flagship GPT-6 presets, and imagegen model** —
  - **Headers**: Updated `buildHeaders` in `open-sse/executors/codex.js` to emit `session-id` (hyphenated), `version: CODEX_CLI_VERSION` (0.159.3), and `originator: "codex_cli_rs"`, matching the wire signature of official Codex CLI 0.159.3.
  - **Models**: Added `gpt-6-astra`, `gpt-6.1-sol`, `gpt-6-sol`, `gpt-6-luna`, and `gpt-image-2` to `open-sse/providers/registry/codex.js` matching official Codex CLI bundled model presets.
  - **Reasoning options**: Expanded `thinkingConfig.options` to support the full set of Codex reasoning levels: `["auto", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]`.
  - Test: `tests/unit/codex-cli-protocol.test.js` (3 cases).
- **feat(pricing): add native long-context / tiered pricing calculation for flagship models** —
  - Added `resolveEffectivePricing(pricing, inputTokens)` to `open-sse/providers/pricing.js`, incorporated into both `calculateCostFromTokens()` and `calculateCostBreakdown()`.
  - Mapped official long-context tiers:
    - **OpenAI (>272k tokens)**: `gpt-6-astra` ($20/$75/$2 cached/$25 write), `gpt-6-sol`/`gpt-6.1-sol` ($4/$15/$0.20/$5), `gpt-6-luna` ($0.20/$0.75/$0.02/$0.25), `gpt-5.6-sol` ($8/$30/$0.80/$10), `gpt-5.6-terra` ($4/$18/$0.40/$5), `gpt-5.6-luna` ($0.40/$1.80/$0.04/$0.50), `gpt-5.5` ($10/$45/$1), `gpt-5.4` ($5/$22.50/$0.50), `gpt-5.5-pro` ($60/$270/$6), and `gpt-5.4-pro` ($60/$270/$6).
    - **Google Gemini (>200k tokens)**: `gemini-3.1-pro-preview` ($4/$18/$0.40).
    - **xAI Grok (≥200k tokens)**: `grok-4.7` ($4/$12/$1), `grok-4.6` ($4/$12/$1), `grok-4.5` ($4/$12/$0.60), `grok-4.3` ($2.50/$5/$0.40), `grok-build-0.1` ($2/$4/$0.40).
  - Eliminates systematic 50% under-billing in usage logs for long-context agent turns exceeding 200k/272k tokens.
  - Test: `tests/unit/tiered-pricing.test.js` (3 cases); 72 pricing tests green.
- **feat(models): update verified capabilities and pricing for 2026 Asia & EU models (DeepSeek, GLM, Qwen, Kimi, MiniMax, MiMo, Mistral)** —
  - **DeepSeek**: Aligned V4.1 Flash pricing across all canonical and compat aliases (`deepseek-flash`, `deepseek-v4.1-flash`, `deepseek-v4-flash`, `deepseek-v4-flash-vision-exp`) to the official schedule of **$0.15 input / $0.60 output / $0.003 cache hit** per 1M tokens. Added case-insensitive lookup in canonical exact capabilities so uppercase registry IDs (`MiniMax-M3`, `Qwen/*`, `Doubao-*`) match their exact declared specifications.
  - **Z.ai GLM**: Upgraded `glm-5.2` context window from 200k to native **1,000,000** tokens. Marked `glm-5.3` and `glm-5.3-flash` as `thinkingCanDisable: false` per official documentation ("forced thinking and cannot be disabled"). Updated GLM 4.6 max output to 131,072 and GLM 4.5 context to 131,072.
  - **Alibaba Qwen (Model Studio Singapore USD schedule)**: Corrected `qwen3.7-max` ($2.50 in / $7.50 out), `qwen3.7-plus` ($0.40 in / $1.60 out), `qwen3.6-plus` ($0.50 in / $3.00 out), `qwen3.5-flash` ($0.10 in / $0.40 out), and `qwen3.8-flash` ($0.15 in / $0.60 out). Added `qwen3.8-omni-flash` (1M context, 131k output, image + audio + video, $0.15 in / $0.47 out / $0.016 cached). Enabled vision, video, and PDF input on `qwen3.8-max` with 131k max output. Isolated domestic CNY rates to `PROVIDER_PRICING.alicode` so international USD and domestic endpoints remain truthful.
  - **Kimi / Moonshot**: Updated `kimi-for-coding` context to 1,048,576 and `thinkingCanDisable: true`. Added `videoInput: true` to `kimi-k2.6`.
  - **MiniMax**: Aligned `MiniMax-M3` context to 1,000,000 and max output to 524,288 with video input support. Updated `MiniMax-M2.5` context to 204,800.
  - **Xiaomi MiMo**: Added `mimo-v2.6-flash` (1M context, 131k output, $0.14 in / $0.28 out) and `mimo-v2.6-pro` ($0.435 in / $0.87 out). Enabled `reasoning: true` across the MiMo V2.5/V2.6 series.
  - **Mistral**: Upgraded `mistral-medium-latest` and `mistral-small-latest` to 256,000 context window, 256,000 max output, vision, and hybrid reasoning support.
  - Test: `tests/unit/asia-eu-models-2026-verified.test.js` (8 cases); 77 pricing/capabilities tests green.
- **feat(models): add verified specs and pricing for flagship 2026 OpenAI, Grok, and Gemini models** —
  - **OpenAI GPT-6.1 & GPT-6 series**: Added `gpt-6.1-sol` (released 2026-09-29) with 1,050,000 context window, 128,000 max output, vision, PDF input, and reasoning, priced at official **$2.00 input / $10.00 output / $0.10 cache read / $2.50 cache write** per 1M tokens. Added `pdf: true` across all GPT-6, GPT-5.x, GPT-4o, and o-series vision models (official OpenAI docs confirm all vision models accept document/PDF attachments). Corrected cache write rates for 5.6/6.x to the official 1.25× formula (Sol $5.00, Terra $2.50, Luna $0.25, GPT-6 Sol $2.50, GPT-6 Luna $0.125).
  - **Codex CLI models**: Added exact capabilities and pricing for `gpt-5.3-codex-spark` (128,000 context, 32,000 output, vision + PDF, priced at $1.75 / $14.00 / $0.175) and `gpt-5.3-codex` (vision + PDF enabled, resolving Codex CLI's full multimodal input support). Corrected `gpt-5.4-mini` and `gpt-5.4-nano` context window to **400,000** (previously mis-patterned to 1.05M).
  - **xAI Grok**: Added `grok-4.7` (500k context, 500k output, vision + PDF, $2.00 / $6.00 / $0.50 cached) and `grok-4.3` (1,000,000 context, 30,000 output, vision + PDF, $1.25 / $2.50 / $0.20 cached). Updated `supportsGrokCliReasoningEffort` to include Grok 4.7. Added `grok-4.7` and `grok-4.6` to `registry/grok-cli.js`.
  - **Google Gemini**: Aligned Gemini 3.8/3.7/3.6 Flash pricing to the active 2026 schedule (**$0.75 input / $3.75 output / $0.075 cache read**, resolving premature 2× overcharge before the 31 Dec 2026 promo expiration). Corrected `gemini-3.1-pro-preview` pricing from $0.50/$3.00 to official **$2.00 input / $12.00 output / $0.20 cache read**.
  - Test: `tests/unit/flagship-models-2026-verified.test.js` (6 cases); 41 focused tests green.
- **fix(antigravity): align native functionResponse role, bypass sentinel, Claude bridge limits, and Gemini maxOutputTokens** —
  - **FunctionResponse role asymmetry**: Google Antigravity wire captures prove that Gemini models require `role: "model"` for `functionResponse` tool responses, while Claude models proxied through Google's bridge require `role: "user"`. Zen previously forced `role = "user"` unconditionally, breaking tool calls on all native Gemini turns.
  - **Thought signature bypass sentinel**: Preserved Google's documented sentinel `"skip_thought_signature_validator"` verbatim instead of replacing it with `DEFAULT_THINKING_AG_SIGNATURE` after failing `isValidBase64`.
  - **Claude on Antigravity limits**: Google's Cloud Code bridge limits Claude models to 250,000 context tokens and 64,000 max output, with `application/pdf: false` (images only), as confirmed by Google's live `official_models.json`. Mapped exact overrides in `PROVIDER_CAPABILITIES.antigravity` so the gateway no longer sends over-budget envelopes or unsupported PDF attachments to Google's Claude bridge.
  - **Max output tokens clamp**: Bumped `MAX_ANTIGRAVITY_OUTPUT_TOKENS` from `64000` to the official limit **`65536`** for native Gemini 3.5/3.6/3.7/3.8 Flash.
  - **`gemini-3-flash` thinking capability**: Removed `thinking: false` from `registry/antigravity.js` (Google's model catalog confirms `supportsThinking: true` with `minThinkingBudget: 32`).
  - Test: `tests/unit/antigravity-native-protocol.test.js` (5 cases); 34 Antigravity tests passing.
- **feat(claude): add verified Claude Sonnet 5.5, fix Fable 5.1 cache read, and drop non-existent beta flag** —
  - Added `claude-sonnet-5-5` (and dot alias `claude-sonnet-5.5`) released 2026-09-28 to `MODEL_CAPABILITIES`, `PATTERN_CAPABILITIES`, `MODEL_PRICING`, and both the `claude` (OAuth) and `anthropic` (API key) registries. Mapped with native 1,000,000 context window, 128,000 max output, adaptive thinking, `thinkingCanDisable: false` (Anthropic returns 400 on `type: "disabled"` for Sonnet 5.5, lowest allowed setting is `between_tools`), and official pricing at **$2.00 input / $10.00 output / $0.20 cache read / $2.50 cache write** per 1M tokens. Previously missing entirely, falling through to the generic `$3/$15` pattern and 200k/64k envelope.
  - Corrected `claude-fable-5-1` cache read pricing from `$1.00` to **`$0.25`** (official rate is 0.025× input). Marked `claude-fable-5` with `thinkingCanDisable: false` matching upstream validation.
  - Dropped non-existent beta flag `token-efficient-tools-2026-03-28` from `CLAUDE_BETA_FLAGS_BASE` in `open-sse/config/clientVersions.js` (binary audit of the official 241MB native Claude Code 2.1.286 executable confirmed 0 occurrences; hallucinated flag risked 400 rejections from Anthropic).
  - Test: `tests/unit/claude-sonnet-55-verified.test.js` (5 cases).
- **fix(clients): sync spoofed client fingerprints and drop fabricated Windsurf version** — bumped all spoofed client fingerprints to their latest first-party releases verified on 2026-10-01: Claude Code 2.1.280 → **2.1.286** (npm @anthropic-ai/claude-code), Codex CLI 0.156.1 → **0.159.3** (npm @openai/codex), Gemini CLI 0.60.0 → **0.62.0** (npm @google/gemini-cli, core still pins @google/genai@1.30.0), VS Code 1.137.0 → **1.140.0** with bundled Copilot Chat 0.65.0 → **0.68.0** (verified from `extensions/copilot/package.json` at tag 1.140.0), Kiro IDE 1.1.0 → **1.2.4** and CLI 2.21.0 → **2.26.0** (kiro.dev/changelog, 2026-09-30 release with Workflows), CodeBuddy CLI 2.151.0 → **2.161.0** (@tencent-ai/codebuddy-code), Grok Build 1.0.34 → **1.0.44** (@xai-official/grok), Kimchi 1.1.23 → **1.3.0** (getkimchi/kimchi GitHub release), Zed 1.18.1 → **1.22.0** (stable release), Cursor 3.17.8 → **3.22.12**, and OpenCode 1.18.31 → **1.18.34**. Corrected `executors/windsurf.js` from the fabricated version **3.14.0** to **3.10.48** (latest stable release per windsurf.com/changelog, 2026-09-29); spoofing a non-existent future release violates the Zen fingerprint policy and risks upstream account flags. Centralized hardcoded `kiro-cli/1.0.0` (in `executors/default.js` and `services/tokenRefresh/providers.js`) to `KIRO_CLI_USER_AGENT` and `qodercli/1.0.0` (in `services/qoderModels.js`) to `QODER_CLI_VERSION` (1.1.65), eliminating version split-brain across executors.
  - Tests: `tests/unit/claude-header-forwarding.test.js`, `tests/unit/claude-cloaking.test.js`, `tests/unit/opencode-zen-identity.test.js`, `tests/translator/golden-url-header.test.js` updated; `providers-baseline.json` synced; 235 focused tests green.
- **fix(capabilities): report `pdf` for Gemini 2.5/3.x models** — every Gemini pattern omitted `pdf`, so the safe floor (`pdf: false`) survived and `stripUnsupportedModalities()` deleted an attached document and replaced it with the `[file omitted: model has no document support]` placeholder before the request reached Google. Gemini 2.5 and 3.x read PDFs natively on the Gemini API, Vertex and the Antigravity transport (the `*gemini*image*` entry also gets `pdf: true`, matching the image models' document input). Gemma stays text-and-image only.
  - Test: `tests/unit/gemini-document-capability.test.js` (3 cases: 2.5/3.x across gemini, gemini-cli, vertex and antigravity; Gemma exclusion; other modalities intact).
- **fix(capabilities): resolve model capabilities independently of dot/dash id spelling** — model ids reach the resolver in two spellings (registry uses dots for versions, `claude-sonnet-4.6`; clients and sibling registries send dashes, `claude-sonnet-4-6`), and the exact tables hold only a partial set of both. A dash-spelled id therefore missed its hand-written entry and fell through to a generic pattern: `claude-sonnet-4-6` on `claude`/`antigravity`/`kimchi` resolved to 200k context / 64k output / `claude-budget` thinking instead of 1M / 128k / `claude-adaptive`, and dash-spelled multimodal ids (`glm-5.3-flash`, `qwen3.8-*`, `glm-4.6v`) lost `vision`/`pdf`, which made the request path strip images and documents before dispatch. Resolution now retries the normalized spelling (digit-digit hyphen → dot) and, for the exact tables only, the id with a presentation-only variant suffix removed (`-thinking`, `-agentic`, which also fixes Kiro `claude-opus-4.7-thinking/-agentic` and Antigravity `claude-opus-4-6-thinking` reporting the generic 200k/64k envelope). Dated ids keep their exact lookups because the as-spelled id is always tried first. Audit count: 233 registered models changed resolved capabilities with spelling before this fix.
  - Test: `tests/unit/capabilities-spelling-stability.test.js` (5 cases: Claude/Antigravity dot-vs-dash parity, Kiro variant suffixes, GLM/Qwen vision retention, Grok/GPT context retention).
## [0.8.8] - 2026-09-29

### Zero-Setup Install (auto-provisioned secrets)

Fresh `npm i -g @joyccn/zenrouter` installs could load the dashboard but **never log in**: `POST /api/auth/login` returned `500 {"error":"JWT_SECRET environment variable is required. Set a strong random secret (min 32 chars) in your .env file."}`.

Root cause — the requirement was unsatisfiable as shipped:
- The dashboard signs its session cookie with `JWT_SECRET`, and `src/lib/auth/dashboardSession.js` deliberately has **no fallback** (a known default would let anyone forge a session).
- The published package ships **no `.env`**, and the spawned standalone server never loaded one — Next reads `.env` only from its own project root, which inside the package is `<pkg>/app/`. A `.env` in the user's CWD was silently ignored (reproduced).

Fixes:
- **feat(cli): generate and persist per-install runtime secrets** — new `cli/hooks/runtimeSecrets.js` creates `JWT_SECRET`, `API_KEY_SECRET` and `MACHINE_ID_SALT` (32 random bytes each) in the user data dir (`~/.zenrouter/secrets.json`, `%APPDATA%\zenrouter\secrets.json` on Windows) and injects them into the spawned server. Written atomically, `0600`, and **reused across restarts** so sessions and machine identity survive. An explicitly exported value always wins.
- **feat(cli): auto-setup at install time** — `hooks/postinstall.js` now creates the data directory and generates the secrets during `npm install`, so the first `zenrouter` run is immediately usable.
- **fix(server): load `.env` beside the server or in CWD** — `custom-server.js` gained a dependency-free loader that runs before anything reads `process.env`, so an operator-placed `.env` is finally honoured. Real environment variables are never overridden. A malformed file cannot block boot.
- **feat(docker): provision secrets in the entrypoint** — the image generates its own into the data volume when `JWT_SECRET` is unset or shorter than 32 chars, and reuses them on restart. `docker-compose.yml` now marks `env_file: .env` as `required: false`, so `docker compose up` works with no `.env` present.

### Docs
- **docs(.env.example): document that no `.env` is needed** — the generated secrets are described, along with the fact that any value set in `.env` overrides them.

### Verification
- New suite `tests/unit/runtime-secrets-autosetup.test.js` — 14 tests (generation, persistence/stability, per-install isolation, explicit-env precedence, corrupt-file recovery, postinstall/CLI/Docker wiring).
- Reproduced the original failure against published `@joyccn/zenrouter@0.8.7`, then confirmed the fix end-to-end on Windows: fresh install → postinstall generates secrets → server starts → login `200` → authenticated `/api/auth/status` → protected API `200` → restart reuses the same secret.
- Docker entrypoint logic exercised for four scenarios (fresh, restart, explicit-secret wins, short-secret replaced).

## [0.8.7] - 2026-09-29

### Claude Provider Auth & Streaming Fixes
- **fix(claude): drop org-gated `timing-2026-09-09` from the `anthropic-beta` header and self-heal future rejections** — every `claude` provider request failed with `400 Unexpected value(s) \`timing-2026-09-09\` for the \`anthropic-beta\` header`. The flag was added in `3137197a` as a "latest stable beta flag", but it is Claude Code's internal per-turn timing telemetry beta, gated per organization: the string ships inside the client binary while the server only accepts it once the account holds the entitlement, so sending it unconditionally broke every turn for unentitled accounts. The flag is removed from `CLAUDE_BETA_FLAGS_BASE`, and `parseRejectedAnthropicBetaFlags` + a per-connection denylist in `DefaultExecutor` now absorb any future rejection (parse the named flags from the 400, retry the same turn once without them, skip them on all later turns) so an entitlement change degrades to one extra round-trip instead of a hard failure.
- **fix(commandcode): restore the `data: [DONE]` sentinel on chat streams (#4461)** — `CommandCodeExecutor.execute()` declares `responseFormat: openai` now that `inspectAndWrapCommandCodeResponse()` has already decoded the upstream NDJSON into OpenAI chunks and appended the sentinel. Without it `handleChatCore` kept the provider format as `commandcode`, ran the body through the SSE translator a second time, and the translator turned `[DONE]` into `{done:true}` and dropped it — so strict OpenAI clients (deepseek-acp, Cline SDK) saw the stream end on the finish chunk and reported truncation.
- **fix(translator): always emit `is_error` on `tool_result` blocks (#4463)** — `openai-to-claude` spread `is_error` only when truthy, but Zed's hosted Anthropic wire type declares it required, so the follow-up tool turn failed with `400 failed to parse Anthropic request: missing field \`is_error\``. Both the OpenAI `role:"tool"` path and the Claude-shaped passthrough now always emit a boolean `is_error` (default `false`), which is harmless for Anthropic's public API and required by strict parsers.

### Upstream Audit (decolua/9router, 2026-09-28/29)

Verified already-fixed in Zen (no change needed): **#4465** (CommandCode first-delta drop — Zen replays raw byte chunks), **#4306** (Gemini schema map key named `properties`), **#4276** (`custom` tool emitted as `function_call`), **#4345** (terminal model turn / unresponded `functionCall`), **#4295** (`killAllAppProcesses` over-match — Zen parses `ps -o pid=,args=` and verifies through `/proc`), **#4326** (NDJSON multi-line packets), **#4311** (O(n) provider insert).

### Known Issue (not yet fixed)
- **GLM-5.3-Flash intermittent `400 code 1210` (#4409)** — Zen routes `glm` over two transports (`/api/coding/paas/v4` OpenAI, `/api/anthropic/v1/messages` Claude) and `resolveFormat` prefers the model's `zai` thinking format over the resolved target format, so a native `/messages` transport can receive OpenAI-dialect thinking fields (`reasoning_effort`). Not patched: the report does not confirm which transport was in use, and Zen already clamps `reasoning_effort` to `low|high|max`. Tracked for the next round.

## [0.8.6] - 2026-09-28

### Core Gateway & Protocol Translation Fixes
- **fix(translator): map Claude thinking blocks to reasoning_content on Claude→OpenAI route** — resolved thinking blocks mistakenly falling through to the default block handler emitting visible `[thinking block omitted: not supported on this route]` notices in assistant content. Now properly maps Claude `thinking` blocks to `reasoning_content` and silently ignores `redacted_thinking` without injecting placeholder text, while keeping assistant messages intact in `filterToOpenAIFormat`.
- **fix(usage): extract cached_tokens and reasoning_tokens from input/output_tokens_details on OpenAI routes (#4444)** — resolved an issue where the Codex provider on `/v1/chat/completions` always recorded `cached_tokens: 0` in `usageHistory` because usage metrics were only parsed from `prompt_tokens_details`. Now robustly reads `input_tokens_details.cached_tokens` and `output_tokens_details.reasoning_tokens` across all OpenAI usage paths.
- **fix(translator/gemini): normalize free-form and untyped schemas and enable combo fallback (#4447)** — enhanced `cleanJSONSchemaForAntigravity` to infer default types for untyped properties and expand boolean schema values into valid schema objects. Added error classification rules for `function_declarations` and `unsupported schema` with 0ms cooldown so combo routing automatically advances to the next model upon encountering provider-specific schema rejections.
- **fix(cli-tools): prevent writing placeholder key and resolve real active dashboard key (#4399)** — fixed CLI Tools (Codex, Cline, Copilot, OpenCode, Kilo, DeepSeek TUI, Grok Build) writing placeholder key `sk_zenrouter` when `~/.codex/config.toml` exists or when empty key was passed, resulting in 401 Unauthorized errors when `requireApiKey` is active. Updated `ApiKeySelect` to propagate the default key, card components to prefer active dashboard keys, and backend routes to automatically resolve active keys from `apiKeysRepo`.
- **fix(codebuddy): preserve user system prompts across CodeBuddy executors (#4401)** — fixed an issue where `CodeBuddyIntlExecutor` unconditionally replaced all incoming `system` and `developer` messages with a fixed `"You are CodeBuddy Code."` string, dropping custom system prompts. Now safely appends user system prompts, and updated `CodeBuddyExecutor` (`codebuddy-cn`) to sanitize agent identity markers via pattern replacement rather than bluntly erasing any system prompt exceeding 2,000 characters.
- **fix(codex): trigger combo fallback on ChatGPT account model restrictions and response.failed (#4369)** — added error matching rules for `"not supported when using codex with a chatgpt account"` and `"response.failed"` with 0ms cooldown, and enhanced Codex SSE peek (`_peekSseTransientError`) to catch `response.failed` events before stream commitment so combos seamlessly fallback to the next member.
- **chore(deps): prune obsolete uninstalled banner dependencies** — removed unreferenced legacy file `src/lib/oauth/utils/banner.js` which required uninstalled packages `figlet`, `gradient-string`, and `chalk-animation`.

## [0.8.5] - 2026-09-27

### Latest 2026 Model Catalog & Web Search Enhancements
- **feat(models): add latest OpenAI GPT-6 (Astra, Sol, Luna) and GPT-5.6 models** — mapped capabilities and pricing for `gpt-6-astra` ($10/$50, 1.05M ctx), `gpt-6-sol` ($2/$10, 1.05M ctx), `gpt-6-luna` ($0.10/$0.50, 1.05M ctx), `gpt-5.6-sol`, `gpt-5.6-terra`, and `gpt-5.6-luna`.
- **feat(models): add Z.ai GLM-5.3 & GLM-5.3-Flash** — registered 1M context capabilities and pricing for `glm-5.3` ($1.40/$4.40) and native multimodal `glm-5.3-flash` ($0.15/$0.50).
- **feat(models): add Qwen 3.8 (Max, Flash) & Qwen 3.7 series** — registered capabilities and pricing for `qwen3.8-max` ($2/$6, 1M ctx), multimodal `qwen3.8-flash` ($0.16/$0.47, 1M ctx), `qwen3.7-max`, and `qwen3.6-plus`.
- **feat(models): add DeepSeek V4.1 Flash** — registered native multimodal capabilities (1M ctx / 384k output) and pricing for `deepseek-v4.1-flash`.
- **fix(search): support provider/model slash syntax and custom search models in Antigravity web search** — enhanced `search.js` and `open-sse/handlers/search/index.js` to parse `provider/model` inputs (e.g. `ag/gemini-3.8-flash`) and forward the custom model to `handleChatSearch`.

### Prompt Caching Detection & Cost Calculation Accuracy (#4191)
- **fix(pricing): eliminate double-counting of reasoning tokens** — subtracted reasoning tokens from total completion tokens before calculating base output cost, charging reasoning only once at its dedicated or output rate.
- **feat(pricing): exact per-component cost calculation and dashboard breakdown (#4191)** — added `calculateCostBreakdown()` calculating exact non-cached input, cached read, cache creation, base output, and reasoning costs. Recorded and aggregated component costs in `usageRepo` and updated `UsageStats` to display exact component costs instead of blended average token shares.
- **feat(cache): enhance prompt cache detection for OpenCode, DeepSeek, and OpenAI** — expanded `normalizeUsage` and `canonicalizeUsage` to detect `prompt_cache_hit_tokens` and preserve cache details across DeepSeek and OpenCode routes.
- **feat(pricing): add MiMo pricing and free namespaces** — added `mimo-v2.6-flash` and `mimo-v2.6-flash-free` to model pricing and registered `opencode-free/` and `mimo-free/` in `FREE_MODEL_NAMESPACES`.

### Antigravity Image Generation Enhancements
- **feat(image/antigravity): enhance image generation and editing pipeline** — support multi-reference images via both `image` and `images[]`, resolve remote HTTP(S) image URLs via `fetchImageAsBase64`, support explicit `aspect_ratio` and size mapping, enforce `responseModalities: ["TEXT", "IMAGE"]` on upstream generation config, add prompt directives to ensure image outputs, robustly parse `inlineData` and `inline_data`, and extract precise quota reset timestamps on upstream rate limits.
- **feat(models/antigravity): add Gemini 3 Pro Image, Gemini 2.5 Flash Image, and Imagen 3 models** — expanded Antigravity image models in the provider registry with `gemini-3-pro-image`, `gemini-2.5-flash-image`, `imagen-3.0-generate-002`, and `imagen-3.0-fast-generate-001`.

### Upstream Fixes & Enhancements (decolua/9router Cherry-Picks)
- **perf(providers): make POST /api/providers O(1) and refuse silent key overwrite (#4311, #4350)** (by @nikan-wystaf) — eliminated full-pool priority renumbering per insert and prevented silent key overwrites on name collisions.
- **fix(capabilities): stop caching catalog source per module copy (#4344, #4351)** (by @Mohammad-Hijjawi) — ensured `setCatalogSource(null)` clears the shared `globalThis` slot across all bundled module chunks.
- **fix(commandcode): replay raw byte chunks to preserve all NDJSON lines (#4326)** (by @Christian-Gennari) — resolved dropped NDJSON events when multiple lines arrive within a single TCP packet.
- **fix(gemini): guard terminal model turns and unresponded functionCalls in normalizeGeminiContents** (by @akmal-safari-pellu) — avoided Gemini 400 errors when conversations end on model turns or have dangling tool calls.
- **fix(claude): decloak tool names when toolNameMap misses (#4342)** (by @dragongesa, @decolua) — added suffix-stripping fallback for tool name decloaking when exact map lookup fails.
- **fix(oauth): stop Zed paste-token crash and add IDE auto-import (#4359)** (by @amh-seify) — added `ZedAuthModal` with local IDE keyring auto-import, browser OAuth flow, and paste-token safeguards.
- **fix(cli-tools): refresh Codex settings after apply and keep existing auth token (#4347)** (by @kalfian, @decolua) — preserved existing `ANTHROPIC_AUTH_TOKEN` on Claude setup and forced non-cached Codex settings revalidation.
- **feat(cline): expose the cline-free/* tier and price it at zero (#4334)** (by @nicknyanjui) — surfaced Cline recommended models' free tier into the catalog and priced at zero.
- **fix(responses): carry streamed output items in response.completed (#4307)** (by @aniruddhaadak80) — ensured completed response event includes the accumulated output items for client consumption.
- **fix(stream): terminate OpenAI SSE with done sentinel (#4356, #4375)** (by @semihisikman) — ensured translated OpenAI-compatible streams always end with `data: [DONE]`, resolving stream termination errors in Cline SDK.
- **fix(responses): report usage on response.completed (#3432)** — properly mapped upstream usage to Responses API shape and attached token usage metrics to the terminal event.
- **fix(catalog): scope synced catalog modalities to provider:model and upgrade to v2** — resolved provider-scoped catalog modalities in capabilities resolution and sync.
- **fix(translator): preserve message when content has unknown block types (#4383)** (by @semihisikman) — prevented dropping user messages when encountering unknown content blocks like `container_upload`.
- **fix(translator): strip errorMessage and non-standard keywords from Gemini tool schemas (#4391)** (by @semihisikman) — removed non-standard error and annotation keywords to prevent 400 INVALID_ARGUMENT from Gemini API.
- **fix(test): add codebuddy-intl to OAUTH_TEST_CONFIG with tokenExists strategy (#4394)** (by @semihisikman) — added missing test config for codebuddy-intl accounts.
- **fix(usage): support codebuddy-intl in parseQuotaData (#4362)** — forwarded recurring flag for both codebuddy-cn and codebuddy-intl so bonus packs correctly display expiration instead of reset cadence.
- **fix(opencode-go): clamp deepseek reasoning_effort "max" to "high" for mimo backends (#4368)** (by @decolua) — prevented HTTP 400 errors when routing deepseek models via OpenCode Go with max reasoning effort.
- **feat(thinking): return Claude thinking text to OpenAI-format clients** (by @MrBeanDev, @decolua) — captured thinking intent from pre-translation bodies and set `thinking.display: "summarized"` so OpenAI clients receive Claude's thinking text.
- **feat(combos): display vision adapter models in an ordered table view** (by @decolua) — upgraded the vision capacity adapter UI to an ordered table view with reorder controls.
- **fix(antigravity): rewrite all Hermes identity variants** (by @decolua) — sanitized modern Hermes Agent system prompts to prevent upstream 429 quota exhaustion flags.
- **fix(cli): filter model selector by active connections and noAuth providers** (by @decolua) — filtered CLI interactive model picker to only show models with active credentials or noAuth providers.
- **test(cross-platform): ensure test suites pass on Windows and Unix** — normalized CRLF/LF line endings, file lock handling, and path separators in test suites.

### Security & Hardening
- **fix(security): restrict PXPIPE process execution routes to localhost** — added `/api/pxpipe/*` (install, start, restart, stop) to `LOCAL_ONLY_PATHS` in `dashboardGuard.js` to prevent remote callers over reverse proxies/tunnels from triggering arbitrary npm package installations or process management on the server host.
- **fix(security): prevent shell injection in DNS hosts config** — eliminated shell string interpolation in `src/mitm/dns/dnsConfig.js` by safely writing hosts content to a temporary file and atomically updating `/etc/hosts` via direct file copying without shell command construction (`sh -c`).
- **fix(security): harden SSRF protections against cloud metadata access** — added `assertNotCloudMetadata` in `src/shared/utils/ssrfGuard.js` and enforced it in `/api/provider-nodes/validate`, blocking loopback requests from reaching link-local and cloud metadata endpoints (`169.254.169.254`, `metadata.google.internal`).
- **feat(auth): dedicated change-password endpoint** — introduced `POST /api/auth/change-password` with authenticated session verification, strict password length checks, and bcrypt hashing to isolate password rotation from generic settings updates.
- **fix(security): warn when running in development mode without peer trust** — added warning in `src/lib/auth/trustedPeer.js` when `custom-server.js` peer token is absent to alert developers of non-local request handling.

## [0.8.0] - 2026-09-24

### Base: v0.7.4 stabilization (shipped in this release train)
- **feat(anthropic): Claude Opus 5.5 launch support** — registry, 1M
  capabilities, pricing, and bidirectional dot/dash aliasing across
  claude/kiro/tokenrouter.
- **feat(clients): signature bumps** — Claude Code 2.1.280, Codex 0.156.1,
  Kiro 1.1.0, Gemini CLI 0.60.0, Codebuddy 2.156.0; upstream param fixes.
- **fix(stream): abort upstream on stall timeout** — no more orphaned
  background streams or 0-token spam after timeouts.
- **fix(oauth): standard OAuth routing restored.**

### 9router upstream cross-check (Sep 2026) — fixed in Zen

Research into the latest `decolua/9router` issues/PRs (models, security,
streaming) with per-item outcomes — already-fixed vs newly fixed in Zen:

#### Fixed
- **fix(models): deepseek-v4-1-flash vision (#4293)**
  Upstream maps this model text-only from name patterns while its own upstream
  is multimodal. Zen now carries an exact caps entry with vision:true + 1M/384K.
- **fix(auth): model-scoped permanent 4xx without cooldown (#4271/#4263)**
  Unentitled slug, unknown/retired/EOL model, too-old client (including the
  Claude Code version gate), and bare 410 now fall back + 0ms: combos advance
  to the next member without locking the healthy account, and no DB write
  keeps connection health truthful.
- **fix(routing): disabled-model gate + single 5xx retry (#4249/#4277)**
  Dashboard-disabled models are now rejected (403) at routing time instead of
  merely hidden from listings; one same-account retry for sporadic
  500/502/503/504 precedes the 30s lock/fallback.
- **fix(auth,cli): manual locks + process sweep (#4250/#4295)**
  Activation only clears short-lived cooldowns; manual kill-switches (>24h)
  survive. `killAllAppProcesses` parses pid-first output and re-verifies
  candidates against /proc on Linux; never kills on doubt.

#### Already fixed in Zen (verified, no change)
- **#4301 custom-model vision**: Zen has a declared-caps overlay
  (`getDeclaredModelCaps` + `withDeclaredCapabilities`) honored by both the
  request path and listings — operator declarations win over name patterns.
- **#4289 placeholder credentials**: `change-me*` is treated as unset; remote
  stays 403 until the password is changed.
- **#4259 Claude version gate**: fingerprint is already 2.1.280 (Opus 5.5's
  requirement).
- **#4273 tool-id collision**: openai-to-gemini already disambiguates with a
  hash suffix.
- **#4247 mimo thinking injection**: Zen has no `*mimo*v2.6*` pattern
  (generic one carries no thinkingFormat) — not affected.
- Other #4277 / .env / JWT / OAuth items: per the mapping above.

#### Known limitations (separate follow-ups)
- #4292 codex account-scoped catalog intersection (dashboard lists static
  registry; per-account fetch already sends the Bearer token),
  #4252 Cline App identity (no verifiable UA on record — not invented),
  #4268 pi-settings (Zen has no Pi writer yet), #4264 opencode/go outage
  (upstream "Endpoint is unavailable", not a router bug), #4251 ESM warning
  (cosmetic; `type: module` is wrong for this mixed CJS/ESM repo),
  #4248 NVIDIA 250s hangs (Zen aborts connects at 60s by design),
  Cursor/Windsurf/Trae wire IDs not officially verifiable — left untouched.

### Round 2 — remaining upstream items (same snapshot)

#### Fixed
- **fix(security): rightmost XFF hop (#4286)** — leftmost hop and bare
  X-Real-IP are client-controlled behind a loopback tunnel; rate-limit
  buckets now key on the proxy-appended hop.
- **feat(routing): session-sticky strategy (#4297)** — stable-hash sessions
  onto one account to preserve prompt caches; dashboard toggle included.
- **feat(models): live Zed catalog (#4244)** — provider models route resolves
  Zed's hosted catalog so combos can select current models.
- **fix(translator): custom_tool_call round-trip (#4276)** — declared custom
  tools come back as `custom_tool_call` items instead of `function_call`.
- **fix(stream): truncated-into-nothing fails (#4254)** — Responses
  `incomplete` / `length` with zero usable content returns 503 for fallback
  instead of blank 200s.

#### Already covered (verified, no change)
- **#4270 auto-mode classifier**: safeguards/safeguard_results passthrough
  already tested (#4173); unknown request fields are never stripped.
- **#4239 Ollama usage**: dashboard already reads `/api/usage` session/weekly
  ratios (tested in `ollama-usage.test.js`).
- **SSRF posture (#4286 remainder)**: `fetchPublic` + DNS-pinned image
  prefetch + size/mime caps all present; Dependabot/CodeQL skipped per scope.

### Full ecosystem refresh — snapshot 23 September 2026

10-provider-group research pass (official docs first: platform.openai.com,
ai.google.dev, docs.x.ai, api-docs.deepseek.com, docs.mistral.ai,
platform.kimi.ai, platform.minimax.io, docs.z.ai, Model Studio, Qianfan,
Hunyuan, MiMo, console.groq.com, Cerebras, SambaNova, Together, Fireworks,
Nebius, SiliconFlow, Chutes, Cloudflare, docs.cohere.com, docs.perplexity.ai,
jina.ai, docs.voyageai.com, ElevenLabs, Cartesia, Deepgram, BFL, Recraft,
fal.ai, Runway, Brave/Exa/Tavily/Serper docs, Copilot model table).

#### Added
- New routable models: GPT-6 Astra/Sol/Luna, GPT-5.6 trio, GPT-5.5/5.4-pro,
  o1-pro, gpt-transcribe, gpt-image-2; Gemini 3.5-flash/3.1-flash-lite +
  stable Nano-Banana image IDs; Grok 4.7/4.3/Build; Mistral Small 4;
  MiniMax M2/highspeeds; GLM flashx/turbo/4.5/4.5v variants; Qwen
  3.8/3.7-flash/3.6-plus/3.5-flash/coder-flash; MiMo v2.5-asr; ERNIE
  5.1/5.0/4.5-turbo/X1; Hy3 preview; host seeds (gpt-oss-20b, Qwen3.8,
  V4-dated, Kimi-K3, GLM-5.3, MiniMax-M3, Chutes TEE catalog); Cohere
  Command R7B/A-family; Sonar reasoning-pro/deep-research; Voyage-4
  embeddings; Jina v4; Eleven v3/Flash; Cartesia 3.5/3.6; FLUX.2 family;
  Recraft V4 family; fal flux-2/ideogram-v3; Runway gen4.5/aleph;
  Copilot current IDs; Ollama cloud current pins.

#### Changed
- Repricing to official schedules: OpenAI (GPT-5+ 10% cache, 5.6 promo,
  o-series, 4.1 family), Gemini (2.5-pro/lite cuts, 3.5/3.1-lite, embedding),
  DeepSeek off-peak schedule, Grok per-model, Mistral -latest slugs, Kimi
  k2.6 hit rate, MiniMax M2 tier, full Z.ai GLM table, Qwen base tiers,
  MiMo PAYG, Qianfan ERNIE, Sonar, Cohere, Voyage embeddings.
- Context/caps corrections: GPT-5.4/5.5 1.05M, Gemini image 128K class,
  Gemma-4 256K, DeepSeek 384K out, Codestral 128K, GLM-5.3 128K out,
  qwen3-coder-next 256K, Seed/Doubao 256K/128K, ERNIE classes, Command A
  256K, Sonar Pro 200K.
- Transports/endpoints: Nebius → api.tokenfactory.nebius.com; HuggingFace
  images → Inference Providers router (same path shape).

#### Removed / deprecated
- Retired IDs removed from routable lists: DALL-E 2/3, retired Codex slugs,
  Gemini retired previews + PaLM embedding-001, DeepSeek chat/reasoner,
  Grok 3/fast/code/image-1212, Kimi k2.5/k2/latest, MiMo V2 series,
  Cerebras/Groq/Together/Nebius/Cloudflare retired serverside IDs,
  Copilot retired models (4.5/4.6/5.2/grok-code), Ollama stale pins.
- Flagged deprecated (kept, labelled): PlayHT (discontinued), Google PSE
  (sunsets Jan 2027), Perplexity chat-completions transport (ends 27 Sep
  2026 — migration tracked, not switched), AssemblyAI ID mapping,
  GitLab Duo transport, Cohere/Jina rerank wiring.

#### Tests
- New: pricing-openai/gemini/xdm/ckm/asia/hosts/media-current,
  registry-integrity (catalog-wide structural validation),
  stream-stall-cancels-upstream kill-chain (prior session).

### Fixed

- **fix(auth): treat OAuth org-denial 403 as permanent, skip refresh storm**
  - Classifies `oauth_not_allowed_for_organization` / `oauth_org_not_allowed` / org-disabled 403s as `terminal: true` with 15m cooldown (per Anthropic docs this is server-side org policy — refresh can never heal it).
  - `chatCore` peeks the cloned error body and skips the 3x token-refresh + retry for permanent denials; the account is still locked and fallback proceeds once to the next account instead of N accounts × 4 upstream hits.
  - New shared `isPermanentAuthDenial()` helper + `tests/unit/account-fallback-oauth-denial.test.js`.
- **fix(pricing): exact current Claude prices, correct Haiku alias**
  - Adds `MODEL_PRICING` for `claude-opus-5` (5/25), `claude-opus-5-5` + dated snapshot + dot alias (4/20, cache reads 5%), `claude-sonnet-5` (2/10); previously fell through to the 5/25 and 3/15 patterns.
  - Fixes `claude-haiku-4.5` dot alias (was 0.5/2.5, now 1/5 matching the dated snapshot and official pricing).
- **fix(provider): refresh anthropic API-key registry to current lineup**
  - Adds Opus 5.5 / Opus 5 / Sonnet 5 / Haiku 4.5 / Fable 5.1 / Opus-Sonnet 4.6; keeps legacy dated IDs and plain API-key headers (no CLI fingerprint spoofing on this path).
- **fix(translator): surface Claude mid-stream error events**
  - `claude-to-openai` converts SSE `error` events (e.g. `overloaded_error`) into terminal content + STOP instead of swallowing them; inbound `ping` explicitly ignored.
- **fix(stream): carry abort cause into terminal bytes**
  - `pipeWithDisconnect` tracks `abortMessage` (upstream loss vs TTFT vs stall timeout) into `onAbortTerminal`, porting upstream 9Router diagnostics for undistinguishable terminal failures.
  - New `tests/unit/stream-stall-cancels-upstream.test.js` proves the kill chain: watchdog fires once, AbortSignal aborts, errored body unblocks the hung pull, downstream closes gracefully.

### Known limitations
- Preserved-thinking `signature_delta` is not forwarded across the OpenAI bridge (OpenAI has no signature field); multi-turn thinking replay across providers may 400 on Fable 5.1 / Opus 5.5 for post-2026-08-31 accounts.

## [0.7.3] - 2026-09-20

### Changed / Reverted

#### Standard 9Router OAuth Architecture Alignment
- **revert(oauth): restore standard upstream 9Router OAuth flow and modal behavior**
  - Reverted experimental tunnel/public domain OAuth callback routing in `OAuthModal.js` and `/api/oauth/[provider]/[action]/route.js`.
  - Restored 100% standard upstream 9Router behavior: loopback port callback bindings (`http://localhost:${appPort}/callback`, fixed ports for Codex 1455 and xAI 56121), direct popup/manual paste fallbacks, and upstream route validation.
  - Eliminated callback URI mismatch errors (`Redirect URI is not supported by client`) caused by custom public domain redirections on installed-app clients (Claude Code CLI, Google Antigravity/Gemini).

## [0.7.2] - 2026-09-20

### Added / Fixed

#### Stream & SSE Enhancements
- **fix(stream): synthesize terminal chunk on streams ending without finish_reason and log tool calls (#4079, #4080)**
  - When an upstream SSE stream terminates without a `finish_reason`, synthesizes a terminal chunk (`finish_reason: "network_error"`) followed by `data: [DONE]` so clients like `pi` and agentic harnesses close the turn as a deliberate error instead of crashing.
  - Accumulates streamed tool calls (both OpenAI and Claude shapes) into completion callbacks to eliminate deceptive `[Empty streaming response]` log records.
- **fix(stream): preserve and symmetrically populate `delta.reasoning` and `delta.reasoning_content` (#4082)**
  - Downstream coding agents like Cline and OpenRouter SDK clients read reasoning chunks under `delta.reasoning`, while DeepSeek and newer models stream under `delta.reasoning_content`. Symmetrically populates both fields without stripping either, allowing all clients to render model thinking traces.

#### Gateway & Routing Reliability

- **fix(models): expose token limits and context length on combo entries in `/v1/models` (#3486, #4096)**
  - Derives `context_length` and `max_completion_tokens` from combo members (taking the safe minimum envelope across members) so clients like Claude Code, Codex, and Cline do not prematurely trigger compacting loops. Supports both string and object member references.
- **fix(errors): forward `Retry-After` header and classify terminal billing errors (#4147)**
  - Synthesizes and forwards `Retry-After: <seconds>` headers on 429 rate limit error responses to prevent client hammering.
  - Classifies permanent billing errors (`余额不足`, `请充值`, `insufficient balance`, HTTP 402) as `terminal: true` to halt futile retry loops.
- **fix(combos): preserve explicit Fallback strategy override on combos (#4094)**
  - When explicitly selecting Fallback on a combo, the override is now persisted rather than pruned from `comboStrategies`, preventing combos from silently inheriting the global Round Robin routing strategy.
- **fix(api): default `stream` to `false` when omitted on `/v1/chat/completions` (#4122)**
  - Adheres strictly to OpenAI Chat Completions API specification where `stream` defaults to `false`. Requests without the `stream` parameter now return a standard non-streaming `chat.completion` JSON object rather than unexpected SSE stream chunks, preventing downstream JSON parse failures.

#### Proxy Security & Leak Prevention

- **fix(security): enforce Strict Proxy on `/v1/chat/completions` to prevent IP leakage (#4007)**
  - When `strictProxy: true` is configured, requests will fail immediately if the proxy is unreachable or if no proxy URL is resolved, completely preventing silent fallbacks to the machine's direct public IP.

#### Dependency Stability Upgrades

- **chore(deps): bump dependencies for runtime stability and security**
  - Updated `@xyflow/react` to `^12.11.6`, `jose` to `^6.2.12`, `undici` to `^7.29.1` (connection leak & proxy fixes), `marked` to `^18.0.13`, `material-symbols` to `^0.47.4`, `monaco-editor` to `^0.56.0`, `open` to `^11.0.4`, `uuid` to `^13.0.2`, `postcss` to `^8.5.28`, and `better-sqlite3` to `^12.11.1`.
  - Updated `cli/package.json` with `esbuild` `^0.28.2` and aligned React versions to `19.2.4`.
  - Preserved major API stability bounds (`next` on 16.3.5 line, `chalk` 5, `http-proxy-middleware` 3, `socks-proxy-agent` 8) to prevent runtime breaking changes.

#### OAuth Token Refresh
- **fix(oauth): support numeric epoch timestamps in proactive token refresh (#4000)**
  - When `expiresAt` is stored or imported as a numeric string (epoch ms or seconds), `parseTimeMs` normalizes it safely across `tokenRefresh.js`, `chatCore.js`, and executor providers instead of producing `Invalid Date` / `NaN`, preventing silent refresh failures.

#### Antigravity Fake 429 & Account Strike Prevention
- **fix(antigravity): strip Claude Code billing header from system prompts (#4138, #4139)**
  - Claude Code prepends `x-anthropic-billing-header: ...` to system prompts. When passed through OpenAI-format translation to Antigravity, Google answers with fake `429 RESOURCE_EXHAUSTED`, triggering strike blocks on healthy accounts.
  - Added regex stripper to `ANTIGRAVITY_PROMPT_REWRITES` in `open-sse/config/appConstants.js`.

#### OpenCode Free Tier 403 FreeTierError Prevention
- **fix(opencode): inject cloaked decoy tools on all free tier requests with or without tools (#4101, #4146, #4165)**
  - OpenCode's free tier console validates agentic presence by checking for lowercase `bash` and `read` tools; requests from external coding agents (Claude Code, Cline) with N tools or PascalCase tools were rejected with `403 FreeTierError`.
  - Injects `bash` and `read` decoy tools unconditionally while preserving caller tools and defaulting missing `tool_choice` safely.
- **fix(opencode): clamp `xhigh`/`max`/`ultra` reasoning effort to `high` for muse-spark (#4149)**
  - OpenCode's Responses console rejects `xhigh` with HTTP 500 and `max`/`ultra` with 400. Automatically clamps unsupported high-tier efforts to `high` for muse-spark models.

#### Gemini & Antigravity Tool Schema Sanitization
- **fix(translator): sanitize unsupported schema constraints and normalize empty object properties (#4169, #4170)**
  - Strips `encrypted`, `cache_control`, `strict`, `$id`, and `example` from tool schemas before sending to Google Gemini / Antigravity, preventing 400 `INVALID_ARGUMENT` during agent tool calling.
  - Hardens object schema placeholder checks against non-object or array `properties`.

#### Cloudflare Workers AI Array Content & Schema Fix
- **fix(cloudflare-ai): normalize array message content, enforce string content, and alias `@cf` prefix (#1926, #4180)**
  - Cloudflare Workers AI models (such as `@cf/deepseek-ai/deepseek-r1-distill-qwen-32b`) reject array message content with HTTP 400 `Type mismatch of '/messages/N/content', 'array' not in 'string'` and `required properties at '/messages/N' are 'role,content'`.
  - Added `@cf` to aliases in `cloudflare-ai.js` so `@cf/...` model references trigger `flattenContent`.
  - Normalizes array content blocks (including raw strings and `input_text`), ensures `content` is never null or undefined, and rewrites `role: "tool"` to `"user"`.

#### Tool Policy & Role Preservation
- **fix(translator): normalize top-level `anyOf`/`oneOf`/`allOf` in Claude tool `input_schema` (#4075)**
  - Anthropic strictly requires `input_schema.type === "object"`. Automatically merges top-level union schemas into valid object properties and enforces `type: "object"` to prevent HTTP 400 rejection from MCP and external tools.
- **feat(claude): pass through `safeguards` and `safeguard_results` for Claude Code auto-mode (#4173)**
  - Claude Code v2.1.278+ relies on server-side classifier checks to provide free auto-mode execution. Loloskan top-level `safeguards` across request translation and preserve `safeguard_results` on streaming delta responses.
- **fix(translator): preserve tool_choice "none", parallel_tool_calls, tool strict, and developer role (#4171, #4172)**
  - `tool_choice: "none"` now translates correctly to Claude `{ type: "none" }` and vice versa instead of widening to `"auto"`.
  - Maps `parallel_tool_calls: false` to Claude `tool_choice.disable_parallel_tool_use: true` and vice versa.
  - Preserves `strict: true` property on tool definitions when translating OpenAI tools to Claude format.
  - Preserves `role: "developer"` when target provider is OpenAI, only normalizing to `"system"` for providers that reject it.

#### Custom Provider Live Model Discovery in Combos
- **fix(combos): display live-discovered models from local and custom providers in Combo selector (#4177)**
  - Newly configured custom providers (such as Ollama, vLLM, or LM Studio) had live models fetched by the dashboard, but the Combo model selector only inspected manual aliases and registered custom models, omitting live models.
  - Merged `liveModelsByProvider` into custom provider model groups and supported aliases keyed by either `nodePrefix` or raw `providerId`.

#### Upstream Stability & Routing Cherry-Picks
- **fix(auth): don't cool down an account for request-scoped 4xx client errors (upstream #20a43f5)**
  - Client-side payload errors (400, 405, 413, 415, 422) without rate-limit or quota wording no longer trigger transient account cooldowns or lockout cascades, keeping healthy accounts available.
- **fix(antigravity): sanitize Hermes agent identity in system prompts (upstream #f642295)**
  - Rewrites Nous Research Hermes branding in system instructions to avoid triggering Google Cloud Code 429 quota locks.
- **fix(codex): route bare `codex-auto-review` model to Codex provider (upstream #efc80ba, #4135)**
  - Registers `codex-auto-review` in Codex registry and model prefix inference so Codex CLI's auto-review model routes to OAuth Codex instead of falling through to `openai` (which failed with 404).
- **fix(commandcode): retry on transient stream errors and avoid fake stop chunks (upstream #092c84e)**
  - Retries transient 502/503/504 stream responses on CommandCode upstreams and throws real stream errors instead of emitting fake completion stop chunks.

#### Token Saver Modules Synchronization & Upgrades
- **feat(headroom): add Gemini and Antigravity request envelope compression adapter (#4070)**
  - Projects plain text and `functionResponse` execution outputs from `request.contents[].parts[]` into temporary messages for Headroom `/v1/compress` and writes back compressed text in-place, eliminating "unsupported antigravity request shape" skips.
  - Normalizes reported tokens from alternative `/v1/compress` endpoints (e.g. lean-ctx `#4120`) supporting `original_tokens` and nested stats formats.
- **feat(caveman): synchronize rules with official Caveman v2.7.0**
  - Incorporates ASD-STE100 Simplified Technical English standards (one idea per sentence, max 20 words, active voice, present tense, imperative directives).
  - Explicitly forbids dropping essential negations (`not/never/no/only/except`), fake broken grammar insertion, invented abbreviations (`cfg/impl/req/res/fn`), and causal arrow characters (`→`), while firing tool calls directly with zero preamble.
- **feat(ponytail): synchronize rules with official Ponytail v4.10.0**
  - Incorporates the complete 7-rung ladder including codebase pattern reuse as Rung 2 to prevent common helper re-implementation.
  - Adds the root-cause bug fix directive (fixing shared callers once rather than patching symptoms) and mandates comprehensive code reading before picking a ladder rung.
- **feat(rtk): import official TOML output filters (`df`, `du`, `jq`, `ollama`, `gcc`)**
  - Synchronized from upstream `rtk-ai/rtk` to compact CLI outputs and reduce input token consumption across more development tools.





#### Claude Code Auto-Compaction & 1M Context
- **feat(claude-code): drive auto-compact window via `CLAUDE_CODE_AUTO_COMPACT_WINDOW` and add 1M-context toggle**
  - Replaces obsolete `CLAUDE_CODE_MAX_CONTEXT_TOKENS` with `CLAUDE_CODE_AUTO_COMPACT_WINDOW` so Claude Code triggers compaction at the intended threshold instead of ignoring the setting for recognized models.
  - Adds a "1M context" toggle that attaches `[1m]` marker to default models, preventing Claude Code from assuming a 200K window cap during long conversations.



## [0.7.1] - 2026-09-18

### Added / Fixed

#### Antigravity 403 PERMISSION_DENIED Root-Cause Fix
- **fix(antigravity): stop sending `x-goog-user-project` on chat requests**
  - Every Antigravity account was failing with `403 Caller does not have required permission to use project aicode-consumers`, while token refresh, `loadCodeAssist` (200, free-tier), and `onboardUser` (done) all succeeded — the same signature as upstream reports `decolua/9router#1059`, `#2461`, `#2932`.
  - Live A/B against `daily-cloudcode-pa` proved the header is the trigger: the identical envelope 403s with `x-goog-user-project: aicode-consumers` and passes the project gate without it (then resolves by model name). Google treats the header as "bill/attribute to this project" and enforces `serviceusage.services.use`, which the shared free-tier project denies to third-party OAuth callers. The project still travels in the body envelope's `project` field.
  - Verified end-to-end on a live AI Pro connection: `gemini-3.8-flash-high` returns HTTP 200 without the header. Same approach as `opencode-antigravity-auth`, which strips this header to prevent 403 auth/license conflicts.
  - Note: the `(tier)` suffix in registry `upstreamModelId` values (e.g. `gemini-3.8-flash-high(high)`) never reaches the wire — `chatCore.js` strips it via `stripThinkingSuffix` and conveys the tier as `thinkingLevel`, matching the exact model IDs returned by live `fetchAvailableModels`. No registry change needed.

## [0.7.0] - 2026-09-17

### Added / Fixed

#### Dependency Security Patches
- **chore(deps): patch 4 advisories reported against the dependency tree (0 remaining)**
  - `next` `^16.1.6` → `^16.3.5` (with `@next/third-parties` and `eslint-config-next` pinned to the same line), clearing both critical Next.js advisories (GHSA-p293-qw3h-jr36, GHSA-2xp9-vwfh-vxw4).
  - Transitive high-severity fixes applied through `overrides`: `sharp` `^0.35.4` and `js-yaml` `^4.3.2` (staying on the 4.x line so no consumer breaks on the 5.x API change).
  - Verified: `npm audit` reports 0 vulnerabilities at every severity; `gitbook/` and `tests/` workspaces already audit clean.
- **chore(ci): refresh pinned GitHub Actions to current majors**
  - `actions/checkout@v7`, `actions/setup-node@v7`, `softprops/action-gh-release@v3`, `docker/setup-buildx-action@v4`, `docker/login-action@v4`, `docker/metadata-action@v6`, `docker/build-push-action@v7`, `peter-evans/dockerhub-description@v5`.
  - The release job now publishes the curated `RELEASE_NOTES_v0.7.0.md` as the release body instead of auto-generating notes from commit subjects.

#### Gemini & Antigravity Resilience
- **fix(translator): harden Gemini thought signatures against truncation and stop cascading account locks on 400**
  - Added `isValidBase64` validation for thought signatures before forwarding to Google Cloud Code / Antigravity.
  - Implemented in-memory signature recovery cache (`signatureCache`) to handle client-side `tool_call_id` truncation (e.g. 60/64 character limits in SDKs/agents).
  - Safe fallback to `DEFAULT_THINKING_AG_SIGNATURE` on truncated or invalid signatures, preventing Google API 400 Base64 decoding errors.
  - Prevented unhandled client payload errors (400, 422) from triggering account fallback and locking out healthy accounts across the pool.
- **fix(gemini): expand shorthand string subschemas and isolate schema maps in tool declarations (#3999)**
  - Expanded shorthand string subschemas (e.g. `{ value: 'object' }`) into proper Schema objects with required placeholders.
  - Protected schema maps (`properties`, `patternProperties`, `$defs`, `definitions`) from recursive mutation when tools declare properties named `properties` or `items`.
- **fix(translator): preserve all system messages in OpenAI -> Gemini request translation (#3972)**
  - Collected multiple system messages as parts under `systemInstruction` instead of silently overwriting with the last one.
- **fix(antigravity): ensure maxOutputTokens > thinkingBudget and inject thinkingConfig (#3979)**
  - Ensured `maxOutputTokens` strictly exceeds `thinkingBudget` and injected `thinkingConfig` into `generationConfig` to prevent Google Cloud Code 400 `INVALID_ARGUMENT`.
- **fix(antigravity): omit requestType=agent, strip telemetry, and normalize harness tags (#3986, #3987)**
  - Omitted `requestType: 'agent'` to prevent Google Cloud Code from triggering separate agent quota bucket and false 429 RESOURCE_EXHAUSTED.
  - Normalized competing harness tags (`<system-conventions>`, `<critical>`, Oh My Pi) in system instructions.
  - Stripped `used_claude` telemetry flags before forwarding upstream.
  - Injected `x-goog-user-project` in headers when projectId is present.
- **fix(translator): support IMAGE and DOCUMENT blocks for Antigravity Claude envelope (#3968)**
  - Converted `CLAUDE_BLOCK.DOCUMENT` to `OPENAI_BLOCK.FILE` in `claudeToOpenAIRequest`.
  - Forwarded `CLAUDE_BLOCK.IMAGE` and `DOCUMENT` as `inlineData` in `wrapInCloudCodeEnvelopeForClaude` to unblock vision and PDF reading on Antigravity Claude models.

#### Proxy & Security Hardening
- **fix(proxy): forward strictProxy flag to prevent direct bypass on chat routes (#4007)**
  - Propagated `strictProxy` through `auth.js`, `chatCore.js`, `chat.js`, `tokenRefresh.js`, and `quotaAutoPing.js` so proxy pools configured with `strictProxy: true` fail closed instead of leaking the operator's real IP to upstreams.
- **fix(providers): surface underlying DNS, timeout, and OAuth error details during test connection (#4015)**
  - Surfaced descriptive error message and OAuth error detail on connection test failure instead of masking with static generic labels.
- **fix(mitm): guarantee hosts cleanup on shutdown/crash and guard tool DNS restore (#4014)**
  - Cleaned all MITM tool hosts from system hosts file on CLI shutdown, process exit, and PID file cleanup.
  - Added hosts file cleanup on uncaughtException, exit, and EADDRINUSE in `mitm/server.js`.
  - Guarded `restoreToolDNS` to verify MITM server is running before attempting restoration, preventing `127.0.0.1:443` connection refused errors in official IDE extensions.

#### Video & Multi-Model Account Isolation
- **fix(video): scope video polling failure lock to __video__ and ignore 404 (#4009)**
  - Scoped `handleVideoGet` failure locks to `__video__` instead of `null` (preventing account-wide `modelLock___all` that takes down chat models like Grok).
  - Ignored 404 client errors on dead or expired video request IDs.

#### Token Refresh & OAuth Lifecycle
- **fix(oauth): parse numeric epoch expiresAt so imported connections still refresh (#4000)**
  - Accepted numeric epoch strings in `parseTimeMs` and normalized them in `normalizeExpiresAt`, preventing imported connections from silently skipping proactive and background token refresh sweeps.

#### Stream Handling & Usage Analytics
- **fix(stream): stop blocking Ollama upstream's NDJSON as a non-SSE body (#3985)**
  - Allowed `application/x-ndjson` for Ollama-format upstreams in `handleStreamingResponse` while continuing to block HTML/text error pages.
- **fix(stream): recognize delta.reasoning in SSE-to-JSON aggregation to prevent non-streaming 500 (#3796)**
  - Accumulated `delta.reasoning` alongside `delta.reasoning_content` in `parseSSEToOpenAIResponse` and `nonStreamingHandler.js`, preventing reasoning-heavy models (e.g. GLM, DeepSeek) from triggering false 500 empty response errors in non-streaming mode.
- **fix(claude): surface prompt-cache reads to chat/completions clients and stop double-counting in usage logs (#3984)**
  - Recorded `state.usage` in canonical OpenAI format (`prompt_tokens` + `cached_tokens` + `prompt_tokens_details`).
  - Fixed `canonicalizeUsage` double-counting cached tokens in usage logs.
- **fix(commandcode): record prompt-cache reads and reasoning tokens in usage extractor (#4025)**
  - Passed `cachedTokens` and `reasoningTokens` through as details in CommandCode `USAGE_EXTRACTORS` without double-counting `inputTokens`.
  - Enables prompt-cache pricing rates for CommandCode models instead of billing cache reads at full input cost.

#### Tool Schema Compatibility
- **fix(codex): strip Unicode-property tool schema patterns Codex rejects (#3922)**
  - Added copy-on-write `stripCodexUnsupportedPatterns` to strip `\p{...}` patterns that Codex's regex validator rejects with 400.
- **fix(kiro): never send top-level systemPrompt to prevent 400 REQUEST_BODY_INVALID (#3641)**
  - Appended repair instructions and RTK system prompts to user turn content instead of writing top-level `systemPrompt`.

#### Model Capabilities & Custom Models
- **fix(deepseek): register canonical deepseek-flash id, vision capabilities, and scope capacity adapter pools (#3994, #3995)**
  - Added `deepseek-flash` and updated `deepseek-v4-flash` in `MODEL_CAPABILITIES` with 1M context, 384k output, vision + reasoning.
  - Registered `deepseek-flash` in `deepseek.js` registry and pointed legacy IDs to upstreamModelId `deepseek-flash`.
  - Scoped `getCapacityAdapterModels` by `requiredCapabilities` to prevent unrelated pools (e.g. empty audio pool) from injecting models into vision requests.
- **fix(capabilities): honour operator-declared caps on custom models (#3974)**
  - Layered operator-declared capabilities (`caps`) over inferred capabilities in `/v1/models` and `chatCore.js` modality stripping.
  - Prevents hand-declared vision-capable custom models from having images stripped before upstream dispatch.

#### Dashboard & UI Integrity
- **fix(oauth): automatically use the public dashboard domain for compatible provider callbacks (#4054)**
  - Authorization-code providers that accept web callbacks (`claude`, `cline`, `clinepass`, `gitlab`, `iflow`, `kimchi`) now return to `${window.location.origin}/callback` when the dashboard is opened through an HTTPS tunnel, reverse proxy, custom domain, or subdomain. The popup then completes through same-origin `postMessage`/BroadcastChannel without manual URL rewriting.
  - Installed-app providers keep their required loopback callbacks (`antigravity`/`gemini-cli` and similar); Codex and xAI keep their fixed ports. These providers retain the manual-paste/proxy fallback because replacing a registered loopback callback with an arbitrary domain would cause upstream `redirect_uri_mismatch`.
  - Added a server-side same-origin/loopback redirect guard for both authorize and exchange endpoints. Hardened callback `postMessage` validation with strict URL/hostname checks plus popup source validation (no substring trust such as `localhost.attacker.example`).
  - Test: `tests/unit/oauth-public-callback.test.js` (12/12: public domains/subdomains/ports, fixed loopback providers, installed-app fallback, strict message origins, server redirect validation).
- **fix(auth): hide the default-password hint once a custom password is set**
  - `/api/auth/status` now reports `usesDefaultPassword` (no stored hash AND no real `INITIAL_PASSWORD` env — shared helper in `dashboardSession.js`). The login page renders the `12345678` hint only when that flag is true, so rotated passwords no longer advertise the default; fetch failures default to hidden (fail-closed).
  - Test: `tests/unit/auth-status.test.js` extended (route flag matrix + real-helper env matrix).
- **fix(dashboard): reset credential modals on close so reopened forms start clean (#4026)**
  - Reset form states and validation results on close in `AddApiKeyModal`, `AddCompatibleModal`, `ConnectionsCard`, `CursorAuthModal`, and `KiroAuthModal`.
  - Fixed Kiro CLI proxy modal not closing on import completion (`import-cli-proxy`).

#### Auth, Providers & Usage Fixes
- **fix(security): honor REQUIRE_API_KEY env on all /v1 enforcement points (#2834)**
  - The variable was documented in README/`.env.example` as enforcing Bearer keys on `/v1/*` for internet-exposed deploys, but no runtime code read it — operators got neither enforcement nor warning on services holding provider OAuth tokens.
  - New `isApiKeyRequired(settings)` helper (`settingsRepo.js`, re-exported via DB barrel + `localDb` shim): dashboard setting OR env `=== "true"`. One-way by design — the env var can only turn enforcement ON, never off. Wired into all 9 enforcement points (chat, fetch, search, embeddings, tts, stt, video, image, v1beta models route) plus a clarifying `.env.example` comment.
  - Test: `tests/unit/require-api-key-env.test.js` (5/5: setting×env matrix, exact-`"true"` matching, barrel exports).
- **fix(observability): record in-stream upstream failures instead of success (#4104)**
  - An upstream can end an HTTP-200 stream with a failure inside the event body (Responses `response.failed` / `error` event). Completion logging never inspected the terminal event, so `requestDetails`/dashboard showed `success` with billed-looking usage for failed requests.
  - `stream.js` now tracks failed terminal events in passthrough and translated Responses streams and passes `{ failed, error }` through `onStreamComplete`; `buildOnStreamComplete` writes `status: "failed"` with the upstream message in `response.error` (abort path and clean-success path unchanged).
  - Test: `tests/unit/stream-failure-status.test.js` (5/5: passthrough failed/completed meta, translated Responses.failed, failed vs success record shape).
  - Audit notes (no action needed): tunnel/operational-endpoint auth is covered by `dashboardGuard` LOCAL_ONLY + dual-auth gates; default-password remote gate is enforced at login; request payloads are hard-redacted so the #2472-class log-bloat OOM cannot occur; pending-request counters self-clean with timeout reset.
- **fix(auth): set 24h maxAge on dashboard session cookie**
  - `setDashboardAuthCookie` now sets `maxAge` via `SESSION_MAX_AGE_SEC` (86400s), matching the JWT `exp` (`createDashboardAuthToken` already used 24h). Previously the cookie was session-scoped while the token expired, causing silent auth drops on browser restore.
- **fix(providers): clear stale locks after validation (#3830)**
  - `resetHealthStateOnActivation` in `connectionsRepo.js` clears `modelLock_*`, `backoffLevel`, `rateLimitedUntil`, and `errorCode` whenever a connection is marked `active` after successful validation or OAuth re-login, so recovered accounts stop being routed around forever.
- **fix(usage): parse Fable weekly limit from limits[] instead of fabricating a row (#3847)**
  - `getClaudeUsage` reads `weekly_scoped` entries in `data.limits[]` (`scope.model.display_name` + `percent`) for model-scoped windows like Fable. No limits entry means no row — never fabricates a 100% quota row.
- **fix(tools): scope Claude tool type defaulting to gateways that need it (#3905)**
  - `type: "custom"` default now runs only when the provider declares the `requireClaudeToolType` quirk (MiniMax, MiniMax-CN). DeepSeek's Anthropic-compatible endpoint rejects `custom` with 400, which previously surfaced as a persistent 503 on every Claude-format request routed there — now restored to the legacy typeless shape.
  - Test: `tests/translator/bugs-3905-deepseek-tool-type.test.js` (3/3 passed).
- **fix(claude): cap re-anchored cache_control at the 4-marker budget and keep single-object content turns**
  - `anchorClaudeCache` normalizes bare-object content, strips `cache_control` from `defer_loading` tools first, pins the 1h head anchors (last system block + last cacheable tool), then trims over-budget bodies to 4 markers. Previously a spent budget produced a 5th marker that 400s non-retryably and the failure path retried the same malformed body across the pool until every account locked.
  - `convertClaudeMessage` (claude-to-openai) normalizes single-block-object content before the role branch so bare-object system turns are no longer dropped.
  - `hasValidContent` keeps single-object content turns.
- **chore(baseline): sync providers snapshot to centralized Claude fingerprint 2.1.258**
  - `providers-baseline.json` still expected `claude-cli/2.1.257` while `open-sse/config/clientVersions.js` already shipped 2.1.258 — one-line sync, `verify-providers.mjs` green again (81 providers). Alias and OAuth baselines verified unchanged.

#### Client Fingerprint Refresh (all versions re-verified 2026-09-17 against first-party sources)
- **chore(versions): bump all client fingerprints to current stable**
  - `open-sse/config/clientVersions.js` (single source — registry UA, image `Version` header, connection-test headers, and billing header all derive from it; audit found no hardcoded versions left in `open-sse/`/`src/`/`cli/`):
  - Claude Code 2.1.258 → **2.1.274** (anthropics/claude-code GitHub release, published Sep 17; stays inside the allowed-range gate — outdated clients get hard 400s on new models).
  - Codex CLI 0.149.1 → **0.154.0** (npm `latest`).
  - Gemini CLI 0.56.0 → **0.60.0** (npm `latest`; core still pins `@google/genai@1.30.0` exact at v0.60.0, so the `apiClient` pair is unchanged).
  - Kiro IDE 1.0.337 → **1.0.437**, CLI 2.19.1 → **2.21.0** (kiro.dev/changelog, Sep 1).
  - Antigravity IDE 2.11.0 → **2.12.2** (antigravity.google/changelog, Sep 3; CLI line now 1.1.25).
  - VSCode 1.134.0 → **1.137.0**, copilot-chat 0.63.0 → **0.65.0** (pair verified from `extensions/copilot/package.json` at vscode tag `1.137.0`, released Sep 9).
  - Trae 3.5.87 → **3.5.91** (trae docs, Aug 19 hotfix range 3.5.89–3.5.91).
  - CodeBuddy 2.138.0 → **2.151.0** (npm `@tencent-ai/codebuddy-code` latest).
  - Grok Build 1.0.5 → **1.0.34** (`https://x.ai/cli/stable` channel pointer; pager/shell UA assumed to track the CLI release train — re-capture HAR if Grok 400s appear).
  - Kimchi 1.0.3 → **1.1.23** (getkimchi/kimchi GitHub latest, Sep 16; note upstream added a real model-deprecation protocol in 1.1.x — watch for server-side model retirements).
  - Zed 1.16.2 → **1.18.1** (stable channel, Sep 4).
  - Fingerprint policy: every spoofed version is a real, currently-supported public release (never fabricate future versions); one constant per client so registry, image, test, and billing headers cannot drift apart.
  - Tests/baselines: `claude-cloaking` + `claude-header-forwarding` expectations bumped; `golden-url-header` snapshots regenerated (version-strings only: claude/codebuddy/grok/kimchi); `providers-baseline.json` synced (codex/gemini/claude/antigravity/copilot/kiro/codebuddy/kimchi/grok UAs); alias + OAuth baselines green.

#### Antigravity Location-Gate Hardening
- **fix(antigravity): stable fallback project id per connection (stop random id per request)**
  - `transformRequest` fell back to `this.generateProjectId()` — a NEW random id on every request — whenever a connection had no stored `projectId`. Google evaluates quota/eligibility per project, so a rotating id looks abusive and breaks project-scoped checks.
  - Now via `resolveAntigravityProjectId`: a provisioned `projectId` always wins; the fallback is ONE stable id per connection identity (bounded in-memory cache, `MAX_STABLE_PROJECTS = 500`).
  - Test: `tests/unit/antigravity-project-stability.test.js` (7/7).
- **fix(error): actionable hint for Google "User location is not supported"**
  - This 400 `FAILED_PRECONDITION` is decided by Google from the server's egress IP region (the Antigravity free tier enforces its own regional allowlist) — retrying or reshaping the payload cannot help. `withLocationGateHint` (`open-sse/utils/error.js`, applied on both `parseUpstreamError` paths) appends remediation steps to the error message delivered to clients.
  - The hint avoids `ERROR_RULES` trigger phrases, so the fail-fast classification holds: no fallback, no cooldown, accounts stay safe. Test: `tests/unit/error-location-hint.test.js` (7/7, including classification guard).
- **docs: `docs/antigravity-location-error.md`** — root cause, evidence (official clients affected; Germany/Slovakia/Vietnam/Indonesia reporters; Gemini-only outage), isolation ladder (run the official CLI on the same machine), workarounds (per-connection proxy egress in SG/US, Claude models, disable TUN/IPv6), and what cannot be fixed client-side.

#### New-Model Fixes
- **fix(thinking): never emit `reasoning_effort:"none"` to upstreams that reject it (#4031, gpt-6-astra)**
  - Root cause: a provider-level thinking default (or an explicit client `"none"`) was written verbatim to the OpenAI wire, but the Astra upstream only accepts low/medium/high — so every tools request failed with 400.
  - `*gpt-6-astra*` now declares `thinkingCanDisable:false` (same pattern as Fable 5.1); the `openai` branch of `thinkingUnified.js` omits the field when `none` meets a model that cannot disable (upstream default applies) — same precedent as the `tokenrouter` branch. Models that can disable (e.g. gpt-5) still receive explicit `"none"`, unchanged.
  - Test: `tests/translator/bugs-4031-astra-reasoning-effort.test.js` (6/6: omit on none/suffix/injected, low-medium-high passthrough, canDisable guard).
  - Note: native `/v1/responses` proxying (#4031 §3) is a separate architectural feature and out of scope — with this fix the chat/completions path goes out clean, without any value the upstream rejects.
- **feat(cline): expose `cline-free/muse-spark-1.3-contributor` (#3946)**
  - The Cline Free catalog model was missing from the `cline` provider list, so it could not be selected or connection-tested — added to `registry/cline.js` with an exact caps entry (vision + reasoning, OpenAI format, 1M context / 131k output, same profile as the OpenCode Free variant).
  - Test: `tests/unit/cline-muse-spark-13.test.js` (3/3: registry listing, caps resolution, profile parity).
  - Note: the 401 "use latest version of Cline" half of the issue is an upstream entitlement gate that cannot be verified without live credentials — the ZenRouter UA is deliberately not spoofed as Cline (fabricated client versions risk account flags, against fingerprint policy).
- **fix(opencode): compliant Zen identity headers for free-tier models (#4101)**
  - The backend gates free-tier calls on client identity: bare `User-Agent: opencode` and non-canonical `x-opencode-session` values fail with 403 FreeTierError. `OPENCODE_UA` is now `opencode/1.18.31` (real release, above the 1.17.0 minimum); sessions are minted as `ses_` + 12 hex timestamp digits + 14 Base62 chars, with real client sessions passed through byte-identical and derived ids mapped once to a stable canonical value (no per-request churn against per-session quota accounting).
  - `x-opencode-request` is deterministic per turn (session + last user message hash, same `msg_` shape) instead of random per request.
  - Test: `tests/unit/opencode-zen-identity.test.js` (7/7: format, passthrough, per-identity stability, downstream preservation).
- **fix(antigravity): keep inlineData on image-model requests; forward all input images (#4112)**
  - The image branch rebuilt contents text-only, silently degrading edits to text-to-image; the image handler forwarded only `images[0]`. Now `inlineData`/`inline_data` parts are preserved (normalized to camelCase) and every entry of `images[]` is forwarded. `gemini-3.1-flash-image` advertises `edit` + `multiImage`.
  - Test: 2 new cases in `tests/translator/bugs-antigravity.test.js` (camelCase + snake_case).
- **fix(kiro): preserve underscores in tool names and restore originals on response (#4113)**
  - `uniqueName` no longer collapses `__` (so `mcp__server__tool` reaches Kiro intact); request translators attach a `_toolNameMap` reverse map when sanitizing/deduping, and response translators restore the client-original name (streaming via state, non-streaming via payload map, plus the existing decloak layer).
  - Test: `tests/translator/kiro-tool-name-roundtrip.test.js` (6/6).
- **fix(kiro): neutral placeholder for tool-result-only turns (#4108)**
  - Empty user turns carrying only tool results were filled with literal `"continue"`, which models answer as a new instruction and drop the in-progress task. Now `kiroEmptyUserContent()` emits `"Tool results provided."` when tool results are present (genuinely empty turns keep `"continue"`, which Kiro requires over empty content).
  - Test: `tests/unit/kiro-tool-result-placeholder.test.js` (5/5); golden `OpenAI → Kiro` snapshot refreshed (1-line placeholder diff).
- **fix(responses): repair missing `call_id` instead of exhausting every strict upstream (#4091)**
  - Responses `function_call_output` / `custom_tool_call_output` items without `call_id` previously serialized as `role:"tool"` without `tool_call_id`; strict providers rejected the entire request with 400 and a combo could fail every member. Both Responses converters now queue pending calls and pair missing outputs in order; calls missing their own id receive deterministic ids; true orphan outputs are dropped; chat-style orphan tool items are downgraded to user context.
  - `ensureToolCallIds` now also repairs an absent tool-message id by pairing the oldest unanswered assistant call (or minting a deterministic fallback).
  - Test: `tests/unit/openai-responses-missing-tool-call-id.test.js` (8/8: missing/both-missing ids, parallel order, true orphan, custom tools, duplicate converter, chat repair/downgrade).
- Verified: focused OAuth/model/translator tests 53/53 passed; full vitest suite 2509 passed / 0 failed, eslint clean on all touched files.

## [0.6.1] - 2026-09-07

### Added / Fixed

#### Security & Stability Hotfixes
- **fix(security): allow cdn.jsdelivr.net in CSP for Monaco Editor on translator page**
  - Added `https://cdn.jsdelivr.net` to `script-src`, `style-src`, `font-src`, and `connect-src` in `next.config.mjs` Content Security Policy, resolving Monaco Editor load blockage and unhandled runtime exceptions on `/dashboard/translator`.
- **fix(ui): defensive string handling in model & combo search filter**
  - Safely handle models and combos with undefined or missing `name` in `ModelSelectModal.js`, preventing `TypeError: can't access property "toLowerCase", t.name is undefined` and `localeCompare` crashes during search and sorting.

#### 9Router critical backports (#3782, #3784, #3764, #3786, #3833)
- **fix(security,translator,dashboard): backport 5 critical 9router fixes**
  - SSRF guard on `POST /api/cli-tools/cowork-mcp-tools` for remote callers (`assertPublicUrl`, local-host self-hosted MCP keeps working).
  - `injectReasoningContent` passes non-array `messages` through for upstream 400 instead of unhandled 500.
  - `ensureToolCallIds` / `generateToolCallId` skip null entries and coerce non-string tool names.
  - `claude-adaptive` maps `auto` effort to `high` instead of writing literal `auto` into `output_config` (400 + account backoff).
  - Concurrent per-model Test buttons via `testingModelIds` Set on `ModelsCard` + `CompatibleModelsSection`.
  - Tests: `tests/unit/cowork-mcp-ssrf-guard.test.js`, `tests/unit/translator-toolcall-null-guards.test.js`, expanded `thinking-unified` + `reasoningContentInjector` suites. Full suite 2352 passed, build clean.

#### GPT-6 Astra official mapping
- **feat(models): add GPT-6 Astra official mapping**
  - `*gpt-6-astra*` / `*gpt-6*` capability pattern: 1050000 ctx, 128000 out, vision+reasoning+search, openai thinking format.
  - Pricing exact + patterns at official 10/50 rates (cached 1, cache_creation 12.5).
  - Test: official limits asserted across codex/openai/luo aliases in `tests/unit/capabilities.test.js`.

#### ESLint zero-errors across the repo
- **fix(lint): zero eslint errors/warnings in shared components, dashboards, and data modules**
  - Async dashboard loaders converted to cancelled-IIFE effects with unmount guards (fixes `set-state-in-effect` cascading-render risk in ~40 components).
  - React-compiler violations fixed: used-before-declared loaders moved up, impure calls memoized, ref reads moved out of render.
  - `<img>` migrated to `next/image`, entities escaped, `exhaustive-deps` completed.
  - `import/no-anonymous-default-export` scoped off for `open-sse/**` + `src/lib/**` (single-descriptor modules by design); cli build output ignored; 3 stale disables removed.
  - Verified: `npx eslint` 0 errors, 2352 tests passed, `npm run build` clean.

#### Database fail-closed on corruption (#3817)
- **fix(db): fail closed before migrating corrupted databases**
  - `PRAGMA quick_check` integrity gate in `runMigrationOnce`; `DatabaseCorruptionError` stops boot before schema mutation or backup pruning, driver chain never falls through.
  - Recovery stays manual with backup candidates under `${DATA_DIR}/db/backups`.
  - Tests: `tests/unit/db-integrity-safety.test.js` 2/2 passed. Docs: integrity gate in `docs/ARCHITECTURE.md`.

#### Combo visibility + cache budget lock
- **fix(dashboard): show combos on every media kind page, lock cache budget**
  - `COMBO_KINDS` enabled for embedding/image/imageToText/tts/stt/video/music so kind-tagged combos stop vanishing (fixes #3787).
  - Test: `anchorClaudeCache` re-anchor counted at max 3 markers, never exceeding the Anthropic 4-marker budget (#3795 verified already-safe).

## [0.6.0] - 2026-09-03

### Added / Fixed

#### Security / Dependabot Vulnerabilities Resolution (51 Vulnerabilities Resolved)
- **fix(security): resolve 51 Dependabot alerts by updating gitbook Next.js and overriding transitive dompurify and qs**
  - Updated `next` to `^16.3.2` in `gitbook/package.json`, resolving 31 vulnerabilities (including all 13 High severity CVEs in older Next.js 16.1.1).
  - Added npm overrides in root `package.json` for `dompurify` (`^3.4.14`) and `qs` (`^6.16.0`), eliminating 18 `dompurify` XSS/bypass vulnerabilities and 2 `qs` DoS/array-limit bypass vulnerabilities.
  - Achieved `0 vulnerabilities` on both root and `gitbook` `npm audit` reports.

#### Dashboard UI/UX, Theme Flash & Indonesian Localization (#925cb4aad, #831001c32, #c24a85427, #a58902e4a)
- **feat(ui): pool theme pre-hydration script, connections scroll container, CLI key presets, and complete Indonesian localization**
  - Added pre-hydration inline script in `<head>` of `src/app/layout.js` to inspect `localStorage.getItem("theme")` and immediately apply `.dark` to `documentElement` before the browser performs first paint, eliminating reload white flash.
  - Constrained provider connection list height with `max-h-[500px] overflow-y-auto pr-1` in `src/app/(dashboard)/dashboard/providers/[id]/page.js` and `ConnectionsCard.js`, preventing unbounded vertical growth when managing dozens of provider accounts.
  - Extended CLI tool endpoint presets store in `cliEndpointPresets.js` to support saving, deleting, and naming custom API key presets across tools; updated `ApiKeySelect.js` to allow saving custom keys directly into named presets and restored keys from tool config.
  - Completed Indonesian localization (`public/i18n/literals/id.json`) to 1,450 translated literals while strictly sanitizing and enforcing ZenRouter branding (`ZenRouter`, `sk_zenrouter`, and clean CLI instructions).
  - Added unit test suite in `tests/unit/cli-endpoint-presets.test.js` covering endpoint and key preset stores.

#### Provider Catalog, Web Fetch & Missing Assets (#44e4b80bb, #e0ffc7e2a, #6efb97904)
- **feat(providers): pool Ollama Cloud web fetch, dead opencode model filter, and missing icons**
  - Added Ollama Cloud as a full `webFetch` provider in `open-sse/handlers/fetch/index.js` and `open-sse/providers/registry/ollama.js`, supporting markdown extraction, page titles, and discovered link harvesting via `https://ollama.com/api/web_fetch`.
  - Scoped web fetch provider failures using `webfetch:<providerId>` lock keys in `src/sse/handlers/fetch.js`, ensuring fetch quota or timeout errors never take account credentials offline for LLM chat requests.
  - Filtered unavailable `deepseek-v4-flash-free` from OpenCode suggested free models in `src/app/api/providers/suggested-models/filters.js` to avoid offering dead model choices to users.
  - Added pricing entry for `z-ai/glm-5.3-free` in `open-sse/providers/pricing.js`.
  - Added missing 128x128 provider icons in `public/providers/` for `alims-intl.png`, `alitp-intl.png`, `fish-audio.png`, and `selfhosted-*` services to eliminate 404 images on the dashboard.
  - Added unit test suites in `tests/unit/ollama-web-fetch-provider.test.js` and `tests/unit/suggested-models-filters.test.js`, and expanded tests in `tests/unit/fetch-success-clears-account.test.js`.

#### Claude & Routing Integrity / Foreign Server Tool Dropping, 1M Context Marker & Adaptive Thinking (#3685, #3690, #3692, #3718)
- **fix(routing): pool Claude foreign tool sanitizing, 1M context marker, and OpenAI-wire thinking (fixes #3685, #3690, #3692, #3718)**
  - Dropped foreign `server_tool_use` blocks with non-Anthropic IDs (e.g. `call_` from GLM/OpenAI) and their paired `tool_result` / `web_search_tool_result` blocks in `open-sse/translator/formats/claude.js`, preventing HTTP 400 session poisoning in multi-provider combos.
  - Stripped empty text blocks and pruned empty messages leftover after foreign tool filtering to adhere to Anthropic Messages API validation rules.
  - Updated `open-sse/translator/concerns/assistantPrefillPolicy.js` to recognize `server_tool_use` blocks so valid trailing server tool calls are not erroneously discarded as empty text prefills.
  - Added `open-sse/utils/modelMarkers.js` with `stripModelContextMarker` to strip the `[1m]` suffix Claude Code appends during 1M context beta before model routing in `src/sse/handlers/chat.js`.
  - Bumped `CLAUDE_CODE_VERSION` to `2.1.258` in `open-sse/config/clientVersions.js` to support the latest Claude Code capabilities and Fable 5.1 model fingerprinting.
  - Declared `claude-fable-5-1` in `open-sse/providers/capabilities.js` with `thinkingCanDisable: false` and adjusted `claude-adaptive` handling in `open-sse/translator/concerns/thinkingUnified.js` to pass `output_config.effort` directly without redundant `thinking` blocks.
  - Introduced `NATIVE_ONLY_FORMATS` in `open-sse/translator/concerns/thinkingUnified.js` to ensure models with native thinking formats (Gemini, Claude) always resolve to `openai` (`reasoning_effort`) when routed over OpenAI-compatible endpoints.
  - Added unit test suites in `tests/unit/claude-foreign-server-tool-use.test.js` and `tests/unit/model-context-marker.test.js`, and expanded tests in `tests/translator/thinking-unified.test.js`, `tests/unit/capabilities.test.js`, and `tests/unit/claude-cloaking.test.js`.

#### Gemini & Antigravity / Function Response Protobuf Struct Wrapping (#3318)
- **fix(translator): wrap JSON array tool responses into Struct object for Gemini (fixes #3318)**
  - Wrapped JSON array tool responses into `{ result: [...] }` in `open-sse/translator/request/openai-to-gemini.js` so `functionResponse.response` is always a `google.protobuf.Struct` object, eliminating `INVALID_ARGUMENT: Proto field is not repeating, cannot start list`.
  - Passed JSON object responses directly without redundant double-wrapping in `{ result: { ... } }`.
  - Preserved empty string tool responses as `{ result: "" }` instead of dropping them during boolean truthiness check.
  - Added unit test suite in `tests/unit/gemini-function-response-struct.test.js`.

#### Tool Calling & Function Limits / Tool Name Length Compression (#3622, PR #3637)
- **fix(translator): compress tool names > 64 chars to prevent Gemini/Vertex/OpenAI rejection (fixes #3622)**
  - Added `open-sse/utils/toolCompressor.js` with `compressToolNames`, compressing tool names longer than 64 characters to a 55-character prefix with an 8-character MD5 hash suffix to guarantee uniqueness without prefix collision.
  - Rewrote tool declarations, message history (`tool_use`, `tool_calls`, `tool` response), and `tool_choice` across Claude and OpenAI request payloads.
  - Added `decloakOpenAIChunk` to restore compressed tool names back to their original full client names on both streaming SSE deltas and non-streaming response completions.
  - Added unit test suite in `tests/unit/tool-name-compression-3622.test.js`.

#### Search & SSRF / SearXNG Docker Internal Routing (#3756)
- **fix(search): allow admin-configured internal SearXNG and Ollama search in Docker (fixes #3756)**
  - Differentiated admin-configured base URLs (`SEARXNG_URL` on Docker network `searxng:8080` or loopback) from untrusted client overrides in `open-sse/handlers/search/index.js`.
  - Bypassed private-IP blocking of `fetchPublic` only when no client-supplied `providerOptions.baseUrl` is present, allowing standard Docker sibling container deployments to function without 502 errors.
  - Retained strict `fetchPublic` SSRF validation on any client-provided baseUrl overrides.
  - Added unit test suite in `tests/unit/search-searxng-ssrf-3756.test.js`.

#### Models API / Single Model Lookup Route (#3588, upstream 5caa72f5f)
- **fix(models): replace single-segment route with catch-all for single model lookup (fixes #3588)**
  - Replaced `src/app/api/v1/models/[kind]` with catch-all `src/app/api/v1/models/[...model]/route.js` to correctly match provider-prefixed IDs containing slashes (e.g. `cc/claude-sonnet-5`, `openai/gpt-4o`).
  - Preserved capability filtering routes (`/v1/models/image`, `/v1/models/web`, etc.) while returning OpenAI-compatible model objects or `404 model_not_found` for individual model queries.
  - Added unit test suite in `tests/unit/v1-model-lookup-3588.test.js`.

#### Server Stability & CLI Crash Recovery (#3755, #3743)
- **fix(cli,server): safely disable MITM in SQLite and JSON on repeated crash (fixes #3755)**
  - Added `disableMitmInDatabase` in `cli/cli.js` supporting both SQLite `data.sqlite` (`node:sqlite` / `better-sqlite3`) and legacy `db.json`, preventing infinite restart crash loops when upgrading from 0.5.55.
  - Set `ZENROUTER_DISABLE_MITM=1` and honored it in `src/shared/services/initializeApp.js` during emergency recovery.
  - Always surfaced `crashLog` to console on maximum restarts to provide immediate diagnostic visibility.
  - Added unit test suite in `tests/unit/cli-restart-mitm-3755.test.js`.
- **fix(gemini): convert `prefixItems` and ensure array items in schema sanitizer (fixes #3743)**
  - Added `convertPrefixItems` to map tuple parameter definitions to `items` before keyword removal in `open-sse/translator/formats/gemini.js`.
  - Added `ensureArrayItems` to guarantee every `type: "array"` schema defines an `items` field, preventing Gemini API rejection (`400 INVALID_ARGUMENT: Cannot find field items`).
  - Added regression test cases in `tests/unit/gemini-mcp-schema-cleaner-2884.test.js`.

#### Dashboard & Models / Custom Capabilities on Custom OAI & Compatible Nodes (#3752, upstream 38f031f4c)
- **feat(models): capability toggles, tune button, and upsert for custom and compatible models (fixes #3752)**
  - Added capability toggles (Vision, Reasoning) to `AddCustomModelModal` with whitelist sanitization in `POST /api/models/custom`.
  - Added retroactive capability configuration (`tune` icon button) to `CompatibleModelRow` and `ModelRow`, allowing capabilities on custom OpenAI-compatible, Anthropic-compatible, and default provider models to be customized in-place without deleting and re-adding.
  - Updated `addCustomModel` in `src/lib/db/repos/aliasRepo.js` to perform atomic upsert, merging capability updates with existing metadata.
  - Included custom models with their explicit capability overrides in `GET /api/models`.
  - Added live cache invalidation via `customModelChanged` event in `src/shared/hooks/useModelCaps.js`.
  - Added unit test suite in `tests/unit/custom-model-capabilities-3752.test.js`.

#### Networking & Billing / Bun Client Disconnect Abort (#3559)
- **fix(stream,server): bridge client TCP socket close into ServerResponse on Bun & Node (fixes #3559)**
  - Bridged incoming socket `close` and `aborted` events in `custom-server.js` directly to `res.emit('close')` and `res.destroy()` when the response is unfinished (`!res.writableFinished && !res.writableEnded`).
  - Enables Bun compatibility where `ServerResponse` never natively emits `close`, resolving the defect where client hangup failed to propagate to Next's `request.signal`.
  - Upstream requests are immediately aborted and partial usage recorded, stopping token waste and continuous billing when clients disconnect mid-stream.
  - Added regression test suite in `tests/unit/custom-server-socket.test.js`.

#### Performance pool — L1 caches, zero-mutation stream, models TTL (upstream PR #3629)
- **perf(stream): accumulate content/thinking in chunk arrays** in `open-sse/utils/stream.js` (`contentChunks`/`thinkingChunks` + single `join("")`), cutting per-chunk string GC pressure; split-packet handling kept index-based.
- **perf(db): L1 caches for API keys and connections** in `src/lib/db/repos/apiKeysRepo.js` (`apiKeyCache` + negative cache) and `connectionsRepo.js` (`connectionCache` per filter) with `invalidate*Cache()` on every mutation. Settings keeps Zen's 2s TTL raw cache (better than upstream's unbounded merged cache); usage keeps Zen's object-identity dedup (no field-equality scan, so no `idx_uh_dedup`/schema bump needed).
- **perf(models): 30s TTL + `Cache-Control: public, max-age=30, stale-while-revalidate=60`** in `src/app/api/v1/models/route.js` for agent `/v1/models` polling storms.
- **test:** new `tests/unit/performance-optimizations.test.js` (14 tests, hardened Zen port of upstream's 11 — TTL semantics, negative cache, per-filter isolation, 50-chunk join, object-identity dedup).
- **docs:** `docs/ARCHITECTURE.md` SQLite paths corrected (`data.sqlite`, `usageHistory`/`usageDaily`); `open-sse/AGENTS.md` perf conventions documented.

## [0.5.63] - 2026-09-03

### Fixed

#### OpenAI Models / Max Completion Tokens & Streaming Reasoning (PR #3657, PR #3601)
- **fix(translator): emit `max_completion_tokens` for gpt-5/o-series in *-to-openai request builders (PR #3657)**
  - Hoisted `requiresMaxCompletionTokens` check (`/gpt-5|o[134]-/i`) in `open-sse/translator/formats/maxTokens.js`.
  - Updated `claudeToOpenAIRequest`, `geminiToOpenAIRequest`, and `antigravityToOpenAIRequest` to emit `max_completion_tokens` instead of `max_tokens`, preventing HTTP 400 rejection from OpenAI Chat Completions.
- **fix(stream): keep `delta.reasoning` in streaming passthrough & accumulate thinking (PR #3601)**
  - Extended `hasValuableContent` in `open-sse/utils/streamHelpers.js` to recognize `delta.reasoning`.
  - Accumulated `delta.reasoning` in `totalContentLength` and `accumulatedThinking` in `open-sse/utils/stream.js` so reasoning tokens from providers like Ollama/DeepSeek are neither dropped nor under-counted.

#### Model Patterns & CommandCode / GLM-5.3-Flash & DeepSeek-V4-Vision (PR #3618, Issue #3753)
- **feat(capabilities): update GLM 5.3 context window and add multimodal vision patterns (PR #3618, Issue #3753)**
  - Updated `*glm-5.3*` context window to 1M with 131k output limit, and added multimodal `*glm-5.3-flash*` (vision, video, pdf, thinking) to `open-sse/providers/capabilities.js`.
  - Added `*deepseek-v4*vision*` pattern to declare vision capability for `deepseek-v4-flash-vision-exp`.
  - Added `z-ai/glm-5.3-flash` and `deepseek/deepseek-v4-flash-vision-exp` to `open-sse/providers/registry/commandcode.js`.

#### Tool Calling & Combo Autoswitch / OpenRouter Schema Sanitizer & Tools Detection (PR #3665)
- **fix(tools): normalize OpenRouter function tool schemas and detect tools in combo auto-switch (PR #3665)**
  - Added `open-sse/utils/toolSchemaCompatibility.js` to strip invalid regex `pattern` constraints from tool parameter schemas before OpenRouter dispatch.
  - Added function tool detection in `open-sse/services/combo.js:detectRequiredCapabilities` so combos float tool-capable models first when requests declare function tools.

#### Gemini & Antigravity / MCP Schema Cleaner (#2884, #3743)
- **fix(translator): preserve parameters named `properties` / `title` and strip `prefixItems` for Gemini API**
  - Differentiated JSON schema definition nodes from property name maps (`schema.properties`) by threading `isSchema` context in `removeUnsupportedKeywords` and `ensureObjectType`.
  - Prevented invalid `type: "object"` injection into `schema.properties.type` when tools declare a parameter literally named `properties` (e.g. official Notion MCP tools), and preserved parameters named `title`, `default`, `format`.
  - Added JSON Schema 2020-12 `prefixItems` to `UNSUPPORTED_SCHEMA_CONSTRAINTS` to prevent Gemini rejection on tuple-formatted tools.

#### Kiro / Thinking Protocol (#3641, #3746, #3749)
- **fix(kiro): strip generic top-level thinking fields before dispatch**
  - Stripped `thinking`, `reasoning`, `reasoning_effort`, `thinkingConfig`, `enable_thinking`, `output_config`, and `think` in `KiroExecutor.transformRequest`.
  - Prevents AWS Bedrock / Kiro `400 REQUEST_BODY_INVALID` when non-Claude clients (Responses API or Gemini) send thinking or reasoning parameters to Kiro models.

#### OpenCode / Muse Spark 1.3 & Vision (#3738, #3739)
- **fix(opencode): route Muse Spark 1.3 to Responses API and declare vision capability**
  - Added `muse-spark-1.3-contributor-free` to `RESPONSES_MODELS` and `providerModels.js`, ensuring requests target `/zen/v1/responses` rather than `/chat/completions`.
  - Marked `muse-spark-1.2-contributor-free` and `muse-spark-1.3-contributor-free` with `vision: true` in `PROVIDER_CAPABILITIES` so inline images are not stripped.

#### Claude / Fable 5.1 & Client Spoofing (#3719)
- **feat(claude): support Claude Fable 5.1 and bump spoofed CLI version**
  - Updated `CLAUDE_CODE_VERSION` in `open-sse/config/clientVersions.js` to `2.1.257`.
  - Added `claude-fable-5-1` to `open-sse/providers/registry/claude.js` and `open-sse/providers/pricing.js`.
  - Configured `*claude*fable*` with `thinkingFormat: "claude-adaptive"`.

#### Networking & Proxy / SOCKS5 Warnings (#3744, PR #3745)
- **fix(proxy): suppress undici SOCKS5 ExperimentalWarning and downgrade ProxyFetch fallback logs**
  - Suppressed Node undici `ExperimentalWarning: SOCKS5 proxy support is experimental and subject to change` in `custom-server.js` and `bootstrap.js`.
  - Downgraded `[ProxyFetch] Proxy failed, falling back to direct` logs from `warn` to `debug` in `open-sse/utils/proxyFetch.js` to eliminate log journal spam when direct fallback succeeds.

#### Kiro / MITM Inline Image Forwarding (PR #3734)
- **fix(kiro): forward inline images as OpenAI `image_url` parts in MITM handler**
  - Extracted attached images from `userInputMessage.images` and converted them into OpenAI-compatible `image_url` data URIs with proper MIME mapping in `src/mitm/handlers/kiro.js`.
  - Supported image-only turns and historical turn image preservation.
  - Added `.kiro/` workspace ignore in `.gitignore`.

#### Docker & Standalone / Rate Limit Status (#3712)
- **fix(docker): bundle `node-machine-id` into standalone Docker image and return 503 for rate-limited providers**
  - Explicitly copied `node_modules/node-machine-id` into standalone image in `Dockerfile`, preventing dynamic require runtime failures.
  - Updated `src/sse/handlers/chat.js` to always return `503 Service Unavailable` instead of echoing stale 500 error codes from the database when all accounts are rate-limited.
  - Added `*.tgz` to `.gitignore`.

#### Context & Quota Optimization / Model Context & Remaining-First Selection (#3740, #3750)
- **feat(quota): remaining-first OAuth account selection for Claude and Codex (PR #3740)**
  - Created `src/sse/services/quotaAwareSelection.js` and wired remaining-first account selection into `src/sse/services/auth.js`.
  - Automatically sorts Claude and Codex OAuth accounts by remaining session quota (highest first) before fill-first / round-robin selection.
  - Skips accounts with exhausted blocking (e.g. weekly) quotas and returns `allRateLimited` when all accounts are blocked.
  - Added `quotaAwareSelection`, `quotaCacheTtlMs`, and `quotaAwareProviders` to settings repository and route whitelists.
- **fix(models): propagate context window and max tokens from live catalog and custom models (#3750)**
  - Updated `src/shared/utils/providerLiveModels.js` to preserve `context_length` / `max_completion_tokens` as `capabilities` from upstream `/models` responses.
  - Updated `src/app/api/v1/models/route.js` to propagate `context_length` and `max_completion_tokens` for live models, custom models, and custom combo limits, allowing downstream agents (e.g. CLI tools) to perform accurate compaction.

#### Dashboard UI/UX / Provider Status Filter & Compact Token Display (PR #3704, PR #3747)
- **feat(providers): add connection status filter to providers dashboard (PR #3704)**
  - Added `STATUS_FILTER_OPTIONS`, `getConnectionStatus`, and `matchesStatusFilter` in `src/app/(dashboard)/dashboard/providers/utils.js`.
  - Added client-side status filter dropdown (All / Active / Inactive / No connection) to `src/app/(dashboard)/dashboard/providers/page.js` across OAuth, Free, Free Tier, API Key, and Custom Compatible providers.
  - Always treats `noAuth` free providers as Active rather than "No connection".
- **feat(usage): compact notation for large token counts (>100k) and observability callouts (PR #3747)**
  - Created reusable formatting utilities in `src/shared/utils/format.js` with `fmtCompact` using en-US compact notation (`100K`, `1.5M`, `2B`) for token counts >= 100k.
  - Applied `fmtCompact` with full-count tooltip hover in `OverviewCards.js`, `RecentRequests` in `UsageStats.js`, and `UsageTable.js`.
  - Updated `/api/settings` GET endpoint with `enableRequestLogsDefined` and `observabilityEnabled`.
  - Fixed loading state `colSpan` (7 → 9) in `RequestDetailsTab.js` and surfaced environment vs database settings precedence.
  - Updated snapshot for Claude 2.1.257 User-Agent header in `golden-url-header.test.js`.

## [0.5.60] - 2026-08-30

### Fixed

#### Antigravity & Gemini-CLI / Proxy Support
- **fix(antigravity): pass connection proxy options to GCP project ID discovery and token refresh**
  - Resolved `400 FAILED_PRECONDITION: User location is not supported for the API use` when using proxies with Antigravity / Gemini-CLI models (e.g. `gemini-3.7-flash-high`).
  - `open-sse/services/projectId.js`, `open-sse/services/tokenRefresh/providers.js`, and `src/sse/services/tokenRefresh.js` now route `loadCodeAssist`, `onboardUser`, and Google OAuth token refresh requests through `proxyAwareFetch` with connection-level `proxyOptions`, preventing domestic IP leakage.
  - `src/sse/handlers/chat.js` and `open-sse/executors/gemini-cli.js` forward connection proxy settings dynamically.

#### Claude Code / Non-Streaming Contract (#3462)
- **fix(translator): enforce Anthropic `type: "message"` response shape on non-streaming `/v1/messages`**
  - `open-sse/handlers/chatCore/nonStreamingHandler.js`: When client source format is Claude (such as Claude Code's non-streaming permission classifier / prompt security requests), responses from OpenAI/Gemini/Ollama upstreams are translated into Anthropic message structures (`type: "message"`, `role: "assistant"`, `content: [...]`) rather than leaking `chat.completion` objects.

#### Kiro / AWS Tool Schema (#3641)
- **fix(kiro): recursively flatten `anyOf`, `oneOf`, `allOf`, and type arrays in tool schemas**
  - `open-sse/translator/concerns/kiroConversation.js`: Added recursive schema normalization that merges `allOf`, picks valid non-null schemas from `anyOf`/`oneOf`, collapses type arrays (`["string", "null"]` → `"string"`), and strips unsupported JSON schema keywords (`$schema`, `title`, `additionalProperties`) to eliminate `400 REQUEST_BODY_INVALID` errors.

#### CommandCode / Error Interception (#3636)
- **fix(commandcode): add retryable error definitions for stream error interception**
  - `open-sse/config/errorConfig.js`: Added `[commandcode error` matching rules to prevent transient stream errors from breaking the retry loop.

#### CLI / Autostart (#3628)
- **fix(cli): respect autostart disable — `hide` no longer force-enables autostart**
  - `cli/cli.js:781` previously called `enableAutoStart()` unconditionally on Hide-to-Tray, recreating `zenrouter.vbs` / `com.zenrouter.autostart.plist` after user deleted it or disabled via tray menu. Now autostart is opt-in via tray menu only (`cli/src/cli/tray/tray.js:98` toggle). Verified that no other launch path recreates the file.

#### Stability / Fallback (#3602)
- **fix(fallback): handle AiHubMix abuse-prevention error as quota exhaustion**
  - `open-sse/config/errorConfig.js:73` added text rules `prevent abuse` and `can only try` → `COOLDOWN.extended` (15m) so `Sorry, to prevent abuse of free resources...` triggers account rotation instead of 30s transient. Verified via `checkFallbackError(403, abuseText)` returns `cooldownMs: 900000`.

#### UI/UX (#3427, #3249)
- **fix(ui): clarify observability disabled state in Usage Details**
  - `src/app/(dashboard)/dashboard/usage/components/RequestDetailsTab.js` now fetches `enableObservability` and shows actionable empty-state with link to `Profile → Observability` and `OBSERVABILITY_ENABLED=true` hint when disabled, instead of silent “No request details found”.
  - Fixed `colSpan` 7→9 to match header count.
  - `src/app/(dashboard)/dashboard/profile/page.js:1618` improved toggle description to explain that Details tab stays empty when disabled.
  - `src/lib/db/repos/requestDetailsRepo.js:181` already has correct `LIMIT/OFFSET` pagination; `src/lib/db/repos/usageRepo.js` ring caps (`RING_CAP=50`) are intentional in-memory window, not the old `LIMIT 100` bug.

#### Security (#3630)
- **fix(security): harden SSRF guard against alt IP encodings & DNS rebinding**
  - `src/shared/utils/ssrfGuard.js`
    - Blocks decimal `2130706433`, hex `0x7f000001`, octal `0177.0.0.1`, mixed `0x7f.0.0.1` via `parseAlternativeIpv4()` / `isBlockedAlternativeIpv4()`
    - Extends IPv6 to cover site-local `fec0::/10`, hex-mapped `::ffff:7f00:1` (in addition to existing `fe80::`, `fc00::/7`, `ff00::/8`)
    - Blocks DNS rebinding hosts `*.nip.io`, `*.sslip.io`, `*.xip.io`, `localtest.me`
  - Verified `assertPublicUrl()` now blocks all 9 test vectors and still allows `http://google.com/`.
  - Existing `assertPublicUrlAsync()` DNS-lookup rebinding protection already present and preserved.

#### Performance (#3629)
- **perf: per-provider mutex, socket leak fix, stream & settings cache**
  - `src/sse/services/auth.js:10` replaced global `selectionMutex` with `providerMutexes: Map<providerId, Promise>` so concurrent Claude + Codex + OpenAI requests no longer serialize.
  - `open-sse/utils/proxyFetch.js:285` destroys evicted `ProxyAgent` on LRU eviction (`oldest.destroy()/close()`) and sets `keepAliveTimeout: 30s` to prevent FD leak.
  - `open-sse/utils/stream.js:133` uses `indexOf("\n")` loop instead of `split("\n")` to avoid intermediate array allocs.
  - `src/lib/db/repos/settingsRepo.js:67` adds 2s L1 cache for `readRaw()` with invalidation on `updateSettings()` to cut 2-3 DB reads per `/v1` request.

#### Kimi K3 / NVIDIA (#kimi-k3)
- **fix(kimi): auto-clamp thinking_effort for NVIDIA Kimi K3**
  - `open-sse/providers/thinkingLevels.js:38` add provider-specific `nvidia/*kimi*k3* → [low,high,max]` (no `medium`), previously `[low,medium,high,max]` caused `400 Unsupported Kimi K3 thinking_effort="medium"`.
  - `open-sse/translator/concerns/thinkingUnified.js:309` kimi case now respects `supportedLevels` and clamps `medium→high`, `minimal→low`, `xhigh→max`; verified `nvidia/kimi-k3 medium→high`, `low→low`, `tokenrouter/kimi-k3 medium→medium`.
  - Live logs at `zen.hlcyn.xyz` showed loop over 19 keys ×20s due to same 400; now first account succeeds via auto-clamp, no fallback loop.

### Verified
- `checkFallbackError` returns 15m for AiHubMix strings ✅
- `assertPublicUrl` blocks 10 SSRF vectors, allows public host ✅
- `node --check` passes for all 4 changed modules ✅
- `vitest run unit/circuit-breaker-balance`, `antigravity-quota-routing`, `commandcode-error-detect`, `aborted-stream-usage-3488` all green ✅
- `eslint` clean on changed files ✅

## [0.5.59] - 2026-08-30 (upstream + fork)
- See `git log upstream/master..HEAD` for 163 commits ahead of `decolua/9router v0.5.55 (699edac3)`. Notable prior fixes in this fork:
  - `714756c1` Gemini MCP tool collision dedup (#3622)
  - `509b7632` Combo payload clone + peek timeout (#3619)
  - `f832e902` Bun disconnect + TTFT watchdog (#3559)
  - `50093fcc` Aborted stream usage + omitted stream JSON (#3488, #3492)
  - `c7adcaec` Empty stream failover + CommandCode 503 (#3463, #3468)
  - `b36deb46` CSP hardening (#3630 partial)
