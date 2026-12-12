# Models.dev pricing and capability refresh

On December 12, 2026 at 06:04:24 UTC the public models.dev catalog returned 6,942,615 JSON bytes with 10,094 models across 330 products. The bundled capture includes 2,261 exact pricing references across 46 approved products. Of those, 442 qualify as dated text-token estimates. The previous December 6 observation remains available for requests recorded at its original quote instant. [Public catalog](https://models.dev/api.json) · [Capture manifest](data/2026-12-12-modelsdev-source.json) · [Previous capture](data/2026-12-06-modelsdev-source.json)

The approved products gained 71 price references, lost 41, and changed 92 price objects relative to the December 6 bundle. Twenty-one routes with eligible estimates in both captures now resolve different rates. For example, the same OpenRouter Qwen3-235B route resolves USD 0.14 input, 0.80 output and 0.05 cached input per million tokens at the December 6 capture, then USD 0.09 input and 0.55 output at the December 12 capture. Cached input is unknown in the newer observation. Kilo publishes its own rates for the same upstream model.

The capability generator produced 1,788 references for exact registered product and model pairs at the start of this update. The audit compared 2,821 registry rows, including 234 service rows outside the chat capability comparison. It recorded 18 sourced field overrides, 30 older primary-reference conflicts and 461 unknown field comparisons. A missing source row leaves the route's availability unresolved. [Capability checker](../../scripts/verify-catalog-against-modelsdev.mjs) · [Pricing auditor](../../scripts/audit-model-pricing.mjs)

## GPT-6.3 Astra across products

The experimental v2 index confirms the byte counts, hash prefixes and model counts of the direct OpenAI, Codex and Sign in with ChatGPT provider files. All three list `gpt-6.3-astra` with 1,050,000 context tokens, 922,000 input tokens and 128,000 output tokens. The Codex and Sign in with ChatGPT zero token entries are plan catalog values. The direct OpenAI feed describes a distinct API-key tariff with USD text and audio prices, a text tier above 272,000 tokens, separate 30-minute and 12-hour cache writes, and separate priority, regional and batch pricing. The validated manifest records the complete v2 Astra price objects and the associated source commits. [OpenAI shard](https://models.dev/experimental/v2.0/providers/openai.json) · [Codex shard](https://models.dev/experimental/v2.0/providers/openai-codex.json) · [Sign in with ChatGPT shard](https://models.dev/experimental/v2.0/providers/openai-chatgpt.json)

## Reproducing the bundle

Use the archived HTTP response whose SHA-256 matches the manifest. The entry records the public GET response separately from the inspected models.dev repository commit. Review and record a new capture if the current live response bytes differ. [Inspected models.dev source](https://github.com/anomalyco/models.dev/tree/7d8b4ab993ac610a33f011a721fc11622c7ec76d)

```sh
node scripts/import-modelsdev-pricing.mjs modelsdev.json docs/audit/data/2026-12-12-modelsdev-source.json --check
node scripts/generate-modelsdev-capabilities.mjs modelsdev.json docs/audit/data/2026-12-12-modelsdev-source.json --check
node scripts/verify-catalog-against-modelsdev.mjs modelsdev.json
node scripts/audit-model-pricing.mjs --snapshot modelsdev.json
```

The default catalog provides comparison data. Exact public text estimates expire 24 hours after capture. The resolver keeps operator overrides, reviewed first-party tariffs, subscription and regional boundaries, and units for images, audio, and external tools. Provider access, delivered tier and invoices require account-specific evidence.
