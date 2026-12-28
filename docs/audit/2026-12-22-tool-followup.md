# Responses tool selection and replay, December 22, 2026

> See the [later translation matrix](2026-12-28-upstream-reconciliation.md#translation-and-tools) for typed errors, parallel reply ordering and stricter malformed-input handling. Unsupported schemas are not silently loosened.

## Upstream comparison

- [9Router #4601](https://github.com/decolua/9router/pull/4601) and [4f40dfc](https://github.com/decolua/9router/commit/4f40dfc48bc35c92497ee3fa8c438026f719af9d) informed the namespace round trips. [#4810](https://github.com/decolua/9router/pull/4810) supplied the mixed Antigravity case with a parameter literally named `encrypted`.
- [#4276](https://github.com/decolua/9router/issues/4276) describes the wrong item kind for Ollama freeform calls. [#6196](https://github.com/decolua/9router/issues/6196) describes completed calls followed by a stop reason.
- [#6154](https://github.com/decolua/9router/pull/6154) and [491df7c](https://github.com/decolua/9router/commit/491df7cdb160009de9d8322e11f46710a114c219) were reviewed for OpenCode tool handling. Kitsune preserves caller-declared tools and their case. Provider eligibility and quota decisions remain upstream.

## Reproduction and changes

A valid subset containing both scoped functions and incremental custom tools previously failed locally. The translator now resolves exact namespace, type and name before applying the target's subset rules. It reserves global spellings after sanitization and checks all declared names and aliases before emitting a fragmented tool name. Ambiguous function and freeform declarations fail before dispatch. Native Responses traffic retains its own namespace representation.

Ollama previously lost the freeform type at the Chat pivot and returned shortened names in native JSON. The adapter now keeps restore metadata local, narrows declarations for a subset or forced choice and omits tools when disabled. The selected model still determines whether it emits a call. Narrowing cannot guarantee required execution on a backend that ignores `tool_choice`.

[Selection regressions](../../tests/unit/responses-namespace-selection.test.js) cover Ollama JSON and NDJSON, signed Antigravity replay, Google spelling collisions and empty or malformed subsets. [HTTP boundary tests](../../tests/unit/responses-namespace-boundary.test.js) exercise split tool names and upstream SSE for a JSON caller. The tests use synthetic responses and local mocks. They make no claim about live account eligibility.
