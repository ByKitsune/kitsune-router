# Translation Layer Tests

These suites verify the **Kitsune Router** engine maintained by **ByKitsune**.
Use isolated state and the `KITSUNE_ROUTER_*` environment names. Historical
upstream issue references remain provenance, not product branding.

Tests for `open-sse/translator/`. Goals: data-driven protocol coverage and regression tests for information lost at format boundaries. Do not equate a catalog matrix entry with verified live-provider behavior.

For [current stream contracts](../../docs/audit/2026-12-28-upstream-reconciliation.md#translation-and-tools), keep the same response ID from creation through completion unless the test deliberately injects a foreign record. Test both buffered JSON and the actual client stream. Distinguish the provider item ID from the tool's execution ID, verify reconstructed arguments once per call and never turn an interrupted call into a successful handoff. Include usage after the finish reason, measured zeroes and a missing split.
## 1. Translation layer structure (`open-sse/translator/`)

The pipeline uses **OpenAI as the intermediate format**.

- Request: `source → openai → target` (`translateRequest`)
- Response (SSE chunk): `target → openai → source` (`translateResponse`)
- A registered direct request route bypasses the intermediate format.
- If `source === target`, conversion is skipped, but shared request preparation, capability policy and thinking normalization can still run.

### Components

- `index.js` — `translateRequest` / `translateResponse` / `register(from, to, requestFn, responseFn)` / registry.
- `formats.js` — `FORMATS` identifiers for request and response formats.
- `request/<from>-to-<to>.js` — one-way request translation.
- `response/<from>-to-<to>.js` — one-way SSE response translation.
- `schema/` — pure data enums (no logic): `roles.js` (ROLE, GEMINI_ROLE), `blocks.js` (OPENAI_BLOCK, CLAUDE_BLOCK, RESPONSES_ITEM, valid-type lists), `finishReasons.js` (OPENAI_FINISH, CLAUDE_STOP, GEMINI_FINISH), `defaults.js` (MODEL_FALLBACK, DEFAULT_IMAGE_MIME). Import via `schema/index.js`.
- `concerns/` — cross-format translation LOGIC: `chunk.js`, `usage.js`, `reasoning.js`, `thinking.js` (effort↔budget/level), `toolCall.js`, `finishReason.js` (mapping fns), `image.js`, `json.js`.
- `formats/` — per-format logic: `openai.js` (filterToOpenAIFormat), `claude.js`, `gemini.js`, `responsesApi.js`, `maxTokens.js`.

**OpenAI-bridge pitfalls** (source of most bugs): going through OpenAI easily loses `thinking`/`reasoning`, image URLs (non-base64), `input_audio`, `is_error`; tool `id`/`index` become unstable (parallel tool calls), non-text system blocks, `tool_choice:"none"`.

## 2. Test layout

| File | Role |
|---|---|
| `matrix.js` | Reads `PROVIDER_MODELS` → builds matrix (alias, model, targetFormat, strip, upstreamId). DRY core. |
| `registerAll.js` | Explicit registration helper retained by existing tests; see [Translator registration](#5-translator-registration). |
| `coverage-all-models.test.js` | Covers registry entries explicitly declaring image stripping, not every model. |
| `format-roundtrip.test.js` | Tier 2: tool id/system/parallel survive the bridge. |
| `bugs-openai-bridge.test.js` | Exposes concrete bugs (with source file:line). |

## 3. Running

Run the root test script to load `tests/vitest.config.js` and its `@/...` import aliases. When invoking Vitest directly, pass `--config tests/vitest.config.js`.

```bash
# no-cred (default, offline): translator-only files
bun run test tests/translator/
bun run test tests/translator/bugs-openai-bridge.test.js

# real (calls live providers using credentials from the local DB)
RUN_REAL=1 bun run test tests/translator/real/
```

Run from the repository root with isolated HOME/DATA_DIR and no production `.env`.
Default tests need no live credentials, but can use loopback sockets, subprocesses
and temporary files. Live suites read configured accounts and can incur usage.
Some surveys accept unavailable models or account errors without failing; inspect
their logs and do not report these outcomes as working vision or live acceptance.
See the [test guide](../README.md) for complete gates and opt-in flags.

## 4. Adding a new provider

Follow the [engine guide](../../open-sse/AGENTS.md) and the provider registry's current structure. The
matrix reads `PROVIDER_MODELS`, but its consumers select subsets. Add a behavioral
case for each new transport contract; a no-throw assertion is not proof that the
image, tool result, reasoning control or output cap reached the correct wire field.

## 5. Translator registration

`translator/index.js` uses static imports and translators register as module side
effects. Existing tests may keep `import "./registerAll.js"`. New translators must
also be imported by production; assertions must inspect the destination shape so
a missing registration cannot masquerade as successful passthrough.

## 6. Bug-exposure convention — `it.fails`

- Existing `it.fails(...)` cases record confirmed limitations that are not yet fixed.
- `it.fails` **passes while the app still has the bug**, **turns red once the bug is fixed** → a reminder to update the test (switch `it.fails` → `it` and confirm correct behavior).
- New fixes start with ordinary failing regressions, then make them pass. Do not use `it.fails`, skip flags or weakened assertions to hide a regression in a change being delivered.

## 7. Special formats to watch

- `kiro` (binary AWS EventStream) and `cursor` (protobuf ConnectRPC) require executor-level response tests, not just translator tests.
- CommandCode uses the OpenAI-to-CommandCode request translator; its executor decodes upstream NDJSON into OpenAI SSE using the response translator. Exercise both the translated request and executor response framing.
- Multi-format providers are model-specific: inspect `opencode-go` registry `supportedFormats` and `targetFormat` rather than assuming one format per model family. Also test `github` (runtime `/chat/completions` → `/responses`) and `xiaomi-tokenplan` (Claude alias) at their actual transport boundaries.
- `gemini`/`gemini-cli`: inspect all system instructions and typed history, not just the final user message. Include tool images and compaction-shaped inputs.

### Cross-endpoint regression matrix

For each affected endpoint, compare the final provider request and the client’s native JSON, SSE or NDJSON envelope. Include an unchanged same-format request, translated history with two interleaved calls of the same name, and a typed result containing both media and ordinary JSON. Verify output order, call ownership, aliases and termination, not just the text. Split a multibyte character and an argument at transport boundaries.

Exercise a genuine refusal, an incomplete tool and a failure after usage. Confirm no executable tool is invented, no automatic paid replay occurs, and the same measured counters reach storage once. Keep cache reads inside inclusive prompt totals, reasoning inside completion totals, and a missing split distinct from zero. See the [offline test selection](../README.md#regression-coverage) and [current limits](../../docs/audit/2026-12-25-upstream-reliability.md#limits-and-remaining-work).

## 8. Historical expected failures and current explicit limits

The October reconciliation replaces the former three expected-failure markers
with ordinary behavioral regressions: compatible-Claude requests do not acquire
a Claude Code identity prompt; unsupported Claude audio fails explicitly rather
than disappearing; Kiro remote images must be securely fetched and lowered to
real native image bytes on the public execution path. A synchronous Kiro
serializer cannot fetch an unresolved URL and must not invent a destination
field or turn it into image-looking prose.

Check executable tests rather than old audit counts. Explicit unsupported cases
are not claims of feature support: Claude audio and unverified
Antigravity-Claude structured-output fields remain unsupported. Preserve bytes,
ordering, tool ownership and native semantics, and exercise the actual public
translation/execution route when changing these boundaries.
