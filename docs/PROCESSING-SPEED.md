# Processing speed: Standard, Fast and Ultrafast

Choose **Standard** to override a saved paid default, **Auto** to inherit upstream policy, or a faster tier only where the account and model permit it. Speed is independent of [reasoning effort](REASONING-BUDGETS.md): `reasoning.effort: "high"` can accompany any supported speed. A client's `ultra` orchestration option is not Ultrafast service.

The original OpenAI and OpenCode review was **2026-11-18 WIB**. The later pricing references and account checks below describe JavaScript `master`, including changes after [v1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2), not a new release or a live speed measurement.

## Local runtime work

The gateway decodes each Gemini request once and uses bounded readers on JSON and media routes. This removes duplicate request serialization without changing the upstream model speed. Signed content and measured token use retain their protocol-specific handling.

The Today and 24-hour Usage charts aggregate time buckets in SQLite. On Bun 1.4.5 with 120,000 synthetic history rows, 16 paired samples measured a median of 290 ms before and 155 ms after. The candidate query returned 24 bucket rows to JavaScript. The original query returned all 120,000 usage rows. Both runs returned the same chart totals. This benchmark measures local chart reads. [Usage regression tests](../tests/unit/usage-stats-overlay.test.js)

## Select a speed

The OpenAI and Codex provider pages expose a **Processing speed** control beside
the thinking control. It stores a provider default. An explicit request's
`service_tier` takes precedence, including an explicit Auto or Standard choice.

| Selection | Public OpenAI API | Codex / ChatGPT OAuth |
| --- | --- | --- |
| Auto | Inherit upstream/project defaults; may use paid Fast | Inherit an advertised model default, if available |
| Standard | `service_tier: "default"` | Explicitly select Standard, omitting the upstream field |
| Fast | `service_tier: "fast"`; `priority` is an accepted alias | `service_tier: "priority"` |
| Ultrafast | `service_tier: "ultrafast"`, Responses endpoint only | `service_tier: "ultrafast"`, subject to account/model permission |

With a plain model ID, **omission** allows the saved provider default to apply. Explicit `"auto"` bypasses that setting and can still select paid processing. With no selection or saved default, the OpenAI GPT-6.2 route sends `"auto"`; this is not the default behavior of every OpenAI model. On Codex, an advertised account/model default can apply to Auto. Explicit `"default"` suppresses that choice even though the Codex wire then omits the field.

Use the JSON key `service_tier`, not `serviceTier` or `reasoning.effort`. On these routes, an invalid selection can return `400 invalid_service_tier`; a known incompatibility returns `unsupported_service_tier`. Do not strip a refused tier and repeat the same request. Speed cannot grant a model, raise limits or override a workspace policy. [Tier resolution](../open-sse/providers/serviceTiers.js)

