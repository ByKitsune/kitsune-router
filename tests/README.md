# Verify Kitsune Router changes

Run the gateway, translator, persistence, discovery, pricing and dashboard contract suites from the repository root. Keep provider inference opt-in and use isolated state for runtime smoke checks.

## December 28 compatibility checks

Use the [issue map](../docs/audit/2026-12-28-upstream-reconciliation.md#scope-and-counts) to find the narrow regression for an upstream report. Run the listed test and the consuming route together when a shared translator, receipt or retry rule changes. Examples from the repository root after installing the locked application and test dependencies:

```sh
bun run test tests/unit/codex-bootstrap-ownership.test.js tests/unit/request-content-refusal.test.js
bun run test tests/unit/upstream-sse-terminal-framing.test.js tests/unit/stream-termination-receipts.test.js
bun run test tests/unit/translator-stream-contracts.test.js tests/unit/reasoning-stream-accounting-once.test.js
bun run test tests/unit/claude-account-quota-routing.test.js tests/unit/deep-chat-routing-failure.test.js
```

Use synthetic accounts on separate loopback relays. Distinct rotating grants need distinct test credentials; mocking only global fetch does not intercept every pooled transport. Assert actual HTTP submissions, public errors, account state and durable usage together. A refused prompt must not lock the account. An uncertain upload must not produce a second request.

## Deep stability and upgrade regressions

The [deep stability audit](../docs/audit/2026-11-17-deep-stability-audit.md) and its
separate validation receipt cover the later changes from `c787fb45`; that base's
11,772-pass result is not reused as proof for new code. Relevant focused groups
include actual old-schema/legacy-import preservation, concurrent pending usage,
transactional node changes, logging/subscriber bounds, cross-format semantic
integrity and the native Codex Images wire contract. The final integrated deep
audit run passed **12,346 cases with 99 skips and zero failures** across 950
files; the linked receipt keeps focused selections and artifact checks separate:

```bash
bun run test tests/unit/deep-db-*.test.js
bun run test tests/unit/deep-logging-*.test.js
bun run test tests/translator/deep-audit-*.test.js
bun run test tests/unit/deep-codex-image*.test.js tests/unit/deep-image-*.test.js
bun run test tests/unit/deep-chat-routing-failure.test.js tests/unit/deep-provider-selection-scope.test.js
bun run test tests/unit/deep-executor-*.test.js tests/unit/deep-provider-services-*.test.js
```

Use the isolated environment/state guidance below. Before/after source replay
counts and overlapping focused selections are separate from the final full
suite. An inspected query plan or deterministic work-bound assertion is not a
provider/network latency benchmark. Native Images fixtures use synthetic account
proofs and local HTTP servers; they do not spend credits or prove entitlement.

## Native Bun SQLite capacity

Run the [capacity benchmark](../docs/audit/2026-12-04-native-sqlite-capacity.md#reproduction)
to measure usage admissions and loopback chat requests separately. Each run uses
a private temporary database and checks durable event IDs, token totals and the
outbox after reopening. The [outbox recovery tests](unit/usage-outbox-recovery.test.js)
exercise bounded admission, retries and recovery as deterministic regressions.

## Local translator latency benchmark

`bun --no-env-file scripts/benchmark-translator.mjs --output /tmp/translator-after.json` measures
six request/response format pairs with normal chat and a 400-call parallel tool
history containing typed image input. It runs the real request translator and
SSE pipeline, forbids network requests, and replaces only usage-persistence effects.
The JSON report records fixture/input/output SHA-256 hashes, sample counts, and
p50/p95 milliseconds for translation and request preparation through the first
semantic response event. It measures local CPU work, not provider/network TTFT.

To compare the tool-history algorithms with an earlier commit without changing
the checkout, run the same command with `--baseline-ref <commit>` and a different
output path. This replaces only `translator/concerns/toolCall.js` and
`translator/formats/claude.js` through a process-local Bun loader. The default
`--baseline-scope history` leaves the rest of the engine current. Select
`--baseline-scope engine` for the earlier engine’s JavaScript and JSON instead.
A baseline must have compatible module contracts. Repeat
in alternating order on an otherwise idle machine, compare matching fixture and
wire-output hashes, and retain both JSON reports. `--iterations` (default 60) and
`--parallel-tools` (default 400) control the workload. These measurements are
opt-in diagnostics; deterministic work-bound regressions belong in the test suite.

## Install and run

Use Bun >=1.4.4 for the gateway, native SQLite and the Vitest runner. The
[CI workflow](../.github/workflows/ci.yml) pins Bun 1.4.5 on Ubuntu 24.04.
Node 24.24.0 is a separate development dependency for the ESLint subprocess
and the explicitly listed Node-only compatibility and TLS fixtures. It is not
a gateway fallback. Vitest uses UTC unless a local-time fixture selects another zone.

```bash
bun install --frozen-lockfile
bun install --cwd=tests --frozen-lockfile
bun run test
```

The root test script selects `tests/vitest.config.js` and accepts a file or directory:

```bash
bun run test tests/unit/vision-capability-routing.test.js
```

The independent test package uses the same configuration via `bun --cwd=tests run test`.

Vitest and Playwright choose their worker counts automatically on each machine.
Local runs, CI and release checks use the runners' defaults.

Root, `tests/`, `cli/` and `gitbook/` have independent lockfiles. The small
`package.json` files inside source directories declare module type rather than
separate installable applications. After a dependency refresh, install the
packages needed by the selected workflow and run
`bun scripts/check-installed-dependencies.mjs . tests cli gitbook` only when all
four are installed. Direct imports must be declared in their owning manifest;
an incidental parent/transitive package is not a dependency contract.

Run the full regression suite, production build and production browser suite
sequentially. Composed lint fixtures launch real subprocesses under a five-second
case budget; concurrent compilers/browser suites can cause a timing failure even
when their assertions pass in isolation. Keep the original report and label a
focused rerun separately; a focused green report is not a full-suite result.

## Protect local state and credentials

The Vitest config does not load repository `.env` files, including `.env.local` and mode-specific variants (`envDir: false`). Supply synthetic secrets, state paths and deliberate live-test opt-ins explicitly through the process environment. Inherited process credentials are still available to tests, so run automated verification with an isolated environment rather than production credentials.

For local runtime checks, use a fresh absolute `DATA_DIR`, a separate `HOME`, synthetic secrets and a spare loopback port. Disable these background/live paths:

- Set `RUN_REAL`, `RUN_E2E`, `RUN_LIVE_TESTS` and `AG_CACHE_TEST` to `0`
- Set `MODEL_CATALOG_SYNC=off` and `DISABLE_BACKGROUND_TOKEN_REFRESH=1`
- Set `KITSUNE_ROUTER_DISABLE_MITM=1` and `NEXT_TELEMETRY_DISABLED=1`

Live-provider tests self-skip without their opt-in conditions or credentials. A skipped live test does not verify serving availability, image understanding, account entitlement or an upstream invoice. The private cloud embeddings suite remains `unit/embeddings.cloud.test.js.skip` until that checkout exists.

## Regression coverage

For the [December 25 review](../docs/audit/2026-12-25-upstream-reliability.md), the [issue ledger](../docs/audit/data/2026-12-25-upstream.json) names the implementing files and focused tests. These offline selections exercise the common access boundary, paid dispatch, credential refresh and accounting:

```bash
bun --no-env-file run test tests/unit/provider-access-protocol.test.js tests/unit/account-admission-outcomes.test.js tests/unit/credential-routing-fences.test.js
bun --no-env-file run test tests/unit/google-project-lifecycle.test.js tests/unit/codex-entitlement-lifecycle-public.test.js tests/unit/claude-account-policy.test.js
bun --no-env-file run test tests/unit/usage-accounting-provenance.test.js tests/unit/usage-identity-accuracy.test.js tests/unit/http-error-accounting.test.js
```

A registry-wide parser check proves a shared classification rule, not a live call to each service. For a replay change, count actual POSTs against a loopback origin, then verify the account state, the terminal error and the durable usage event. For a partial token response, compare client output, stored counters, key reports and charts after restart.

These suites exercise consumer-visible boundaries rather than source text or a translator merely returning an object:

| Concern | Main regression suites |
| --- | --- |
| Multi-turn vision, tool images and compaction | `unit/vision-tool-output-protocols.test.js`, `unit/vision-gemini-history.test.js`, `unit/vision-compression-history.test.js`, `unit/vision-capability-routing.test.js` |
| Unsupported documents before dispatch, native passthrough and CLI bypasses | `unit/public-contract-document-routing.test.js` |
| Public JSON/SSE model identity, endpoint framing and inclusive native cache usage | `unit/public-contract-response-identity.test.js` |
| Uniform errors, quoted validation vs quota, safe diagnostics and retry deadlines | `unit/public-gateway-error-contract.test.js`, `unit/chat-budget-account-health.test.js`, `unit/public-quota-reset-selection.test.js` |
| Route discovery, private provenance, capability and billing boundaries | `unit/public-model-contracts.test.js` |
| Explicit thinking budgets, supported effort admission and generated defaults | `unit/public-thinking-contracts.test.js`, `unit/thinking-native-passthrough-transport.test.js` |
| Large screenshot wire serialization and hybrid parallel results | `unit/vision-large-tool-wire.test.js`, `translator/translator-media-history.test.js`, `translator/translator-media-gemini-struct.test.js` |
| Retained tool images on Ollama and CommandCode | `translator/translator-media-secondary-targets.test.js` |
| Encoded media in estimated usage | `unit/vision-usage-estimates.test.js` |
| Cross-format request controls and native Google media | `unit/translator-request-contracts.test.js`, `unit/gemini-native-media-contracts.test.js`, `unit/gemini-native-chat-contract.test.js` |
| SSE, parallel tools, refusals, image occurrences and opaque signatures | `unit/translator-stream-contracts.test.js`, `unit/claude-tool-id-ownership.test.js` |
| Cursor native image/history/MCP protocol and egress | `unit/cursor-vision-contracts.test.js`, `unit/cursor-agent-proto.test.js`, `unit/cursor-agent-exec-request.test.js` |
| Public model limits and provider identity | `unit/catalog-discovery-consistency.test.js`, `unit/model-catalog-exact-facts.test.js`, `unit/catalog-literal-identity.test.js`, `unit/registry-metadata-sync-2026-10.test.js` |
| Separate custom and live input/context/output values | `unit/custom-model-numeric-limits.test.js`, `unit/model-live-limit-normalization.test.js` |
| Scoped tariffs, saved overrides and context tiers | `unit/pricing-modelsdev-billing.test.js`, `unit/metadata-pricing-repository.test.js` |
| Five-minute and one-hour cache writes | `unit/cache-write-ttl-normalization.test.js`, `unit/cached-token-usage.test.js`, `unit/claude-stream-cache-usage.test.js` |
| Unknown costs, free zeroes and historical values | `unit/usage-null-cost-sqlite.test.js`, `unit/usage-compact-notation.test.js` |
| Usage dashboard refresh, legacy stream snapshots and errors | `unit/upstream-usage-dashboard-browser.test.js`, `unit/upstream-usage-dashboard-stream.test.js` |
| Pricing API and hourly editor contracts | `unit/pricing-api-validation.test.js`, `unit/pricing-modal-reviewed-billing.test.js` |
| Pinned image transport, DNS deadlines and cancellation | `unit/undici-native-fetch-compat.test.js`, `unit/image-fetch-hardening.test.js`, `unit/ssrf-pinned-fetch.test.js`, `unit/image-prefetch-lifecycle.test.js` |
| No-auth proxy pool exhaustion, denials and egress | `unit/noauth-proxy-fallback.test.js` (real SQLite, relay/CONNECT and direct-egress trap fixtures) |
| Combo terminal responses, cancellation and public route boundaries | `unit/upstream-combo-terminal-response.test.js`, `unit/upstream-combo-terminal-public.test.js`, `unit/upstream-combo-caller-chat.test.js`, `unit/upstream-combo-caller-media.test.js` |
| Full database imports and stale in-flight caches | `unit/db-import-cache.test.js`, `unit/db-import-cache-public.test.js`, `unit/db-import-cache-quota.test.js` |
| Synchronous transaction rollback and bounded prepared statements | `unit/stability-audit-db-adapters.test.js` |
| Rotating OAuth grants under cache pressure | `unit/token-refresh-capacity.test.js`, `unit/reconciliation-transport-refresh-cancellation.test.js` |
| Video cancellation, bounded metadata and truncated successful bodies | `unit/video-stability-audit.test.js`, `unit/xai-video-core.test.js` |
| Empty tool placeholders in streamed and aggregated responses | `unit/stream-aggregation-audit.test.js` |
| Explicit Codex prompt-cache lifetime on the outgoing request | `unit/codex-prompt-cache-options.test.js` |
| Native cancellation and public error boundaries | `unit/cursor-cancellation.test.js`, `unit/public-protocol-errors.test.js` |
| Model probes, provider defaults and independent speed controls | `unit/model-test-thinking-budget.test.js`, `unit/model-test-service-tier.test.js`, `unit/provider-inference-settings.test.js`, `unit/provider-speed-ui.test.js`, `unit/backend-speed-*.test.js` |
| GPT-6.1 Terra public API tools, model facts and tier boundaries | `unit/gpt-terra-tool-route.test.js`, `unit/terra-provider-metadata.test.js`, `unit/terra-tier-pricing.test.js` |
| CommandCode CLI headers, request-local sessions and retry isolation | `unit/upstream-commandcode-headers-session.test.js`, `unit/upstream-commandcode-session-isolation.test.js` |
| Legacy Google schema bounds at conversion and public dispatch | `unit/upstream-google-schema-conversion.test.js`, `unit/upstream-google-schema-public.test.js` |
| Copilot context error classification and routing | `unit/upstream-context-overflow-parser.test.js`, `unit/upstream-context-overflow-routing.test.js` |
| Ollama Local TTS, embeddings and cancellation boundaries | `unit/upstream-ollama-tts.test.js`, `unit/upstream-ollama-embedding.test.js`, `unit/upstream-ollama-embedding-route.test.js` |

The Usage browser suite skips when Playwright is unavailable. Supply a compatible
Playwright module and Chromium in an isolated test environment to run it. The
stream-route browser case uses a simulated projection notification and synthetic
REST data; it does not establish production ingestion or provider behavior.

The reasoning suites cover API aliases, suffix/request/provider precedence, native executor controls, streaming/non-streaming reasoning and measured usage. Run the complete suite to include their fallback, accounting and semantic-TTFT consumers.
`unit/thinking-consistency-mapping.test.js` and
`unit/thinking-native-passthrough-transport.test.js` cover zero-budget suffixes,
endpoint-specific effort sets, disabled native thinking and the final executor
payload on routes that bypass ordinary format translation.

When changing protocol fixtures, preserve the actual wire contract. For example, a valid Cursor Connect stream requires an `EndStreamResponse`; an intentional MCP handoff closes the waiting run instead. Do not preserve expected failures after the corresponding behavior has been implemented.

## Full verification gates

Capture Vitest JSON and require a successful, nonempty run with consistent
counts, zero failed assertions and zero failed suites. A collection failure can
report zero failed test cases; `verify-no-regression.mjs` now rejects that case:

```bash
report_dir="$(mktemp -d)"
bun --no-env-file run test --reporter=json --outputFile="$report_dir/vitest.json"
bun tests/__baseline__/verify-no-regression.mjs "$report_dir/vitest.json"
```

Run the independent documentation and HTTP/2 compatibility checks:

```bash
bun install --cwd=gitbook --frozen-lockfile
bun --cwd=gitbook run test
bun run test:compat
```

Verify the provider, alias and OAuth baselines without replacing snapshots to hide a mismatch:

```bash
bun tests/__baseline__/verify-providers.mjs
bun tests/__baseline__/verify-alias.mjs
bun tests/__baseline__/verify-oauth-urls.mjs
bun scripts/generate-provider-identity.mjs --check
bun run check:i18n
bun run lint -- --max-warnings=0
bun run build
```

Use a separate `NEXT_DIST_DIR` inside the checkout so an existing standalone
deployment stays untouched. Keep standalone `DATA_DIR` absolute. The browser
fixture uses the same selected build directory, including workspace-traced
standalone output:

```bash
NEXT_DIST_DIR=.next-cli-build bun run build
NEXT_DIST_DIR=.next-cli-build bun run test:ui
```

The fixture refuses an output outside the checkout or an embedded `.env` file,
and starts with temporary state and synthetic credentials.

CI runs the full suite, compatibility and identity checks with isolated state
and live-provider calls disabled. The test job also installs Chromium, runs the
Usage browser regressions and exercises the production dashboard. It uploads
the Vitest report and browser evidence in separate artifacts named for the
commit SHA. The CLI installation smoke check runs on the built application.

CI, npm publication and Docker publication share the executable `verify-source`
gate in `scripts/release-publication-helpers.mjs`; it binds the report hash to the
exact checkout SHA/ref after lint, full tests, compatibility, identity/baselines
and application build. Publisher isolation runs before dependency lifecycle
scripts. This does not make publication a live-provider or container-runtime
test, and existing immutable artifacts are not rebuilt by a source fix.

Existing `it.fails` cases are expected failures, not evidence the underlying
behavior works. Skipped cases and surveys that tolerate provider failures do not
prove live compatibility. The default Vitest glob is `tests/**/*.test.js`;
`test:compat` runs the independent `*.test.cjs` suite. Check file discovery when
adding a new extension or runner.

The former three translator expected-failure markers are now ordinary
regressions or explicit unsupported contracts. Do not preserve an expected-fail
marker after a fix, and do not count rejected Claude audio or unverified native
structured-output controls as supported features.

### October reconciliation regressions

`unit/reconciliation-*.test.js` and `translator/reconciliation-*.test.js` cover
the newer public boundaries: host-scoped free pricing, delivered-tier tariffs,
native cache lifetimes, known-subtotal rendering, credential response redaction,
private file/backup writes, MITM random keys, logical inference limits, bounded
zstd/compact decoding, proxy intent, cancellation, native usage, CLI EOF and
Vertex project routing. The strict report validator is not an inventory checker:
always inspect discovery/file counts and the full command, not a green focused
report alone. Follow the [dated audit](../docs/audit/17-october-reconciliation-2026-10.md)
for source pins and native/operational limits.

### Release publication checks

`unit/release-registry-readback.test.js` executes the real release helper CLI
against disposable fake npm/gh binaries. It reproduces delayed version and
`latest` visibility without registry writes, and checks bounded retries, one
publish/tag write, immutable bytes, explicit timeouts and authentication errors.
The other `unit/release-publication-*.test.js` suites verify tag/SHA binding,
artifact recovery and monotonic promotion. A passing local test is not proof of
registry publication; verify the real workflow, digest and provenance separately.

## Audit model metadata against a complete snapshot

Supply the full provider-keyed [models.dev API](https://models.dev/api.json) JSON, not a clipped reader preview:

```bash
bun scripts/verify-catalog-against-modelsdev.mjs \
  /absolute/path/models-dev.json --json /tmp/catalog-report.json
bun scripts/audit-model-lifecycle.mjs \
  /absolute/path/models-dev.json --baseline your_baseline_commit
```

The comparison preserves provider products, native namespaces and declared upstream aliases. It compares context, input, output and capability facts independently. Primary-source overrides, route ceilings, missing references and unknown fields remain explicit; they are not fabricated agreement. A lifecycle candidate is not proof of shutdown.

The dated review manifest is `docs/audit/data/catalog-review-20261017.json`.
Historical JSON was reconstructed from the pinned upstream commit, not captured
from the API on October 17; unresolved source symlinks are listed as limitations.
`unit/catalog-review-20261017-pricing.test.js` covers cost-consumer behavior for
reviewed Claude spellings, cache TTLs and inclusive Perplexity Agent price tiers.

## Runtime and browser proof

Build the same source that will serve the browser tests. Use the disposable Playwright servers, not an operator port. For account restrictions, verify that a client refusal is not shown as a ban and a restricted account cannot be enabled by a stale click. For the workbench, use a synthetic payload, verify preview isolation and cancel before a paid send. For usage, follow a request ID in both directions and verify the period, model, nonzero filter and incomplete totals.

Tests do not replace runtime verification. Exercise the changed path through a separately started gateway and inspect its logs and stored usage. Synthetic HTTP/HTTP2 providers can verify framing, field preservation and billing without spending provider tokens.

For Basic Chat changes, verify JSON and SSE image-only replies, typed assistant replay, separate identical image occurrences, snapshots, persisted-history reload and visible stream failures. Confirm that unsupported URL schemes never become links and that hydration logs stay clean.

The large-image wire regression generates a deterministic valid 2172×724 PNG
and sends it through the real HTTP executor path with a synthetic upstream. It
checks image occurrences, text/binary separation, estimated usage and the
explicit output cap. This verifies gateway serialization, not a real model's
ability to interpret the image or the cause of an unavailable production request.

For pricing changes, verify the hourly fee and tier Save/read-back flow, including explicit unknown rates and disabled inherited tiers. `GET /api/pricing?view=overrides` returns only explicit saved fields. Editing one fee must not materialize inherited rates or change unrelated high-context reasoning charges. Unknown totals must display `Not specified`, while genuine zero tariffs remain zero. Mixed known/unknown groups and chart buckets must not display a complete zero-dollar or partial known total.
