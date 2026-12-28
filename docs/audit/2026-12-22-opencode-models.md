# OpenCode public chat catalogs, 22 December 2026

> **Later source, December 28, 2026:** [Provider-model availability](2026-12-28-upstream-reconciliation.md#models-and-availability).

> Current [discovery and access guidance](../OPERATIONS.md#health-and-model-discovery) separates a cached catalog, an eligible model and a service refusal. Catalog presence cannot confer access to a free tier.

[OpenCode Zen](https://opencode.ai/zen/v1/models) returned 94 chat models and [OpenCode Go](https://opencode.ai/zen/go/v1/models) returned 33. The checked-in snapshot includes five earlier identifiers per product for saved requests. Two subsequent public downloads of each product matched all normalized chat records, including identifiers, transport formats, text rates and limits. Other catalog types, including embeddings and video, stay outside the chat importer. No authenticated inference was attempted.

## Additions

Zen rates are USD per million tokens. The same figures on Go measure plan allowance only. No cash charge is inferred from an allowance. Each line shows the destination API and the published input, output and cache rates.

| Product | Identifier | API | Input | Output | Cache read | Cache write |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| Zen | `deepseek-v4.1-flash-fast` | Chat Completions | 0.6 | 2.4 | 0.012 | — |
| Zen | `gemini-helium` | GenerateContent | 1.5 | 7.5 | 0.075 | — |
| Zen, Go | `muse-ember-1.1` | Responses | 0.07 | 0.35 | 0.002 | — |
| Zen, Go | `glm-5.3-fast` | Chat Completions | 2.8 | 8.8 | 0.52 | — |
| Zen, Go | `kimi-k3.1-pro-fast` | Chat Completions | 4 | 20 | 0.4 | 4 |
| Zen | `minimax-m3.1-flash` | Chat Completions | 0.15 | 0.6 | 0.015 | 0.15 |
| Zen | `hy4` | Chat Completions | 0.834 | 2.501 | 0.042 | — |
| Zen | `nemotron-3.5-super-vl` | Chat Completions | 0.15 | 0.5 | 0.02 | — |
| Zen | `claude-opus-5-6` | Messages | 4 | 20 | 0.2 | 5 |
| Zen | `claude-sonnet-5-6` | Messages | 2 | 10 | 0.1 | 2.5 |
| Go | `kimi-k3.2-flash` | Chat Completions | 0.3 | 1.2 | 0.006 | 0.3 |

Missing cache prices stay unknown. Compared with the December 12 snapshot, every prior tariff and supported format survived unchanged. New Zen tariffs take effect at the first observation (2026-12-22T16:52:29.302Z). The previously observed Go `deepseek-v4.1-flash-fast` has its own $0.30/$1.20 allowance rate. The Zen cash price cannot be substituted for it.

The Go transport baseline gained three Chat Completions IDs and one Responses ID. The Go models `muse-spark-1.2-contributor`, `muse-spark-1.3-contributor` and `muse-ember-1.1-free`, plus the Zen free model `seaglass-alpha-free`, disappeared from public discovery. Their previous source information and routes remain available. Their availability on a given account is unverified.

## Checks

- The original response fingerprints and UTC timestamps are in `open-sse/providers/metadata/opencodeCatalogData.js`. Each request changes the per-row `created` timestamp. Removing only that field, sorting object keys and hashing the compact UTF-8 JSON from the two additional captures gave identical SHA-256 values per product.
- The normalized source hashes are `b3e5e0d9db97d6ed4740baf0b7db38f60deda01cc2237ec88b5e8bb498d2a95e` for Zen and `8336e4eff9edb38644182d52cdf07b349cbe85f1938954bede0bf6b590ae39d6` for Go.
- `tests/unit/opencode-catalog-live.test.js` covers the added routes, price dates, retained identifiers and allowance separation. `tests/unit/opencode-go-models.test.js` checks supported formats, routing and model order.
