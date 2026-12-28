# December 3 provider and model inventory

> **Later source, December 28, 2026:** [Effective catalog and model retirements](2026-12-28-upstream-reconciliation.md#models-and-availability).

> For later service-specific model and pricing counts, use [the December 22 report](2026-12-22-model-pricing.md); the linked CSV below still refers to this date only.

The inventory records Kitsune's built-in model IDs by provider and service kind.
Account-issued catalogs, local Ollama installations, operator-defined aliases and
custom endpoints can supply additional IDs at runtime. A registered ID identifies
a router configuration. Access depends on the endpoint, account and region.
[Download the CSV](data/2026-12-03-model-inventory.csv)

## Coverage

| Measure | December 3 result |
| --- | ---: |
| Provider definitions | 123 |
| Top-level registered model rows | 1,556 |
| Added top-level provider/model/kind combinations since `9baab866` | 69 |
| Existing top-level rows newly marked deprecated | 55 |
| Inventory rows including media, service selectors and providers without static IDs | 1,684 |
| Distinct wire IDs in public discovery with an empty configuration | 1,471 |

The top-level rows include 491 chat routes with an exact models.dev reference,
831 without a matching model or equivalent product, and 234 non-chat rows.
The capability comparison found 36 differences with earlier primary-source
declarations. A route can have a verified context window and an unknown output
limit. Of the 1,556 top-level rows, 659 have both input and output token rates,
28 have partial token pricing, and 869 have no established token tariff. Those
rows include media, subscriptions, credits, and unpublished production prices.
The export keeps native billing details for these cases.

The frozen inventory uses the quote instant `2026-12-03T15:56:06Z`. To reproduce
the CSV, use revision `888c50569071299ffba0c90a70fe2ed1c6635a2a` and the complete source payload matching the capture manifest. Run
`bun --no-env-file scripts/export-model-inventory.mjs modelsdev.json 2026-12-03T15:56:06Z > inventory.csv`.
For a newer capture, use its own manifest, regenerate the bundled references,
and quote at the intended observation time.

## Later OpenCode observation

At 16:35 UTC on December 3 the Zen catalog still listed 81 chat models. The Go catalog listed 31 after adding `minimax-m4`. A repeat inventory export at 16:36 UTC found one additional registration, `opencode-go/minimax-m4`, bringing the runtime export to 1,685 rows. The 15:40 UTC models.dev capture has no matching Go row. [Zen catalog](https://opencode.ai/zen/v1/models) · [Go catalog](https://opencode.ai/zen/go/v1/models) · [Captured records and SHA-256 hashes](../../open-sse/providers/metadata/opencodeCatalogData.js)

| OpenCode Go route | Published protocols | Context | Maximum input | Maximum output | Go allowance references per million tokens |
| --- | --- | ---: | --- | ---: | --- |
| `ocg/minimax-m4` | Chat Completions, Messages | 1,000,000 | Unpublished | 262,144 | USD 0.80 input, 3.10 output, 0.05 cache read |

The reference rates describe Go allowance consumption. The gateway’s cash-usage ledger leaves the monetary rate unknown. The account determines actual access and any Extra Usage charges. [Go plan and pricing](https://opencode.ai/v2/docs/console/go/)

## Source and scope

The complete models.dev response retrieved at 15:40:54 UTC contained 9,813
model rows across 326 products. Relative to the December 2 capture, 35 rows were
added, 20 disappeared and 151 existing rows changed. Of the changed rows, 125
had price edits and 27 had limit edits. A row can have both. Raw model IDs are
matched within their own product. Successfully fetching the catalog establishes
the observation time. [Capture manifest](data/2026-12-03-modelsdev-source.json) · [Publisher feed](https://models.dev/api.json)

Each token ceiling has its own column. An empty cell means that the route has
no independently established value for that field. The full router quote and
the source price object preserve tiers, reasoning charges and cache durations.
The billing terms column records provider-specific units, qualifying plans and
native-currency rates where documented. Zero is a published or resolved numeric
value. Empty prices stay unknown. Compare the two price objects when a provider
publishes an updated tariff before models.dev picks it up.

The CSV retains legacy IDs so existing saved configurations can be audited.
The registry status describes Kitsune's treatment of the row. The separate
models.dev status and dates describe the corresponding source row. A delisting
in a secondary catalog alone does not establish an upstream shutdown date.

## Reading the public catalog

The exporter uses a fresh, empty router configuration and the same discovery
logic as the public model lists. `public_model_id` records the ID returned for
that service kind. A blank cell means the model was absent from that default
list. A configured account may return its own model IDs and limits. Local
installations, region restrictions, quotas and the outcome of live inference
remain unverified by this inventory. `registry_sources` records the declaring
tables. `entry_role` identifies language selectors, voice selectors and virtual
search or fetch services alongside models. `quote_at_utc` dates the router
quote and `modelsdev_observed_at` dates the captured reference data.
[Exporter](../../scripts/export-model-inventory.mjs) · [Public model discovery](../../src/app/api/v1/models/route.js)

Seven published image IDs have documented adapter limitations. Their native
tariffs remain available as references. The CSV preserves the discovery ID
and the limitation separately so an operator can identify the affected route.

| Advertised image IDs | Adapter limitation |
| --- | --- |
| `minimax/minimax-image-01` | The adapter sends an OpenAI-compatible image request. Its model label and body still require verification against MiniMax's native image endpoint. [MiniMax image generation](https://platform.minimax.io/docs/api-reference/image-generation-t2i) |
| `nanobanana/nanobanana-pro` | The adapter sends the legacy generate request for every ID. The provider exposes a distinct Pro endpoint. [NanoBanana Pro API](https://docs.nanobananaapi.ai/nanobanana-api/generate-image-pro.md) |
| `stability-ai/stable-image-ultra`, `stability-ai/stable-image-core`, `stability-ai/sd3.5-large`, `stability-ai/sd3.5-large-turbo`, `stability-ai/sd3.5-medium` | The gateway sends JSON. The Stability generation endpoints require multipart form data. [Stability generation API](https://docs.stability.ai/api-reference/generate/stable-diffusion-35.md) · [Reviewed route evidence](../../open-sse/providers/metadata/mediaModels.js) |

## Selected publisher checks

- **MiniMax.** Both regional SDKs now list `MiniMax-M4`. It has a 1,000,000-token context window. The international API quotes USD 0.80 input, 3.10 output and 0.05 cache read per million tokens. The mainland API quotes CNY 5.00, 20.00 and 0.30 for those units. M2 compatibility IDs remain addressable and are excluded from built-in suggestions. [Model guide](https://platform.minimax.io/docs/guides/text-generation.md) · [International rates](https://platform.minimax.io/docs/pricing/overview.md) · [Mainland rates](https://platform.minimax.cn/docs/pricing/overview.md)
- **OpenAI Images.** OpenAI records the retirement of `chatgpt-image-latest`, `gpt-image-1-mini` and `gpt-image-1.5` on December 1. The three IDs had already been omitted from Kitsune's direct OpenAI registry. The Codex image service has its own entitlement and route. [OpenAI deprecations](https://developers.openai.com/api/docs/deprecations.md)
- **Claude cache lifetime.** A native Messages request that explicitly selects five-minute caching now keeps that policy through routing. Its lifetime affects the provider's cache-write charge. [Caching issue and route regression](2026-12-03-upstream-tracker-evening.md)
- **Cohere evaluation and production.** The evaluation allowance is free. Cohere directs production customers for Command A+, Reasoning, Vision and Translate to sales. Their generic token and cache prices are now unknown, with the evaluation allowance described separately. [Cohere limits](https://docs.cohere.com/docs/rate-limits.md) · [Pricing policy](https://docs.cohere.com/v2/docs/how-does-cohere-pricing-work.md)
- **MiniMax web search.** The retired Chat-based search adapter sent a non-function tool to an endpoint that accepts function tools. The publisher's search service uses M Plan MCP credentials. [Chat schema](https://platform.minimax.io/docs/api-reference/text/api/openapi.json) · [M Plan MCP](https://platform.minimax.io/docs/m-plan/mcp-guide.md)

### Gateway and media registrations

| Provider | Publisher checks and changes |
| --- | --- |
| OpenCode | At 15:54 UTC, Zen published 81 supported chat models and Go published 30. The importer now reads chat models from catalogs that also contain decision, embedding, image, video, transcription and realtime endpoints. Invalid chat records still fail the import. New Go catalog routes use the model's published inference endpoint. Earlier ID spellings and wire formats remain available for saved requests. Go reference prices measure plan allowance. Zen keeps the November and December price observations for DeepSeek V4.1 Flash, GLM-5.3, Gemini 4 Argon and Gemini 4 Carbon. [Zen catalog](https://opencode.ai/zen/v1/models) · [Go catalog](https://opencode.ai/zen/go/v1/models) · [Go endpoint guide](https://opencode.ai/v2/docs/console/go/) |
| Kilo and Vercel | Kilo lists eight new exact matches with models.dev, including both rolling TEE aliases and the distinct free and ordinary Flint IDs. Vercel's language catalog confirms Flint v1.1 and SubQ Savant 1.4. Both retain provider-specific prices and ceilings. [Kilo](https://api.kilo.ai/api/gateway/models) · [Vercel](https://ai-gateway.vercel.sh/v1/models) |
| Fireworks, Chutes and Nebius | Fireworks publishes the exact Kimi K3 Spot router ID. The primary rate per million tokens is USD 1.50 input, 0.15 cached input and 7.50 output. This differs from the models.dev observation of 2.10, 0.21 and 10.50. Chutes lists Ergo TEE with 1,048,576 context and 131,072 output. Nebius lists its active GLM-5.4 flavor with text input and US availability. [Fireworks Spot tariff and model IDs](https://docs.fireworks.ai/guides/spot-serverless.md) · [Chutes catalog](https://llm.chutes.ai/v1/models) · [Nebius flavor catalog](https://tokenfactory.nebius.com/api/public/models_info) |
| Mistral and Ark | Mistral's structured GLM-5.4 card gives 1,000,000 context tokens and 128,000 output tokens. The card's input list says text and the accompanying description says it handles images, so the router leaves vision unverified. Ark's Coding Plan table confirms 14 lowercase model IDs and marks Kimi K3 for upcoming withdrawal without a date. The registry records native modalities and retains the published K-unit literals alongside models.dev's numeric ceilings. The plan charges quota. [Mistral model card](https://docs.mistral.ai/models/zai-glm-5-4) · [Ark Coding Plan](https://ark.volcengine.com/region:cn-beijing/docs/coding-plan-personal-plan-overview.md) |
| Ollama, Morph and Perplexity | The Ollama Cloud tags also list GLM-5.4, Kimi K3.1 Pro, Inkling 2 Small and Hy4. GLM-5.4's card describes rounded 1M context and 128K output. Morph's ready models include Amazon Ergo and DeepSeek V4.1 Flash 1017 Ultrafast. Its Reflex model and Ollama's Clef take typed decision inputs. Perplexity Agent lists hosted Gemini 4 Carbon, Hydrogen and Neon on its Responses route. [Ollama tags](https://ollama.com/api/tags) · [GLM-5.4 card](https://ollama.com/library/glm-5.4) · [Clef](https://ollama.com/library/clef:27b) · [Morph catalog](https://www.morphllm.com/api/models/json) · [Perplexity Agent](https://docs.perplexity.ai/docs/agent-api/models.md) |
| Venice | Venice lists Amazon Ergo 1.0. Its changelog confirms removal of the former GLM-5 and Hermes 3 405B seeds on December 1 and November 2, respectively. Both keep compatibility records. The publisher also confirms all five IDs removed from the December 3 models.dev Venice product had left the service. [Model catalog](https://api.venice.ai/api/v1/models?type=text) · [Removal dates](https://docs.venice.ai/changelog.md) |
| Jina | Thirteen dense embedding models now share the same native and public registration. Jina's request discriminator confirms the bare model IDs and plain text input for the two Omni models, both code models and the additional German, Spanish and Chinese v2 models. Published vector dimensions and input-token limits are recorded separately. The catalog's raw prompt-price fields lack a verified currency and unit. [Request schema](https://api.jina.ai/openapi.json) · [Model catalog](https://api.jina.ai/v1/models) |
