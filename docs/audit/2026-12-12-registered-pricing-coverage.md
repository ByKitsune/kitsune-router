# Registered model pricing coverage

> The [December 22 price inventory](2026-12-22-model-pricing.md) supersedes this count. [Current accounting](2026-12-28-upstream-reconciliation.md#usage-and-prices) also reports incomplete token splits independently of tariff coverage.

The December 12 audit classifies 2,996 provider, model and service combinations across 118 providers with inventory entries at 06:50 UTC. It includes built-in nested adapters, model selectors, and configured search and fetch services. Repeated declarations of an identical provider, model and service share one row. User-defined and dynamically discovered routes enter configured pricing separately. [Inventory and pricing auditor](../../scripts/audit-model-pricing.mjs) · [Publisher captures](data/2026-12-12-primary-pricing-captures.json) · [Models.dev capture](data/2026-12-12-modelsdev-source.json)

| Rows | Coverage | Meaning |
| --- | --- | --- |
| 632 | Complete verified token quote | A first-party source supports all required standard token rates for the serving product. Text requires input and output. Embeddings require billed input. Optional cache, reasoning or premium rates can remain unknown. |
| 0 | Partial verified token quote | A first-party source provides some required rates for the serving product. The auditor retains this classification for incomplete quotes. |
| 1,325 | Reference only | Exact catalog observations, provider variants, separate API product quotes or legacy defaults provide evidence. A conditional or secondary quote has its own scope. |
| 348 | Subscription or account billing | Credits, plan allowances or account-specific rates determine billing. Catalog plan marks cannot establish a cash token rate. |
| 294 | Native service or specialized unit | Images, audio, video, search and other services have distinct units or modality-specific rates. Known rates appear in their native units. |
| 397 | Unknown | No verified applicable token quote was found, or the operator or provider must supply the price. |

The audit includes 1,820 exact models.dev price references and 1,192 matches in the six first-party captures. The CSV names the serving provider and upstream model ID, classifies every route, and includes available source URLs, native rates and publisher price variants. The JSON also carries each row's rate fields and comparison differences. Numeric zeros retain their original product and quote scope. Blank fields are unknown. This was a public-source verification without account, region entitlement or invoice checks.

## Verified pricing changes

- Venice publishes USD text tariffs for 139 IDs and input-only embedding tariffs for nine IDs. The quote uses the full-input threshold from Venice for long contexts, retains one-hour cache writes where explicit, and keeps the generic write rate as a reference with an unknown lifetime. It preserves earlier quotes and leaves image quality and resolution tariffs in native units. [Venice pricing](https://docs.venice.ai/pricing.md)
- Nebius publishes exact USD token rates for `Qwen/Qwen3-Embedding-8B`, `zai-org/GLM-5.3-Flash`, `nvidia/Nemotron-3.5-Super-VL` and `nvidia/Nemotron-3_5-Lightning`. The quotes retain the captured serverless region and the exact upstream spelling. [Token Factory catalog](https://tokenfactory.nebius.com/api/public/models_info)
- Perplexity Agent publishes Astra Standard at USD 8 input, 0.40 cached input and 40 output per million tokens. Above 272,000 input tokens the standard rates are 16, 0.80 and 60. Priority doubles the supported token rates. Perplexity documents an HTTP 400 for an explicit Flex request for this model. [Perplexity Agent model pricing](https://docs.perplexity.ai/docs/agent-api/models.md)
- Gemini Nano Banana 3 has published text, thinking and image token rates. The standard image output rate is USD 30 per million image tokens, with a distinct USD 15 batch rate. The adapter does not treat image tokens as ordinary completion text or turn per-resolution equivalents into a generic token charge. [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing#gemini-nano-banana-3)

Newer, dated models.dev text estimates can take precedence over a legacy catalog-derived default only for the same documented product and model. The resolver preserves first-party tariffs and explicit billing scope restrictions. Operator-defined overrides retain their normal precedence. The observation expires after 24 hours. The repricing view and stored usage each have their own semantics.

## Reproducing the exports

Use the full models.dev snapshot and the six saved first-party responses named in the manifest. Preserve their digests. The snapshot date describes the observed bytes. The quote instant determines which recorded observations are eligible.

```sh
node scripts/audit-model-pricing.mjs \
  --snapshot modelsdev.json \
  --timestamp 2026-12-12T06:50:00Z \
  --publisher-snapshots publisher-captures \
  --json registered-pricing.json \
  --csv registered-pricing.csv
```

The captured roster includes the December 12 verified registry additions. The generated CSV SHA-256 is `d7a90eb73ee5182fda4c79924f086ec3becf85598a8a74ac3d4f17b1631a1519`. The JSON SHA-256 is `6b2f4be519c9e8ae08b9588c61f47ccf83fd9c5d7bea863322413387a103a86e`.
