# 9Router and CLIProxyAPI compatibility review, December 28, 2026

This report covers JavaScript source on `master` after [4e4953e4](https://github.com/ByKitsune/kitsune-router/commit/4e4953e488f5cbb75fc6594815b9d9808c6e7ca4). The package version remains **1.1.2**. Installing the [published release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) does not install this work. There is no schema bump, automatic historical repricing or change to the Rust branch.

[Issue and PR evidence](data/2026-12-28-upstream.json) · [Previous comparison](2026-12-25-upstream-reliability.md) · [Operator guide](../OPERATIONS.md) · [Client contracts](../INTEGRATIONS.md)

## Scope and counts

The unit of comparison is **one upstream issue number in one repository**. A change can resolve the corresponding behavior for multiple reports. A single report can also span several subsystems. The totals below are not counts of distinct code defects, GitHub closures, commits or cherry-picks.

| Tracker | Issues captured | PRs captured | Issues mapped to Kitsune | Changed here | Partial | Already covered | Different scope |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [9Router](https://github.com/decolua/9router/issues) | 2,486 | 3,426 | 567 | 103 | 269 | 172 | 23 |
| [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI/issues) | 4,982 | 3,616 | 892 | 158 | 417 | 263 | 54 |
| Both | 7,468 | 7,042 | 1,459 | 261 | 686 | 435 | 77 |

The GitHub REST [repository issues endpoint](https://docs.github.com/en/rest/issues/issues#list-repository-issues) includes pull requests. The capture used `state=all`, descending creation order and 100 records per page through the last partial page, from 13:54:18 to 13:56:13 UTC. The 60 and 86 pages are not a transactional snapshot. State refers to the time each page was read. The index includes open and closed reports; it does not imply that all 14,510 records were reproduced. Release context: [9Router source at the review boundary](https://github.com/decolua/9router/tree/e6214d74f5830fb8f2301cdf449d471031f0e154), including the December 22 v0.6.5 changelog, and [CLIProxyAPI v8.1.38 to v8.1.40](https://github.com/router-for-me/CLIProxyAPI/compare/v8.1.38...v8.1.40), a 28-commit comparison ending at [d7cf8b61](https://github.com/router-for-me/CLIProxyAPI/commit/d7cf8b619c3f817540e4b9ec5761bf1eec1cf7b2).

- Compared with the two paginated samples from [December 25](data/2026-12-25-upstream.json), 5,947 issue IDs were outside those samples. Most were older reports. Of the 1,459 issues mapped here, 1,118 were not in the previous disposition table; 229 of those have a changed Kitsune counterpart.
- All 38 issues created after the previous project-specific cutoffs were mapped: 12 changed, 11 partial, six covered and nine different. The wider set of 53 updated issues **includes** those 38. Its split is 14, 18, 11 and 10 respectively.
- All 238 formerly partial issues were reassessed: 13 have a changed counterpart, seven were already covered and 218 remain partial. Examples include [Vertex function deltas](https://github.com/router-for-me/CLIProxyAPI/issues/6572), [stream retention](https://github.com/router-for-me/CLIProxyAPI/issues/9194), [local models in the picker](https://github.com/decolua/9router/issues/4177) and [usage by key](https://github.com/decolua/9router/issues/6226).
- PRs are separate: of 601 mapped PRs, 118 correspond to changes, 289 are partial, 172 already covered and 22 different. This classification describes behavior, not whether an upstream patch was merged or used verbatim.

The ledger contains 1,212 observations, including 65 local-only observations that add no ticket count. `nine:N` means `decolua/9router`; `cli:N` means `router-for-me/CLIProxyAPI`. Use `disposition.issue` or `disposition.pr` for the deduplicated result. `observations` provides narrower claims, source paths and tests. A partial observation generally keeps the whole report partial; `rollupNotes` explains exceptions. A withdrawn wrong-repository report has no inferred implementation or test. Raw tracker bodies, user attachments and credential material are not part of the ledger.

```sh
ledger=docs/audit/data/2026-12-28-upstream.json
jq '.counts.issue.both, .counts.oldPartial' "$ledger"
jq --arg ref cli:9194 '.observations[] | select(.refs | index($ref))' "$ledger"
jq -r '.disposition.issue.partial[]' "$ledger"
```

## Google authorization

**Google may restrict or permanently suspend accounts used for third-party Gemini CLI or Antigravity OAuth.** The two profiles require operator opt-in. Consent does not establish entitlement. Neither reconnecting nor selecting a different route releases a confirmed restriction. For supported alternatives, use an authorized Gemini Developer API key or a Vertex project with the required publisher and region access. [Account decisions](../OPERATIONS.md#provider-access-decisions) · [Troubleshooting](../antigravity-location-error.md)

- Passive catalog and quota reads must use the selected registration, valid grant, project and transport. A rejected proof, insufficient scope, missing license, unavailable catalog and confirmed suspension have different consequences. Temporary DNS failures do not establish account status. A normal 403, an echoed error, a partial body or a model-specific rejection does not prove a ban.
- Explicit enrollment owns the returned operation. Follow a valid same-host operation rather than repeating an enrollment submission. Cancellation interrupts backoff. Do not silently enroll during discovery or reuse an ambiguous offer immediately.
- An exact generic `RESOURCE_EXHAUSTED` without a real reset can end the request with a non-retryable 429 without imposing a speculative pool-wide strike. [9Router #4140](https://github.com/decolua/9router/issues/4140) · [RPC regression cases](../../tests/unit/upstream-google-rpc-errors.test.js)
- Signed reasoning and server-side calls retain their original owner. Unsupported, contradictory or missing proof is not replaced with a fabricated signature. Provider-owned outputs do not authorize adjacent client tools.

## Routing and retries

A new send needs an eligible account, time left, a compatible model, current credentials and permission to replay. An HTTP status alone is not sufficient. [Selection and fallback](../LOAD-BALANCING.md) · [Configuration](../../.env.example)

1. **Select.** Session Sticky scores stable account IDs rather than the current array positions. Ineligible accounts cannot win because they were pinned or previously preferred. Independent reads and eligible explicit Fusion members can run concurrently. Ordinary fallback does not race multiple billable copies of one request. [CLIProxyAPI #9382](https://github.com/router-for-me/CLIProxyAPI/issues/9382)
2. **Dispatch.** Check the selected route, deadline and credential revision again after preparation or refresh. A rotated credential belongs to its acquisition route. A stale writer or failed commit must not send the renewed request. The second response, not the old 401, determines the result. An uploaded request followed by a reset can return `upstream_delivery_unconfirmed` with `x-should-retry: false`. [Renewal and relay checks](../../tests/unit/deep-chat-routing-failure.test.js) · [CLIProxyAPI #8873](https://github.com/router-for-me/CLIProxyAPI/issues/8873)
3. **Classify.** A complete prompt refusal can become a redacted HTTP 400 before handoff. Once a stream is visible, send its terminal failure in the client's protocol. Do not blame the account for that refusal, local truncation, client cancellation or a logging failure. Incurred usage, accepted output and explicit replay vetoes survive account and combo handling.
4. **Wait only when supported.** A confirmed pool exhaustion uses the first effective reopening, not necessarily the last rejected account's timestamp. A fully evidenced usage-limit pool with its first opening more than five minutes away returns a terminal 429 without `Retry-After`. Short throttles and mixed or incomplete evidence differ. Optional `KITSUNE_ROUTER_POOL_WAIT_MS` allows one bounded wait for an eligible direct Chat request, up to 30 seconds with at most 64 waiters; it does not add an attempt to a combo. `KITSUNE_ROUTER_COMPUTED_COOLDOWN_MAX_MS` affects computed delays, not provider deadlines. [CLIProxyAPI #9365](https://github.com/router-for-me/CLIProxyAPI/issues/9365) · [Pool deadline cases](../../tests/unit/pool-recovery-deadlines.test.js)

For Claude OAuth, separately confirmed five-hour and weekly rejections use the **last applicable** shared deadline on the account. Overage-only and model-specific errors do not imply a shared block. `requireExtraUsageOff` requires a fresh explicit disabled reading. It does not turn off the provider's paid usage or prevent delayed accounting. Account caps are admission checks, not transactional spending guarantees. [Claude quota cases](../../tests/unit/claude-account-quota-routing.test.js)

## Translation and tools

| Request | Contract at the gateway |
| --- | --- |
| `POST /v1/messages/count_tokens` | Local text estimate, labeled `x-kitsune-router-token-count: local-text-estimate`. No inference and no claim to reproduce a provider tokenizer. |
| `POST /v1/responses/input_tokens` | A supported direct OpenAI API-key route can count supported inline input. Unknown routes, hosted state, Codex subscriptions, media, combos and generation options do not fall through to generation. [OpenAI reference](https://developers.openai.com/api/reference/resources/responses/subresources/input_tokens/methods/count) |
| `POST /v1/responses/compact` | Single-submit JSON operation for supported Responses destinations. A final v2 `compaction_trigger` remains on the ordinary Responses path. A text summary does not substitute for usable encrypted state. |
| `POST /v1/api/chat` | Ollama Chat bridge, streamed NDJSON by default or one JSON object for `stream:false`. It does not install a root `/api/chat` alias. |
| Compatible model's `caps.upstreamApi` | `chat`, `responses` or `match`; clearing the setting restores provider behavior. Match keeps native Chat and Responses clients on their corresponding API; other clients use the provider default. |

- **Codex and Responses.** HTTP generations keep a valid caller cap as `max_output_tokens` and reject values below 16 instead of raising the cap. Speed and reasoning remain independent. A first refusal may carry its own response ID. Do not reuse an unrelated output or receipt, treat a queue handshake as a completed response, or submit again after work. Closing after an accepted terminal is cleanup, not a second aborted usage event. [Bootstrap cases](../../tests/unit/codex-bootstrap-ownership.test.js) · [Framing cases](../../tests/unit/upstream-sse-terminal-framing.test.js)
- **Claude.** Separate deliberation controls from processing speed. Keep supported safeguards and their results with the actual native call. A missing `message_stop`, malformed arguments or an unsupported inline change to the tool set cannot silently become a successful executable handoff. A complete snapshot can supply missing argument data once. [Feature pass-through](https://code.claude.com/docs/en/llm-gateway-protocol#feature-pass-through) · [CLIProxyAPI #9340](https://github.com/router-for-me/CLIProxyAPI/issues/9340)
- **Vertex and Gemini.** On the supported streaming Vertex path, explicit `extra_body.google.stream_function_call_arguments` with declared functions enables incremental lowering. The concatenated deltas and final arguments must agree. Validate unsupported Gemini 4 sampling at the original parameter path, including aliases. Do not flatten native tools, branch-specific fields or structured media into prose. [CLIProxyAPI #6572](https://github.com/router-for-me/CLIProxyAPI/issues/6572) · [CLIProxyAPI #8893](https://github.com/router-for-me/CLIProxyAPI/issues/8893)
- **Other adapters.** The compatible Chat path handles a recognized Cline success wrapper without unwrapping arbitrary user JSON. Cursor binds results and media to the correct occurrence of a reused ID. Kiro and Ollama reject HTTP fragments before exposing a complete tool call. CommandCode differentiates an upstream delay from a metered rejection. Copilot schema conversion is scoped to the reviewed wire, not a global deletion of JSON Schema keywords. [Cross-format checks](../../tests/unit/translator-stream-contracts.test.js) · [Copilot case](https://github.com/router-for-me/CLIProxyAPI/issues/8853)

## Usage and prices

In **Usage → Select API key**, choose a configured key, including an unused or disabled key. The authenticated report takes `keyId`, not a secret. A custom `startDate`/`endDate` pair covers 1–60 inclusive gateway-local calendar dates through today. Do not combine it with a period or summary view. Historical daily aggregates, retained history, active work and pending request details have different coverage. See the [API examples, totals and errors](../OPERATIONS.md#per-key-usage-reports) and [9Router #6227](https://github.com/decolua/9router/issues/6227).

- A measured zero is a value. An absent split, malformed counter, missing tariff or unconfirmed tier stays unknown where it affects the result. Independent components can remain measurable. A known subtotal is not the complete price. Cache reads, writes, thought tokens, media and provider charges must not be counted twice.
- Preserve the distinction between [OpenAI API prices](https://developers.openai.com/api/docs/pricing.md#image-generation), [Codex credits](https://learn.chatgpt.com/docs/pricing.md#token-rates) and optional API-equivalent comparisons. An override on a matching premium tier must not inherit a missing rate from Standard. Gemini 4 cache writes require evidence of the write and the applicable [dated rate](https://aistudio.google.com/docs/caching#gemini-4-caching-pricing-changes).
- One incurred attempt owns one durable usage ID. A failed terminal can still carry real costs. A client-visible completion must not outrun required usage acceptance. Request details are separate, bounded, best-effort telemetry. A pending settings read counts during their drain; closing the database first drops a late projection instead of writing against a retired adapter. [Queue edge cases](../../tests/unit/request-details-paging.test.js)

## Models and availability

Keep the gateway selector separate from the exact upstream identifier. Catalog visibility is not an entitlement or an invoice. The [model reconciliation notes](../CLIENT-MODEL-RECONCILIATION.md) describe scoped source changes; earlier dated inventories remain snapshots.

A [Copilot lookup](../../tests/unit/copilot-retired-fallback-catalog.test.js) that depends on an unavailable live inventory is inconclusive (503), not proof of absence (404). A [saved MiMo Free declaration](../../tests/unit/refresh-oauth-catalog-resolution.test.js) still names the original withdrawn service; it cannot republish that channel or enable paid fallback. The [Stability quote checks](../../tests/unit/refresh-media-pricing.test.js) preserve earlier image-unit evidence independently of discovery after shutdown. A lost response to a [native Gemini speech upload](../../tests/unit/reconciliation-transport-gemini-native.test.js) is not permission to submit another one.

- Google's [Veo notice](https://aistudio.google.com/docs/video#veo) closed the three requested Gemini Developer API Veo 3.1 previews on October 22. These selectors return 410 instead of invoking another product. The explicit paid `gemini/gemini-omni-1.2-flash` video path uses a direct Gemini API key and a stateless request. A completed inline MP4 is returned in `data[0].url`. This is not an xAI asynchronous job or a file upload. The allowed prompt is at most 8 KiB; optional duration is 3–10 whole seconds. The response is bounded to 6 MiB JSON and 4 MiB decoded MP4. [Omni REST shape](https://aistudio.google.com/docs/omni#rest-response-schema) · [Retention caveats](https://aistudio.google.com/docs/interactions-overview#data-storage-retention)
- At the [December 28 Standard tariff observation](https://aistudio.google.com/docs/pricing#gemini-omni-1.2-flash), Omni input, text/thought output and video output were $1.50, $9 and $12 per million respective tokens. Use reconciled measured counters, not requested duration. The separate route is only a partial counterpart for [9Router #3656](https://github.com/decolua/9router/issues/3656).
- [Direct Stability AI image service](https://docs.stability.ai/release-notes) is retired. Stored accounts remain manageable. Do not infer that every hosted model from the same publisher retired. [Cloudflare's dated changes](https://developers.cloudflare.com/changelog/post/2026-11-05-planned-model-deprecations/) and [NVIDIA's legacy E5 model](https://build.nvidia.com/nvidia/nv-embedqa-e5-v5) apply to specific services and IDs. [Nemotron 3.5 Embed 8B](https://build.nvidia.com/nvidia/nemotron-3_5-embed-8b/apireference) is a separate selection; query and passage inputs differ.
- Vertex supports reviewed publisher/model selectors with the configured project and location. Preserve namespaces, including for [MaaS OpenAPI calls](https://docs.cloud.google.com/gemini/platform/models/maas/call-open-model-apis). [Partner Claude](https://docs.cloud.google.com/gemini/platform/models/partner-models/claude/use-claude) and [regional availability](https://docs.cloud.google.com/gemini/platform/resources/locations) remain independent. [9Router #4440](https://github.com/decolua/9router/issues/4440)

## Operators and local clients

- **Providers and combos:** filters, sort, page selection and manual routing order are different operations. Move selected occurrences to an exact position without deduplicating repeated models. A conflicting reviewed edit must be reloaded, not silently written over newer settings. A credential check is not a guarantee of inference access. An explicit model test can spend quota. [Connection review](../UI-DESIGN.md) · [9Router #4766](https://github.com/decolua/9router/issues/4766)
- **Profiles:** preserve unrelated Pi models and named Hermes profiles. Keep the first selected jcode model as the default. Do not copy an existing key to a different origin. The displayed publisher version is informational, independent of the wire identity. [Client setup](../INTEGRATIONS.md)
- **Launcher:** `kitsune-router --check-install` checks the bundle; `GET /api/health` checks a running instance. Use `kitsune-router --host 127.0.0.1 --port 20128` for a local-only launch. Stop the owning terminal, tray or supervisor. There is no stop-by-port command. A foreign listener is a bind conflict, not permission to terminate another service. [Installation](../INSTALLATION.md) · [9Router #967](https://github.com/decolua/9router/issues/967)
- **Admission and diagnostics:** authenticated JSON accepts identity, gzip/x-gzip and supported single zstd frames. Reject stacked or unsupported codings and oversized windows. The optional aggregate body budget accounts for admitted uploads, not total process memory. `KITSUNE_ROUTER_STREAM_PREFLIGHT_MS` is off by default and bounded to 1,000 ms on the supported paths. Diagnostic summaries are opt-in. File budgets do not delete old logs. Keep the entire private data directory protected. [Source environment](../../.env.example) · [Operations](../OPERATIONS.md)

## Resource measurements

Local Linux x86-64, Bun 1.4.5. Synthetic origins, no live inference. These are small diagnostic runs, not production capacity targets. The [ledger](data/2026-12-28-upstream.json) preserves fixture sizes and results under `measurements`.

| Warm `/v1/models` burst | Before sharing the serialized result | After |
| --- | ---: | ---: |
| Wall time, median | 8.800 ms | 2.210 ms |
| Wall time, nearest-rank p95 | 17.886 ms | 8.522 ms |
| Process CPU, median | 9.915 ms | 2.941 ms |

The fixture published 192 rows (95,724 JSON bytes), checked the complete response, warmed three bursts and measured 15 more at 12 concurrent readers each. Each reader consumed the body. One initial fill served the timed reads; explicit invalidation exposed a modified row. No provider lookup was allowed. With 15 samples, nearest-rank p95 is the maximum. This does not measure a cold rebuild, provider latency or the earlier catalog tail under load.

For [CLIProxyAPI #9194](https://github.com/router-for-me/CLIProxyAPI/issues/9194), a separate harness held six synthetic responses open per provider with about 120,000 input characters each. After four event-loop yields and full collections, six of six original request objects were reachable before the handoff change and zero of six after it, for both Codex and OpenAI. The post-change app-handler probe also found zero of six. Weak references to the input message, executor body, executor message and client metadata were checked separately. This measures reachability of those objects, **not** RSS, unreferenced bytes, the production SDK or a universal memory bound.

The mixed Chat fixture dispatched 24 concurrent requests, including 12 streams, to three loopback accounts. Each received eight requests. There were 24 unique upstream calls, no busy or full-queue refusals and no failed commits. Reopening SQLite yielded 24 rows, 24 unique IDs, 168 input tokens and 72 output tokens. A separate 16-call Claude translation fixture produced semantic output before the last input chunk and one accounting callback. No network throughput claim follows from these results.

```sh
bun --no-env-file --tsconfig-override jsconfig.json scripts/benchmark-sqlite-usage.mjs chat-mixed 24 24 3
bun --no-env-file scripts/benchmark-translator-stream.mjs --iterations 4 --parallel-tools 16 --only pipeline/parallel-tools/claude/4096
```

The 1,000-account desktop and phone fixtures mount only 40 rows per page. Chromium originally retried the far-row checkbox and move action because estimated heights placed a different account under the pointer. With actual heights for the bounded page, the [selection scenario](../../tests/browser/provider-connection-view.spec.mjs) completed in 4.0 seconds and the [mobile reorder scenario](../../tests/browser/media-provider-connections.spec.mjs) in 5.4 seconds. Both previously hit the unchanged 45-second test deadline. These are whole browser scenarios, not individual click latencies.

## Verification

The [implementation snapshot](https://github.com/ByKitsune/kitsune-router/commit/793d984275c36df773514df32e0cf517ba6cfe05) was checked with locked Bun dependencies and [isolated test state](../../tests/README.md#protect-local-state-and-credentials). The [test guide](../../tests/README.md) lists focused commands. The following results describe the combined local checks, not one full suite or a production deployment.

| Gate | Evidence |
| --- | --- |
| Scoped Vitest | 17,195 passing cases in 805 files, zero failed files. For each file, only its latest complete run counts. The optional 8,192-row per-key timing case ran in sample mode. |
| HTTP/2 compatibility | Six passing cases, separate from Vitest. |
| Production dashboard | 192 distinct passing Playwright scenarios across 34 specs after the affected specs were retested. No double counting of reruns. |
| Standalone | 25 checks including login, key enforcement, compressed requests, unsupported count routes, concurrent local estimates, retired images and normal termination. |
| Registry and identity | 85 provider entries, 119 alias tokens and OAuth URL baselines matched. These are compatibility baselines, not the count of visible models. |

The [CI record](https://github.com/ByKitsune/kitsune-router/actions/workflows/ci.yml) for the exact commit is the source of full-suite counts. Local and CI runs overlap and must not be added together. Each mapped observation identifies a source and test scope, not a live entitlement.

Use synthetic credentials and replace the actual egress boundary. A global fetch replacement alone is not a reliable network boundary: an initial synthetic Google Code Assist fixture made two unintended requests that returned 401 before the transport was isolated. Those denials are not evidence of authorized access. The corrected tests use the transport seam. No live model generation was required for the benchmarks.

## Limits and remaining work

- The issue and PR inventories include reports without a Kitsune disposition. A missing row is not a fix. The partial list includes narrower supported contracts, deployment-specific reports, requests that need real vendor authorization, and designs that are not appropriate to port as stated.
- An unsupported subscription profile is not a reason to invent an official identity, manufacture provider state, suppress authorization errors or transfer a refused request to another identity. Account protections cannot guarantee that a provider will not suspend an account.
- There is no general Responses WebSocket proxy, unrestricted remote enrollment, automatic migration of ambiguous namespaced registrations, automatic compensation for an uncertain payment or universal retry of empty streams. Retired selectors do not silently select paid replacements.
- Scoped load probes do not establish a global concurrency setting. Local filesystem locking, native SQLite, process-local queues, independent workers, external rate limits and delayed quota reports still matter. Keep backups of the complete private data directory. [Migration](../MIGRATION.md) · [Deployment boundaries](../INSTALLATION.md#shared-sqlite-state-on-one-host)
