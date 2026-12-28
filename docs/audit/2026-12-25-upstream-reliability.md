# Upstream compatibility and reliability, December 25, 2026

> **Later source, December 28, 2026:** [December 28 reconciliation of both trackers](2026-12-28-upstream-reconciliation.md#scope-and-counts).

This report covers JavaScript/Bun source after [739dbea0](https://github.com/ByKitsune/kitsune-router/commit/739dbea03e9924b6818d3da076daeb22008c175e). It is **not** a new release. The [published 1.1.2 package](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) predates these changes. A version string alone cannot identify this source.

## Scope and counts

The [reference index](data/2026-12-25-upstream.json) maps reports to affected files and local checks. **225 issue references have a changed Kitsune counterpart.** These include feature requests and overlapping reports. They do not represent that many distinct root causes, upstream patches or tickets closed in another repository.

| Source, type | Changed here | Partial | Already covered | Different | Mapped |
| --- | ---: | ---: | ---: | ---: | ---: |
| 9Router issues | 101 | 119 | 91 | 39 | 350 |
| CLIProxyAPI issues | 124 | 119 | 48 | 43 | 334 |
| **All issues** | 225 | 238 | 139 | 82 | 684 |
| 9Router PRs | 104 | 108 | 94 | 23 | 329 |
| CLIProxyAPI PRs | 48 | 49 | 17 | 5 | 119 |
| **All PRs** | 152 | 157 | 111 | 28 | 448 |

- The [9Router issues API](https://api.github.com/repos/decolua/9router/issues?state=all&sort=updated&direction=desc&per_page=100) supplied 772 issues and 1,428 PRs (22 pages; September 25–December 25 by last update). The [CLIProxyAPI issues API](https://api.github.com/repos/router-for-me/CLIProxyAPI/issues?state=all&sort=updated&direction=desc&per_page=100) supplied 749 issues and 1,251 PRs (20 pages; November 26–December 25). These 4,200 unique entries are an update-ordered sample, not the complete trackers. One directly related [older combo issue](https://github.com/decolua/9router/issues/4094) is indexed separately and included in the mapped table.
- The index lists the original numbers by project, type and open/closed state. Items not mapped have **no assigned result**. A closed PR is not necessarily merged. We compared [9Router’s December changelog](https://github.com/decolua/9router/blob/e6214d74f5830fb8f2301cdf449d471031f0e154/CHANGELOG.md) and [CLIProxyAPI releases](https://github.com/router-for-me/CLIProxyAPI/releases) from [v8.1.18](https://github.com/router-for-me/CLIProxyAPI/releases/tag/v8.1.18) through [v8.1.38](https://github.com/router-for-me/CLIProxyAPI/releases/tag/v8.1.38). The gateways have different account, transport and persistence models.
- Each `repository:number` appears once in `disposition`, even when several observations apply. A partial observation keeps a report partial unless the remaining layer has separate evidence; `rollupNotes` gives the exceptions. An observation with no external number describes a local change and adds nothing to the table. Different means that the upstream component, assumption or product is not a direct match. For example, a Go assertion-order issue is not a new JavaScript test fix.

To find a case or list the remaining gaps, run from the repository root:

~~~sh
index=docs/audit/data/2026-12-25-upstream.json
jq '.observations[] | select(.refs | index("nine:6296"))' "$index"
jq -r '.disposition.issue.partial[]' "$index"
~~~

## Google authorization

**Google may suspend or permanently restrict an account used through a third-party client.** This work cannot prevent a ban. Antigravity and Gemini CLI remain separate opt-ins. They require provider authorization in addition to the local setting. Prefer a supported client or Gemini API access. See [operator actions](../OPERATIONS.md#provider-access-decisions) and [Indonesian troubleshooting](../antigravity-location-error.md).

| Observation | Decision and evidence |
| --- | --- |
| Complete trusted suspension, terms, contact-support or verification envelope, including a batch or an in-band HTTP 200 | Stop the operation without trying another identity. Put the affected registration on hold. The probe must not turn the refusal into a successful validation. Do not publish appeal links or raw account details. [9Router #6296](https://github.com/decolua/9router/issues/6296), [CLIProxyAPI #8793](https://github.com/router-for-me/CLIProxyAPI/issues/8793), [probe](../../tests/unit/provider-probe-ownership.test.js), [discovery](../../tests/unit/catalog-account-fence.test.js) |
| Permission denied for a model without verified account-wide evidence | Do not infer a permanent ban. A temporary hold is specific to account and wire model. An independent request may use an otherwise permitted model. [#5931](https://github.com/decolua/9router/issues/5931) is partial: the original refusal is not an instruction to send the prompt to another provider. |
| Third-party access or client restriction, rejected prompt, transient quota or lookup failure | Keep request refusal, authentication, quota and capacity separate. No fabricated permissions, client build or project. A temporary metadata throttle must not permanently erase the catalog. [#8716](https://github.com/router-for-me/CLIProxyAPI/issues/8716), [#9154](https://github.com/router-for-me/CLIProxyAPI/issues/9154), [project lifecycle](../../tests/unit/google-project-lifecycle.test.js) |

A late denial can follow a routine access-token renewal only when it still identifies the same grant, registration, project and egress. Import, replacement, cancellation and new account state invalidate stale work. A successful stale request cannot undo a hold. A revoked credential needs actual replacement, not merely whitespace or a toggle. A verified account restriction is not lifted by changing a key. [Registration tests](../../tests/unit/account-admission-outcomes.test.js) · [refresh races](../../tests/unit/token-refresh-registration.test.js) · [refresh protocol](https://www.rfc-editor.org/rfc/rfc6749#section-6)

## Routing and retries

- **Codex.** Treat a provisional response and an accepted generation differently. Output, tool activity, an assigned response identity, billing evidence or uncertain delivery can make a replay unsafe. Keep the same attempt through terminal accounting. An official-client refusal is terminal. A failed model entitlement does not necessarily invalidate an entire account. [SSE startup](../../tests/unit/codex-sse-peek.test.js) · [public lifecycle](../../tests/unit/codex-entitlement-lifecycle-public.test.js) · [#9069](https://github.com/router-for-me/CLIProxyAPI/issues/9069)
- **Claude Code.** An organization policy, account hold, bad grant, extra-usage notice and refusal of one prompt are not interchangeable. Do not rename MCP tools to avoid a service policy or silently weaken an explicit required tool. A successful ping does not establish that a usage window opened. [Access](../../tests/unit/claude-access-boundary.test.js) · [quota checks](../../tests/unit/quota-auto-ping-fences.test.js) · [#6099](https://github.com/decolua/9router/issues/6099) · [#5985](https://github.com/decolua/9router/issues/5985)
- **All registered parsers.** The [registry sweep](../../tests/unit/provider-access-protocol.test.js) supplies a synthetic typed refusal to each of the 123 registered provider IDs through its executor and checks the public response and retry headers. It is not a live sign-in or generation on every provider. Unknown route IDs must not send credentials to an unrelated default upstream. Selected dedicated transports also have their own [Kiro](../../tests/unit/kiro-december-wire.test.js), [Cursor](../../tests/unit/cursor-delivery.test.js), [CodeBuddy](../../tests/unit/codebuddy-chat-wire.test.js) and [agent transport](../../tests/unit/agent-transport-fences.test.js) fixtures.
- **Fallback.** A full pre-work rejection differs from an unreadable error or a job that may have started. Mixed quota and capacity failures no longer imply that all accounts exhausted quota. Deadlines, caller cancellation and retry vetoes survive nested routes, buffered errors, Fusion and media polling. See [combo boundaries](../../tests/unit/combo-retry-boundaries.test.js), [panel cancellation](../../tests/unit/combo-panel-boundaries.test.js), [image transport](../../tests/unit/account-image-transport.test.js) and [transport budgets](../OPERATIONS.md#transport-budgets).
- **Parallelism.** Independent checks, reference downloads and panel work have limited concurrency. Catalog readers with the same authorization may share pending work. Per-profile updates, rotating grants, SQLite commits, ordered stream events and fallback after a rejection are deliberately not speculative fan-out. Sending every retry at once can create duplicate charges. A terminal output-budget failure stops the attempt even [without a final receipt](../../tests/unit/chat-budget-account-health.test.js).

## Translation and tools

The receiving protocol owns the wire shape. The working paths preserve names, namespaces, arguments, call IDs, attachments and error status separately. In particular, same-name tools can complete in reverse order. Defer interleaved prose until the matching responses exist. Never manufacture a successful result for a missing or failed tool. [CLIProxyAPI #3791](https://github.com/router-for-me/CLIProxyAPI/issues/3791) · [parallel replay](../../tests/unit/translator-parallel-response-tools.test.js) · [Messages boundaries](../../tests/unit/claude-bridge-tool-boundaries.test.js) · [MCP tool results](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)

- Responses retains separate namespaced declarations and late argument fragments. A premature finish cannot end an unfinished call. [#6303](https://github.com/decolua/9router/issues/6303) · [#9195](https://github.com/router-for-me/CLIProxyAPI/issues/9195) · [output events](../../tests/unit/upstream-responses-output-events.test.js)
- Google native JSON, legacy tool schemas and the OpenAI pivot have different capabilities. Keep schema order and compatible constraints, distinguish local references from ordinary JSON, and preserve signed history on the intended turn. A legacy dialect cannot express every JSON Schema constraint. [Gemini schema](https://github.com/googleapis/googleapis/blob/master/google/ai/generativelanguage/v1beta/content.proto) · [projection tests](../../tests/unit/google-tool-schema-projection.test.js) · [signed history](../../tests/unit/google-signed-history-aliases.test.js)
- The [translator workbench](../../tests/browser/translator-workbench.spec.mjs) now uses in-tab drafts and explicit file import/download instead of shared server-side prompt saves. Only **Send** contacts a provider. Editing an earlier stage invalidates later output. A preview is not a provider compatibility guarantee.

## Usage and prices

| Receipt | What is retained |
| --- | --- |
| Responses: 21,729 input, 20,992 cached, 11 output | Messages returns **737** uncached input plus 20,992 cache reads. Storage keeps 21,729 inclusive input and 21,740 total. The subtraction was present before this pass; [both JSON and buffered SSE now have SQLite evidence](../../tests/unit/usage-accounting-provenance.test.js) for [#3890](https://github.com/decolua/9router/issues/3890). |
| Messages: 14 uncached, 60 cache reads, 26 cache writes, 12 output, 7 reasoning within output | The normalized detail and durable receipt agree on **100** input and **112** total, not 119. Input, read and write quantities remain distinguishable. [Stream completion and abort](../../tests/unit/stream-failure-and-crash-logging.test.js) · [Messages usage](https://platform.claude.com/docs/en/api/messages/create) |
| Only a total, only one leg, or an explicit zero | Preserve what is known. Do not invent the split, treat a missing component as free or overwrite a measured zero with an earlier estimate. Distinguish provider-reported cost, subscription credits and the local tariff. [Native conversions](../../tests/unit/native-usage-conservation.test.js) · [dashboard](../../tests/browser/usage-visuals.spec.mjs) |
| HTTP 200, measured work, then a terminal stream error | Store one failed result with its observed usage, not a success plus an error. A measured attempt is not safe to replay. [#4104](https://github.com/decolua/9router/issues/4104) · [accounting boundaries](../../tests/unit/http-error-accounting.test.js) |

Cumulative snapshots replace earlier observations instead of summing them. Preserve unknown prices and label known subtotals; do not convert search actions, audio duration, image counts or provider-specific credits into text tokens. [Search](../../tests/unit/search-selector-wire.test.js) · [images](../../tests/unit/deep-codex-image-result-integrity.test.js) · [audio](../../tests/unit/audio-policy-accounting.test.js) · [report semantics](../OPERATIONS.md#per-key-usage-reports)

Schema 8 and the historical key-reference migration were already on the baseline, including the work related to [9Router PR #6159](https://github.com/decolua/9router/pull/6159). No operator database or historical price has been rewritten by this review. Back up the entire private state directory and keep the same secrets when [upgrading](../MIGRATION.md).

## Resource measurements

### A mixed request burst

The [loopback fixture](../../scripts/benchmark-sqlite-usage.mjs) put **96 requests** through the actual chat handler and a local HTTP provider with a 10 ms synthetic delay. There were 48 streams and 48 buffered replies. All 96 handlers overlapped. The three synthetic accounts received **32 / 32 / 32** requests and the provider observed 96 distinct submissions. The test checked that active and pending counts were empty, closed SQLite, then reopened the file: 96 history rows, 96 event IDs, 672 input and 288 output tokens, matching daily and lifetime totals and an empty outbox. An [independent real-SQLite route test](../../tests/unit/health-readiness-summary.test.js) also checks two different client keys with the same name and masked label. SQLite 3.54.1 passed its quick check. No commit failed.

Two shared-host runs took 754 and 1,037 ms from submission through projection (p50 594.9 / 807 ms; p95 717.9 / 999.4 ms). Both gave the same distribution and reopened totals. Client, local service and gateway ran in one process. These are not before/after timings or a concurrency recommendation. The two process-level memory readings also differed substantially (1,217 and 188 MiB, with a separate timing wrapper in the second run); do not use them to size a production instance. No default pool limit was raised.

### Request-path costs

Linux x86-64, Bun 1.4.5. These are medians of nine warm, alternating sample pairs on the same machine. Each sample divides elapsed time by its operation count. The left column uses the relevant functions from the source baseline, not a second live service. Selection excludes storage and network time. Token estimation uses identical fixtures and compares estimated counts, not provider tokenization. The assistant-anchor case measures bounded scanning; the derivation rules themselves also changed.

| Work | Operations/sample | Baseline µs/op | Changed µs/op |
| --- | ---: | ---: | ---: |
| Decode 66-byte request, 4-byte chunks | 90 | 34.31 | 38.35 |
| Decode 147,517-byte multilingual request | 6 | 598.99 | 552.75 |
| Decode 524,371-byte image request, 16 KiB chunks | 7 | 1353.97 | 938.05 |
| Select from 12 previously used accounts | 180 | 63.90 | 5.54 |
| Select from 256 previously used accounts | 5 | 3082.33 | 98.18 |
| Estimate input, 262,187-character request | 13 | 459.61 | 37.31 |
| Estimate input, 48 tool outputs | 13 | 456.01 | 292.74 |
| Estimate input with embedded media, 2,359,427 characters | 13 | 378.45 | 39.98 |
| Resolve a cache-key session with 30 headers | 1000 | 23.22 | 4.02 |
| Find an assistant anchor in 250 parts | 70 | 220.45 | 6.05 |

The small decode was slower in this sample. The large image case requested 1,065,043 bytes before and 16,384 after from explicit scratch slabs and concatenation. Those counts **exclude** the transport, decoded strings, object graph, allocator overhead and native buffers. They are not peak RSS. See [request decoding](../../src/shared/utils/requestJson.js), [account selection](../../src/sse/services/accountLoad.js), [session IDs](../../open-sse/utils/sessionManager.js) and [usage tracking](../../open-sse/utils/usageTracking.js).

The [dashboard formatter](../../src/shared/utils/format.js) reuses the same exact-number formatter. For nine values including zero, a fractional value and a large count, the median was 42.04 µs per call when constructing it repeatedly and 1.00 µs with reuse (360 calls per sample, nine alternating pairs, two warmups). This is an isolated formatting cost, not page latency. Full values remain available to [keyboard users](../../tests/browser/dashboard.spec.mjs).

### Discovery and tool streams

- The [catalog test](../../tests/unit/catalog-performance-6201.test.js) started 12 simultaneous builds for 166 connections across 16 configured providers. It counted 1 upstream catalog read and 1 file check per invalidated build, with 210 result rows. The burst took 587.66 ms. Warm p50 was 41.41 ms and p95 was 45.95 ms over **only 15** observations. The p95 is the slowest of those observations. The earlier [long-tail observation](2026-12-22-catalog-performance.md#follow-up-with-a-fixed-cpu-and-larger-samples) is not resolved by this sample.
- The bounded [request](../../scripts/benchmark-translator.mjs) and [stream](../../scripts/benchmark-translator-stream.mjs) runs covered 16 and 21 workloads. With 16 parallel tools on the Claude pipeline, all three chunk sizes (64, 4,096 and 65,536 bytes) produced semantic output before the last input chunk and exactly one accounting callback. These two microbenchmarks isolate storage and do not establish a database commit. The loopback and SQLite tests cover that boundary.

~~~sh
bun --no-env-file --tsconfig-override jsconfig.json scripts/benchmark-sqlite-usage.mjs chat-mixed 96 96 3
bun --no-env-file run test -- --maxWorkers=1 tests/unit/catalog-performance-6201.test.js
bun --no-env-file --tsconfig-override jsconfig.json scripts/benchmark-translator.mjs --iterations 10 --parallel-tools 16
bun --no-env-file --tsconfig-override jsconfig.json scripts/benchmark-translator-stream.mjs --iterations 4 --parallel-tools 16
~~~

### Held accounts and Codex credits

The provider library counts the visible API-key chat catalog, not hidden or media-only records. In the [quota UI](../../tests/browser/quota-connection-visibility.spec.mjs), an access hold cancels obsolete reads and keeps a stale high balance out of bulk activation. The [original earliest-expiry rule](https://github.com/decolua/9router/issues/6088) was already in the baseline. The [redemption checks](../../tests/unit/codex-reset-credits.test.js) now distinguish read-only access, operator pauses, a changed registration and a provider restriction before spending. The [SQLite lease](../../tests/unit/codex-reset-lease.test.js) cannot undo a credit consumed remotely.
### Credentials and examples

[Initial](../../tests/unit/deep-provider-services-initial-oauth-redirects.test.js) and [rotating](../../tests/unit/deep-provider-services-refresh-redirects.test.js) grant tests use a pair of local origins for HTTP 307 and 308. The original endpoint sees the proof once; neither a second path nor a new origin receives it. A transport failure after an upload is not permission to repeat it.

[Media previews](../../tests/browser/media-example-secrets.spec.mjs) and copied commands contain `YOUR_KEY`, not a live key. **Run** is a separate same-origin action. Check the remote origin before supplying any credential to a command. Quoting does not make a destination trustworthy. [Shell and form tests](../../tests/unit/media-example-request.test.js) · [Operator guide](../INTEGRATIONS.md#gateway-keys-in-examples)
## Limits and remaining work

- The reference index makes remaining gaps searchable. [#5359](https://github.com/decolua/9router/issues/5359) has a manual pause and separate disable switch, not a programmable classifier for arbitrary upstream prose. [#5996](https://github.com/decolua/9router/issues/5996) has fixes to specific media paths, not a guarantee that every client accepts every attachment. [#9231](https://github.com/router-for-me/CLIProxyAPI/issues/9231) has bounded session scanning, not a demonstrated process-memory ceiling for 192 MiB requests.
- Revocation and verified restrictions are registration-specific. In-flight work, eventual quota reports and multiple processes can still overshoot an advisory limit. Model backoff, in-flight deduplication and no-write success ordering are process-local. Retry, stream and shutdown budgets cannot cancel work already accepted by a provider.
- [Client settings](../INTEGRATIONS.md) require an explicit credential for an untrusted destination. The optional local agent needs an approved working directory and external isolation. Separate config-file renames attempt rollback on ordinary errors but are **not crash-atomic**. A management HTTP 202 means accepted, not updated or stopped. See [manual recovery](../INSTALLATION.md#updates-and-shutdown-on-current-source).
- Verification is offline or loopback, with synthetic credentials. No claim is made about live entitlements, production traffic, native macOS or Windows applications, installation from a public registry or a new deployment. The [previous 9Router review](2026-12-22-9router-ports.md) used a different sample. Its ticket counts and test totals must not be added to this report.
