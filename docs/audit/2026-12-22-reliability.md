# JavaScript routing and reliability follow-up, December 22, 2026

> **Later source, December 28, 2026:** [Bounded recovery and admission](2026-12-28-upstream-reconciliation.md#routing-and-retries).

> The [current routing guide](../LOAD-BALANCING.md) covers pauses, equal-timestamp rotation and the difference between an attempt budget and a confirmed account stop.

The baseline is [Kitsune b36fbd17](https://github.com/ByKitsune/kitsune-router/commit/b36fbd17a68790f3b2aa0b076f4fa23a532348f1). This pass builds on the [October–December issue index and nine 9Router releases](2026-12-22-9router-ports.md), including [v0.6.5](https://github.com/decolua/9router/blob/e6214d74f5830fb8f2301cdf449d471031f0e154/CHANGELOG.md). The links below separate reports from behavior reproduced in Kitsune. All measurements use synthetic inputs. No paid requests or production credentials were used.

| Upstream reports and related changes | Result in Kitsune | Verification |
| --- | --- | --- |
| [#6203](https://github.com/decolua/9router/issues/6203), [#5923](https://github.com/decolua/9router/issues/5923) | Optional per-model account and time budgets. Codex startup SSE failures that already selected fallback skip the outer same-account replay. | [Nested routing](../../tests/unit/nested-combo-fallback.test.js), [HTTP](../../tests/unit/base-executor-retry.test.js), [Codex SSE](../../tests/unit/codex-sse-peek.test.js), [Command Code](../../tests/unit/upstream-commandcode-headers-session.test.js) |
| [#6243](https://github.com/decolua/9router/issues/6243), [#3583](https://github.com/decolua/9router/issues/3583), [#4945](https://github.com/decolua/9router/pull/4945), [#5161](https://github.com/decolua/9router/pull/5161), [#3584](https://github.com/decolua/9router/pull/3584) | Optional hard stops based on observed usage, including when advisory ranking is disabled. Independent session and weekly limits. | [Admission](../../tests/unit/quota-aware-auth-routing.test.js), [loopback](../../tests/unit/codex-entitlement-lifecycle-public.test.js), [diagnostics](../../tests/unit/quota-cap-diagnostics.test.js), [persistence](../../tests/unit/provider-inference-settings.test.js), [dashboard](../../tests/browser/dashboard.spec.mjs) |
| [#6224](https://github.com/decolua/9router/issues/6224), [#6201](https://github.com/decolua/9router/issues/6201), [#6216](https://github.com/decolua/9router/pull/6216), [#1675](https://github.com/decolua/9router/issues/1675) | Complete TokenRouter credential checks and discovery alongside earlier prefix handling. Coalesce concurrent catalog probes. Skip disabled providers. | [166 connections, 16 providers and controlled timings](2026-12-22-catalog-performance.md) |
| [#4601](https://github.com/decolua/9router/pull/4601), [#4810](https://github.com/decolua/9router/pull/4810), [#6154](https://github.com/decolua/9router/pull/6154), [#4276](https://github.com/decolua/9router/issues/4276) | Preserve scoped tool selections, aliases and freeform calls through conversion. Reject ambiguous identities. Ollama can still decline a call. | [Tool fixtures, SSE, JSON and replay](2026-12-22-tool-followup.md) |
| [#6226](https://github.com/decolua/9router/issues/6226), [#6227](https://github.com/decolua/9router/issues/6227), [#6229](https://github.com/decolua/9router/pull/6229), [#3914](https://github.com/decolua/9router/pull/3914) | Limit SQL aggregation to the selected API key and bound live Usage buffering per reader. | [100,000-row comparison and upgrade checks](2026-12-22-storage-followup.md) |

## Chat attempts

Open **Profile → Routing Strategy → Chat attempt limits**. Enter a canonical provider ID or combo name. Suggestions load when the editor opens. Each resolved model gets a separate budget. Leaving the fields empty and removing the rule restores ordinary routing. The existing strategy, circuit breaker, quota deadlines and account restrictions continue to apply.

A two-level fixture repeated the same model through two paths. Before applying the rule it made 13 simulated calls including the successful backup. With two account attempts and same-account retries disabled it made three. This result depends on the failure sequence. It is a call count, not a latency estimate.

An authenticated operator can also send this body to `PATCH /api/settings`. Each supplied map replaces the full map for its scope. Preserve other entries. Use an empty map to clear a scope.

```json
{
  "providerAttemptBudget": {
    "gemini": { "maxAttempts": 3, "maxWindowMs": 30000, "retry": false },
    "codex": { "retry": { "502": { "attempts": 0 }, "503": { "attempts": 0 } } }
  },
  "comboAttemptBudget": {
    "fast": { "maxAttempts": 2, "maxWindowMs": 5000 }
  }
}
```

- Both numeric limits accept positive integers. Absent limits are unbounded by this feature. Each account selection consumes one attempt. The immediate retry of the same selected account shares its slot. Repeated aliases share the resolved model's counter. Concurrent seats recheck admission after waiting for credentials.
- Every applicable parent combo and provider budget must admit an attempt. A parent can tighten a child's limit. The clock starts at account selection. An exhausted budget returns a fallback-eligible HTTP 503. The timer governs new attempts and backoff. A slow active request can finish after the configured window. There is no cancellation of active generations.
- `retry: false` disables the router's immediate retry and shared HTTP executor retries, including Codex and Command Code transient stream startup loops. Individual HTTP 500, 502, 503 or 504 retries can be disabled with `{ "attempts": 0 }`. These rules do not grant additional retries or change authorization refresh, protocol negotiation or post-acceptance replay safeguards. They apply to the chat pipeline, including translated Responses and Messages.
- The Codex pre-admission overload path now makes one fallback decision even without a configured budget. A loopback test verifies that the next account receives the request once. Existing tests cover failure after acceptance and the original order of native Responses events.

## Per-account usage caps

Open **Providers → Codex or Claude Code → Edit → Account usage limits**. Percentages mean the portion already **used**. Blank fields leave that window unrestricted. To reserve half of each reported allowance, send this body to `PUT /api/providers/{connectionId}` for an existing account.

```json
{"quotaCaps":{"session":50,"weekly":50}}
```

Each value must be greater than zero and at most 100. Sending `{"quotaCaps":null}` clears both limits. Sending one window replaces the previous pair. Omitting the property preserves the current settings.

1. Capped connections require a fresh usage observation at selection. Concurrent selectors may share one in-flight probe for the same credentials, proxy, database generation and account. The selector releases its provider lock during network I/O, then checks the current rows again. Probes use the existing 1.5-second selection budget and four-worker pool.
2. A connection at either cap is skipped before preference, retry or balancing. Applicable Codex review or Spark limits and Claude model-scoped weekly limits participate. Codex usage requests use the selected workspace when present. A seven-day primary allowance is treated as weekly. Configuring a five-hour cap on an account that never reports this window makes that account ineligible.
3. If every usable account is capped, chat returns HTTP 429 with a reset hint when known. If eligible headroom cannot be verified, chat returns HTTP 503. Subsequent selections can admit the account after a fresh reading falls below every configured limit. No health penalty is written merely for crossing a local cap.
4. Background auto-ping skips capped accounts. Direct model tests and the translator's direct send refuse these rows with HTTP 409. Use the routed API to test generation. Connection tests avoid synthetic generation for capped Codex accounts. A successful usage check confirms connectivity only.

**Limits.** This is an admission check at the provider's reporting granularity. In-flight requests, concurrent clients and provider accounting delays can cross a threshold before new usage is visible. Every capped selection can add latency or consume usage API rate limits. Stale, unavailable and missing measurements never authorize a capped account. Uncapped connections retain their ordinary advisory policy. No global retry limit or account percentage was enabled during the upgrade.

## Deployment

Review [SQLite schema 7 and rollback](../MIGRATION.md#sqlite-schema-upgrades) and protect pre-upgrade backups. The new partial index uses the existing stored key column. Replacing historical key material, running server-side tools across vendors and implementing new per-key ACLs are outside this pass. No production billing, subscription eligibility or provider account status was verified.