**Custom OpenAI-compatible nodes:** Choose the [upstream API for the model](INTEGRATIONS.md#select-an-upstream-api-for-a-custom-model) separately. A Responses request with `service_tier: "ultrafast"` and `reasoning.effort: "high"` sent to a Chat model keeps `service_tier` and uses `reasoning_effort: "high"`. On a Responses model, effort stays nested. The tier does not switch the endpoint or import OpenAI defaults, eligibility or prices. The provider may reject or downgrade it. [Serialized requests and a Standard downgrade](../tests/unit/upstream-responses-request-wire.test.js)

### Speed-variant model IDs

The [Codex catalog](../open-sse/services/codexModels.js) can offer `codex/gpt-6.2-sol-fast` and `cx/gpt-6.2-sol-ultrafast` as selectable IDs. The registered variants use the same upstream model. Tier precedence is **explicit `service_tier` → selected speed suffix → provider default**. For example, `cx/gpt-6.2-sol-fast` with `"service_tier":"default"` requests Standard. The client can still see `-fast` in the echoed model ID.

The live catalog can synthesize Fast from `additional_speed_tiers` and Ultrafast from the reviewed list: `gpt-6.2-sol`, `gpt-6.2-astra`, `gpt-6-astra` and `gpt-6.1-sol`. Do not invent `gpt-6.3-astra-ultrafast`. A `-review` alias selects a review quota family, not a processing speed. A similarly named hosted model on another provider can be a literal product ID.

A Codex connection with a nonempty model selection must admit the exact requested variant. A provider-wide listing cannot grant a particular workspace a speed. For a selected account, an explicit permission denial or an advertised tier list that omits the requested tier can rule it out. An empty list and a missing list are different: missing evidence leaves eligibility unverified. A generic plan label or available credit does not establish access. An upstream authorization or policy refusal is terminal, not a reason to rotate identities.

### Request examples

Use an issued gateway key in the client's `KITSUNE_ROUTER_API_KEY`, not an upstream OAuth token. This example makes a **potentially billable Ultrafast** request. Use `"default"` instead for Standard. The small output cap is for this example, not a minimum or an answer guarantee.

```bash
curl http://localhost:20128/v1/responses \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "openai/gpt-6.2-sol",
    "input": "In one sentence, what does a function return?",
    "reasoning": {"effort": "low"},
    "max_output_tokens": 1024,
    "prompt_cache_options": {"ttl": "30m"},
    "service_tier": "ultrafast"
  }'
```

For Fast, set `service_tier` to `fast`. For Standard, use `default`. OpenAI API
Ultrafast uses `/v1/responses`. Read `service_tier` from the upstream response
to confirm the delivered speed. Use `codex/gpt-6.2-sol` for Codex OAuth and its
account-specific settings. [Fast mode](https://developers.openai.com/api/docs/guides/fast-mode),
[Ultrafast mode](https://developers.openai.com/api/docs/guides/ultrafast-mode).

On non-compact Codex HTTP generation, an explicit `max_output_tokens` must be an integer of at least **16**. The gateway forwards the selected cap, adds none if omitted and never raises it for a faster tier or higher effort. Forwarding a cap does not confirm how the provider meters the request. [Budget and terminal-state guidance](REASONING-BUDGETS.md#kitsune-routers-request-policy)

### Model limits and published quotes

OpenAI's published profiles appear under `metadata.processingTiers` in `/v1/models` and `/v1/models/info?id=openai/gpt-6.2-sol`. Only supported tiers appear. Their context, input and output limits are independent of the rate. The Codex `cx/` route does not publish this API price table as a subscription offer.

OpenAI publishes a 1,050,000-token window for GPT-6.2 Sol and Astra, with up to 922,000 input and 128,000 output tokens. Older GPT models have their own ceilings. `metadata.limits` records documented prompt-cache controls and default reasoning effort where known. For GPT-6.2, **above** 272,000 input tokens, the long-context rate covers the full request.
GPT-5.4 requests above that boundary are processed at Standard rates when Fast
is requested. [GPT-6.2 model guide](https://developers.openai.com/api/docs/guides/latest-model),
[GPT-5.4 model guide](https://developers.openai.com/api/docs/guides/latest-model?model=gpt-5.4),
[OpenAI API pricing](https://developers.openai.com/api/docs/pricing).

## Eligibility and cost

- Public API Ultrafast is documented for **GPT-6.2 Sol**, **GPT-6.2 Astra**,
  **GPT-6 Astra**, and **GPT-6.1 Sol** using Responses. API access depends on
  the account, region, and rate limits. GPT-6.2 supports US and EU data
  residency with Fast and US data residency with Ultrafast. [OpenAI Fast mode](https://developers.openai.com/api/docs/guides/fast-mode),
  [OpenAI Ultrafast mode](https://developers.openai.com/api/docs/guides/ultrafast-mode).
- The reviewed Codex plan guidance listed Pro $200, Pro $500 and eligible Enterprise/Edu accounts for GPT-6.2 Sol Ultrafast, and Pro $500 or eligible Enterprise/Edu accounts for GPT-6.2 Astra. The [local eligibility rules](../open-sse/config/serviceTierConfig.js) restrict `pro_200` to Sol 6.2; they do not certify any account. Workspace permission, model availability and region still apply.
- Fast and Ultrafast can cost substantially more. For public GPT-6.1 Sol at
  short context, documented input/output rates are $2/$10 Standard, $4/$20 Fast
  and $12/$60 Ultrafast per million tokens. Other models, long context, caching
  and residency have separate rates; do not apply a universal multiplier.
- The reviewed GPT-6.2 Codex schedule distinguishes **included usage** (Ultrafast 6×) from **purchased credits** (Ultrafast 3× through February 28, 2027 Pacific Time, then 6×). The purchased-credit calculation uses 2× for Fast, except for the Business promotion when the plan is known as `business` and the timestamp precedes `2027-01-01T00:00:00Z`. It does not apply the API long-context or cache-write surcharge. Older models and legacy billing have separate terms. [Codex reference calculations](../open-sse/config/codexPricing.js)
- Preserve the upstream's actual `service_tier` separately from the requested
  tier. Fast may be downgraded to Standard upstream. Missing actual-tier data
  must not be presented as confirmed premium delivery or used to invent an
  invoice. Operator pricing overrides remain separate from upstream charges.

Kitsune Router records the requested and delivered tiers separately. `priority`
uses the Fast quote. The delivered tier determines input, output, cache-read,
and native 30-minute and 12-hour cache-write rates. Each used component needs
its own published rate or operator override for a complete estimate.

Do not treat `response.created`, `response.queued`, `response.in_progress` or an `auto` echo as delivery evidence. For example, a requested Fast turn ending with `service_tier: "default"` uses the Standard reference. A metered failure can retain the requested tier without confirming delivery. Missing confirmation of a premium request leaves the estimate **unknown (`null`)**, not free. A known subtotal with an unpriced count is not the complete total. Missing token splits or cache lifetimes can also prevent a complete quote. Native OpenAI 30-minute/12-hour writes and Anthropic 5-minute/1-hour writes are distinct. [Usage and prices on master](audit/2026-12-28-upstream-reconciliation.md#usage-and-prices)

**Other providers:** Anthropic API Messages uses `speed`, with delivered speed in `usage.speed`. Gemini Developer API GenerateContent reports delivery in `x-gemini-service-tier`. Perplexity Agent, Vercel AI Gateway and Morph can report `service_tier` for accounting; that does not enable OpenAI/Codex defaults on those routes. Do not infer a Claude Code subscription charge from an Anthropic API speed.

**Usage → Usage at current rates** compares retained requests with current prices. Codex purchased credits, Codex and Claude Code API equivalents, and recorded USD estimates are separate. To change future recording, open **Update usage estimates** and select **Record API equivalents for new Codex and Claude Code requests**. To update stored estimates, choose the period and mode, review **Preview changes**, then apply only the intended changes. A comparison or provider-default change alone does not reprice history. Manual prices and provider charges are protected. Use the upstream billing dashboard for actual charges. See the [October reconciliation](audit/17-october-reconciliation-2026-10.md).

### GPT-6.3 Astra

GPT-6.3 Astra exposes Standard and Fast on the public API and for eligible Codex accounts. OpenAI also publishes a separate Batch API rate. The gateway excludes Ultrafast and Flex from the public API route. The short-context Standard quote is $8 input, $0.40 cached input and $40 output per million text tokens. Requests above 272,000 input tokens use the long-context quote. Codex credits use a separate rate card. [Astra limits and tier pricing](audit/2026-12-12-gpt-6.3-astra.md)

The Codex CLI labels `persistent` and `ultra` are neither tier names nor valid raw efforts. The native Codex Responses pairing `reasoning: {"effort":"disabled","context":"all_turns"}` is specific to GPT-6.3 Astra. It does not request faster service, establish a session duration or apply to GPT-6.2 Astra. [Reasoning controls](REASONING-BUDGETS.md#model-specific-choices-and-conflicts)

### GPT-6.2 Sol and Astra

For both models, the public API prices Fast at 2× Standard and Batch at half
the Standard rate. Ultrafast costs 3× through February 28, 2027 Pacific Time
and 6× afterward. Each tier has its own short-context, long-context, and cache
tariffs. [GPT-6.2 routes and Standard rates](GPT-6.2.md),
[OpenAI API pricing](https://developers.openai.com/api/docs/pricing).

### GPT-6.1 Terra public API reference

The 2026-10-29 source follow-up records separate public OpenAI API quotes for
`gpt-6.1-terra`. Values below are USD per million tokens, excluding regional
processing uplift. Cached input is a subset of input, not an additional charge.

| Delivered tier | Input / cached input / output, up to 272,000 input tokens | Input / cached input / output, above 272,000 input tokens |
| --- | --- | --- |
| Standard | $1 / $0.05 / $5 | $2 / $0.10 / $7.50 |
| Fast | $2 / $0.10 / $10 | $4 / $0.20 / $15 |
| Flex | $0.50 / $0.025 / $2.50 | $1 / $0.05 / $3.75 |

Exactly 272,000 input tokens uses the first column; above that boundary, the
higher rates apply to the entire request. Native 30-minute and 12-hour cache-write
rates remain separate from cached reads. Fast and Flex depend on actual delivery;
unsupported or unconfirmed tiers do not acquire a Standard quote. The Terra speed
selector offers Auto, Standard and Fast; Flex can be requested with
`service_tier: "flex"`. Public API Ultrafast is unsupported for this model. The
estimator does **not** automatically apply the documented 10% regional processing
uplift, so its global-rate estimate can differ from an eligible regional endpoint's
bill. Account eligibility and the upstream invoice remain separate. These public
API quotes do not establish Codex subscription charges.

The gateway selects Responses for the OpenAI Terra route, including tool-bearing
Chat requests. The public API specification lists 1,050,000 total context,
922,000 maximum input and 128,000 maximum output tokens; those numbers are not
verified Codex backend limits. See the [source follow-up](audit/21-upstream-9router-2026-10-29.md#2026-10-29-source-follow-up).

## OpenCode V2

Use a Responses-compatible custom provider for the gateway. This example keeps
reasoning high while exposing independent speed variants:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "providers": {
    "kitsunerouter": {
      "name": "Kitsune Router",
      "env": ["KITSUNE_ROUTER_API_KEY"],
      "package": "@opencode/ai/providers/openai-compatible/responses",
      "settings": {
        "baseURL": "http://localhost:20128/v1",
        "transport": "http",
      },
      "models": {
        "sol": {
          "modelID": "codex/gpt-6.2-sol",
          "body": { "reasoning": { "effort": "high" } },
          "variants": [
            { "id": "standard", "body": { "service_tier": "default" } },
            { "id": "fast", "body": { "service_tier": "fast" } },
            { "id": "ultrafast", "body": { "service_tier": "ultrafast" } },
          ],
        },
      },
    },
  },
}
```

Select a variant for the session using the installed client's provider settings. In the reviewed V2 syntax, the following requests paid Ultrafast service if available:

```bash
opencode run --model kitsunerouter/sol#ultrafast "Explain this function"
```

Check the active variant in the client rather than inferring it from the root model or the variant name. The reviewed V2 Responses serializer also supports semantic `settings.serviceTier`; the raw `body.service_tier` example avoids assuming that a Chat serializer converts that option. A variant named `fast` with low reasoning is not Fast service. After changing a gateway URL in the [OpenCode preset](INTEGRATIONS.md#opencode), recheck variant bodies and credentials. Preserve unrelated configuration and never put upstream OAuth secrets in this file.

## Sources

These dated protocol and pricing references do not establish account access, actual charges or deployment status. See the [historical 1.0.2 record](CHANGELOG_v1.0.2.md), [installation](INSTALLATION.md) and [migration](MIGRATION.md).

- [OpenAI Fast](https://developers.openai.com/api/docs/guides/fast-mode),
  [Ultrafast](https://developers.openai.com/api/docs/guides/ultrafast-mode),
  [pricing](https://developers.openai.com/api/docs/pricing) and
  [dated changelog](https://developers.openai.com/api/docs/changelog).
- [GPT-6.1 Terra model reference](https://developers.openai.com/api/docs/models/gpt-6.1-terra.md)
  and [regional processing](https://developers.openai.com/api/docs/guides/your-data.md),
  captured separately from the October 19 speed review.
- [Codex speed](https://developers.openai.com/codex/agent-configuration/speed).
- [OpenCode V2 providers](https://opencode.ai/v2/docs/providers) and
  [models/variants](https://opencode.ai/v2/docs/models).
- Source pins: OpenCode `501b15af26915ba52682e20e220e7e137e89e92f`, Codex
  `8c076942cb70fba8e5c4732c23f1faabc4aed484`, OpenAI Node
  `3a3b8521a9278d68120c9256a0de4075acb82d80` (all October 18).
