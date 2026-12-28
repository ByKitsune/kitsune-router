# December 2 model catalog refresh

> **Later source, December 28, 2026:** [Updated model lifecycle and routing evidence](2026-12-28-upstream-reconciliation.md#models-and-availability).

> For subsequent observations, see [the December 16 catalog reconciliation](2026-12-16-modelsdev-refresh.md) and the [December 22 model inventory](2026-12-22-model-pricing.md).

Kitsune retrieved the live models.dev catalog at 21:16 WIB on December 2,
2026. The response contained 326 product records and 9,798 model rows. The
capture manifest records the UTC instant, byte digest, and retrieval method.
[Published catalog](https://models.dev/api.json) · [Capture manifest](data/2026-12-02-modelsdev-source.json)

The bundled extraction retains literal product and model IDs. The pricing
policy recognizes 44 mapped products, 2,184 price references, and 456 rows
eligible for a time-bounded estimate under the existing policy. The November
17 observation remains available for usage recorded at that time. Existing
usage rows keep their original measured tokens and frozen quote provenance.
Prices for subscriptions, different reseller products, eligibility gates,
and modality-specific usage require their own published terms.
[Pricing observation](../../open-sse/providers/metadata/modelsDevPricing20261202.js) · [Historical observation](../../open-sse/providers/metadata/modelsDevPricing20261117.js)

The capability comparison evaluates the active registry, including rows with
no exact matching product or model, and keeps standalone output and input
limits independent of context. Verified publisher evidence and transport
limits can override conflicting secondary catalog fields. A removed
models.dev row alone does not establish vendor retirement.
The comparison covers 1,486 registry rows, including 445 exact matches and
119 non-chat routes measured separately. It reports 36 conflicts against
primary-source declarations and 455 explicitly unknown fields.
The new observation omits 45 exact route rows present in the October capture.
Those earlier capabilities retain their original reference date and stay
subordinate to documented route changes, including model retirement.
[Capability generator](../../scripts/generate-modelsdev-capabilities.mjs) · [Route comparison](../../scripts/verify-catalog-against-modelsdev.mjs)

Publisher reconciliation covers OpenAI GPT-5.6 Sol tariffs and its confirmed
promotional interval, Claude Fast and model retirement, Gemini and Antigravity
model lifecycle, DeepSeek hosted tool billing, Kimi Code K3.1, regional Qwen4
Model Studio and Token Plan behavior, Mistral lifecycle, and exact OpenRouter
embedding routes. Online price and release evidence does not establish account
entitlement. The effective pricing resolver returns an unknown quote for an
unverified historical interval.
[Provider contract review](2026-12-02-provider-contracts.md) · [Vendor metadata](../../open-sse/providers/metadata/vendorModels.js)
