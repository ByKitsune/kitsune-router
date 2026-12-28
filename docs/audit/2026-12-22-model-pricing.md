# Model registry and usage pricing, 22 December 2026

> This inventory is date-specific. [Later coverage](2026-12-28-upstream-reconciliation.md#usage-and-prices) includes audio billing units that must not be treated as text-token rates.

Use **Usage → Update usage estimates** to preview missing prices or refresh estimates for a selected period. Choose whether to include Codex and Claude Code API equivalents. Future recording has an independent switch. See the [operator guide](2026-12-22-price-history.md) for examples, safety checks, the authenticated API and recovery after interruption.

The [inventory](data/2026-12-22-model-inventory.csv) includes routes, capabilities, lifecycle and rate details. The [price audit](data/2026-12-22-model-pricing.csv) separates each route's billing unit, sources, published rates, API comparisons and Codex purchased credits. Blank fields indicate insufficient evidence or an inapplicable component. Zero requires explicit evidence.

## Changes from ed5c23d3

We evaluated the old and new JavaScript registry with the same clock at 17:04 UTC, no custom connections or overrides, and no additional online catalog. The comparison uses the exact provider, model and service kind. It includes aliases and multiple routes to the same underlying model.

| Measure | Before | After |
| --- | ---: | ---: |
| Top-level model entries | 2,910 | 3,042 |
| Model and service entries including nested selectors | 3,033 | 3,165 |
| Entries with numeric input and output references | 892 | 1,948 |

The update adds 132 entries across 16 products and removes none. Of these new entries, 111 have both rates. Another 945 existing entries gained both rates, and 26 existing pairs changed an input, output or cache-read rate. These counts include comparison rates. Availability to a specific account and actual charges require separate verification. A dated catalog estimate expires outside its observation window, so rerunning the comparison at another instant can change the count.

| Product | Additions | Sources and details |
| --- | ---: | --- |
| Kilo Gateway | 30 | [Kilo model list](https://api.kilo.ai/api/gateway/models) |
| OpenRouter | 26 | [OpenRouter model list](https://openrouter.ai/api/v1/models) |
| Vercel AI Gateway | 15 | [Vercel model list](https://ai-gateway.vercel.sh/v1/models) |
| Nebius Token Factory | 12 | [Active regional flavors](https://tokenfactory.nebius.com/api/public/models_info), including Fast routes |
| OpenCode Zen and Go | 10 and 4 | [Route transports and plan accounting](2026-12-22-opencode-models.md) |
| Venice | 9 | [Chat models](https://api.venice.ai/api/v1/models?type=text) and [embedding rates](https://api.venice.ai/api/v1/models?type=embedding) |
| Perplexity Agent | 5 | [Published table](https://docs.perplexity.ai/docs/agent-api/models.md), 36 matching rows and documented tier rules |
| Mistral | 4 | Preview and versioned IDs for [Mistral 5 Flash](https://docs.mistral.ai/llms/models/mistral-5-flash/llms.txt) and [Nano](https://docs.mistral.ai/llms/models/mistral-5-nano/llms.txt) |
| Codex | 4 | [Review aliases, pricing, and account products](2026-12-22-codex-pricing.md) |
| Chutes | 3 | [Model list](https://llm.chutes.ai/v1/models) |
| Morph | 3 | [Model list](https://www.morphllm.com/api/models/json), including separate Kimi K3.1 Pro and Fast IDs |
| GitHub Copilot | 3 | [Supported models](https://docs.github.com/en/copilot/reference/ai-models/supported-models) including Opus 5.6, Sonnet 5.6 and Gemini Helium |
| Claude Code | 2 | [Haiku 5.5, Haiku 4.5 alias, native Claude review and cache tariff history](2026-12-22-claude-models.md) |
| Ollama | 1 | [Cloud model list](https://ollama.com/api/tags) |
| Gemini Developer API | 1 | [Gemini Helium](https://ai.google.dev/gemini-api/docs/models/gemini-helium.md), including five thinking levels and separate batch, flex and priority quotes |

The direct Anthropic API already had Opus 5.6 and Sonnet 5.6. The refreshed evidence covers all 18 public API IDs and three gated Mythos IDs. Published API comparisons cover 46 of 55 Codex and 16 of 17 Claude Code entries. Codex has 37 matching base credit cards, with a supported price for 34 entries at their implied speed. A request with unconfirmed premium delivery can remain unpriced. Public API dollars and purchased credits are independent comparisons. Neither establishes the subscriber's debit.

## Price evidence and boundaries

Of 3,165 model and service entries across 118 providers, 1,662 have all required standard token rates backed by a publisher or a reviewed schedule, 424 have reference evidence, 362 use a subscription or account-specific product, 294 require specialized units, and 423 have insufficient evidence. Embeddings require an input rate only. These classifications explain why the complete publisher count differs from the count of numeric pairs.

- The [models.dev capture](data/2026-12-22-modelsdev-source.json) contains 10,743 models across 330 products. The pricing importer selected 2,328 exact references from 46 approved products, including 434 eligible text estimates. The capability review matched 1,969 top-level IDs. Primary documentation and gateway-specific capability constraints retain priority.
- The [gateway catalogs](data/2026-12-22-gateway-catalog-sources.json) and [price captures](data/2026-12-22-primary-pricing-captures.json) pin timestamps and digests. The importer normalizes 337 OpenRouter, 424 Kilo Gateway, 221 Vercel and 25 Chutes text rates. Chutes quotes per million tokens. The other three quote per token. Ambiguous discounts, mixed output units, request fees and variable provider prices are excluded from this conversion.
- Time-of-use schedules and operator overrides retain their scope. Each gateway price begins at its own observation time. The router retains earlier observations for requests accepted before the change. Unlisted older IDs remain available for existing configurations, subject to explicit retirement and access rules.
- The audit found 39 differences from matching models.dev token fields. Published provider tariffs, regional pricing, explicit time windows, and native billing units can differ. We retained the route-specific evidence. Web tools, file storage, other modalities and negotiated discounts can add charges beyond the token estimate.
- Public catalog and documentation review plus synthetic request tests do not establish paid account access, the actual invoice or the cause of any prior account suspension.

## Reproduce from the pinned public captures

Use the original response bytes in the capture directory. A later response from the same endpoint can have a different digest. Store the models.dev response under both `api.json` and `modelsdev.json`. The manifests and import scripts give the remaining filenames. The following checks use no provider credentials.

```bash
a=docs/audit/data/2026-12-22
d=/path/to/captures
at=2026-12-22T17:04:00Z
bun scripts/import-modelsdev-pricing.mjs "$d/api.json" "$a-modelsdev-source.json" --check
bun scripts/generate-modelsdev-capabilities.mjs "$d/api.json" "$a-modelsdev-source.json" --check
bun scripts/generate-gateway-chat-catalog.mjs "$d" "$a-gateway-catalog-sources.json" --check
bun scripts/import-gateway-pricing.mjs "$d" "$a-primary-pricing-captures.json" --check
bun scripts/import-venice-token-pricing.mjs "$d/venice.json" "$d/venice-embedding.json" "$a-primary-pricing-captures.json" --check
bun scripts/audit-model-pricing.mjs --snapshot "$d/api.json" --publisher-snapshots "$d" --timestamp "$at" --csv prices.csv --json audit.json
bun scripts/export-model-inventory.mjs "$d/api.json" "$at" > inventory.csv
```
