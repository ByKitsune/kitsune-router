# Codex model and price review, 22 December 2026

> The [usage contract](2026-12-28-upstream-reconciliation.md#usage-and-prices) now makes incomplete token splits explicit. A purchased credit or subscription equivalent is not an API invoice.

## Coverage and routing

The [Codex CLI 0.179.0 model catalog](https://raw.githubusercontent.com/openai/codex/rust-v0.179.0/codex-rs/models-manager/models.json) lists 12 visible IDs. The gateway already had all 12. It also retains historical routes for saved configurations. Hidden Daybreak entries require separate approval. A CLI listing alone cannot establish a connected account's access.

The gateway already synthesized review aliases in live discovery. Four of them now also resolve in static discovery, routing, quota selection and price comparisons. Each sends its declared base ID with the gateway's review quota family.

| Gateway review alias | Model on the wire |
| --- | --- |
| `gpt-6.3-astra-review` | `gpt-6.3-astra` |
| `gpt-6.2-astra-review` | `gpt-6.2-astra` |
| `gpt-6.2-sol-review` | `gpt-6.2-sol` |
| `gpt-6.1-terra-review` | `gpt-6.1-terra` |

The [Codex model guide](https://learn.chatgpt.com/docs/models.md) describes the phased withdrawal of GPT-5.6 Sol and Terra from the picker on 2 December and automatic changes for affected threads starting 23 December. Daybreak Blue and some regional workspaces have exceptions. Stored usage retains the original model identity.

On the review date, 46 of 55 static Codex IDs have a public API token comparison. A purchased-credit Standard card exists for 37 IDs, with 34 usable at their implied speed. These counts include aliases. The nine IDs outside API comparison cover Reserve and Spark with their review aliases, the virtual auto-review model and four image routes. An image charge requires separate text and image token counts. A virtual model name alone cannot establish a qualifying free safety check.

## Rates and accounting

The editor shows read-only public API comparisons for Codex and Claude Code and separate purchased-credit comparisons for Codex. The comparison rates are outside editable fields, saved overrides and effective coverage totals. Account invoices, credits, included usage and public API estimates remain separate.

Amounts below are per million tokens at Standard speed. Each triple gives ordinary input, cached input and output in that order. The public API and Enterprise USD cards publish the same Standard figures for these models. Each uses its own source and billing rules.

| Product | Purchased credits | Standard USD |
| --- | ---: | ---: |
| GPT-6.3 Astra, GPT-6.2 Astra | 200 / 10 / 1000 | 8 / 0.40 / 40 |
| GPT-6.2 Sol, GPT-6.1 Sol | 50 / 2.5 / 250 | 2 / 0.10 / 10 |
| GPT-6.1 Terra | 25 / 1.25 / 125 | 1 / 0.05 / 5 |
| GPT-6 Astra | 250 / 25 / 1250 | 10 / 1 / 50 |
| GPT-6 Sol | 50 / 5 / 250 | 2 / 0.20 / 10 |
| GPT-6 Luna | 2.5 / 0.25 / 12.5 | 0.10 / 0.01 / 0.50 |
| GPT-5.6 Sol | 125 / 12.5 / 750 | 5 / 0.50 / 30 |
| GPT-5.6 Terra | 50 / 5 / 300 | 2 / 0.20 / 12 |
| GPT-5.6 Luna | 5 / 0.5 / 30 | 0.20 / 0.02 / 1.20 |
| GPT-5.3-Codex for code review, GPT-5.2 legacy usage | 43.75 / 4.375 / 350 | 1.75 / 0.175 / 14 |

The GPT-5.6 Sol promotion ended. The previous credit prices of 100 / 10 / 500 also appeared under Daybreak Blue. Both metadata entries now reflect the current card. The public API timestamp resolver retains the older guaranteed promotion window and returns unknown in the gap before the next verified quote.

- The [public API pricing tables](https://developers.openai.com/api/docs/pricing.md) supply dated Standard, Fast and Ultrafast prices, native 30-minute and 12-hour cache-write charges, and applicable long-context rates above 272,000 input tokens. These dollar comparisons are available separately from the original usage quote.
- The [Codex rate guide](https://learn.chatgpt.com/docs/pricing.md) and [credit card for Enterprise and Edu](https://help.openai.com/en/articles/11481834-chatgpt-rate-card-for-enterprise-and-edu-credit-based-pricing) publish purchased-credit amounts. A cache write counts once as ordinary input, with no extra write charge. Signed-in Codex usage has no API long-context surcharge. Reasoning tokens are part of output.
- The [Enterprise USD card](https://help.openai.com/en/articles/20001415-chatgpt-rate-card-for-enterprise-usd-pricing) is available through a separate helper for eligible sign-in contracts. The router never infers a dollar-per-credit conversion.
- The [speed guide](https://learn.chatgpt.com/docs/agent-configuration/speed.md) describes plan-specific eligibility. Fast uses 2× purchased credits on listed GPT-6 models. For an explicitly identified Business plan the published Standard-rate promotion runs through 31 December 2026. The date-only cutoff uses UTC. The Enterprise USD card additionally names GPT-5.6 Fast. The credit multiplier for GPT-5.6 Fast remains unverified.
- GPT-6.2 Astra and Sol eligible Ultrafast overages change from 3× to 6× at midnight Pacific on 1 March 2027. GPT-6 Astra and GPT-6.1 Sol use 6×. GPT-6.3 Astra has no Ultrafast rate.
- Explicit delivered speed wins over a requested or inferred speed. An unconfirmed premium request stays unpriced. Older rows with no tier evidence use a registered speed alias for comparisons only. The model resolver accepts known effort and context decorations. Reseller names, unknown suffixes and unrelated models remain separate.

## Reproducibility

The captures below came from public sources on 22 December 2026. No authenticated account requests were used.

| Source | SHA-256 |
| --- | --- |
| OpenAI API pricing | `6afeb283f6b6c552a91a5157be8b1c81dc9090d0f189e1f7ad8988fbf4917030` |
| Codex rate guide | `1ed4caa2f76d9563b1d4b8f42f01bb621cbddbacfa4b44b69653100224d823f3` |
| Enterprise and Edu credit rates | `a0d35016905589fd659119d726f5bc1cc0f1102fc5727d83f605c46bc5b0ee82` |
| Enterprise USD rates | `ed18544b907d187fa06410ebf46fb80f2f10ad6a936a11bae0fc13bece12a90d` |
| Codex CLI 0.179.0 model catalog | `46a084eb29fd60c0c70794695f30cf0a427f02622e5c5888001bd010de64d8cb` |
| Codex model guide | `56d3b7ae1dac1e8545cc143a48ccb1422c38939953afd160f6adec44e0e81aab` |

Run the following focused tests from the repository root.

```sh
bun run test tests/unit/codex-reference-pricing.test.js tests/unit/pricing-consumed-models.test.js tests/unit/pricing-modal-reviewed-billing.test.js
```
