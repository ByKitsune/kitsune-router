# Models.dev pricing, capability and Codex mapping refresh — December 16, 2026

> **Later source, December 28, 2026:** [Media units and pricing provenance](2026-12-28-upstream-reconciliation.md#usage-and-prices).

> See [Codex price provenance](2026-12-22-codex-pricing.md) and [usage estimates](2026-12-22-price-history.md) for subsequent alias mapping and how to preview an update without changing an actual reported charge.

On December 16, 2026 at 14:51:55 UTC the public models.dev catalog returned 7,012,230 JSON bytes with 10,171 models across 330 products. The bundled capture includes 2,279 exact pricing references across 46 approved products (441 qualify as dated text-token estimates). The previous December 12 20:51 UTC observation is preserved unchanged as `modelsDevPricing20261213.js` and remains selected for requests recorded at its original quote instant. [Public catalog](https://models.dev/api.json) · [Capture manifest](data/2026-12-16-modelsdev-source.json) · [Previous capture](data/2026-12-13-modelsdev-source.json)

Relative to the December 12 bundle the openai product is unchanged (41 models, same limits and costs, including `gpt-6.3-astra` and its new healthcare configuration). The bundled registry gained 15 static rows (see below), so the capability generator produced 1,853 references for exact registered product and model pairs, up from 1,826. The full catalog audit compared 2,888 registry rows (235 non-chat): 21,700 agreeing fields, 15 primary-source overrides, 29 primary-reference conflicts, 22 explicit route overrides/restrictions, 476 unknown fields and **zero actionable fields**. Codex rows now compare against the exact `openai` product (see mapping below); the 18 `pdf` differences they introduced are recorded route restrictions, because the Codex wire has no document content type (`open-sse/config/documentConfig.js`), and the reviewed Codex records now state `pdf: false` instead of inheriting the API card value. [Capability checker](../../scripts/verify-catalog-against-modelsdev.mjs) · [Pricing auditor](../../scripts/audit-model-pricing.mjs)

## Codex mapping and registry changes

- `open-sse/providers/catalogProviders.js` now maps provider `codex` to the models.dev `openai` product for capability facts. Pricing policy is unchanged: Codex stays out of the public-token estimate products, so `getModelsDevPricingReference("codex", …)` remains `null` and subscription/credit billing stays in reviewed `billing.planPricing`. Catalog facts do not establish ChatGPT-account entitlement.
- OpenAI registry gained the literal healthcare configurations `gpt-6.3-astra-healthcare`, `gpt-6.1-terra-healthcare` and `gpt-6-luna-healthcare` (Responses-only, like their siblings) plus dated snapshots `gpt-4o-2024-08-06` and `gpt-4o-2024-11-20` (deprecated 2027-01-14, migrate to GPT-6 Luna, per OpenAI's deprecation table). Their USD rates are literal rows in OpenAI's published pricing table (healthcare short/long contexts and Fast table), added to `open-sse/config/processingSpeedPricing.js` and `OPENAI_HEALTHCARE_MODELS`. The approval-required hidden Daybreak models stay out of both registries by design (see `refresh-core-products.test.js`).
- GitHub Copilot registry gained the GPT-6 family rows present in the models.dev `github-copilot` product (`gpt-6.3-astra`, `gpt-6.2-sol`, `gpt-6.2-astra`, `gpt-6.1-sol`, `gpt-6.1-terra`, `gpt-6-sol`, `gpt-6-luna`, `gpt-6-astra`, `gpt-5.4-nano`) as plain suggestions; the authenticated Copilot `/models` listing still wins for entitlement and for Claude/other families it exposes dynamically.
- Cerebras registry gained `inkling-2-small` (262,144 context / 40,960 output on models.dev). Its catalog cost stays reference-only because the row is multimodal (text+image input); no token estimate is invented for it.
- `scripts/export-model-inventory.mjs` referenced an undefined `serviceCatalogs` identifier and crashed; it now derives service kinds from the registry `serviceKinds` union. Regenerated inventory: [2026-12-16-model-inventory.csv](data/2026-12-16-model-inventory.csv) (SHA-256 `e072b3ed168e98e65d5dfa406d416ad22dc7a5dd31b9bb8ee79e6c075918101f`).

## All-provider audit summary

The December 16 pricing audit classifies 3,011 provider/model/service rows across 118 providers: 635 complete-verified, 0 partial-verified, 1,328 reference-only, 348 subscription-or-account, 294 non-token-or-specialized and 406 unknown (December 12: 632 / 0 / 1,325 / 348 / 294 / 397 over 2,996 rows; growth is the 15 new registry rows plus inventory expansion). 1,813 rows carry an exact models.dev price reference; 391 are inside the 24-hour estimate window at the capture instant. Rows that stay `null` are subscription/credit products, non-token units (image/audio/video/search), quote-required routes, or products with no exact models.dev row — unknowns are reported with their reason and never rewritten to zero. [Pricing auditor](../../scripts/audit-model-pricing.mjs)

| Area | models.dev product | Kitsune static rows | Missing from static registry | Disposition |
| --- | --- | --- | --- | --- |
| OpenAI | `openai` (41) | 67 | Daybreak pair only | Registered healthcare + dated GPT-4o; Daybreak stays hidden by approval design |
| Codex | mapped to `openai` | 33 | — (CLI catalog fully covered except hidden Daybreak) | Capability mapping added; plan credits unchanged |
| Copilot | `github-copilot` (31) | 21 | Claude/Gemini/Grok/MAI/Kimi families | GPT rows added; other families come from the authenticated live catalog by design |
| Anthropic | `anthropic` (16) | 16 (+13 `claude` OAuth) | 0 | Parity |
| Google | `google` (36) | 39 | 6 (live-translate, Lyria, deep-research) | Dynamic `modelsFetcher` provider; left to live discovery |
| Mistral | `mistral` (25) | 15 | 13 (incl. Voxtral speech/transcription) | Dynamic `modelsFetcher` provider; left to live discovery |
| DeepSeek | `deepseek` (4) | 7 | 0 by literal ID | Registry adds upstream-variant rows beyond the catalog product |
| Cohere | `cohere` (19) | 8 | 11 (Aya/North families) | Curated subset; not registered without primary-source review |
| Groq | `groq` (13) | 17 | 2 Orpheus speech rows | No TTS lane on the Groq registry entry; document-only |
| Cerebras | `cerebras` (3) | 3 | 0 | `inkling-2-small` added |
| OpenRouter | `openrouter` (370) | 371 | 24 | Near parity; registry is generated by `scripts/generate-gateway-chat-catalog.mjs` from a capture, not hand-edited |
| Fireworks | `fireworks-ai` (67) | 18 | 54 router/deployment variants | Deployment IDs (`routers/*-spot/-flex/-ultrafast`) are not static models |
| NVIDIA / Together / Nebius | 32 / 21 / 25 | 26 / 30 / 8 | various | Curated chat subsets; broad vendor catalogs include non-chat and deployment rows |

Absence from models.dev, or from this static registry, is not treated as a retirement: route availability stays unresolved without primary-source evidence.

## Known discrepancies kept visible

- `gpt-6.1-terra` on Codex deliberately publishes no numeric route limits (`unverifiedCapabilityFields`) and no plan credits; the OpenAI record for the same ID carries 1,050,000 / 922,000 / 128,000 and USD 1/5. The pinned newer Codex CLI catalog above lists `gpt-6.1-terra` at CLI context 500,000 / max 872,000, which is a client configuration ceiling, not a verified backend limit.
- The reviewed Codex records still cite the rust-v0.163.0 CLI bundle for `cliDefaultContext` (272,000 for the GPT-6/GPT-5.6 families). The pinned 0.177.0 catalog used for GPT-6.3/GPT-6.2 shows `gpt-6.1-sol` at CLI context 500,000; updating that bundle provenance is left as a separate reviewed change because the recorded ceilings are bundle-scoped facts, and the published window (1,050,000) is unaffected either way.
- Catalog text-token estimates expire 24 hours after capture; recorded usage keeps resolving against the observation current at its own timestamp. First-party reviewed tariffs are not affected.


## Master tables

Resolved Codex route facts come from reviewed metadata (`open-sse/providers/metadata/coreModels.js`) over exact catalog references; USD columns are public API rates where the reviewed record carries them as an api-reference, and all-null where the route is subscription-billed (credits in the plan column). `pdf` is false on every Codex row because the Codex wire has no document content type, even where the public API model accepts PDF.

### Codex provider — all registered rows (33)

| ID | Upstream | Context / Input / Output (route) | Vision/PDF/AudioIn/VideoIn/ImgOut/AudOut | Tools/Search/Reason/SO/Temp | Thinking efforts (can-disable) | USD $/1M in/out/cached | Plan credits in/cached/out per 1M | Billing / scope / route |
|---|---|---|---|---|---|---|---|---|
| `gpt-6-astra` | `gpt-6-astra` | 1050000 / 922000 / 128000 | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/✓/✗ | low,medium,high,xhigh,max (✗) | 10/50/1 tier@272000: 20/75/2 | 250/25/1250 credits | api-reference / public-api-specification |
| `gpt-6.3-astra` | `gpt-6.3-astra` | 1050000 / 922000 / 128000 | ✓/✗/✓/✗/✗/✗ | ✓/✓/✓/✓/✗ | low,medium,high,xhigh,max (✗) | null/null/null | 200/10/1000 credits | plan / public-model-specification-reference |
| `gpt-6.2-sol` | `gpt-6.2-sol` | 1050000 / 922000 / 128000 | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/✓/✗ | low,medium,high,xhigh,max (✗) | null/null/null | 50/2.5/250 credits | plan / public-model-specification-reference |
| `gpt-6.2-astra` | `gpt-6.2-astra` | 1050000 / 922000 / 128000 | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/✓/✗ | low,medium,high,xhigh,max (✗) | null/null/null | 200/10/1000 credits | plan / public-model-specification-reference |
| `gpt-6-astra-review` | `gpt-6-astra` | 1050000 / 922000 / 128000 | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/✓/✗ | low,medium,high,xhigh,max (✗) | 10/50/1 tier@272000: 20/75/2 | 250/25/1250 credits | api-reference / public-api-specification |
| `gpt-6.1-sol` | `gpt-6.1-sol` | 1050000 / 922000 / 128000 | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/✓/✗ | low,medium,high,xhigh,max (✗) | 2/10/0.1 tier@272000: 4/15/0.2 | 50/2.5/250 credits | api-reference / public-api-specification |
| `gpt-6.1-sol-review` | `gpt-6.1-sol` | 1050000 / 922000 / 128000 | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/✓/✗ | low,medium,high,xhigh,max (✗) | 2/10/0.1 tier@272000: 4/15/0.2 | 50/2.5/250 credits | api-reference / public-api-specification |
| `gpt-6.1-terra` | `gpt-6.1-terra` | null / null / null | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/✓/✓ | low,medium,high,xhigh,max (✗) | null/null/null | — | plan / codex-cli-catalog; unverified=contextWindow,maxInput,maxOutput |
| `gpt-6-sol` | `gpt-6-sol` | 1050000 / 922000 / 128000 | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/✓/✓ | none,low,medium,high,xhigh,max (✓) | 2/10/0.2 tier@272000: 4/15/0.4 | 50/5/250 credits | api-reference / public-api-specification |
| `gpt-6-sol-review` | `gpt-6-sol` | 1050000 / 922000 / 128000 | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/✓/✓ | none,low,medium,high,xhigh,max (✓) | 2/10/0.2 tier@272000: 4/15/0.4 | 50/5/250 credits | api-reference / public-api-specification |
| `gpt-reserve` | `gpt-reserve` | null / null / null | ✗/✗/✗/✗/✗/✗ | ✓/✗/✗/✗/— | — (✓) | null (no quote) | — | plan / observed-codex-gateway-route; unverified=contextWindow,maxInput,maxOutput |
| `gpt-reserve-review` | `gpt-reserve` | null / null / null | ✗/✗/✗/✗/✗/✗ | ✓/✗/✗/✗/— | — (✓) | null (no quote) | — | plan / observed-codex-gateway-route; unverified=contextWindow,maxInput,maxOutput |
| `gpt-6-luna` | `gpt-6-luna` | 1050000 / 922000 / 128000 | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/✓/✓ | none,low,medium,high,xhigh,max (✓) | 0.1/0.5/0.01 tier@272000: 0.2/0.75/0.02 | 2.5/0.25/12.5 credits | api-reference / public-api-specification |
| `gpt-6-luna-review` | `gpt-6-luna` | 1050000 / 922000 / 128000 | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/✓/✓ | none,low,medium,high,xhigh,max (✓) | 0.1/0.5/0.01 tier@272000: 0.2/0.75/0.02 | 2.5/0.25/12.5 credits | api-reference / public-api-specification |
| `gpt-5.6-sol` | `gpt-5.6-sol` | 1050000 / 922000 / 128000 | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/✓/✓ | none,low,medium,high,xhigh,max (✓) | 5/30/0.5 tier@272000: 10/45/1 | 100/10/500 credits | api-reference / public-api-specification |
| `gpt-5.6-sol-review` | `gpt-5.6-sol` | 1050000 / 922000 / 128000 | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/✓/✓ | none,low,medium,high,xhigh,max (✓) | 5/30/0.5 tier@272000: 10/45/1 | 100/10/500 credits | api-reference / public-api-specification |
| `gpt-5.6-terra` | `gpt-5.6-terra` | 1050000 / 922000 / 128000 | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/✓/✓ | none,low,medium,high,xhigh,max (✓) | 2/12/0.2 tier@272000: 4/18/0.4 | 50/5/300 credits | api-reference / public-api-specification |
| `gpt-5.6-terra-review` | `gpt-5.6-terra` | 1050000 / 922000 / 128000 | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/✓/✓ | none,low,medium,high,xhigh,max (✓) | 2/12/0.2 tier@272000: 4/18/0.4 | 50/5/300 credits | api-reference / public-api-specification |
| `gpt-5.6-luna` | `gpt-5.6-luna` | 1050000 / 922000 / 128000 | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/✓/✓ | none,low,medium,high,xhigh,max (✓) | 0.2/1.2/0.02 tier@272000: 0.4/1.8/0.04 | 5/0.5/30 credits | api-reference / public-api-specification |
| `gpt-5.6-luna-review` | `gpt-5.6-luna` | 1050000 / 922000 / 128000 | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/✓/✓ | none,low,medium,high,xhigh,max (✓) | 0.2/1.2/0.02 tier@272000: 0.4/1.8/0.04 | 5/0.5/30 credits | api-reference / public-api-specification |
| `gpt-5.5` | `gpt-5.5` | null / null / null | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/✓/✓ | none,low,medium,high,xhigh (✓) | 5/30/0.5 tier@272000: 10/45/1 | — | api-reference / public-api-specification; routeAvailable=false; unverified=contextWindow,maxInput,maxOutput |
| `gpt-5.5-review` | `gpt-5.5` | null / null / null | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/✓/✓ | none,low,medium,high,xhigh (✓) | 5/30/0.5 tier@272000: 10/45/1 | — | api-reference / public-api-specification; routeAvailable=false; unverified=contextWindow,maxInput,maxOutput |
| `gpt-5.4` | `gpt-5.4` | null / null / null | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/✓/✓ | none,low,medium,high,xhigh (✓) | 2.5/15/0.25 tier@272000: 5/22.5/0.5 | — | api-reference / api-reference-for-client-route; routeAvailable=false; unverified=contextWindow,maxInput,maxOutput |
| `gpt-5.4-review` | `gpt-5.4` | null / null / null | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/✓/✓ | none,low,medium,high,xhigh (✓) | 2.5/15/0.25 tier@272000: 5/22.5/0.5 | — | api-reference / api-reference-for-client-route; routeAvailable=false; unverified=contextWindow,maxInput,maxOutput |
| `gpt-5.4-mini` | `gpt-5.4-mini` | null / null / null | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/✓/✓ | none,low,medium,high,xhigh (✓) | 0.75/4.5/0.075 | — | api-reference / api-reference-for-client-route; routeAvailable=false; unverified=contextWindow,maxInput,maxOutput |
| `gpt-5.4-mini-review` | `gpt-5.4-mini` | null / null / null | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/✓/✓ | none,low,medium,high,xhigh (✓) | 0.75/4.5/0.075 | — | api-reference / api-reference-for-client-route; routeAvailable=false; unverified=contextWindow,maxInput,maxOutput |
| `gpt-5.3-codex-spark` | `gpt-5.3-codex-spark` | null / null / null | ✗/✗/✗/✗/✗/✗ | ✓/✓/✓/—/— | — (✓) | null (no quote) | — | plan / cli-preview; routeAvailable=false; unverified=contextWindow,maxInput,maxOutput |
| `gpt-5.3-codex-spark-review` | `gpt-5.3-codex-spark` | null / null / null | ✗/✗/✗/✗/✗/✗ | ✓/✓/✓/—/— | — (✓) | null (no quote) | — | plan / cli-preview; routeAvailable=false; unverified=contextWindow,maxInput,maxOutput |
| `codex-auto-review` | `codex-auto-review` | 200000 / null / 64000 | ✗/✗/✗/✗/✗/✗ | ✓/✗/✗/—/— | — (✓) | null (no quote) | — | plan / — |
| `gpt-image-2` | `gpt-image-2` | null / null / null | ✗/✗/✗/✗/✗/✗ | ✓/✗/✗/—/— | — (✓) | null (no quote) | — | — / — |
| `gpt-5.5-image` | `gpt-image-2` | 1050000 / null / 128000 | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/—/— | — (✓) | null (no quote) | — | — / — |
| `gpt-5.4-image` | `gpt-image-2` | 1050000 / null / 128000 | ✓/✗/✗/✗/✗/✗ | ✓/✓/✓/—/— | — (✓) | null (no quote) | — | — / — |
| `gpt-5.3-image` | `gpt-image-2` | null / null / null | ✗/✗/✗/✗/✓/✗ | ✓/✗/✗/—/— | — (✓) | null (no quote) | — | — / — |

### Codex CLI catalog (pinned OpenAI codex `58a34cde…` models.json, sha256 in coreModels.js)

| Slug | Display | CLI ctx / max | Min version | Default level | Efforts | Input modalities | Speed tiers | Visibility | Tool mode | Plans |
|---|---|---|---|---|---|---|---|---|---|---|
| `gpt-6.3-astra` | GPT-6.3-Astra | 272000 / 872000 | 0.177.0 | low | low,medium,high,xhigh,max,ultra,persistent | text,image,audio | fast | list | code_mode_only | 25 |
| `gpt-6.2-sol` | GPT-6.2-Sol | 500000 / 872000 | 0.166.0 | low | low,medium,high,xhigh,max,ultra | text,image | fast | list | code_mode_only | 25 |
| `gpt-6.2-astra` | GPT-6.2-Astra | 272000 / 872000 | 0.166.0 | low | low,medium,high,xhigh,max,ultra | text,image | fast | list | code_mode_only | 25 |
| `gpt-6-astra` | GPT-6-Astra | 272000 / 872000 | 0.153.0 | low | low,medium,high,xhigh,max,ultra | text,image | fast | list | code_mode_only | 25 |
| `gpt-6.1-sol` | GPT-6.1-Sol | 500000 / 872000 | 0.153.0 | low | low,medium,high,xhigh,max,ultra | text,image | fast | list | code_mode_only | 26 |
| `gpt-6.1-terra` | GPT-6.1 Terra | 500000 / 872000 | 0.153.0 | low | low,medium,high,xhigh,max,ultra | text,image | fast | list | code_mode_only | 27 |
| `gpt-6-sol` | GPT-6-Sol | 272000 / 872000 | 0.155.0 | medium | low,medium,high,xhigh,max,ultra | text,image | fast | list | code_mode_only | 24 |
| `gpt-6-luna` | GPT-6-Luna | 272000 / 872000 | 0.155.0 | medium | low,medium,high,xhigh,max | text,image | fast | list | code_mode_only | 24 |
| `gpt-5.6-sol` | GPT-5.6-Sol | 272000 / 872000 | 0.144.0 | low | low,medium,high,xhigh,max,ultra | text,image | fast | list | code_mode_only | 25 |
| `gpt-5.6-terra` | GPT-5.6-Terra | 272000 / 872000 | 0.144.0 | medium | low,medium,high,xhigh,max,ultra | text,image | fast | list | code_mode_only | 25 |
| `gpt-5.6-luna` | GPT-5.6-Luna | 272000 / 872000 | 0.144.0 | medium | low,medium,high,xhigh,max | text,image | fast | list | code_mode_only | 25 |
| `gpt-daybreak-blue-latest` | Daybreak Blue | 272000 / 872000 | 0.144.0 | low | low,medium,high,xhigh,max,ultra | text,image | — | hide | code_mode_only | 22 |
| `gpt-daybreak-red-latest` | Daybreak Red | 372000 / 372000 | 0.142.2 | medium | low,medium,high,xhigh,max,ultra | text,image | — | hide | code_mode_only | 22 |
| `gpt-5.5` | GPT-5.5 | 272000 / 272000 | 0.124.0 | medium | low,medium,high,xhigh | text,image | fast | list | — | 25 |
| `codex-auto-review` | Codex Auto Review | 272000 / 872000 | 0.98.0 | medium | low,medium,high,xhigh,max | text,image | fast | hide | code_mode_only | 22 |

### OpenAI on models.dev — complete catalog facts (41 models)

| ID | Context/Input/Output | Input>Output modalities | Reasoning efforts | Tool/SO/Temp | Cost $/1M in/out/cache_read/cache_write | Long-context tier (>272k) in/out/cache_read/cache_write | Status |
|---|---|---|---|---|---|---|---|
| `gpt-4.1` | 1047576/—/32768 | text,image,pdf>text | no | ✓/✓/✓ | 2/8/0.5/— | — | deprecated |
| `gpt-4.1-mini` | 1047576/—/32768 | text,image,pdf>text | no | ✓/✓/✓ | 0.4/1.6/0.1/— | — | deprecated |
| `gpt-4o` | 128000/—/16384 | text,image,pdf>text | no | ✓/✓/✓ | 2.5/10/1.25/— | — | deprecated |
| `gpt-4o-2024-08-06` | 128000/—/16384 | text,image>text | no | ✓/✓/✓ | 2.5/10/1.25/— | — | deprecated |
| `gpt-4o-2024-11-20` | 128000/—/16384 | text,image>text | no | ✓/✓/✓ | 2.5/10/1.25/— | — | deprecated |
| `gpt-4o-mini` | 128000/—/16384 | text,image,pdf>text | no | ✓/✓/✓ | 0.15/0.6/0.075/— | — | deprecated |
| `gpt-5.1` | 400000/272000/128000 | text,image>text | none,low,medium,high | ✓/✓/✓ | 1.25/10/0.125/— | — | deprecated |
| `gpt-5.2` | 400000/272000/128000 | text,image>text | none,low,medium,high,xhigh | ✓/✓/✓ | 1.75/14/0.175/— | — | — |
| `gpt-5.2-pro` | 400000/272000/128000 | text,image>text | medium,high,xhigh | ✓/✗/✗ | 21/168/—/— | — | — |
| `gpt-5.3-codex` | 400000/272000/128000 | text,image,pdf>text | none,low,medium,high,xhigh | ✓/✓/✓ | 1.75/14/0.175/— | — | deprecated |
| `gpt-5.4` | 1050000/922000/128000 | text,image,pdf>text | none,low,medium,high,xhigh | ✓/✓/✓ | 2.5/15/0.25/— | 5/22.5/0.5/— | — |
| `gpt-5.4-mini` | 400000/272000/128000 | text,image>text | none,low,medium,high,xhigh | ✓/✓/✓ | 0.75/4.5/0.075/— | — | — |
| `gpt-5.4-nano` | 400000/272000/128000 | text,image>text | none,low,medium,high,xhigh | ✓/✓/✓ | 0.2/1.25/0.02/— | — | deprecated |
| `gpt-5.4-pro` | 1050000/922000/128000 | text,image>text | medium,high,xhigh | ✓/✗/✗ | 30/180/—/— | 60/270/—/— | — |
| `gpt-5.5` | 1050000/922000/128000 | text,image,pdf>text | none,low,medium,high,xhigh | ✓/✓/✓ | 5/30/0.5/— | 10/45/1/— | — |
| `gpt-5.5-pro` | 1050000/922000/128000 | text,image,pdf>text | medium,high,xhigh | ✓/✓/✗ | 30/180/—/— | 60/270/—/— | — |
| `gpt-5.6` | 1050000/922000/128000 | text,image,pdf>text | none,low,medium,high,xhigh,max | ✓/✓/✓ | 5/30/0.5/6.25 | 10/45/1/12.5 | — |
| `gpt-5.6-luna` | 1050000/922000/128000 | text,image,pdf>text | none,low,medium,high,xhigh,max | ✓/✓/✓ | 0.2/1.2/0.02/0.25 | 0.4/1.8/0.04/0.5 | — |
| `gpt-5.6-sol` | 1050000/922000/128000 | text,image,pdf>text | none,low,medium,high,xhigh,max | ✓/✓/✓ | 5/30/0.5/6.25 | 10/45/1/12.5 | — |
| `gpt-5.6-terra` | 1050000/922000/128000 | text,image,pdf>text | none,low,medium,high,xhigh,max | ✓/✓/✓ | 2/12/0.2/2.5 | 4/18/0.4/5 | — |
| `gpt-6-astra` | 1050000/922000/128000 | text,image,pdf>text | low,medium,high,xhigh,max | ✓/✓/✗ | 10/50/1/12.5 | 20/75/2/25 | — |
| `gpt-6-astra-healthcare` | 1050000/922000/128000 | text,image,pdf>text | low,medium,high,xhigh,max | ✓/✓/✗ | 10/50/1/— | 20/75/2/— | — |
| `gpt-6-luna` | 1050000/922000/128000 | text,image,pdf>text | none,low,medium,high,xhigh,max | ✓/✓/✓ | 0.1/0.5/0.01/0.125 | 0.2/0.75/0.02/0.25 | — |
| `gpt-6-luna-healthcare` | 1050000/922000/128000 | text,image,pdf>text | none,low,medium,high,xhigh,max | ✓/✓/✓ | 0.1/0.5/0.01/0.125 | 0.2/0.75/0.02/0.25 | — |
| `gpt-6-sol` | 1050000/922000/128000 | text,image,pdf>text | none,low,medium,high,xhigh,max | ✓/✓/✓ | 2/10/0.2/2.5 | 4/15/0.4/5 | — |
| `gpt-6.1-sol` | 1050000/922000/128000 | text,image,pdf>text | low,medium,high,xhigh,max | ✓/✓/✗ | 2/10/0.1/2.5 | 4/15/0.2/5 | — |
| `gpt-6.1-sol-healthcare` | 1050000/922000/128000 | text,image,pdf>text | low,medium,high,xhigh,max | ✓/✓/✗ | 2/10/0.1/— | 4/15/0.2/— | — |
| `gpt-6.1-terra` | 1050000/922000/128000 | text,image,pdf>text | none,low,medium,high,xhigh,max | ✓/✓/✓ | 1/5/0.05/1.25 | 2/7.5/0.1/2.5 | — |
| `gpt-6.1-terra-healthcare` | 1050000/922000/128000 | text,image,pdf>text | none,low,medium,high,xhigh,max | ✓/✓/✓ | 1/5/0.05/1.25 | 2/7.5/0.1/2.5 | — |
| `gpt-6.2-astra` | 1050000/922000/128000 | text,image,pdf>text | low,medium,high,xhigh,max | ✓/✓/✗ | 8/40/0.4/10 | 16/60/0.8/20 | — |
| `gpt-6.2-astra-healthcare` | 1050000/922000/128000 | text,image,pdf>text | low,medium,high,xhigh,max | ✓/✓/✗ | 8/40/0.4/10 | 16/60/0.8/20 | — |
| `gpt-6.2-sol` | 1050000/922000/128000 | text,image,pdf>text | low,medium,high,xhigh,max | ✓/✓/✗ | 2/10/0.1/2.5 | 4/15/0.2/5 | — |
| `gpt-6.2-sol-healthcare` | 1050000/922000/128000 | text,image,pdf>text | low,medium,high,xhigh,max | ✓/✓/✗ | 2/10/0.1/2.5 | 4/15/0.2/5 | — |
| `gpt-6.3-astra` | 1050000/922000/128000 | text,image,pdf,audio>text | low,medium,high,xhigh,max | ✓/✓/✗ | 8/40/0.4/10 | 16/60/0.8/20 | — |
| `gpt-6.3-astra-healthcare` | 1050000/922000/128000 | text,image,pdf,audio>text | low,medium,high,xhigh,max | ✓/✓/✗ | 8/40/0.4/10 | 16/60/0.8/20 | — |
| `gpt-daybreak-blue-latest` | 1050000/922000/128000 | text,image,pdf>text | none,low,medium,high,xhigh,max | ✓/✓/✓ | 5/30/0.5/6.25 | 10/45/1/12.5 | deprecated |
| `gpt-daybreak-red-latest` | 400000/272000/128000 | text,image>text | none,low,medium,high,xhigh,max | ✓/✓/✗ | 12.5/75/1.25/15.625 | — | deprecated |
| `gpt-image-2` | 0/0/0 | text,image>image | no | ✗/—/✗ | —/—/—/— | — | deprecated |
| `text-embedding-3-large` | 8191/—/3072 | text>text | no | ✗/—/✗ | 0.13/0/—/— | — | — |
| `text-embedding-3-small` | 8191/—/1536 | text>text | no | ✗/—/✗ | 0.02/0/—/— | — | — |
| `text-embedding-ada-002` | 8192/—/1536 | text>text | no | ✗/—/✗ | 0.1/0/—/— | — | — |

## Reproducing the bundle

Use the archived HTTP response whose SHA-256 matches the manifest. The entry records the public GET response separately from the previous capture. Review and record a new capture if the current live response bytes differ.

```sh
node scripts/import-modelsdev-pricing.mjs modelsdev.json docs/audit/data/2026-12-16-modelsdev-source.json --check
node scripts/generate-modelsdev-capabilities.mjs modelsdev.json docs/audit/data/2026-12-16-modelsdev-source.json --check
node scripts/verify-catalog-against-modelsdev.mjs modelsdev.json
node scripts/audit-model-pricing.mjs --snapshot modelsdev.json
bun scripts/export-model-inventory.mjs modelsdev.json > docs/audit/data/2026-12-16-model-inventory.csv
```

The default catalog provides comparison data. Exact public text estimates expire 24 hours after capture. The resolver keeps operator overrides, reviewed first-party tariffs, subscription and regional boundaries, and units for images, audio, and external tools. Provider access, delivered tier and invoices require account-specific evidence.
