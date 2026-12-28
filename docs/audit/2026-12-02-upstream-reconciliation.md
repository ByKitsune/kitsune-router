# 9Router and CLIProxyAPI review through December 2, 2026

> **Later source, December 28, 2026:** [Issue coverage and evidence](2026-12-28-upstream-reconciliation.md#scope-and-counts).

> Follow [the December 16 batch](2026-12-16-upstream-issue-batch.md) and [the December 25 results](2026-12-25-upstream-reliability.md) for the next review stages. Previously covered cases stay separate from newly fixed ones.

This review covers November 1 through December 2, 2026 UTC. The Kitsune
comparison base is `161015a899c057d7dc84877eb2f68be87555f55d`, 36 commits
after the published `v1.0.8` tag. The changes described as adapted below are
source changes for this checkout.

## Source snapshots

| Repository | Default branch snapshot | Date-window inventory |
| --- | --- | --- |
| 9Router | `master` at `5ae63d22847e07042e235b40e1d926b65e509013`, tag `v0.5.123` | 102 reachable commits and 3 tags. [Pinned changelog](https://github.com/decolua/9router/blob/5ae63d22847e07042e235b40e1d926b65e509013/CHANGELOG.md) |
| CLIProxyAPI | `main` at `52532d8f3d082d21360a192c6d76c8783847de97`, tag `v8.1.11` | 706 reachable commits and 43 tags. [Pinned source](https://github.com/router-for-me/CLIProxyAPI/tree/52532d8f3d082d21360a192c6d76c8783847de97) · [Release list](https://github.com/router-for-me/CLIProxyAPI/releases) |

GitHub issue and PR searches used creation dates and newest activity first.
November returned the requested sample of 45 issues and 45 PRs per repository.
December 1–2 returned 4 issues and 12 PRs for 9Router, and the requested 20
issues plus 13 PRs for CLIProxyAPI. The tables select items relevant to Kitsune's
gateway contracts. The branch inventory counts commits by committer timestamp.
GitHub reports can be newer than the pinned default branch or describe a distinct
fork, platform, product tier, or route.

The [November release artifact inventory](2026-11-upstream-release-artifacts.md)
records all three 9Router npm publications and all 41 CLIProxyAPI GitHub
publications in November UTC, with one row per release. Branch commits, Git tag
timestamps and distribution timestamps can differ.

## 9Router changelog

| Release | Changes relevant to Kitsune |
| --- | --- |
| `v0.5.116` | Public TTS voice listing bypassed the dashboard HTTP self-request. Jina/Tavily respected output format, tray startup gained readiness reporting, and DeepSeek packaging included its proof-of-work worker. Gemini translation retained follow-up tool parts and forwarded concrete image types. Codex image handling surfaced provider failures and moved toward native image generation. [Tagged changelog](https://github.com/decolua/9router/blob/1339107e624d1ab150c6a0c2c2ee22caa7e9db2f/CHANGELOG.md) · [npm](https://www.npmjs.com/package/9router/v/0.5.116) |
| `v0.5.119` | The catalog added Claude Fable 5.2, Haiku 5.5 and Gemini 4 Carbon. Multipart STT switched to a compatible FormData serializer, passthrough streams emitted a single completion sentinel, Codex image edits used their native endpoint, and Claude reset tracking handled missed intervals. Undici was pinned to retain that project's older runtime support. [Tagged changelog](https://github.com/decolua/9router/blob/d1970ac91561a8f4224cbfef7921dc8ee7dc7c5c/CHANGELOG.md) · [npm](https://www.npmjs.com/package/9router/v/0.5.119) |
| `v0.5.123` | Added GPT-6.2 Sol/Astra and expanded Antigravity Gemini 4 entries. The release revised account catalogs, typed Mistral stream chunks, ElevenLabs model/voice selection, and Cloudflare multipart deployment. It also contained identity and enforcement-oriented prompt changes outside the compatibility scope of this review. [Tagged changelog](https://github.com/decolua/9router/blob/5ae63d22847e07042e235b40e1d926b65e509013/CHANGELOG.md) · [npm](https://www.npmjs.com/package/9router/v/0.5.123) |

| Source change | Kitsune disposition |
| --- | --- |
| Public voice catalog | **Adapted.** The gateway and dashboard call the same server-side voice service after their respective route guards. The stored credential, proxy policy, timeout handling, language filter, and existing public response shape are retained. [9Router commit](https://github.com/decolua/9router/commit/a4069da) · [Kitsune service](../../src/sse/services/ttsVoices.js) |
| ElevenLabs OpenAI-style `voice` | **Adapted selectively.** A route with a bare `eleven_*` model accepts a separate `voice` field. The explicit combined model/voice tail wins, and bare legacy voice IDs still select the default ElevenLabs model. HTTP 400, 404 and 422 speech rejections return a request-scoped validation error without switching or cooling down the account. The existing account transport and audio format contract are retained. [9Router commit](https://github.com/decolua/9router/commit/72ad720c) · [Kitsune adapter](../../open-sse/handlers/ttsProviders/elevenlabs.js) |
| Web-fetch selector and Firecrawl | **Adapted selector, existing v2 adapter.** The public request accepts the discovered `provider/fetch` value and existing alias. Exact configured fetch combos retain priority. Firecrawl already uses v2 scrape with format validation and DNS-pinned transport, so the migration was verified through the existing fixtures. [Firecrawl issue #5590](https://github.com/decolua/9router/issues/5590) · [PR #5888](https://github.com/decolua/9router/pull/5888) · [Kitsune fetch handler](../../src/sse/handlers/fetch.js) · [Firecrawl fixtures](../../tests/unit/deep-firecrawl-v2.test.js) |
| STT multipart, Fal, and tray readiness | **Existing selective adaptations.** Kitsune has transport-safe multipart serialization, a bounded read-only Fal catalog check, and tray readiness. [STT commit](https://github.com/decolua/9router/commit/ec165e1c) · [Fal commit](https://github.com/decolua/9router/commit/0cf07ccf) · [Tray commit](https://github.com/decolua/9router/commit/8650b046) · [November reconciliation](2026-11-17-upstream-reconciliation.md) |
| Mistral typed stream chunks | **Existing independent implementation.** The public SSE pipeline normalizes Mistral typed answer/reasoning parts before the Claude converter. The ordinary stream test goes through normalization before checking the Claude wire. [9Router commit](https://github.com/decolua/9router/commit/213558f1) · [Kitsune protocol fixture](../../tests/unit/mistral-protocol.test.js) |
| Usage chart token units | **Adapted.** Token ticks and tooltips use the existing shared compact number formatter for K, M, B and T, including rounding across unit boundaries. Cost display and non-chart number thresholds keep their distinct formats. [9Router commit](https://github.com/decolua/9router/commit/6e3c16a1) · [Kitsune fixture](../../tests/unit/usage-compact-notation.test.js) |
| Kimi K3.1 metadata | **Existing account-aware handling.** The connector uses the account-returned native model ID and `limit.context`; absence remains unknown. Static upstream catalog limits are a separate observation. [9Router commit](https://github.com/decolua/9router/commit/7d32657c) · [Kitsune catalog](../../src/shared/utils/providerLiveModels.js) |
| Codex image protocol | **Existing native architecture.** Kitsune has a separate native Images transport, canonical `gpt-image-2`, compatibility aliases, typed bounded outputs, and durable usage acceptance. The upstream legacy host-model search/fallback pattern differs. [9Router native edits commit](https://github.com/decolua/9router/commit/85c91c4) · [Kitsune architecture](../ARCHITECTURE.md#native-codex-images) |
| Runtime dependency policy | **Different runtime requirements.** Kitsune runs Bun in production and verifies its Node compatibility floor separately. Upstream's temporary Undici pin targeted a different Node support range. [9Router runtime commit](https://github.com/decolua/9router/commit/94f141d) · [Kitsune install guide](../INSTALLATION.md) |

## CLIProxyAPI release ranges

| Window | Tags | Changes reviewed |
| --- | --- | --- |
| November 1–8 | `v8.0.49`–`v8.0.61` | `v8.0.49` was published November 1 UTC from an October 31 commit. Codex output budgets followed translation. Claude received standalone output effort from compatible requests, and Gemini/Antigravity multipart chunks retained both reasoning and answer text. OpenAI image stream keep-alives moved between complete frames. [Range](https://github.com/router-for-me/CLIProxyAPI/compare/v8.0.48...v8.0.61) · [Output budget](https://github.com/router-for-me/CLIProxyAPI/commit/01b24f1f) · [Reasoning and answer chunks](https://github.com/router-for-me/CLIProxyAPI/commit/c5251b57) |
| November 9–16 | `v8.0.62`–`v8.0.75` | Gemini 4 and Claude Fable 5.2 entered the catalog. Gemini tool calls retained upstream thought signatures and structured output mapped to native Claude fields. [Range](https://github.com/router-for-me/CLIProxyAPI/compare/v8.0.61...v8.0.75) · [Thought signatures](https://github.com/router-for-me/CLIProxyAPI/commit/91aca317) |
| November 17–23 | `v8.0.76`–`v8.1.2` | Codex WebSocket overload retained retry headers. The releases also refined Gemini follow-up tool results, Antigravity model families and credential-scoped signature storage. [Range](https://github.com/router-for-me/CLIProxyAPI/compare/v8.0.75...v8.1.2) · [Codex retry hints](https://github.com/router-for-me/CLIProxyAPI/commit/deacbf21) |
| November 24–30 | `v8.1.3`–`v8.1.8` and subsequent branch commits | Bounded stream terminal handling, Codex billing errors during startup, atomic auth-file writes, in-flight refresh during shutdown, and preservation of Gemini tool IDs and out-of-order parallel results. [Range](https://github.com/router-for-me/CLIProxyAPI/compare/v8.1.2...v8.1.8) · [First December tag including later November work](https://github.com/router-for-me/CLIProxyAPI/compare/v8.1.8...v8.1.9) |
| December 1–2 | `v8.1.9`–`v8.1.11` | Cancellation of plugin stream startup, progressive Claude tool-argument output, Codex assistant phase replay, authenticated session affinity, and narrower Antigravity signature validation. December 2 issues were visible after the latest tagged commit. [Range](https://github.com/router-for-me/CLIProxyAPI/compare/v8.1.8...v8.1.11) |

| Selected source | Contract reviewed |
| --- | --- |
| Codex billing errors before output | A definitive structured rejection before output can influence account selection; ambiguous acceptance and in-progress responses remain separate failure classes. [CLIProxyAPI #8527](https://github.com/router-for-me/CLIProxyAPI/issues/8527) · [Commit](https://github.com/router-for-me/CLIProxyAPI/commit/b2e33162) · [Replay discussion #8568](https://github.com/router-for-me/CLIProxyAPI/issues/8568) |
| Claude tool streaming | Incremental arguments belong to their existing content/tool identity; byte ordering and terminal usage must remain intact across format adapters. [CLIProxyAPI #8629](https://github.com/router-for-me/CLIProxyAPI/issues/8629) · [Commit](https://github.com/router-for-me/CLIProxyAPI/commit/6101a906) |
| Codex assistant phase | **Existing native replay confirmed with a regression.** The official Codex 0.173.0 schema defines optional `commentary`, `partial_answer` and `final_answer` phases. Native replay retains the supplied phase. Plain Claude text lacks enough information to infer a native Codex phase. [CLIProxyAPI #8613](https://github.com/router-for-me/CLIProxyAPI/issues/8613) · [Commit](https://github.com/router-for-me/CLIProxyAPI/commit/3d444a02) · [Official Codex schema](https://github.com/openai/codex/blob/fcff6f6317b59220fa4a928b10c8f75cc706960d/codex-rs/protocol/src/models.rs) · [Kitsune fixture](../../tests/unit/codex-cli-protocol.test.js) |
| Gemini tool IDs and multiple result turns | Match explicit tool IDs where supplied and preserve call/result ordering, media parts and follow-up text. Public Gemini and Vertex carriers differ, so target transport owns wire serialization. [CLIProxyAPI #8576](https://github.com/router-for-me/CLIProxyAPI/issues/8576) · [#8578](https://github.com/router-for-me/CLIProxyAPI/issues/8578) · [#8594](https://github.com/router-for-me/CLIProxyAPI/issues/8594) · [Kitsune architecture](../ARCHITECTURE.md#response-transport-contracts) |
| Credential state durability | CLIProxyAPI's atomic file watcher repairs apply to its own configuration/auth files. Kitsune uses SQLite writes, transaction fencing and explicit installation state migration. [Atomic writes](https://github.com/router-for-me/CLIProxyAPI/commit/6021aba9) · [Refresh shutdown](https://github.com/router-for-me/CLIProxyAPI/commit/32c0c459) · [Kitsune migration](../MIGRATION.md) |

## Recent issue triage

| Report | Kitsune comparison or follow-up |
| --- | --- |
| 9Router November 26–30 Codex parallel tooling and startup buffering | The caller's explicit parallel-tool policy survives translation. Native Codex Responses SSE forwards complete startup events before content. A shared-chunk fixture verifies that startup and overload retain wire order. [#5883](https://github.com/decolua/9router/issues/5883) · [#5923](https://github.com/decolua/9router/issues/5923) · [PR #5926](https://github.com/decolua/9router/pull/5926) · [Issue inventory](2026-12-02-upstream-issue-inventory.md) |
| 9Router November 27 Codex images | The report distinguishes an ignored array, missing public usage, error shape, interpretation of retry timing and request duration. Each condition needs a route-specific fixture for the Kitsune native path. [#5905](https://github.com/decolua/9router/issues/5905) · [Kitsune native image tests](../../tests/unit/deep-codex-image-stream.test.js) |
| 9Router November 28 Codex quota reset | A bounded quota probe can recover a typed lock for the same credential, workspace, and requested model when the provider explicitly reports available quota. The conditional write checks the exact lock observed by the probe. [#5914](https://github.com/decolua/9router/issues/5914) · [PR #5924](https://github.com/decolua/9router/pull/5924) · [Kitsune quota recovery](../../src/sse/services/codexQuotaRecovery.js) |
| 9Router November 28 Gemini schema and November 27 inline attachment typing | Preserve property names that overlap schema keywords and preserve the declared media type. Unsupported attachments belong in explicit validation; a native text attachment cannot be advertised as an image. [#5915](https://github.com/decolua/9router/issues/5915) · [PR #5920](https://github.com/decolua/9router/pull/5920) · [#5907](https://github.com/decolua/9router/issues/5907) · [PR #5918](https://github.com/decolua/9router/pull/5918) |
| 9Router November 27 persisted thinking signatures, December 1–2 provider failures | A restart must preserve the ownership of upstream signatures. The 403, generic 503 and long Claude stall reports concern different routes and failure phases. A failed request should retain bounded, redacted diagnostics without reclassifying the error as an invented quota or usable completion. [#5892](https://github.com/decolua/9router/issues/5892) · [PR #5894](https://github.com/decolua/9router/pull/5894) · [#5931](https://github.com/decolua/9router/issues/5931) · [#5936](https://github.com/decolua/9router/issues/5936) · [#5937](https://github.com/decolua/9router/issues/5937) |
| CLIProxyAPI December 2 terminal and accounting cases | **Existing behavior confirmed with added stream regressions.** An early Chat usage-only frame leaves Claude content and termination in order. Native Responses EOF without a terminal emits a failure and records a failed attempt. The Gemini stream keeps measured tokens after a later error. The Go AI Studio WebSocket relay and Kitsune's Gemini HTTP streaming path use different transports. [#8676](https://github.com/router-for-me/CLIProxyAPI/issues/8676) · [#8677](https://github.com/router-for-me/CLIProxyAPI/issues/8677) · [#8679](https://github.com/router-for-me/CLIProxyAPI/issues/8679) · [Kitsune fixtures](../../tests/unit/reasoning-stream-terminal-usage.test.js) |
| CLIProxyAPI December 1–2 Claude plan and Anthropic rate limits | Optional plan metadata needs its authenticated management boundary. Public rate-limit responses should preserve meaningful retry timing without leaking credentials or inventing account entitlement. [#8658](https://github.com/router-for-me/CLIProxyAPI/issues/8658) · [PR #8639](https://github.com/router-for-me/CLIProxyAPI/pull/8639) |
| CLIProxyAPI December 2 Antigravity signature and catalog cases | The reports distinguish signed continuation ownership, camelCase/snake_case reader coverage, display aliases, and native provider thinking enums. Derive support from transport-specific validation and official catalog data where available. [#8651](https://github.com/router-for-me/CLIProxyAPI/issues/8651) · [#8652](https://github.com/router-for-me/CLIProxyAPI/issues/8652) · [#8653](https://github.com/router-for-me/CLIProxyAPI/issues/8653) · [#8654](https://github.com/router-for-me/CLIProxyAPI/issues/8654) · [#8659](https://github.com/router-for-me/CLIProxyAPI/issues/8659) |

The Bun verification passed 247 cases across eight suites. These cover
configured proxy transport, auth and rate-limit boundaries, native voice
selection, guarded web fetch, compact chart labels and stream terminal handling.
The review used Git snapshots, GitHub issue text and synthetic fixtures. Live
provider acceptance, plan availability and current billing require separate
evidence.
