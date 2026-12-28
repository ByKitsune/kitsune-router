# Client and model catalog reconciliation

A model can appear in a client picker, the router's registry or an account's live catalog without being available for this request. Check the **provider, full native model ID, service kind and account** before changing a route or its limits.

## Reading discovery on master

These are the JavaScript source rules, including the [December 28 reconciliation](audit/2026-12-28-upstream-reconciliation.md#models-and-availability) after [v1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2). They do not describe a new release. The [dated inventories](#dated-evidence) below are historical.

| Question | Where to look | What the result means |
| --- | --- | --- |
| What can I select? | `GET /v1/models` for chat, or `/v1/models/{kind}` with `image`, `image-to-text`, `embedding`, `stt`, `tts`, `music`, `video` or `web` | Advertised routes, not a health check. `web` combines search and fetch. A speech or embedding entry is not a chat capability. |
| Is this exact route advertised? | `GET /v1/models/{provider}/{model}` | Keep nested namespaces and tags intact. A `404 model_not_found` here is not a retirement notice and does not delete a saved alias. |
| What does a model accept? | `GET /v1/models/info?id=gemini/gemini-2.5-flash-lite&kind=stt` | A passive reference lookup. Specify `kind` for duplicate IDs. Its `endpoint` describes the gateway service, not the upstream transport. Built-in facts can be available before any connection exists. |
| Which Gemini methods can the client call? | `GET /v1beta/models` or `/v1beta/models/{id}` | Read `supportedGenerationMethods`. Translated generation does not imply a native tokenizer or embedding route. |
| Which claim is being compared? | [Publisher releases](../open-sse/config/clientReleases.json), [wire versions](../open-sse/config/clientVersions.js) and authenticated dashboard `/api/models` | The publisher inventory records Codex 0.180.0 and Claude Code 2.1.358; the corresponding account transport pins are 0.177.4 and 2.1.346. Neither pair identifies the installed client. Release data is informational, not permission to present a different client identity. Public metadata omits private audit paths and build evidence. |

**When lists differ.** [Discovery](../src/app/api/v1/models/route.js) combines explicit model selections across active connections. An unrestricted sibling can contribute additional models. At most one suitable unrestricted account supplies live metadata for a provider, not a union of every account's grants. A complete empty list is different from an unavailable catalog. A replacement key, workspace or transport must not inherit another credential's live result. A temporary cooldown need not remove a suggestion; disabled, restricted and reauthentication-required accounts do not contribute. Credential-free routes and virtual web services can appear before setup.

**When a listed route is refused.** On Codex and Antigravity a nonempty [account selection](../src/shared/utils/enabledModels.js) also restricts dispatch to the resolved selector. A Codex base ID, its `-review` alias and its speed variants are separate selections, even when the upstream model is identical. Do not treat other providers' suggestion lists as universal access controls. Native Gemini count and embedding actions make their own account and model checks. A saved alias or a custom declaration cannot grant upstream permission. For Google Code Assist OAuth, read the [suspension and permanent-ban warning](audit/2026-12-22-js-router.md#google-oauth-risk) before considering any connection.

**When limits disagree.** Inspect `context_length`, `max_input_tokens` and `max_completion_tokens` independently. A missing ceiling is unknown. `thinking.levels` describes selectable effort, not a token limit or [processing speed](PROCESSING-SPEED.md). An embedding dimension is a vector length. A [chat combo](../src/app/api/v1/models/comboLimits.js) uses the smallest applicable limit for each field across its resolved members. An unknown participating limit can suppress that field; an explicit combo cap can supply a missing value or lower a known one, never raise a smaller route ceiling.

For example, the December review publishes the OpenAI specification on `cx/gpt-6.1-sol` as a **reference** (1,050,000 / 922,000 / 128,000), not as a measured ChatGPT account limit. The 0.160.0 CLI snapshot below and the later 0.177.0 catalog report different default contexts. Use the installed client for compaction settings. Codex does not acquire OpenAI PDF support or API billing through the catalog mapping. For `ag/claude-sonnet-5-5`, the registry now maps the base ID to the high tier, but the plan, document support and price must not be inferred from the Anthropic API. [GPT-6.2 comparison](GPT-6.2.md) · [Public metadata cases](../tests/unit/public-model-contracts.test.js)

### Choosing a replacement

A [retirement](../open-sse/providers/modelLifecycle.js) applies to the provider, service and exact upstream ID, including aliases that resolve to it. A confirmed shutdown can return `410 model_retired` even for a saved selection. The router does not rewrite the selection or submit a paid replacement. A deprecated listing, a publisher redirect and a missing catalog entry are different from a shutdown. For a date without a time zone, the gateway waits for that civil date to end everywhere.

- **Cloudflare Workers AI.** The [November 20, 2026 shutdown](https://developers.cloudflare.com/changelog/post/2026-11-05-planned-model-deprecations/) includes `@cf/moonshotai/kimi-k2.6`, `@cf/moonshotai/kimi-k2.7-code`, `@cf/google/embeddinggemma-300m` and specific image IDs. It does not make `-fp8` and `-fp8-fast` interchangeable. K2.5's earlier redirect to K2.6 is not a migration path. For chat with images, check the [registered alternatives](../open-sse/providers/registry/cloudflare-ai.js): `cloudflare-ai/@cf/google/gemma-4-26b-a4b-it`, `cloudflare-ai/@cf/deepseek-ai/deepseek-v4.1-flash-1017`, `cloudflare-ai/@cf/deepseek-ai/deepseek-v4.1-flash-1214` and `cloudflare-ai/@cf/thinkingmachines/inkling-2-small`. Use the connection's Account ID and API token. Some models require a paid plan or prepaid credits.
- **[Kimi Code](https://www.kimi.com/code/docs/en/kimi-code/models.html).** Check the account's `limit.context`. For `kimi/k3.1-pro`, [plan limits](https://www.kimi.com/code/docs/en/third-party-tools/opencode.html) are 262,144 on Plus/Moderato and up to 1,048,576 on Pro/Allegretto and above. `kimi/k3-256k` takes images but not video. `kimi/k3.2-flash` requires thinking (`low`, `high` or `max`). At 20:00 UTC+8 on January 12, 2027, `kimi/kimi-for-coding-highspeed` is scheduled to retire; `kimi/kimi-for-coding` keeps its ID and billing identity but adopts K3.2 Flash capabilities. This is not a Moonshot API tariff. [NVIDIA's `nvidia/moonshotai/kimi-k3.1-pro`](https://build.nvidia.com/moonshotai/kimi-k3_1-pro/apireference) has its own text/image contract: 1,048,576 context, 65,536 maximum output, no verified separate input ceiling.
- **Vertex AI.** On `vertex` and `vertex-partner`, [reviewed Claude IDs](../open-sse/config/vertexConfig.js) such as `claude-sonnet-5-5` or `anthropic/claude-sonnet-5-5` use [Messages via `rawPredict` or `streamRawPredict`](https://docs.cloud.google.com/gemini/platform/models/partner-models/claude/use-claude). Use Google OAuth, explicitly supplied `authorized_user` credentials or a service account, not a raw API key. `vertex/deepseek-ai/deepseek-v4.1-flash-maas` and `vertex/zai-org/glm-5.2-maas` instead use [OpenAPI Chat](https://docs.cloud.google.com/gemini/platform/models/maas/call-open-model-apis) with the publisher namespace intact. An arbitrary slash is not a protocol selector. Check project access and [location](https://docs.cloud.google.com/gemini/platform/resources/locations); an explicit location takes precedence over model defaults.
- **GitHub Copilot.** A [disabled model or incompatible HTTP endpoint](../tests/unit/copilot-grok-wire.test.js) in the selected account's catalog blocks that route for that registration. A model name cannot override the denial. A clear Chat endpoint rejection can select Responses on eligible models, not on Claude or Gemini and not after evidence of accepted work. For a [single-model lookup](../tests/unit/copilot-retired-fallback-catalog.test.js), an unverified catalog miss returns `503 model_discovery_unavailable`; confirmed absence returns `404 model_not_found`. Neither response rewrites a saved selector.
- **MiMo Free.** The legacy `mmf/` and `mimo-free/` selectors remain recognizable, but a custom declaration cannot restore the withdrawn channel to discovery. An attempt stops locally with HTTP 410, without submitting the prompt to a paid Xiaomi service. This restriction is specific to the channel, not every service hosting a MiMo model.

### Embeddings

Use `POST /v1/embeddings`. Keep the provider prefix **and** the full native ID. Rebuild an index for a new embedding model rather than mixing old and new vectors. [Request and vector checks](../tests/unit/embedding-wire-contracts.test.js) · [Reviewed limits](../open-sse/providers/metadata/mediaModels.js)

| Gateway model | Input and vector contract |
| --- | --- |
| `cloudflare-ai/@cf/baai/bge-base-en-v1.5`, `cloudflare-ai/@cf/baai/bge-large-en-v1.5`, `cloudflare-ai/@cf/baai/bge-small-en-v1.5` | [Workers AI embeddings](https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/) take text or text batches. Each text has a 512-token ceiling; fixed vector widths are 768, 1,024 and 384 respectively. |
| `cloudflare-ai/@cf/baai/bge-m3` | Fixed width 1,024. The 60,000-token context figure is **not** a verified per-text allowance. |
| `nvidia/nvidia/nemotron-3.5-embed-8b` | Select [Nemotron](https://build.nvidia.com/nvidia/nemotron-3_5-embed-8b/apireference) explicitly after the August 24, 2026 retirement of [hosted E5 v5](https://build.nvidia.com/nvidia/nv-embedqa-e5-v5) (`nvidia/nvidia/nv-embedqa-e5-v5`). Set `input_type: "query"` for text searches or `"passage"` for indexing, including image inputs. Maximum input 10,240 tokens; `dimensions` 1–4,096 (default 4,096); `truncate` is `NONE` or `END`. |
| `jina-ai/jina-embeddings-v5-text-small`, `jina-ai/jina-embeddings-v5-text-nano` | Input ceilings 32,768 and 8,192 tokens; widths 1,024 and 768. The [Jina adapter](../open-sse/handlers/embeddingProviders/openai.js) sends `encoding_format` as `embedding_type` and preserves typed groups on models that support them. The [catalog](https://api.jina.ai/v1/models) does not establish the currency and unit of its raw prompt prices. These are not [Jina Reader](WEB-SEARCH.md) routes. |

### Images, speech and video

For native Gemini speech, a known failure to establish a connection is different from losing the response after uploading a request. If delivery is uncertain, the router stops without retrying through another account or marking the account unhealthy. A missing response header does not prove that the provider received nothing. [Network and cancellation cases](../tests/unit/gemini-native-endpoint.test.js) · [Loopback upload checks](../tests/unit/reconciliation-transport-gemini-native.test.js)

- [Stability AI](https://docs.stability.ai/release-notes) retired its direct image service on December 10, 2026 at 23:59 EST. Custom IDs on that service also stop before submission. Other hosts have separate schedules. On [Codex Images](../open-sse/providers/registry/codex.js), only the legacy `gpt-5.5-image`, `gpt-5.4-image` and `gpt-5.3-image` aliases select `gpt-image-2`. A Gemini API-key image ID such as `gemini/gemini-nano-banana-3` does not confer Antigravity access.
- On the Gemini Developer API, [retired TTS previews](https://ai.google.dev/gemini-api/docs/deprecations.md) do not select `gemini/gemini-3.8-flash-tts` or `gemini/gemini-3.8-flash-lite-tts` automatically. Choose one explicitly for [speech generation](https://aistudio.google.com/docs/speech-generation.md?generate-content=true). For recorded audio, `gemini/gemini-3.5-transcribe` and `gemini/gemini-transcribe-1` use the [dedicated transcription schema](https://aistudio.google.com/docs/transcribe.md?generate-content=true), not a Live socket. On `hf/openai/whisper-large-v3`, omit `language` or use `auto`; the [Hugging Face endpoint](https://huggingface.co/docs/inference-providers/tasks/automatic-speech-recognition) does not offer a forced language here.
- Google retired the [Developer API Veo previews](https://aistudio.google.com/docs/video#veo) `veo-3.1-generate-preview`, `veo-3.1-fast-generate-preview` and `veo-3.1-lite-generate-preview` on October 22, 2026. These return `410`, not a job. **`gemini/gemini-omni-1.2-flash` is a separate paid choice** for `POST /v1/videos/generations`, using a direct Gemini API key. Send JSON with a text `prompt` up to 8 KiB in UTF-8. Optional fields: integer `duration` (3–10 seconds), `aspect_ratio` (`16:9` or `9:16`) and `resolution` (`360p` or `720p`).
- [Omni](https://aistudio.google.com/docs/omni#rest-response-schema) returns one completed inline MP4 data URL in `data[0].url` (4 MiB decoded, 6 MiB upstream JSON maximum). No files, edits, polling, idempotency key or automatic retry. `store: false` is not a provider retention guarantee. [xAI video](../tests/unit/gemini-video.test.js) remains asynchronous: retain the creating response's `x-kitsune-router-connection-id` for `x-connection-id` on polls. Do not resubmit an ambiguous generation.

### Reading current prices

A provider-reported charge, a tariff estimate and a subscription or credit comparison are separate. A charge alone does not reveal a token split. A known subtotal is not a complete price: preserve measured zeroes, and leave unknown totals `null`. The [current accounting rules](audit/2026-12-28-upstream-reconciliation.md#usage-and-prices) do not automatically reprice history.

- [Standard modality estimates](../open-sse/config/modalityPricing.js) use measured components for direct OpenAI Images, Gemini images, Embedding 2 and separately priced audio or cached input. Counts must reconcile; images, seconds, characters, dimensions and token-hours are not text tokens. [Codex purchased credits](https://learn.chatgpt.com/docs/pricing.md#token-rates) for GPT Image 2 require the appropriate text/image breakdown, not the public API dollar rate.
- [Omni Standard](https://aistudio.google.com/docs/pricing#gemini-omni-1.2-flash) was observed at **USD per million tokens**: 1.50 input, 9 text and thinking output, 12 video output. The [estimate](../tests/unit/provider-meter-pricing.test.js) starts at `2026-12-28T16:53:58Z`. Duration, undivided output, an unpriced cache component or an earlier timestamp cannot establish a total.
- Count nested reasoning and cache components once, within their inclusive totals. Do not mix OpenAI 30-minute/12-hour writes with Anthropic 5-minute/1-hour creation. For Gemini Developer API Carbon, Argon, Neon and Hydrogen, the [January 12, 2027 schedule](https://aistudio.google.com/docs/caching#gemini-4-caching-pricing-changes) applies to measured five-minute writes from `08:00 UTC` in the [gateway estimate](../open-sse/config/geminiApiPricing.js), after both UTC and Pacific midnight. These replace ordinary input at 1.25 times the delivered tier's input rate; Batch keeps its input rate. Storage remains separate.

## Dated evidence

The [client release comparison](audit/2026-12-12-client-releases.md), [wire refresh](audit/2026-12-13-client-wire-refresh.md), [models.dev pricing and capability refresh](audit/2026-12-12-modelsdev-refresh.md) and [December 16, 2026 refresh](audit/2026-12-16-modelsdev-refresh.md) cover later changes, including Codex-to-OpenAI capability mapping, healthcare, dated GPT-4o, Copilot GPT-6 and Cerebras registrations and the all-provider pricing audit. The [December 6 gateway registrations](audit/2026-12-06-gateway-models.md) and [hosted provider changes](audit/2026-12-06-hosted-provider-routes.md) document the earlier expansion.

Research date for the following baseline: 2026-10-06 (Asia/Jakarta). Source baseline: `ff469a0768a854ebe7d6d5936702c669c5cd91f5`.

For the later all-registry pricing/capability review and runtime-localization
follow-up, see [audit 22](audit/22-pricing-capability-localization-2026-10.md).
Its pinned source reconstruction and coverage reports are separate from the
dated inventories below; neither snapshot establishes account access or invoices.

## Scope and evidence

The October 6 baseline inventory contained 119 active provider definitions and 1,044 static provider/model rows. The resulting registry contained 1,164 rows: 120 additions (100 chat, 8 image, 6 embedding, 6 TTS), with no baseline rows removed. Reviewed factual metadata covered 342 exact provider/model records across 36 providers. Some records described compatibility variants rather than standalone registry rows.

`model-catalog-coverage.json` enumerated every static row in that review and explicitly marked rows not individually reverified. Enumeration was exhaustive; internet verification of every historical value was **not** complete. The 827 preserved, individually unverified rows are not certified accurate. Separate media research enumerated 70 providers and 288 provider/kind/ID definitions, including voice/language surrogates rather than only independent models.

The fetched models.dev catalog contains provider-scoped limits, modalities, costs and tier information. It is a comparison source, not proof that an IDE subscription or individual account can serve a model.[1]

Official endpoint-specific documentation takes precedence over a generic family record. API context, maximum input, maximum output, client configuration ceilings and compaction thresholds remain separate. No production database, authenticated provider account, live inference or deployment was used.

## Important context correction

GPT-6.1 Sol's OpenAI API specification is **1,050,000 total context**, **922,000 maximum input**, and **128,000 maximum output**.[2]

The official Codex `rust-v0.160.0` model catalog instead declares **272,000 default context** and **872,000 maximum configurable context** for this model. The protocol calls the latter the “Maximum context window allowed for config overrides”; it separately defines 95% effective context and a 90% automatic-compaction threshold.[3][4]

At this baseline, the selected Codex configuration value remained separate from API maxima in `metadata.limits`; unverified route input/output maxima were `null` and omitted from top-level numeric fields. The later [December comparison](audit/2026-12-16-modelsdev-refresh.md) supersedes that display rule for models with public specification references. A live CLI `context_window` is not a replacement for the referenced model window. Operator declarations remain scoped to the provider, model and service.

## Client updates

The following channel and version observations belong to the October 6 baseline.

- Claude Code: latest-channel non-prerelease `2.1.289` and inspected Stainless SDK `0.128.0`. The explicit stable tag is `2.1.285`; next-only `2.1.290` is not selected. Existing runtime assumptions and beta entitlement flags were not broadened.[13]
- Kiro CLI: `2.27.0`, including the previously stale connection-test User-Agent. The IDE version remains a separate identity.[15]
- Kimchi: `1.6.0`.[16]
- CodeBuddy CN CLI: `2.161.3`; the unverified INTL IDE-labelled wire profile remains separately pinned rather than pretending the CN CLI release verifies it.[14]
- Gemini CLI remains `0.62.0`; its OAuth Code Assist header now follows the inspected auth-library branch rather than the API-key genai branch.[17]
- Copilot chat/models API identity follows the bundled `copilot-api` versioned behavior; token/user-info retains its different API date.[18]
- Antigravity IDE, CLI and Hub remain distinct release lines. Updating a CLI changelog reference does not change the IDE fingerprint or enable account-gated models.[20]

Codex, Cursor, Kiro IDE, Grok stable, Zed, OpenCode and Qoder pins were researched and retained where unchanged. Trae, Windsurf and Devin source definitions were inactive at that baseline. Protocol-specific checksum/signing identities and unverified bundled runtime pins were not guessed from unrelated package releases.

## Consistency repairs

- Browser-safe generated provider identity metadata covers canonical IDs, storage/display aliases and declared upstream model aliases without importing server registries into browser resolvers.
- Capabilities and pricing use consistent provider identity. Exact native namespaces and `:free` routes remain distinct; catalog schema v3 rejects old normalized cache files.
- Daily catalog joins distinguish Kimi Code/Z.ai coding plans from direct API products. Reviewed provider-specific facts apply to exact resolution paths without replacing unrelated gateway protocol restrictions.
- Public/dashboard discovery preserves native model IDs, live typed metadata, custom overrides, intentional chat/STT duplicate IDs and no-auth providers. Operator-declared runtime capabilities are scoped by provider and native model ID.
- Numeric custom input/context/output values persist separately. Public chat listings expose `max_input_tokens` where known, rather than conflating it with `context_length`.
- Long-context reasoning follows the relevant output tariff when appropriate; saved partial user tariffs merge consistently for display and billing. An inclusive threshold can be explicitly declared instead of forcing every provider into a strict-greater-than rule.
- Per-model target transport now follows the translation target when no supported native source transport exists. Models declared Responses-only by the gateway dispatch to `/responses`; native compatible transports retain precedence and stale credential transport state is cleared. GPT-6.1 Sol uses this gateway policy to support tool calls consistently; its upstream Chat Completions endpoint also supports requests without tools.[2]

## Pricing semantics

xAI's documented long-context boundary is inclusive; Gemini pricing distinguishes output thinking, cached reads and time-based storage. These cannot be represented by a universal cache-write multiplier.[6][7]

DeepSeek publishes peak and off-peak schedules. The October 6 implementation retained the rates and schedule but did not select them automatically.[5] See the [October 29 addendum](#2026-10-29-source-follow-up-addendum) for the later recorded-time selection.

Subscription quotas, regional CNY tariffs, images, characters, duration and modality-specific token prices remain labelled in `metadata.billing`. Only compatible USD-per-million-token quotes enter the token calculator. Unknown tariffs are shown as “Not specified,” not as zero/free; numeric usage costs remain local estimates, not guaranteed upstream invoices.

OpenAI image pricing separates text/image input and image output. Gemini Embedding 2's input allowance and embedding dimensions are not completion-token limits.[10][11] The Gemini adapter for `/v1/embeddings` takes text. The separate [native Gemini actions](../src/app/api/v1beta/models/nativeActions.js) on `master` accept structured `content.parts` for eligible Gemini API-key models; supported media still depends on the model.

## New-model safety and explicit deferrals

OpenCode Go additions use documented model-specific Messages or Responses endpoints, not a blanket Chat Completions route.[9]

Antigravity documentation advertised plan-gated Claude 5.5 models, but the October review did not independently establish the exact internal IDs or account limits.[8] The [later registry entries](../open-sse/providers/registry/antigravity.js) describe routing, not authenticated access.

Cohere output ceilings are corrected from its model reference, but additional Aya models remain deferred because the documented compatibility endpoint differs from the pre-existing registry transport.[12][19]

Other explicit gaps are preserved in the coverage file and research handoff:

- No claim of live serving, account entitlement or universal Command Code major-version protocol compatibility.
- Incompatible realtime, managed-agent, WebSocket STT and missing media adapters were not added merely because a catalog lists them.
- OpenRouter/MiniMax image protocol corrections, existing historical media table drift, Qoder Lite retirement handling, and some hosted provider tariffs remain separate follow-up work.
- Existing unreviewed family estimates and dated compatibility IDs are retained for backward compatibility, not newly validated.
- 9router issues were triaged against this fork. Unrelated namespace-tool translation, Cursor exec and nested Qoder queue defects were not silently bundled into the catalog change.

## Verification

The October review used isolated HOME/DATA_DIR, fresh test secrets and disabled live-provider flags. It recorded RED/GREEN regression evidence, full Vitest, zero-warning ESLint, a production Next build, provider/alias/OAuth baselines, built-server model/pricing API reads, SQLite custom-limit read-back and a Chromium pricing form smoke with intercepted save. These were not provider inference checks or validation of the current branch.

The exact final gate totals and reviewed source hashes are recorded in the external handoff, so later review corrections do not leave a stale count in this document.

## 2026-10-17 reconciliation update

The October 17 [models.dev snapshot](https://models.dev/api.json) contained 232 providers and 8,987 model records. The captured JSON has SHA-256 `60f5bc3e74aa0d883eea10839f599cb92e0f0dfbd010e182234318999439be99`; no record had a future `last_updated` date relative to that audit.

The registry audit compared exact catalog products and literal or declared upstream IDs. It did not select the widest vendor leaf or treat decimal/binary token counts as interchangeable. Explicit primary-source overrides, route ceilings and unknown fields remain qualified results, not agreement or serving verification.

Native frontier limits recorded for those endpoints on October 17:

| Native route | Total context | Separate input ceiling | Common output ceiling |
| --- | ---: | ---: | ---: |
| OpenAI GPT-6.1 Sol | 1,050,000 | 922,000 | 128,000 |
| Anthropic Opus/Sonnet/Haiku 5.5 | 1,000,000 | Not independently specified here | 128,000 |
| Gemini 4 Argon, legacy GenerateContent | 1,048,576 unified | Shared window | 32,768 non-streaming |

Argon's legacy streaming route supported 65,536 output tokens. The model page described the newer Interactions API's synchronous allowance; long decode required continuation handling. Those modes did not turn a single GenerateContent request into a one-million-token output endpoint. The [Developer API registry](../open-sse/providers/registry/gemini.js) now records Google's December 15 redirect from Argon to Carbon at Carbon rates.

Catalog schema v4 preserves independent `maxInput`, `contextWindow` and `maxOutput`, including differences below ten percent. Explicit text-only, non-reasoning and no-tool facts override fallback guesses. Operator declarations and exact primary/route facts remain authoritative. Custom/live ingestion accepts `context_window` and `max_output_tokens` without relabelling a prompt-only limit as total context.

Public discovery keeps the established fields `context_length`, `max_input_tokens` and `max_completion_tokens`. Provider-native spellings normalize into those fields; the metadata retains API/client/mode provenance separately.

Usage pricing preserves unknown components as `null`, keeps free zeroes, and distinguishes five-minute from one-hour cache writes. Saved base/tier overrides retain their explicit component values. Native currency, subscription, media and time-dependent reference tariffs do not become guaranteed USD token invoices.

The [test guide](../tests/README.md) lists the reproducible gates. The [lifecycle audit](audit/12-model-lifecycle-audit.md) records retirement, eligibility and unmatched-route distinctions. Published release artifacts remain unchanged.

## Sources

[1] https://models.dev/api.json — models.dev complete model metadata API
[2] https://developers.openai.com/api/docs/models/gpt-6.1-sol.md
[3] https://raw.githubusercontent.com/openai/codex/rust-v0.160.0/codex-rs/models-manager/models.json
[4] https://raw.githubusercontent.com/openai/codex/rust-v0.160.0/codex-rs/protocol/src/openai_models.rs
[5] https://api-docs.deepseek.com/quick_start/pricing
[6] https://docs.x.ai/developers/pricing
[7] https://ai.google.dev/gemini-api/docs/pricing
[8] https://antigravity.google/docs/models.md
[9] https://opencode.ai/docs/go
[10] https://developers.openai.com/api/docs/models/gpt-image-2.5-flare.md
[11] https://ai.google.dev/gemini-api/docs/models/gemini-embedding-2
[12] https://docs.cohere.com/docs/models.md
[13] https://registry.npmjs.org/@anthropic-ai/claude-code
[14] https://registry.npmjs.org/@tencent-ai/codebuddy-code
[15] https://kiro.dev/changelog/cli/2-27
[16] https://github.com/getkimchi/kimchi/releases/tag/v1.6.0
[17] https://raw.githubusercontent.com/google-gemini/gemini-cli/v0.62.0/packages/core/src/core/contentGenerator.ts
[18] https://registry.npmjs.org/@vscode/copilot-api/-/copilot-api-0.5.2.tgz
[19] https://docs.cohere.com/docs/compatibility-api.md
[20] https://antigravity.google/docs/changelog.md

## 2026-10-29 source follow-up addendum

This addendum describes the October 29 worktree, not a rewrite of the dated records above or evidence of a new release, deployment, live-provider entitlement or invoice. Pricing was still subject to final integration verification.

### Pricing scope and coverage tradeoff

Provider billing resolution no longer uses unscoped generic vendor-family fallbacks as if they were a route's tariff. This avoids cross-product price attribution but reduces future cost coverage: a read-only comparison of the same pre-change static LLM registry found many previously numeric routes now resolve unknown, especially among Kiro, CodeBuddy and gateway subscription routes. This observation is scoped to that comparison, not a complete inventory. Previously stored historical costs are unchanged.

The earlier selected [models.dev](https://models.dev/api.json) snapshot references use exact provider/product and literal model IDs, not generic family matches. Verification against the captured payload found 146 distinct matching provider/model pairs across 149 registry rows with catalog costs under the selected product mappings; all are included among 163 extracted references. This does not claim coverage of other products, dynamic models, or later catalog changes. References are informational and are not account invoices, entitlements or availability claims. A narrower opt-in set of 16 text-only hosted pairs may provide input/output estimates for recorded timestamps from the captured observation until strictly before 24 hours later. The capture time is `2026-10-28T18:11:32.422Z`; estimates are not backdated and expire after that window. Other route-specific quotes and operator overrides are separate. Unverified used cost components remain `null`, so a known subtotal is not necessarily a complete total.

From a source checkout, `bun scripts/verify-modelsdev-pricing.mjs --extraction-only` checks the compact extraction against the historical registry. Pass the original captured JSON path instead of `--extraction-only` to check its pinned hash and snapshot coverage. The compact extraction cannot independently establish the full payload's provenance, completeness or estimate eligibility, and a later download of the changing endpoint cannot reproduce the original snapshot by itself.

The DeepSeek time-of-day limitation in the 2026-10-06 record is historical. Current source implements recorded-time native schedule selection for reviewed DeepSeek routes, with a finite reviewed holiday calendar; unreviewed or invalid inputs can remain unknown. The earlier OpenCode Go endpoint statement also describes its dated additions: the current registry has per-model `supportedFormats` and `targetFormat`, including Chat-only and multi-endpoint models. Neither change proves a live account's billing or access.

### Usage and Ollama Local discovery

The usage dashboard debounces committed-update events and refetches selected-period statistics and chart data. Retained snapshots keep their original period labels, and failures offer retry. Live request fields stream independently. The original cause of the user's browser issue remains unconfirmed.

Ollama Local speech and embeddings require an active registered connection, with an optional API key. Public speech defaults to WAV, supports PCM and JSON-wrapped WAV, and rejects explicit MP3; listed Phonon tags are selectable, not evidence of installation. The embedding adapter forwards literal IDs. Its discovery shows operator-declared embeddings and recognizable whitelist IDs, not an installed inventory; `enabledModels` filters discovery candidates rather than proving universal request enforcement, and custom declarations and aliases can also appear. Both adapters reject redirects and relay configurations that cannot guarantee redirect refusal. Direct internal `handleTtsCore` calls retain their separate MP3 default and do not forward the public route's voice, cancellation, speed or instructions options; explicit WAV is the tested internal path.


### Later complete-registry audit and observation refresh

The [subsequent audit](audit/22-pricing-capability-localization-2026-10.md) records
all 1,302 registry rows against the pinned official source reconstruction at
`91395aca0144ed1a54cdd527dc9d7eb682e1e4cd`, rather than reusing the earlier capture.
It corrects unsupported generic numeric capability defaults and exact-product
Boolean mismatches while preserving qualified primary-source limits and unknowns.

The observation captured for that audit had 1,411 exact reference IDs across 30 products;
297 configured rows have a reference. These are coverage counts, not invoice
proof. The eligibility rules admit 359 public text-token IDs, including dynamic
catalog entries, rather than promoting subscription, media, conditional or
quote-only prices into token charges. The row-level audit explicitly records
481 rows with known input/output rates, 28 with partial rates and 793 without a
usable token reference; known input/output does not imply that cache, reasoning
or other incurred components have a price.

The scheduler now validates a complete fresh payload before publishing a
private immutable observation. It normally attempts refresh every six hours;
304 responses and failed fetches do not renew the 24-hour estimate window.
Request timestamps select the applicable whole observation, including prior
observations for in-flight work. Removed rows cannot fall back to obsolete
prices after a newer observation applies. Operator overrides and recorded
history remain separate. The source reconstruction was used because this
environment's direct API request returned HTTP 403; synthetic refresh tests are not
live HTTP acceptance evidence.

On `master`, **Usage at current rates** compares retained request history with current rates. It does not by itself change the stored estimate. Daily summaries can cover more requests than the remaining history. Under **Update usage estimates**, preview the selected period before applying any changes. Recording Codex and Claude Code API equivalents for new requests is a separate opt-in. Neither these USD comparisons nor the separate Codex purchased-credit estimate establishes a subscription charge. Missing measurements or prices must not become free usage. [Usage and tier accounting](PROCESSING-SPEED.md#eligibility-and-cost)
