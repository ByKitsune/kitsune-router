# Reasoning budgets, terminal states and actual usage

If a turn ends with no visible answer, check the terminal status and reported usage **before** raising a limit or retrying. A refusal, tool call, truncated answer and reasoning-only budget exhaustion require different actions. A model can bill for work in all four cases.

The research snapshot is from 2026-10-06, baseline `ae4102b5effdb5bcb35c797c8aff35bf396a65cf`. The request and accounting guidance below also covers JavaScript `master` changes after [v1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2). The original verification is scoped to the snapshot.

## Why there is no universal 65,536-token minimum

The failure mode is real: a reasoning model may spend its combined output allowance before producing final text. OpenAI includes reasoning in `max_completion_tokens`, and its initial sizing guidance recommends reserving at least 25,000 tokens while learning a workload; it does not establish 65,536 as a universal minimum.[1][2]

Gemini generateContent likewise describes its maximum-output control as a hard cap including thoughts. Its thinking allocation is separate, and exhausting output while thinking can return truncated or empty output while still billing the generated thoughts.[5]

These rules cannot be copied to every OpenAI-compatible provider: the reviewed native xAI documentation says its `max_completion_tokens` applies to visible output, excluding reasoning and function calls.[6] A larger visible-output cap does not reserve or cap reasoning spend there.

Anthropic manual `budget_tokens`, adaptive effort and total `max_tokens` are distinct. Manual thinking has a documented minimum and ordinary budget/output relationship, with a model- and beta-dependent interleaved exception; it is not a universal formula for other providers.[3] Full thinking can be billable even when only a summary is displayed.[4]

**A larger cap can reduce some truncation risk; no fixed floor guarantees a nonempty answer.** A gateway must not describe a cap as a hard caller maximum while silently raising it.

## Kitsune Router's request policy

