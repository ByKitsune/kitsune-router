# 9Router issue review and JavaScript changes, December 22, 2026

> The [next tracker reconciliation](2026-12-28-upstream-reconciliation.md#scope-and-counts) also covers CLIProxyAPI. A PR and its issue do not count as two fixed issues.

We compared Kitsune [fdad0fb3](https://github.com/ByKitsune/kitsune-router/commit/fdad0fb344d0f3cb89f39232dce7d6773d6eb3c8) with the [9Router changelog through 0.6.5](https://github.com/decolua/9router/blob/e6214d74f5830fb8f2301cdf449d471031f0e154/CHANGELOG.md). The nine November and December entries are 0.5.116, 0.5.119, 0.5.123, 0.5.128, 0.5.131, 0.6.1, 0.6.2, 0.6.3 and 0.6.5. The [commit history](https://github.com/decolua/9router/commits/e6214d74f5830fb8f2301cdf449d471031f0e154/) includes 102 commits in November and 153 through December 22. We used the release notes and commit subjects to select changes for code comparison. The upstream revision is unchanged since the [transport review](2026-12-22-upstream-transport.md).

See the [follow-up audit](2026-12-22-reliability.md) for subsequent tests, fixes and optional routing controls.

## What we screened

The [GitHub index](2026-12-22-9router-index.json) records 21 pages of 100 entries ordered by last update. The last page reached September 26. We kept unique numbers updated since October 1 UTC, separated issues from PRs and grouped them by last update month. “Closed PR” includes merged and unmerged work. Counts measure search coverage. The sections below document the smaller set reviewed in detail.

| Last update | Open issues | Closed issues | Open PRs | Closed PRs |
|---|---:|---:|---:|---:|
| October | 228 | 50 | 260 | 299 |
| November | 200 | 66 | 211 | 172 |
| December through the 22nd | 133 | 30 | 188 | 151 |
| **Total** | **561** | **146** | **659** | **622** |

Of these 707 issues, 296 fall outside both the [November and December creation-date index](https://github.com/ByKitsune/kitsune-router/blob/42b9175f90b6c190653c6437f17c3ca68a43a737/gateway/research/9router-index.json) and [earlier follow-up](2026-12-22-9router-follow-up.json). An older closed report, [#3890](https://github.com/decolua/9router/issues/3890), exposed a reproducible defect in our current JSON bridge.

## Changes verified locally

Upstream is MIT-licensed by decolua and contributors. See [LICENSE](../../LICENSE). We applied the Jina and OpenRouter registry hunks directly. The complete changes do not apply cleanly to the fork. We adapted the Jina builder and normalizer and implemented the other behaviors against Kitsune's account transport, Bun SQLite, translation and dashboard code. The links identify the original work.

| Reports and upstream changes | What changed in Kitsune | Regression evidence |
|---|---|---|
| [#6212](https://github.com/decolua/9router/issues/6212), [#6213](https://github.com/decolua/9router/pull/6213), [bbeb1c1](https://github.com/decolua/9router/commit/bbeb1c1), [#5982](https://github.com/decolua/9router/issues/5982) | A nested branch can no longer fall back to a text model ahead of a compatible sibling. Each candidate must support the entire input. Fusion preserves panel order. Round-robin tracks separate positions by input capabilities. Capability reads are shared only within one request. | [20 nested routing cases](../../tests/unit/nested-combo-fallback.test.js) include a wrapped 429, cancellation, cycles, mixed attachments and failed capacity adapters. |
| [#6196](https://github.com/decolua/9router/issues/6196) | A complete tool call followed by an incorrect stop reason is classified as a tool call before translation. Each choice is checked independently for JSON and buffered SSE. | [Completion fixtures](../../tests/unit/stream-aggregation-audit.test.js) include malformed and partial calls. |
| [#6154](https://github.com/decolua/9router/pull/6154), [491df7c](https://github.com/decolua/9router/commit/491df7c), [#4601](https://github.com/decolua/9router/pull/4601), [4f40dfc](https://github.com/decolua/9router/commit/4f40dfc) | Preserve the selected tool subset across Chat and Responses, shortened function names and supported Google translations. Empty optional sets disable function calling. Reject ambiguous selections that cannot be represented. | [Selector contracts](../../tests/unit/openai-tool-selection-contracts.test.js) cover required subsets, custom tools and aliases. [Follow-up tests](2026-12-22-tool-followup.md) cover namespaces and Ollama. |
| [#3890](https://github.com/decolua/9router/issues/3890) | Chat JSON, Responses JSON and streaming now share the Claude cache conversion. The reported 21,729 input tokens contain 20,992 cache reads, leaving 737 ordinary input tokens. Recorded upstream totals stay intact. | [Claude JSON tests](../../tests/unit/claude-nonstream-translation-3462.test.js) also separate cache creation from OpenAI-specific write counters. |
| [#6224](https://github.com/decolua/9router/issues/6224) | Reject reserved and duplicate prefixes during create or edit. The database checks ownership in the write transaction across compatible chat and embedding nodes. The catalog advertises stable IDs for old conflicts and the router resolves those IDs first. | [SQLite transactions](../../tests/unit/deep-db-node-deletion.test.js), [discovery](../../tests/unit/models-unlisted.test.js) and [selection](../../tests/unit/model-routing.test.js). The [follow-up](2026-12-22-catalog-performance.md) covers TokenRouter validation and live discovery. |
| [#3526](https://github.com/decolua/9router/issues/3526), [f19abe4](https://github.com/decolua/9router/commit/f19abe4), [0856cac](https://github.com/decolua/9router/commit/0856cac) | Each chat attempt owns one activity counter. End, error and disconnect retire it once. Incoming data renews a 15-minute idle watchdog. Slow statistics reads cannot bring back a finished request. | [Overlapping requests](../../tests/unit/upstream-live-chat-activity.test.js), [SSE cancellation](../../tests/unit/upstream-usage-dashboard-stream.test.js), [live map](../../tests/browser/routing-map.spec.mjs). |
| [#6103](https://github.com/decolua/9router/pull/6103), [2851212](https://github.com/decolua/9router/commit/2851212) | Extend the existing grouped sort to the displayed account label and re-sort using the active token or cost column when the user switches views. | [Browser test](../../tests/browser/usage-pricing-coverage.spec.mjs). |
| [#6199](https://github.com/decolua/9router/pull/6199), [132c3b4](https://github.com/decolua/9router/commit/132c3b4) | Jina Reader supports web and news search in addition to fetching pages. Keep credentialed queries on the configured HTTPS origin. No fixed USD price is inferred from a token-based service. | [Jina requests](../../tests/unit/jina-search-provider.test.js), [discovery](../../tests/unit/media-model-list.test.js) and [Jina OpenAPI](https://s.jina.ai/openapi.json). |
| [#6230](https://github.com/decolua/9router/pull/6230), [0f4689c](https://github.com/decolua/9router/commit/0f4689c) | Show OpenRouter account credits and effective budget in USD, plus daily free-model requests. Both reads honor the connection proxy. A failed optional credits read preserves the observed key counters. Zero and unknown limits remain distinct. | [OpenRouter counters](../../tests/unit/openrouter-usage.test.js) and the [official limits](https://openrouter.ai/docs/api/reference/limits). |
| [#6049](https://github.com/decolua/9router/pull/6049), [689b213](https://github.com/decolua/9router/commit/689b213) | Send OpenRouter speech to its audio endpoint. Preserve vendor/model IDs, voice, format, streamed audio type and JSON/base64 output. Register all 54 models in the [public speech catalog](https://openrouter.ai/api/v1/audio/speech/models) with their supported formats and named voices. | [Transport tests](../../tests/unit/account-tts-transport.test.js), [catalog tests](../../tests/unit/media-model-list.test.js) and [OpenRouter OpenAPI](https://openrouter.ai/openapi.json). |

## Operator notes

- Existing nodes are never renamed automatically. If an old prefix conflicts, use the ID advertised by the model list or edit the prefix in Providers. Check clients and combo members that still reference the old spelling. A new conflicting prefix returns HTTP 409. An invalid path segment returns HTTP 400.
- For Jina, configure the existing Reader key. Send the following body to `POST /v1/search`. The result count is capped at 20. Exclusions receive HTTP 400 because this adapter only supports included domains. The existing `/v1/web/fetch` remains available.

```json
{"provider":"jina-reader","query":"Bun SQLite","search_type":"news","country":"ID","language":"id","domain_filter":["bun.sh"],"max_results":5}
```

- For speech, send the following body to `POST /v1/audio/speech`. The adapter accepts `vendor/model/voice` as well. A voice in that path takes priority over a separate voice field. Use `?response_format=json` for base64. An explicitly unsupported format fails before an upstream request.

```json
{"model":"openrouter/elevenlabs/eleven-v4-turbo","input":"Halo","voice":"alice","response_format":"mp3"}
```

The [catalog snapshot](../../open-sse/providers/metadata/openrouterSpeech.js) retains the source hash. The [generator](../../scripts/generate-openrouter-speech.mjs) takes a downloaded snapshot as its only argument. Three older OpenAI speech IDs on OpenRouter remain for compatibility. They were absent from the snapshot, so their availability is unverified. The speech list contains no prices. Quota counters describe account limits and cannot establish per-model speech charges.

## Existing coverage and limits

| Review | Decision |
|---|---|
| [#6133](https://github.com/decolua/9router/issues/6133), [#6134](https://github.com/decolua/9router/issues/6134), [#6135](https://github.com/decolua/9router/issues/6135) | [Kiro keyword names and incomplete Responses](../../tests/unit/9router-december-contracts.test.js) and [independent model probes](../../tests/unit/provider-model-probe-alias.test.js) already have local coverage. |
| [#4819](https://github.com/decolua/9router/issues/4819), [#6244](https://github.com/decolua/9router/issues/6244), [#6247](https://github.com/decolua/9router/issues/6247) | Retain explicit [per-node capability overrides](../../tests/unit/custom-model-capabilities-3752.test.js) and [wire checks](../../tests/unit/vision-capability-routing.test.js). Model names alone cannot establish media support. |
| [#6160](https://github.com/decolua/9router/pull/6160), [#6189](https://github.com/decolua/9router/pull/6189), [#6208](https://github.com/decolua/9router/pull/6208) | Keep [existing model capacity regressions](../../tests/unit/upstream-capacity-regression.test.js) for DeepSeek aliases, Muse Ember and Claude output limits. |
| [#6226](https://github.com/decolua/9router/issues/6226), [#6227](https://github.com/decolua/9router/issues/6227), [#6228](https://github.com/decolua/9router/issues/6228), [5c916b6](https://github.com/decolua/9router/commit/5c916b6) | The authenticated dashboard already supports `/api/usage/keys` and `/api/usage/stats?keyId=…`. [Tests](../../tests/unit/usage-key-report.test.js) include disabled and unused keys. [Filtered SQL and bounded streams](2026-12-22-storage-followup.md) address performance. |
| [#6068](https://github.com/decolua/9router/issues/6068), [#6091](https://github.com/decolua/9router/issues/6091), [#6173](https://github.com/decolua/9router/issues/6173) | Reuse the [nonzero filter](../../tests/unit/request-details-tab.test.js), [topology](../../tests/browser/routing-map.spec.mjs) and [provider ordering](../../tests/unit/providers-status-filter.test.js). |
| [#1675](https://github.com/decolua/9router/issues/1675), [#6201](https://github.com/decolua/9router/issues/6201), [#6216](https://github.com/decolua/9router/pull/6216) | Retain the [live catalog contract](../../tests/unit/provider-live-catalog-contract.test.js) and [model response cache](../../src/lib/modelsResponseCache.js). The [follow-up benchmark](2026-12-22-catalog-performance.md) uses 166 synthetic connections. |
| [#6109](https://github.com/decolua/9router/pull/6109), [#6164](https://github.com/decolua/9router/pull/6164), [#6252](https://github.com/decolua/9router/issues/6252) | The upstream patches assume per-key model allowlists, a separate ChatGPT plan transport or a specific glass dashboard shell. Those dependencies are absent here. |
| [#6193](https://github.com/decolua/9router/issues/6193), [#6218](https://github.com/decolua/9router/issues/6218), [#6239](https://github.com/decolua/9router/issues/6239) | The Command Code change concerns `/provider/v1`. The [local adapter](../../open-sse/providers/registry/commandcode.js) targets `/alpha/generate`. No live plan testing, account rotation change or OAuth enrollment change was made. |
| [#3133](https://github.com/decolua/9router/issues/3133), [#6203](https://github.com/decolua/9router/issues/6203), [#6243](https://github.com/decolua/9router/issues/6243) | The [follow-up](2026-12-22-reliability.md) implements configurable attempt limits and account usage caps. Server-side tool execution across vendors remains separate work. The Jina route only runs on explicit search requests. |

The checks use synthetic accounts, provider fixtures, isolated local databases and a production Bun listener. They do not confirm real account eligibility, model availability, billing or behavior on a particular user's machine.
