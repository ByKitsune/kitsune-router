# Models.dev pricing and capability refresh

> **Later source, December 28, 2026:** [Dated rates and missing fields](2026-12-28-upstream-reconciliation.md#usage-and-prices).

> The [December 16 observation review](2026-12-16-modelsdev-refresh.md) documents a later snapshot; the [pricing-history procedure](2026-12-22-price-history.md) governs explicit changes to old estimates.

On December 12, 2026 at 06:04:24 UTC the public models.dev catalog returned 6,942,615 JSON bytes with 10,094 models across 330 products. The bundled capture includes 2,261 exact pricing references across 46 approved products. Of those, 442 qualify as dated text-token estimates. The previous December 6 observation remains available for requests recorded at its original quote instant. [Public catalog](https://models.dev/api.json) · [Capture manifest](data/2026-12-12-modelsdev-source.json) · [Previous capture](data/2026-12-06-modelsdev-source.json)

The approved products gained 71 price references, lost 41, and changed 92 price objects relative to the December 6 bundle. Twenty-one routes with eligible estimates in both captures now resolve different rates. For example, the same OpenRouter Qwen3-235B route resolves USD 0.14 input, 0.80 output and 0.05 cached input per million tokens at the December 6 capture, then USD 0.09 input and 0.55 output at the December 12 capture. Cached input is unknown in the newer observation. Kilo publishes its own rates for the same upstream model.

The capability generator produced 1,788 references for exact registered product and model pairs at the start of this update. The audit compared 2,821 registry rows, including 234 service rows outside the chat capability comparison. It recorded 18 sourced field overrides, 30 older primary-reference conflicts and 461 unknown field comparisons. A missing source row leaves the route's availability unresolved. [Capability checker](../../scripts/verify-catalog-against-modelsdev.mjs) · [Pricing auditor](../../scripts/audit-model-pricing.mjs)

## GPT-6.3 Astra across products

The experimental v2 index confirms the byte counts, hash prefixes and model counts of the direct OpenAI, Codex and Sign in with ChatGPT provider files. All three list `gpt-6.3-astra` with 1,050,000 context tokens, 922,000 input tokens and 128,000 output tokens. The Codex and Sign in with ChatGPT zero token entries are plan catalog values. The direct OpenAI feed describes a distinct API-key tariff with USD text and audio prices, a text tier above 272,000 tokens, separate 30-minute and 12-hour cache writes, and separate priority, regional and batch pricing. The validated manifest records the complete v2 Astra price objects and the associated source commits. [OpenAI shard](https://models.dev/experimental/v2.0/providers/openai.json) · [Codex shard](https://models.dev/experimental/v2.0/providers/openai-codex.json) · [Sign in with ChatGPT shard](https://models.dev/experimental/v2.0/providers/openai-chatgpt.json)

## First-party tariff checks

The Chutes catalog confirms updated rates for four previously priced routes and provides complete input, output and cached-input rates for ten other registered routes. Together confirms updated GLM-5.3 pricing in its standard serverless table and lists a different US-only tariff. Both changes apply from their first-party capture times and preserve available prior pricing. Eight registered rows gained a known input/output quote. [Chutes catalog](https://llm.chutes.ai/v1/models) · [Together model table](https://docs.together.ai/docs/serverless/models.md#chat-models)

The audit compared the effective input, output and cached-input values with the same literal models.dev products. Twenty-four rows still differ after the first-party updates. Each group below retains the publisher or unit observed for its serving route.

| Rows | Route | Reason |
| --- | --- | --- |
| 9 | Cloudflare Workers AI | The provider bills in Neurons and publishes rounded comparison prices per million tokens. The router retains the native-unit conversion. [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/) |
| 7 | Morph | The first-party online rows match the existing rates. Batch rows can reuse model IDs and have their own tariffs. [Morph catalog](https://www.morphllm.com/api/models/json) |
| 4 | Alibaba Model Studio | The registered endpoint uses Singapore International list rates. The general models.dev product reports different Global rates for these models. [Regional pricing](https://www.alibabacloud.com/help/en/model-studio/model-pricing) |
| 2 | ClinePass | The publisher lists peak and off-peak subscription rates for DeepSeek V4.1 Flash and V4 Pro. The models.dev reference matches the lower schedule. The router retains its existing peak list reference. [ClinePass terms](https://docs.cline.bot/getting-started/clinepass) |
| 1 | Perplexity Agent | The Agent GPT-5.6 Sol standard tariff still starts at USD 5 input and 30 output per million tokens. [Agent model table](https://docs.perplexity.ai/docs/agent-api/models.md) |
| 1 | SiliconFlow | The Kimi K2.5 product page still quotes USD 0.50 input, 0.15 cached input and 2.50 output per million tokens. [SiliconFlow model card](https://www.siliconflow.com/models/kimi-k2-5) |

## Reproducing the bundle

Use the archived HTTP response whose SHA-256 matches the manifest. The entry records the public GET response separately from the inspected models.dev repository commit. Review and record a new capture if the current live response bytes differ. [Inspected models.dev source](https://github.com/anomalyco/models.dev/tree/7d8b4ab993ac610a33f011a721fc11622c7ec76d)

```sh
node scripts/import-modelsdev-pricing.mjs modelsdev.json docs/audit/data/2026-12-12-modelsdev-source.json --check
node scripts/generate-modelsdev-capabilities.mjs modelsdev.json docs/audit/data/2026-12-12-modelsdev-source.json --check
node scripts/verify-catalog-against-modelsdev.mjs modelsdev.json
node scripts/audit-model-pricing.mjs --snapshot modelsdev.json
```

The default catalog provides comparison data. Exact public text estimates expire 24 hours after capture. The resolver keeps operator overrides, reviewed first-party tariffs, subscription and regional boundaries, and units for images, audio, and external tools. Provider access, delivered tier and invoices require account-specific evidence.