The baseline already contained a 65,536 reasoning-floor constant, but the request paths applied it inconsistently. There is no new blanket floor. Select a route first, then check `capabilities`, `thinking.levels` and `metadata.limits` in [discovery](CLIENT-MODEL-RECONCILIATION.md#reading-discovery-on-master). Use the controls of the **client endpoint**:

| Endpoint | Output allowance | Reasoning intent |
| --- | --- | --- |
| Chat Completions | `max_completion_tokens` or the supported legacy `max_tokens` | `reasoning_effort` |
| Responses | `max_output_tokens` | `reasoning.effort`; `reasoning.summary` requests visibility, not additional budget |
| Messages | `max_tokens` | Supported manual `thinking.budget_tokens` or adaptive `thinking` and `output_config.effort` |
| Gemini GenerateContent | `generationConfig.maxOutputTokens` | The model's `generationConfig.thinkingConfig.thinkingLevel` **or** `thinkingBudget`; `includeThoughts` controls visibility |
| Ollama Chat (`/v1/api/chat`) | Positive integer `options.num_predict` | `think`: `true`, `false`, `low`, `medium` or `high`, subject to destination support |

The router translates these fields for the destination. The same request shape can have different limits, valid efforts and billing semantics on different providers.

- Preserve supported positive output caps. Tools or high effort do not authorize raising them. A known endpoint ceiling may clamp an oversized translated request downward. A native OpenAI request above a reviewed maximum can instead return `400 invalid_output_budget` naming the original field.
- Treat null OpenAI cap aliases as unset. Chat prefers `max_completion_tokens` to `max_tokens`; Responses prefers `max_output_tokens` to either. Send one positive integer, not competing values. For recognized GPT-5, GPT-6 and o-series models on compatible Chat endpoints, Kitsune uses `max_completion_tokens`.
- **Codex HTTP generation (non-compact):** An explicit cap must be at least **16**. Kitsune forwards it as `max_output_tokens`, including caps translated from Chat, Messages and Gemini. It neither adds a cap when omitted nor raises one for reasoning. A one-token probe returns `400 invalid_output_budget` before generation. The separate Codex `/v1/responses/compact` operation rejects generation caps. [Outbound request cases](../tests/unit/codex-generation-admission.test.js)
- Forward modern caps through Gemini envelopes, Kiro, Ollama and CommandCode rather than replacing them with a hardcoded default. Keep provider-specific parameter names and semantics distinct.
- Apply existing gateway defaults only where a cap is omitted; those defaults and qualitative-effort-to-budget conversions are compatibility heuristics, not vendor-required numbers or answer guarantees.
- Explicit reasoning intent takes precedence over provider defaults. When translating to a stateless format, Kitsune uses the latest typed Responses `configuration_update` or Messages system `output_config.effort` over an older baseline. A user field or a JSON example inside a tool result is not a configuration update. Keep native updates in order; a model effort suffix can override the turn setting. [Effort and cap cases](../tests/unit/reasoning-intent-wire.test.js)
- For ordinary enabled Claude manual thinking, the minimum thinking budget is **1,024** and the output cap must **exceed the selected budget**. A 1,024-token budget fits a 2,048-token cap; a 2,048-token budget does not. An impossible combination returns `400 invalid_thinking_budget`, not a provider outage. Reduce the budget or effort, disable thinking where supported, or deliberately increase the cap. Hiding a summary is not disabling thinking.
- Determine Claude manual interleaving from the supported model and **effective outbound** beta headers at the official endpoint. Incoming beta headers alone cannot grant a reseller feature. Rejected-beta retries reevaluate the budget; they must not resend an impossible configuration.
- Native Gemini soft thinking budgets may exceed a small output cap. Do not apply Anthropic's ordinary inequality to them. Native model-specific ranges and effort enums remain separate from unverified OAuth/reseller behavior.

### Model-specific choices and conflicts

- **OpenAI and Codex:** [GPT-6.2 Sol and Astra](GPT-6.2.md) use `low`, `medium`, `high`, `xhigh` or `max`. Codex rejects unsupported raw efforts instead of silently mapping a client orchestration mode to a different effort. For example, `cx/gpt-6.1-sol` rejects `none`, `minimal` and `ultra`; `cx/gpt-6-luna` supports `none`. A provider-wide picker is not an effort list for each model.
- **GPT-6.3 Astra:** Only native Codex Responses accepts the CLI pair `{"effort":"disabled","context":"all_turns"}` in `reasoning`. Do not use `disabled` alone, mix the pair with a conflicting effort or Pro mode, or send raw `persistent` or `ultra` labels. Select `service_tier` independently.
- **Claude:** On the Claude Code route, an off request can become `between_tools` on Sonnet 5.5 or `low` effort on Opus 5.5 and Fable 5.1. Neither guarantees zero thinking. First-party Opus and Sonnet 5.6 require adaptive thinking. Do not send a manual budget, disable switch, sampling controls or a forced tool choice. Use `output_config.effort` for a supported level. [5.6 request restrictions](../tests/unit/claude-56-release.test.js)
- **Compatible nodes:** The [selected upstream API](INTEGRATIONS.md#select-an-upstream-api-for-a-custom-model) determines whether effort is flat (Chat) or nested (Responses). A missing catalog entry does not by itself lower `xhigh` or `max`. A declared `reasoning: false` is different: an explicit effort can be omitted and an unrepresentable native update rejected.
- **Assistant Chat history:** `reasoning_content` and `reasoning` on a prior assistant message are text aliases, not a place for the new request's `reasoning.effort` object. Matching text is sent once. Conflicting nonempty strings or structured carriers can return `400 unsupported_parameter` with the message index. Keep native Responses reasoning items and Claude signed thinking blocks in their own formats. [Alias rules](../open-sse/translator/concerns/reasoningAliases.js)
- **Antigravity:** `ag/gemini-3.8-flash` selects the declared low, medium or high tier from effort, defaulting to medium without an override. `ag/gemini-4-argon` keeps its unsuffixed wire ID and has no forced medium preset. A named tier cannot be combined with a conflicting level. On `ag/claude-sonnet-4-6`, use the supported numeric thinking budget instead of guessing an effort name. Do not supply both a level and a numeric budget. [Tier cases](../tests/unit/antigravity-thinking-tier-transport.test.js)
- **Google OAuth risk:** using Antigravity or Gemini CLI OAuth through a third-party gateway can lead to suspension or a permanent ban. These profiles require [server opt-in](audit/2026-12-22-js-router.md#google-oauth-risk). A Gemini Developer API key has a separate contract; the Antigravity tier mapping does not apply to it.

### Routes that do not enforce the public API cap

Legacy, unlisted OpenCode Free Muse routes drop unsupported caps. [Published Responses routes](../tests/unit/opencode-muse-transport.test.js) such as `oc/muse-ember-1.1-free` instead send `max_output_tokens`. Cursor rejects unsupported output controls with `unsupported_parameter` rather than pretending to enforce them. A published ceiling or a cap forwarded to an upstream such as Codex does not prove provider enforcement. Cutting the client stream is not proof that upstream generation or billing stopped.

Native passthrough validation is not universal: some historical paths still delegate negative/oversized values to upstream validation. Unknown model limits remain unknown. A token cap is not an aggregate monetary budget, particularly across tool loops or configured fallback attempts.

## Dashboard model probes

The model Test button is a gateway-generated request, not a caller's output
budget. It can consume quota and incur charges. A fixed 1,024-token test cap cannot contain Antigravity's Claude minimum
thinking budget plus a visible response, and caused false HTTP 400 results.
Those probes now use the model/bridge's bounded output ceiling while retaining
the selected reasoning preset. The dashboard's Codex probe uses 1,024 tokens.
This does not relax validation or replace a real client's cap.

Provider thinking choices must survive both settings allowlists (HTTP and
SQLite). They are independent of [processing speed](PROCESSING-SPEED.md), whose
native request field is `service_tier`, not a reasoning effort.

## Response and accounting policy

| What the client sees | How to handle it |
| --- | --- |
| Chat `finish_reason: "length"` or Responses `response.incomplete` | Retain partial output and usage. Chat length maps to Responses `status: "incomplete"` with `incomplete_details.reason: "max_output_tokens"`. A real incomplete terminal is not a network disconnect. |
| `400 output_budget_exhausted` in a JSON reply, including buffered upstream SSE | Generation reached its cap before usable text or calls. The router does not replay the turn, even if the final receipt is missing. Review reasoning and output controls before deciding whether to pay for another turn. |
| A refusal, content filter or a complete tool call | Do not label it empty or increase the budget automatically. Execute only complete, authorized calls after validating the arguments. Never execute a truncated or failed call. |
| An error or `response.failed` after HTTP 200 | Read the stream to its terminal outcome. A late denial cannot change committed HTTP headers. Preserve any reported usage; never replay the turn to another account. |
| `503 usage_acceptance_failed` before streaming, or an accounting error during a stream | The router could not accept the usage record. This is a local error, not provider unavailability. Stop on `x-should-retry: false` and investigate recording with the request ID. |

### Reading usage across formats

**Count each measured component once.** Chat's `prompt_tokens` and Responses' `input_tokens` include cached input. Native Messages reports uncached input, cache reads and cache creation separately. For example, `14` input + `60` reads + `26` writes in Messages becomes `100` prompt tokens in Chat. If output is `12`, including `7` thinking tokens, the total is **112**, not 119. Do not add the 26-token lifetime split again. Anthropic 5-minute/1-hour writes are not OpenAI 30-minute/12-hour writes.

For Gemini, 60 prompt tokens plus 4 tool-use prompt tokens, 5 candidate tokens and 3 thought tokens become **64 input, 8 output, 72 total**. Cached input is a subset. Do not add thought tokens again to the translated output. For Codex, input includes transmitted instructions and can include a shared cached prefix on the first turn. No fixed 2,000-token reserve or guessed instruction count should be subtracted. [Native counter examples](../tests/unit/native-usage-conservation.test.js)

Stream updates can be cumulative. Merge reported fields rather than summing snapshots. A measured correction can be zero; an absent field or empty placeholder must not erase a prior measurement. A late measured trailer supersedes an estimate. A total-only report such as `total_tokens: 37` does not establish 37 input and zero output. `token_counts_partial` marks incomplete splits; `token_counts_missing` can accompany a charge with no token measurements. Conflicting or incomplete usage cannot establish a complete token-price estimate. `costCoverage` is a known subtotal and unpriced count, not a zero price for missing work.

**Before generation**, distinguish the count source from actual usage:

- `POST /v1/messages/count_tokens` returns `x-kitsune-router-token-count: local-text-estimate`. The [local estimate](../src/app/api/v1/messages/count_tokens/route.js) includes system text, readable thinking, tool schemas and structured results. It excludes encoded media bytes and opaque signatures. It does not measure media costs, cache hits or the final translated prompt.
- `POST /v1/responses/input_tokens` returns `x-kitsune-router-token-count: upstream` with a native OpenAI `response.input_tokens` object, including a measured zero. Use an eligible direct OpenAI API-key model, inline text or text messages and supported function controls. No media, stored references, hosted tools, generation settings, combos, Codex OAuth or compatible nodes. Failure produces an error, not a local estimate or a generation. [Count contract](../src/app/api/v1/responses/input_tokens/contract.js)
- Native Gemini `:countTokens` forwards an eligible API-key request to its tokenizer. None of these counts is a usage receipt for a later turn.

Kitsune accounts for each incurred attempt, including metered failures. A disconnect after a terminal event must not create a second charge record; cancellation before completion stops the upstream read and retains available usage. Usage can be accepted into the outbox before appearing in history. No automatic larger-budget retry is implied. Configured fallback is bounded and does not authorize replay after accepted or ambiguous work. A single output cap cannot limit aggregate spending across a tool loop. [Architecture and persistence](ARCHITECTURE.md)

## Verification and limits

The October regression checks covered translator and executor final payloads, nullable aliases, effective outbound beta/rejected-beta retries, JSON and SSE truncation, reasoning-inclusive usage, terminal-triggered cancellation and duplicate/reentrant callbacks.

The loopback HTTP test exercised the normal translator, executor serialization and fetch stack. The standalone smoke used isolated local credentials/provider nodes through the dashboard API, routed only to a loopback fixture and read the SQLite usage table. It checked preserved caps, exact usage, paid empty-output accounting and exactly-once terminal-then-cancel persistence.

The recorded validation used an isolated HOME/DATA_DIR, fresh test-only secrets and no live provider inference. Offline fixtures establish the gateway's behavior at that snapshot, not upstream acceptance, current account entitlement or invoice parity. See the [historical 1.0.2 record](CHANGELOG_v1.0.2.md), [migration](MIGRATION.md) and the later [translation and tool contracts on master](audit/2026-12-28-upstream-reconciliation.md#translation-and-tools).

## Sources

[1] https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create
[2] https://developers.openai.com/api/docs/guides/reasoning.md
[3] https://platform.claude.com/docs/en/build-with-claude/extended-thinking.md
[4] https://platform.claude.com/docs/en/build-with-claude/thinking-steering-and-cost.md
[5] https://ai.google.dev/gemini-api/docs/generate-content/thinking
[6] https://docs.x.ai/developers/rest-api-reference/inference/chat-completions.md
