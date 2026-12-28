# Complete upstream issue inventory through December 2, 2026

> The [new issue window](2026-12-28-upstream-reconciliation.md#scope-and-counts) is a separate, overlapping sample from both trackers. Its time boundary is the update time, not the publication date.

This inventory covers all GitHub-visible open and closed issues in the official
9Router and CLIProxyAPI repositories during the December 2, 2026 UTC snapshot.
The implementation comparison uses the Kitsune December 2 source work based on
`161015a899c057d7dc84877eb2f68be87555f55d`. The separate upstream changelog
review records the source revisions and release ranges. [Changelog and source review](2026-12-02-upstream-reconciliation.md)

## Inventory and verification

| Repository | Open | Closed | Unique issues | GraphQL pages | Snapshot window (UTC) |
| --- | ---: | ---: | ---: | ---: | --- |
| [decolua/9router](https://github.com/decolua/9router/issues) | 1,570 | 802 | 2,372 | 24 | 12:52:02–12:52:38 |
| [router-for-me/CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI/issues) | 74 | 4,525 | 4,599 | 46 | 12:52:02–12:53:10 |
| **Total** | **1,644** | **5,327** | **6,971** | **70** | December 2, 2026 |

The collector used GitHub GraphQL's repository issues connection with open and
closed states, ascending creation order, and 100 issues per cursor page. Both
cursors reached `hasNextPage: false`. The final pages held 72 and 99 issues.
All nodes were typed Issue, used their repository's issue URL, and were unique
by repository issue number and globally unique GitHub node ID. The GraphQL
totals before and after pagination, the collected open and closed row counts,
and GitHub REST search totals using `is:issue` agreed for each repository. REST
search reported complete results for those count requests. [GitHub GraphQL Issue](https://docs.github.com/en/graphql/reference/objects#issue) · [Cursor pagination](https://docs.github.com/en/graphql/guides/using-pagination-in-the-graphql-api) · [REST issue search](https://docs.github.com/en/rest/search/search#search-issues-and-pull-requests)

The index contains issue number, node ID, title, URL, state and reason,
timestamps, label names, and comment count. GraphQL requested metadata only.
The JSON snapshots, collector, and manifest are retained locally in private
scratch files. GitHub-visible records can change after the snapshot.

| Snapshot file | SHA-256 |
| --- | --- |
| `9router.metadata.json` | `878b1e089f94d973398c982c5d556171ef67a512599444a960c8b7c5fddb1160` |
| `cliproxyapi.metadata.json` | `21b39f734c361232312387a0ab07fecb5b4a205e7e746a3653d60ea32bc11956` |

| Created in UTC | 9Router | CLIProxyAPI |
| --- | ---: | ---: |
| November 1–30 | 168 (142 open, 26 closed) | 1,000 (10 open, 990 closed) |
| December 1–2, by snapshot time | 4 (4 open) | 38 (26 open, 12 closed) |

This triage covers all 42 December issue metadata rows and selected high-impact
November reports. The follow-up covers all 1,168 November records and checks
matching local routes and fixtures where available. [November issue triage](2026-11-upstream-issue-triage.md)
A report's GitHub state alone cannot establish Kitsune parity or live-provider
behavior.

## 9Router December triage

| Issue | Kitsune disposition |
| --- | --- |
| Antigravity HTTP 403 and account/model eligibility | **Applicable for targeted verification.** Match explicit model scope and credential health evidence, keep authorization and quota decisions separate, and preserve redacted diagnostics. Scoped quota selection is a separate local change. [#5931](https://github.com/decolua/9router/issues/5931) · [Account routing](../../src/sse/services/auth.js) |
| Request to merge upstream PRs | **Upstream-only.** The discussion concerns upstream PR review. [#5934](https://github.com/decolua/9router/issues/5934) |
| Long Claude Opus stream stall | **Deployment report.** This came from a locally patched 9Router v0.5.112 installation under Node with agent and compression layers. A routed local fixture can verify the failure phase before changing any global timeout. [#5936](https://github.com/decolua/9router/issues/5936) · [Stream fixtures](../../tests/unit/reasoning-stream-terminal-usage.test.js) |
| Generic 503 and account lock diagnostics | **Applicable for targeted verification.** Kitsune pins its generic transient retry to the originally chosen eligible account and scopes quota observations. A loopback Ollama combo case can establish whether the same classification occurs locally. [#5937](https://github.com/decolua/9router/issues/5937) · [Chat routing](../../src/sse/handlers/chat.js) |

## CLIProxyAPI December triage

Every December issue number is represented. Related issues share a row when
their implementation or deployment boundaries are the same.

| Reports | Kitsune disposition |
| --- | --- |
| Release quality, Go invariants, and build version | **Upstream-only.** These concern Go test isolation, binary metadata or order-sensitive test fixtures. Kitsune verifies its Bun source, artifacts and browser workflows independently. [#8631](https://github.com/router-for-me/CLIProxyAPI/issues/8631) · [#8634](https://github.com/router-for-me/CLIProxyAPI/issues/8634) · [#8644](https://github.com/router-for-me/CLIProxyAPI/issues/8644) · [#8645](https://github.com/router-for-me/CLIProxyAPI/issues/8645) · [#8680](https://github.com/router-for-me/CLIProxyAPI/issues/8680) |
| A provider cannot be enabled although discovery works | **Deployment report.** Model discovery alone does not establish credential or route availability. [#8635](https://github.com/router-for-me/CLIProxyAPI/issues/8635) |
| Stateful scheduler and session lineage | **Upstream-only implementation.** These reports use CLIProxyAPI's Go scheduler plugin, LCP lineage or mixed-route session-affinity handler. Kitsune's account selection and diagnostics use a separate implementation. [#8633](https://github.com/router-for-me/CLIProxyAPI/issues/8633) · [#8660](https://github.com/router-for-me/CLIProxyAPI/issues/8660) · [#8661](https://github.com/router-for-me/CLIProxyAPI/issues/8661) · [#8669](https://github.com/router-for-me/CLIProxyAPI/issues/8669) · [#8672](https://github.com/router-for-me/CLIProxyAPI/issues/8672) · [#8673](https://github.com/router-for-me/CLIProxyAPI/issues/8673) |
| Plugin route and outbound policy | **Adapted and verified.** Kitsune validates compatible base URLs across node configuration and saved runtime requests, bounds catalog reads, and refuses catalog redirects. Cloudflare Worker uploads use explicit multipart serialization. The local fixtures run on Bun and Node. [#8636](https://github.com/router-for-me/CLIProxyAPI/issues/8636) · [#8638](https://github.com/router-for-me/CLIProxyAPI/issues/8638) · [#8650](https://github.com/router-for-me/CLIProxyAPI/issues/8650) · [9Router Cloudflare commit](https://github.com/decolua/9router/commit/f5f3d39) · [Cloudflare route](../../src/app/api/proxy-pools/cloudflare-deploy/route.js) · [Guarded fetch](../../src/shared/utils/ssrfGuard.js) |
| Manual Codex usage recovery | **Applicable for follow-up.** A verified provider reset and removal of a persisted model lock require their own checks alongside refreshing advisory quota. [#8642](https://github.com/router-for-me/CLIProxyAPI/issues/8642) · [Local Codex reset route](../../src/app/api/usage/[connectionId]/codex-reset-credits/route.js) |
| Native Codex and xAI cache controls | **Codex support verified in Kitsune.** Native Codex retains the cache options field and validates its TTL allowlist; public OpenAI has its own cache control. Reseller and xAI support needs separate route evidence. [#8648](https://github.com/router-for-me/CLIProxyAPI/issues/8648) · [Codex fixture](../../tests/unit/codex-cli-protocol.test.js) · [Responses translator](../../open-sse/translator/request/openai-responses.js) |
| Antigravity opaque continuity and casing | **Relevant, with local carrier coverage.** Kitsune's owned continuation and Google casing work have fixtures. The Go lease-expiry CountTokens handling is distinct. [#8646](https://github.com/router-for-me/CLIProxyAPI/issues/8646) · [#8651](https://github.com/router-for-me/CLIProxyAPI/issues/8651) · [#8654](https://github.com/router-for-me/CLIProxyAPI/issues/8654) · [#8659](https://github.com/router-for-me/CLIProxyAPI/issues/8659) · [Google signature fixtures](../../tests/unit/google-thought-signature-contract.test.js) |
| Antigravity catalog and thinking enum | **Product-specific follow-up.** Public Gemini Neon xhigh is verified. The reported CLIProxyAPI v1alpha AICode and ModelDetails mappings require their own vendor evidence. [#8652](https://github.com/router-for-me/CLIProxyAPI/issues/8652) · [#8653](https://github.com/router-for-me/CLIProxyAPI/issues/8653) · [Provider contracts](2026-12-02-provider-contracts.md) |
| Provider policies and client identity profiles | **Outside compatibility adaptation.** Keep official version metadata, established wire formats, upstream signatures and provider admission as distinct inputs. [#8647](https://github.com/router-for-me/CLIProxyAPI/issues/8647) · [#8656](https://github.com/router-for-me/CLIProxyAPI/issues/8656) · [#8657](https://github.com/router-for-me/CLIProxyAPI/issues/8657) · [#8662](https://github.com/router-for-me/CLIProxyAPI/issues/8662) · [#8671](https://github.com/router-for-me/CLIProxyAPI/issues/8671) · [Client release provenance](2026-12-02-provider-contracts.md) |
| Claude OAuth plan metadata | **Applicable optional metadata.** The primary Kitsune usage path labels the provider Claude Code and records quota windows. A richer tier belongs on the authenticated account surface when Anthropic supplies it. [#8658](https://github.com/router-for-me/CLIProxyAPI/issues/8658) · [Claude usage adapter](../../open-sse/services/usage/claude.js) |
| Codex silent WebSocket close and overload | **Upstream transport-specific.** Kitsune's Responses route uses HTTP event streams. Startup capacity and HTTP retry timing remain relevant to its own bounded inspector. [#8663](https://github.com/router-for-me/CLIProxyAPI/issues/8663) · [Kitsune Codex executor](../../open-sse/executors/codex.js) |
| Copilot Grok Responses normalization | **Applicable with confirmed route parity.** Verify Copilot's accepted reasoning and tool controls before adopting xAI normalization on that route. [#8664](https://github.com/router-for-me/CLIProxyAPI/issues/8664) |
| Gemini and Antigravity Interactions status and identity | **Upstream transport-specific.** Kitsune exposes separate Gemini v1beta and Responses contracts. [#8666](https://github.com/router-for-me/CLIProxyAPI/issues/8666) |
| Antigravity agent configuration docs | **Documentation follow-up.** Kitsune's current Antigravity products and plan evidence are documented independently. [#8667](https://github.com/router-for-me/CLIProxyAPI/issues/8667) · [Provider contracts](2026-12-02-provider-contracts.md) |
| Custom provider token counting with system role | **Upstream transport-specific.** Kitsune computes the compatibility token estimate locally. [#8675](https://github.com/router-for-me/CLIProxyAPI/issues/8675) · [Token-count route](../../src/app/api/v1/messages/count_tokens/route.js) |
| Early Chat usage, Responses terminal EOF, and observed usage on failure | **Implemented and covered by local fixtures.** Early usage leaves Claude content open, native Responses EOF without a terminal reports failure, and measured Gemini use survives a later upstream error. The latter fixture covers the local Gemini HTTP path. [#8676](https://github.com/router-for-me/CLIProxyAPI/issues/8676) · [#8677](https://github.com/router-for-me/CLIProxyAPI/issues/8677) · [#8679](https://github.com/router-for-me/CLIProxyAPI/issues/8679) · [Kitsune fixtures](../../tests/unit/reasoning-stream-terminal-usage.test.js) |
| Non-streaming fewer choices than requested | **Applicable for isolated contract validation.** OpenAI, compatible nodes and Codex do not necessarily accept the same choice count. Validate the specific route and avoid retrying an accepted generation. [#8678](https://github.com/router-for-me/CLIProxyAPI/issues/8678) · [Codex serialization](../../open-sse/executors/codex.js) |

## Selected November comparisons

| Reports | Kitsune disposition |
| --- | --- |
| Multipart audio, Firecrawl, Responses tool choice | **Implemented.** Kitsune retains multipart field and byte handling, guarded Firecrawl v2 and supported Responses tool-choice translation. [9Router #5525](https://github.com/decolua/9router/issues/5525) · [#5590](https://github.com/decolua/9router/issues/5590) · [#5718](https://github.com/decolua/9router/issues/5718) · [November reconciliation](2026-11-17-upstream-reconciliation.md) |
| Codex schema and Claude block order | **Implemented in prior Kitsune commits.** Codex strips its unsupported uniqueItems constraint. The Claude Token Saver repair preserves existing block ordering. [9Router #5750](https://github.com/decolua/9router/issues/5750) · [#5756](https://github.com/decolua/9router/issues/5756) · [Codex adaptation](https://github.com/ByKitsune/kitsune-router/commit/5cc60136) · [Claude adaptation](https://github.com/ByKitsune/kitsune-router/commit/d808be4a) |
| Codex image arrays and public usage | **Adapted and verified.** The native edits route accepts ordered references from both `images` and `image` arrays, with a shared reference limit. Native JSON usage reaches the client and invalid references receive validation errors before submission. [9Router #5905](https://github.com/decolua/9router/issues/5905) · [Native image adapter](../../open-sse/handlers/imageProviders/codexNative.js) · [Public request fixture](../../tests/unit/deep-codex-images-native.test.js) |
| Parallel tools, early Codex SSE, and external quota reset | **Adapted and verified.** The native startup frame becomes visible before a 400 ms virtual upstream content pause. When startup and overload share a chunk, their wire order governs response commitment. Codex uses a separate, model-scoped recovery check for typed quota locks when the active account's provider response proves allowance has resumed. [9Router #5883](https://github.com/decolua/9router/issues/5883) · [#5923](https://github.com/decolua/9router/issues/5923) · [PR #5926](https://github.com/decolua/9router/pull/5926) · [#5914](https://github.com/decolua/9router/issues/5914) · [Startup fixtures](../../tests/unit/codex-sse-peek.test.js) · [Quota lifecycle fixtures](../../tests/unit/codex-entitlement-lifecycle-public.test.js) |
| Gemini schema keys, non-image attachments, and persistent signed continuity | **Inline text adapted and verified.** Gemini and Antigravity request conversion accepts up to 1 MiB of UTF-8 text per supported inline attachment. Google-shaped targets retain the MIME type, bytes and signature. Invalid encodings fail before upstream dispatch. A provider-restart report still requires matching route evidence. [9Router #5915](https://github.com/decolua/9router/issues/5915) · [#5907](https://github.com/decolua/9router/issues/5907) · [PR #5918](https://github.com/decolua/9router/pull/5918) · [#5892](https://github.com/decolua/9router/issues/5892) · [Antigravity translator](../../open-sse/translator/request/antigravity-to-openai.js) |
| Claude tool argument streaming and native Codex phase | **Implemented on local routes.** Claude arguments stream incrementally on Chat. Native Codex keeps the supplied assistant phase, including partial_answer. Plain Claude text lacks the information for a synthesized native Codex phase. [CLIProxyAPI #8629](https://github.com/router-for-me/CLIProxyAPI/issues/8629) · [#8613](https://github.com/router-for-me/CLIProxyAPI/issues/8613) · [Claude stream test](../../tests/unit/translator-stream-contracts.test.js) · [Codex phase test](../../tests/unit/codex-cli-protocol.test.js) |
| Gemini tool IDs, parallel tool results, and wire errors | **Native SSE adapted and verified.** The post-commit error now carries the Google RPC numeric error code and canonical status, sanitizes the message, preserves measured usage, and reports failure to accounting. Other gateway streaming formats retain their own envelopes. Ordered tool identity already has local support. [CLIProxyAPI #8576](https://github.com/router-for-me/CLIProxyAPI/issues/8576) · [#8578](https://github.com/router-for-me/CLIProxyAPI/issues/8578) · [#8594](https://github.com/router-for-me/CLIProxyAPI/issues/8594) · [#8547](https://github.com/router-for-me/CLIProxyAPI/issues/8547) · [Local streaming](../../open-sse/utils/stream.js) |
| Codex bootstrap billing rejection and ambiguous replay | **Applicable policy boundary.** Definitive pre-output rejection, observed paid work and ambiguous acceptance remain distinct. Test the bounded inspector against those outcomes before changing retry behavior. [CLIProxyAPI #8527](https://github.com/router-for-me/CLIProxyAPI/issues/8527) · [#8568](https://github.com/router-for-me/CLIProxyAPI/issues/8568) · [Local accounting tests](../../tests/unit/reasoning-stream-terminal-usage.test.js) |

## Local operation counts

In a warm eight-account selection fixture, settings and connection reads each
fell from two to one and proxy resolutions fell from 17 to eight. The combo
stream fixture reduced JSON parses from 129 to 65. These are counted operations
under synthetic inputs. Production latency, live provider entitlement, balances,
and deployment outcomes require separate evidence. [Account selection](../../src/sse/services/auth.js) · [Combo streaming](../../open-sse/services/combo.js)
