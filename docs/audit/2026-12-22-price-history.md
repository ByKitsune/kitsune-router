# Updating usage estimates after a tariff refresh

> Before confirming an update, review [how partial and unknown usage is counted](2026-12-28-upstream-reconciliation.md#usage-and-prices). A price alone cannot recover an unreported input/output split.

Reviewed on 22 December 2026 for the JavaScript and Bun router.

In the Usage dashboard, choose a period and expand **Update usage estimates**. For older unpriced Codex requests, choose **Fill missing prices only**, check **Include Codex and Claude Code API equivalents in this update**, then select **Preview changes**. Review the totals before selecting **Update … estimates**.

## What changes

- Automatic recovery considers unpriced events only. It requires a dated rate for the original request timestamp. It leaves existing amounts and subscription comparisons alone.
- The dashboard can preview a valuation using **current** rates for retained history, then apply it explicitly. Select `missing` to fill unknown totals, or `refresh` to include previous machine-generated estimates. The latter can raise or lower historical dashboard totals.
- Codex and Claude Code API comparisons require an explicit choice when repricing history. Future recording has its own preference, disabled by default. An API equivalent expresses the USD cost of comparable token usage. Subscription fees, included allowances and actual charges cannot be inferred from it.
- A calculated Codex purchased-credit subtotal is displayed separately. The USD ledger never converts or adds those credits to dollar estimates.

For example, an eligible Codex GPT-6.3 Astra standard request with 1,000 prompt tokens including 100 cached tokens, plus 500 output tokens, has an API equivalent of $0.02724 at the reviewed prices. The calculation is `(900 × 8 + 100 × 0.4 + 500 × 40) / 1,000,000`. Its separate purchased-credit comparison is 0.681 credits. Resource limits and account-specific discounts can change what a user pays.

## Dashboard API

Use the authenticated `/api/usage/current-pricing` endpoint with a dashboard session or a valid CLI token. Mutations use same-origin JSON. Supported periods are `today`, `24h`, `7d`, `30d`, `60d` and `all`. The 24-hour period is a rolling window. Other finite periods start at local midnight on the first included day.

1. `GET ?period=7d` provides a read-only comparison for all retained events in that period. It reports separate `apiEquivalent` and `purchasedCredits` counts and subtotals where applicable. Its main USD total follows the current recording preference. A partial total stays null and `costCoverage` describes the priced portion.
2. Preview eligible changes with `POST`. This example includes the API comparison for supported subscription models.

   ```json
   { "period": "7d", "mode": "missing", "includeApiReferences": true, "dryRun": true }
   ```

3. Review the response, especially the eligible count, subtotals and skip reasons. To apply, send the same options within 15 minutes with `dryRun` set to `false`, `confirm` set to `true`, and `pricedAt` copied from that preview. This fixes the upper request timestamp and tariff date. Re-preview after a pricing edit, data import or delayed history projection. A preview does not lock the database between calls.
4. To use the comparisons for newly recorded requests, send `PATCH` with `{"subscriptionApiEstimates":true}`. Setting it back to `false` restores normal future recording. Neither change rewrites history.

For POST, `period` is required. The other defaults are `mode: "missing"`, `includeApiReferences: false` and `dryRun: true`. The response contains totals only and omits request payloads, API keys and account IDs.

| Field | Meaning |
| --- | --- |
| `checked` | Rows inspected within the window. Missing mode inspects only unknown totals. |
| `eligible` | Requests whose USD estimate or cost breakdown would change. |
| `recovered`, `refreshed` | Eligible events with unknown and previously estimated totals, respectively. |
| `updated` | Committed updates. Previews return zero. |
| `apiReferences` | Eligible changes using a subscription API equivalent. |
| `previousKnownCost`, `estimatedCost` | Prior known USD subtotal and proposed USD total for eligible rows only. |
| `skippedByReason` | Counts for `protected`, `invalidUsage`, `unavailable`, `unchanged` and `unsafeAggregate`. Their sum is `skipped`. |

## Data integrity

The calculator checks currencies, measured input and output, cache and reasoning counts, and delivered service tiers. Incomplete usage and unsupported charges stay unknown. Explicit zero amounts remain distinguishable from missing prices. Operator rates take precedence for new quotes. Prior operator quotes, reported amounts, non-USD costs and legacy costs of uncertain origin are protected.

Repricing preserves the original accepted quote, raw token counters, request identity and lifetime total. Applied current estimates are kept under `meta.revaluedQuote`, separately from `meta.quote` and automatic recovery's `meta.recoveredQuote`. Each refresh keeps only the latest current estimate.

Each SQLite transaction updates up to 128 events and the affected daily totals by provider, model, account, API key and endpoint. If a retained summary cannot be adjusted safely, the corresponding event is skipped. Expired raw rows cannot be recovered from daily summaries alone. The scan yields between batches and excludes requests dated later than `pricedAt`. Cancellation or failure can leave earlier pages committed. Preview again and retry to pick up remaining work. An unchanged estimate is skipped on a repeated refresh.

Verification uses disposable SQLite databases in [usage-repricing.test.js](../../tests/unit/usage-repricing.test.js). The suite covers authentication, invalid requests, dry runs, settings across restart, delivered tiers, dated gateway tariffs, accounting protections, cancellation, rollback and concurrent applications.
