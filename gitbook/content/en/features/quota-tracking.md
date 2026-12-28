# Quota and Usage Tracking

Kitsune Router records request usage locally and displays available upstream quota/reset information where supported. A usage estimate, a provider allowance and a billed invoice are different things.

## Read the data correctly

- A provider can report a total without splitting input and output. A recorded total of 72 with both parts unknown still means 72 tokens, not 0 in and 0 out. A measured zero is different from a missing counter.
- Quotas can be account-, model-, service- or time-window-specific. Missing/failed probes do not establish a fresh allowance or invalid account.
- Cost estimates use reviewed route/tier prices and saved operator overrides. **Unknown is not free.** A known subtotal plus an unpriced count is not a complete total.
- Delivered processing tier can differ from requested tier. Subscription credits and multipliers are not public API-dollar invoices. See [processing speed](https://github.com/ByKitsune/kitsune-router/blob/master/docs/PROCESSING-SPEED.md).
- Retries can incur usage; client cancellation does not prove the upstream stopped billing. Do not infer a hard monetary budget from a token cap.

## Reserve part of an account's allowance

In **Providers → Codex or Claude Code → Edit Connection → Account usage limits**, enter the percentage **used** at which to stop new selections. For example, `50` reserves roughly half the reported allowance. Set five-hour and weekly caps independently; leave a field blank for no cap on that window.

The gateway skips a capped account if either limit is reached or it cannot verify a configured window. If no other account is eligible, confirmed exhaustion can return 429; an unavailable reading can return 503. Respect known resets. A throttled quota check is not proof that the account itself ran out. Delayed reporting and requests already in flight can cross a threshold.

- **Quota tracker → Hide connection** hides a row in this browser only. To stop routing temporarily on post-1.1.2 source, use [Pause routing until](/en/features/smart-routing/).
- **Codex reset credits:** redemption is irreversible. Confirmation targets the eligible credit expiring first, without substituting another on failure. If the outcome is uncertain, check the provider's balance and credit list before trying again.
- **Optional auto-ping on current source:** an eligible Claude Code or Codex OAuth account can send a real request after fresh usage checks. Codex also checks the account's current catalog. A completed request does not prove a new five-hour window opened. Auto-ping does not redeem a Codex reset credit.

## Dashboard refresh and retry

For a quick comparison, open **Endpoint & key → API Keys → Show usage**. **Today** follows the gateway's local calendar; **24h** is a rolling window. Schema 8 keeps usage with the same key ID across key rotation.

For a specific client and date range on post-1.1.2 source:

1. Open **Usage → Custom**. Set **Start Date** and **End Date**, then choose **Apply**. Use the same date twice for one day. You can select 1–60 calendar days inclusive, ending no later than today in the gateway's time zone.
2. Choose **Select API key** and select the configured key by ID, not its secret or masked label. The chart and model breakdown use the same dates. **Clear Filters** removes the key selection.
3. Compare like with like. Per-key reports count retained requests attributable to that ID. Unfiltered totals can also include older daily summaries that cannot be split by client.

For the [per-key usage API](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md#per-key-usage-reports), authenticate with a signed-in dashboard session or `x-kitsune-router-cli-token`, not the inference key. Send `startDate` and `endDate` together as `YYYY-MM-DD` instead of `period` or `view`. Use `keyId` to filter statistics; the configured-key list, its summary view and filtered statistics have different response shapes.

Committed usage refreshes the selected period's statistics and chart. Pending and recent requests update separately, so activity can appear before the totals change. After an upgrade, reload any old tab. Switch periods or reload to advance a time window when there has been no new activity.

If a refresh fails, check the period shown on the last successful data. Use the retry control or sign in again if the session expired. A dashboard refresh does not require repeating an inference request.

## Pricing coverage and history

Prices are specific to a provider product and service. Some Kiro, CodeBuddy and subscription routes may show unknown costs rather than borrow a different product's price. A total without a usable split can also leave the price unknown. For example, on current source, direct Gemini Omni video estimates need the measured input, text and thinking output, and video output. Clip duration alone cannot establish the cost.

The [models.dev review](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-12-modelsdev-refresh.md) matches literal model IDs and compatible pay-as-you-go text rates. The scheduler attempts a full refresh every six hours. Observations cover the next 24 hours from their recorded time; failed fetches and HTTP 304 do not extend that window. `MODEL_CATALOG_SYNC=off` stops outbound refresh, not reads of stored observations.

A catalog refresh or upgrade does not replace recorded estimates with today's rates. To [update history](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-22-price-history.md), select a period in **Usage → Overview**, then expand **Update usage estimates**. Choose missing prices only or include existing estimates. Select **Preview changes**, review eligible and skipped requests, then apply only if intended. Provider charges and manual prices are protected. If interrupted, preview again; earlier batches can already have committed.

Codex and Claude Code API equivalents are optional, with separate choices for this update and future requests. They are not subscription bills. Purchased Codex credits and [OpenCode Go allowance rates](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-22-opencode-models.md) are not USD charges. Compare provider-reported amounts with the provider's billing dashboard.

## Storage and backup

Configuration and active usage share SQLite at `${DATA_DIR}/db/data.sqlite`. Legacy `usage.json`/`db.json` are migration inputs, not current active storage. Keep an absolute `DATA_DIR` and back up the entire stopped installation, including secrets, auth keys and optional certificates. See [operations](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md).

## Monitoring limits

Inspect the installed authenticated `/api/metrics` output before writing alerts. Rolling-window totals are snapshots, not monotonic counters: do not blindly apply Prometheus `rate()`/`increase()`. Health is `/api/health`; neither health nor fixtures prove live entitlement. Historical metric names and audit pass counts are dated evidence, not current release verification.

Compression can reduce some workloads but has no fixed savings percentage. Use the upstream billing dashboard for actual charges and respect provider terms/reset deadlines.
