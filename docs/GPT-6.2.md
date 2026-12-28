# GPT‑6.2 Sol and Astra

Select a provider before choosing `gpt-6.2-sol` or `gpt-6.2-astra`. These three routes use Responses upstream, but they do not share credentials, tool permissions, storage or billing. Use the exact ID from [model discovery](INTEGRATIONS.md#discover-a-model).

| Route prefix | Connection | Upstream inference |
| --- | --- | --- |
| `openai/` | OpenAI project API key | `api.openai.com/v1/responses` |
| `cx/` or `codex/` | OpenAI Codex OAuth | `chatgpt.com/backend-api/codex/responses` |
| `opencode-zen/` | OpenCode Zen API key | `opencode.ai/inference/openai/v1/responses` |

This is not an exhaustive provider list. For example, [GitHub Copilot](../open-sse/providers/registry/github.js) has `gh/gpt-6.2-sol` as a fallback suggestion, subject to the account catalog. [Perplexity Agent](../open-sse/providers/registry/perplexity-agent.js) uses a nested ID such as `perplexity-agent/openai/gpt-6.2-sol`. Keep the `openai/` segment on that route. Neither inherits the public OpenAI project settings.

## Effort, context and input

Send `reasoning.effort` on `/v1/responses` or `reasoning_effort` on `/v1/chat/completions`. For the three routes in the table, Kitsune translates Chat to Responses upstream and returns Chat choices to the caller. Use `low`, `medium`, `high`, `xhigh` or `max`. With no override, the documented OpenAI API default is `medium`; the Codex adapter defaults to `low`. The reviewed Codex CLI's `ultra` option is multi-agent orchestration with `xhigh` for ordinary inference. Do not send `ultra`, `minimal` or `none` as GPT‑6.2 inference efforts. [OpenAI Responses reference](https://developers.openai.com/api/reference/resources/responses/methods/create) · [Codex CLI model catalog](https://github.com/openai/codex/blob/rust-v0.173.0/codex-rs/models-manager/models.json)

Processing speed is independent. On OpenAI and Codex, explicit `service_tier` takes precedence over a speed alias and a saved provider default. `cx/gpt-6.2-sol-fast` requests Fast on the base model; `cx/gpt-6.2-sol-review` selects the review quota family, not faster service. A connection restricted to the base ID does not automatically admit these aliases. [Processing speed and eligibility](PROCESSING-SPEED.md#speed-variant-model-ids)

The router publishes 1,050,000 context, 922,000 maximum input, and 128,000 maximum output tokens for both models on the OpenAI and Codex routes. On Codex routes, these fields are OpenAI model-specification references. Account-specific limits remain unverified. The Codex guide describes support for up to 1 million context tokens on both models. The CLI defaults to 500,000 on Sol and 272,000 on Astra, and allows overrides up to 872,000. Discovery retains these CLI values under `metadata.limits`. [models.dev catalog](https://models.dev/api.json), [OpenAI API guide](https://developers.openai.com/api/docs/guides/latest-model), [Codex model guide](https://learn.chatgpt.com/docs/models), [Codex CLI bundled model catalog](https://github.com/openai/codex/blob/rust-v0.173.0/codex-rs/models-manager/models.json)

The Codex route accepts text and image input and returns text. The Codex catalog lists web search, parallel tool calls, and opt-in reasoning summaries for both models, with `low` as the default reasoning effort. The OpenAI model cards also document PDF input and Pro reasoning on Responses. [Codex CLI bundled model catalog](https://github.com/openai/codex/blob/rust-v0.173.0/codex-rs/models-manager/models.json), [Sol model card](https://developers.openai.com/api/docs/models/gpt-6.2-sol), [Astra model card](https://developers.openai.com/api/docs/models/gpt-6.2-astra)

**Do not confuse Astra 6.2 with 6.3.** The inline audio mapping is for `gpt-6.3-astra`. On the public OpenAI route, plain text Chat can stay on Chat; tools or a supported user WAV part select Responses. For OpenAI and Codex, a Chat `input_audio` part with nested base64 `data` and `format: "wav"` becomes a Responses `input_audio` part with `audio_url` set to a WAV data URI. Text and images keep their order. Compatible Chat nodes keep the nested form; the Responses conversion requires a recognized HTTPS OpenAI API base, not just a matching model name. Tool audio and conflicting media fields are rejected. [Inline media wire cases](../tests/unit/upstream-responses-request-wire.test.js)

OpenAI lists knowledge cutoffs of June 1, 2026 for Sol and May 18, 2026 for Astra. [Sol model card](https://developers.openai.com/api/docs/models/gpt-6.2-sol), [Astra model card](https://developers.openai.com/api/docs/models/gpt-6.2-astra)

## Sending a second turn

The following describes the JavaScript source, including changes after [v1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2).

- **Public OpenAI:** native Responses can carry saved-state controls where the upstream supports them. For Chat translated to Responses, system and developer instructions retain their positions as developer messages. GPT‑6.2 processes top-level `instructions` after `input`; put a reusable instruction in the leading input prefix when order matters. A native `max_output_tokens` above 128,000 returns `400 invalid_output_budget`.
- **Codex HTTP generation:** provide the full conversation in `input`. The adapter sends `store: false` and `stream: true` upstream, even when Kitsune returns a single JSON response. It rejects non-null `previous_response_id` and `conversation` with `400 unsupported_parameter`. Stored item references alone cannot resume a turn. Keep native `configuration_update` and encrypted reasoning items in order; request summaries explicitly. Neither `generate: false` prewarming nor background jobs are supported here.
- **Codex output cap:** on non-compact HTTP generation, Kitsune forwards a valid explicit cap as `max_output_tokens`, including a Chat `max_completion_tokens` or legacy `max_tokens` cap. A cap below **16** returns `400 invalid_output_budget` before generation. The adapter does not silently raise a cap or add one if omitted. [Serialization evidence](../tests/unit/codex-generation-admission.test.js) does not establish provider enforcement or a spending limit.
- **Codex tools:** preserve `call_id` for each function or custom tool result. The tool's name, kind and namespace must match the declaration, including incremental `additional_tools`. A stale or conflicting forced choice can return `400 unsupported_parameter` on `tool_choice`. Honor `parallel_tool_calls` separately. Validate finished arguments against the original schema; Codex dispatch omits `uniqueItems`, unsupported `pattern` constraints containing lookarounds or Unicode property escapes, and redundant integer bounds beyond signed 64-bit range.
- **Prompt caching:** for Codex, omit `prompt_cache_options` or send only `{"ttl":"30m"}` or `{"ttl":"12h"}` inside it. Do not use `prompt_cache_retention: "24h"` on either GPT‑6.2 OpenAI or Codex. Codex removes unsupported `prompt_cache_breakpoint` markers from history independently of the TTL. For generation, the adapter can move ordinary caller instructions into a leading developer item; absent instructions get a default prefix. A first request can already show cached input. Do not subtract a fixed prompt allowance.
- **Compaction:** On supported OpenAI and Codex routes, `POST /v1/responses/compact` returns a replacement transcript as JSON. Omit generation caps and sampling controls. A final `compaction_trigger` instead belongs on `/v1/responses`. Retain the original history until the encrypted replacement is complete. [Compaction and token counting](INTEGRATIONS.md#count-or-compact-a-conversation) have different eligibility: only direct OpenAI API-key routes in this table support `/v1/responses/input_tokens`.

[OpenAI API guide](https://developers.openai.com/api/docs/guides/latest-model) · [Codex request builder](https://github.com/openai/codex/blob/rust-v0.173.0/codex-rs/core/src/client.rs) · [Codex adapter](../open-sse/executors/codex.js) · [Continuation cases](../tests/unit/codex-responses-continuation.test.js)

An OAuth session is not permission to use a third-party gateway. If the account requires the official Codex client, stop and use that client. A request-only refusal is not a suspension. Check for `error` or `response.failed` even after a successful HTTP handshake. Do not repeat a generation that produced text, a refusal, a tool call or metered work. [Handling Codex errors](INTEGRATIONS.md#codex-cli)

## Pro reasoning on the OpenAI API

Set `reasoning.mode` to `pro` on `/v1/responses` with `openai/gpt-6.2-astra` or `openai/gpt-6.2-sol`. Both model IDs default to `standard`. Choose `reasoning.effort` separately, and use `service_tier` to request a processing speed. Chat Completions has no `reasoning.mode` field. The public OpenAI API documents these modes for its Responses transport. [OpenAI reasoning guide](https://developers.openai.com/api/docs/guides/reasoning#reasoning-mode), [Responses API reference](https://developers.openai.com/api/reference/resources/responses/methods/create)

```json
{
  "model": "openai/gpt-6.2-astra",
  "input": "Review this migration plan and identify failure modes.",
  "reasoning": { "mode": "pro", "effort": "medium" }
}
```

`pro` here is a field on the same OpenAI model, not a `-pro` suffix, a ChatGPT plan or a speed tier. The `cx/` and `opencode-zen/` entries do not advertise this mode. Do not carry it over to `openai/gpt-6.3-astra`, which rejects `reasoning.mode: "pro"`.

Pro execution combines model work for the final answer. OpenAI bills the resulting tokens at the model's published rates, so increased token usage can increase cost and latency. Reasoning is already included in output; do not add the breakdown again. [OpenAI reasoning guide](https://developers.openai.com/api/docs/guides/reasoning#reasoning-mode) · [OpenAI token pricing](https://developers.openai.com/api/docs/pricing)

## Recorded costs

OpenAI Standard and the captured Zen text prices are in USD per million tokens. Cached input and cache writes each have their own rates.

| Model | Input | Cached input | Output | 30-minute write | 12-hour write |
| --- | ---: | ---: | ---: | ---: | ---: |
| Sol, up to 272,000 input tokens | $2 | $0.10 | $10 | $2.50 | $5 |
| Sol, above 272,000 input tokens | $4 | $0.20 | $15 | $5 | $10 |
| Astra, up to 272,000 input tokens | $8 | $0.40 | $40 | $10 | $20 |
| Astra, above 272,000 input tokens | $16 | $0.80 | $60 | $20 | $40 |

Exactly 272,000 input tokens uses the lower rate. At 272,001 the long-context rate covers the **full request**. This is a tariff boundary, not a context limit. Cached reads and cache writes are subsets of input, not extra tokens on top of it. For OpenAI Fast and Ultrafast, use the rate for the delivered tier. A requested premium tier without confirmation or a missing split needed to price a write can leave the total unknown. [OpenAI API pricing](https://developers.openai.com/api/docs/pricing) · [Processing speed](PROCESSING-SPEED.md) · [Zen model catalog](https://opencode.ai/zen/v1/models)

OpenAI's public background Responses beta offers 30% below Standard token rates with `background_options.completion_window: "2h"` and 40% below Standard with `"8h"`. These windows require an eligible Standard background request and an application that retrieves the stored response. Use the direct OpenAI API to submit and retrieve these jobs. [Background Responses guide](https://developers.openai.com/api/docs/guides/background#use-discounted-completion-windows), [Completion window pricing](https://developers.openai.com/api/docs/pricing#background-completion-windows)

The [December 22 Codex rate card](../open-sse/config/codexRateCard.js) records Standard **purchased credits** per million tokens: 50 input, 2.5 cached input and 250 output on Sol; 200, 10 and 1,000 on Astra. That calculation does not add the API long-context surcharge or a separate cache-write fee. Included usage, purchased credits and an [Enterprise USD agreement](https://help.openai.com/en/articles/20001415-chatgpt-rate-card-for-enterprise-usd-pricing) are distinct. A USD API equivalent in Usage is a comparison, not a bill or a credit balance. Recording it for new requests is opt-in. [ChatGPT credit rate card](https://help.openai.com/en/articles/11481834-chatgpt-rate-card-business-enterpriseedu-credit-based-pricing)

## December 16, 2026 catalog refresh

The December 16 models.dev refresh re-pinned GPT‑6.2 Sol/Astra (and the whole GPT‑6 family, including GPT‑6.3 Astra) at 1,050,000 context / 922,000 maximum input / 128,000 maximum output on both the OpenAI and Codex routes, with the Codex provider now mapped to the exact `openai` catalog product for capability facts. Codex rows record `pdf: false` because the Codex wire has no document content type, even though the public API models accept PDF input. The same refresh registered the remaining healthcare configurations (`gpt-6.3-astra-healthcare`, `gpt-6.1-terra-healthcare`, `gpt-6-luna-healthcare`) on the OpenAI Responses route with their published short/long-context and Fast rates. Complete per-model facts for every Codex row, the pinned Codex CLI catalog, and all 41 OpenAI models on models.dev are in the [December 16 refresh](audit/2026-12-16-modelsdev-refresh.md).

## OpenCode catalog refresh

The November 18, 2026 Jakarta capture covered 76 paid Zen routes, 12 listed Zen Free routes and 32 Go routes. Those counts are historical. The [bundled Zen and Go observations](../open-sse/providers/metadata/opencodeCatalogData.js) are from December 25 UTC; retained entries can have earlier observation dates. A retained ID is not evidence that the provider still lists or serves it. Go token rates describe plan allowance, not cash charges.

Maintainers can refresh the bundled source file with `bun scripts/refresh-opencode-catalog.mjs`. This contacts both public catalogs, records their digests and retains prior IDs missing from a later listing. For Zen it keeps earlier tariff intervals when rates change. The generator does not replace the file if either response fails validation. It is not a command to reprice usage history. [Go model catalog](https://opencode.ai/zen/go/v1/models) · [Go plan](https://opencode.ai/v2/docs/console/go/)
