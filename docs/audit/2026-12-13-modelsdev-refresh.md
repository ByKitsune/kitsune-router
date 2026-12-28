# Models.dev pricing and capability refresh — December 13, 2026 (local)

> **Later source, December 28, 2026:** [Provider-reported versus estimated cost](2026-12-28-upstream-reconciliation.md#usage-and-prices).

> The [December 16 follow-up](2026-12-16-modelsdev-refresh.md) has the next catalog snapshot. [Current pricing coverage](2026-12-22-model-pricing.md) includes provider-specific sources in addition to models.dev.

On December 12, 2026 at 20:51:39 UTC (December 13 local time, Asia/Jakarta) the public models.dev catalog returned 6,948,779 JSON bytes with 10,098 models across 330 products. The bundled capture includes 2,253 exact pricing references across 46 approved products. Of those, 442 qualify as dated text-token estimates. The previous December 12 06:04 UTC observation is preserved unchanged as `modelsDevPricing20261212.js` and remains selected for requests recorded at its original quote instant. [Public catalog](https://models.dev/api.json) · [Capture manifest](data/2026-12-13-modelsdev-source.json) · [Previous capture](data/2026-12-12-modelsdev-source.json)

Relative to the December 12 bundle, the approved products gained 4 price references (including `openai/gpt-6.3-astra-healthcare` and `github/gpt-6.3-astra`), lost 12 (including the legacy `openai/gpt-5` family rows and `glm/glm-5.3-highspeed`), and changed 11 price objects. Three routes that are estimate-eligible in both captures resolve different rates now; for example OpenRouter `moonshotai/kimi-k3` moves from USD 0.192 input / 15.9 output to USD 1.5 input / 7.5 output per million tokens, illustrating why recorded-time selection must keep the earlier observation instead of rewriting history. Absence from this feed is not treated as a retirement: route availability stays unresolved without primary-source evidence.

The capability generator produced 1,826 references for exact registered product and model pairs. The audit compared 2,873 registry rows, including 235 service rows outside the chat capability comparison. It recorded 18 sourced field overrides, 28 older primary-reference conflicts and 459 unknown field comparisons, with zero actionable fields. [Capability checker](../../scripts/verify-catalog-against-modelsdev.mjs) · [Pricing auditor](../../scripts/audit-model-pricing.mjs)

## Reproducing the bundle

Use the archived HTTP response whose SHA-256 matches the manifest. The entry records the public GET response separately from the inspected models.dev repository commit (`47bca0693e957d595bd28feae9bf70edc19d1896`, 2026-12-12T18:31:16Z). Review and record a new capture if the current live response bytes differ. [Inspected models.dev source](https://github.com/anomalyco/models.dev/tree/47bca0693e957d595bd28feae9bf70edc19d1896)

```sh
node scripts/import-modelsdev-pricing.mjs modelsdev.json docs/audit/data/2026-12-13-modelsdev-source.json --check
node scripts/generate-modelsdev-capabilities.mjs modelsdev.json docs/audit/data/2026-12-13-modelsdev-source.json --check
node scripts/verify-catalog-against-modelsdev.mjs modelsdev.json
node scripts/audit-model-pricing.mjs --snapshot modelsdev.json
```

The default catalog provides comparison data. Exact public text estimates expire 24 hours after capture. The resolver keeps operator overrides, reviewed first-party tariffs, subscription and regional boundaries, and units for images, audio, and external tools. Provider access, delivered tier and invoices require account-specific evidence.
