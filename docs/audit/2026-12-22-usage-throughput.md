# Native Bun usage recording, December 22, 2026

> For the later [reporting contract](2026-12-28-upstream-reconciliation.md#usage-and-prices), distinguish accepted events from projected rows, measured counts from estimates, and a missing dimension from a measured zero.

The largest gain in this local test was in updating the usage history and daily summaries for many distinct account IDs. At 1,024 accounts, the two runs completed **3,736 and 3,904 usage events/s** compared with **1,749 and 1,812** before the change. This measures database work. It excludes provider generation, HTTP latency, request detail storage and dashboard rendering.

## What changed

- The [outbox](../../src/lib/db/helpers/usageOutbox.js) checks the history index and the unique pending event ID during insertion under the SQLite writer lock. A duplicate is accepted even at capacity. An ignored insert without a matching event rejects the group. The producer receives a receipt after the transaction commits.
- The projector reads the sizes of up to 128 eligible FIFO entries before fetching their bodies. With at least 64 ready entries it can project up to 128 in one transaction. Smaller backlogs retain the 20-row cap. Both paths limit selected payloads to 256 KiB and check an eight-millisecond work target between entries. SQLite contention, JSON serialization and commit time can extend that interval.
- The [usage repository](../../src/lib/db/repos/usageRepo.js) relies on the unique event ID in history and checks for a real row when insertion had no effect. A failure stays queued for retry. Each group updates the daily JSON summary once per day, reducing repeated parsing and serialization as the number of account buckets grows.
- The [pricing repository](../../src/lib/db/repos/pricingRepo.js) shares a pending load of pricing inputs for requests using the same database. Each request still checks pricing and provider-node revisions and computes its own effective rate. Time-of-use prices and account configuration can differ in one burst.

These changes use the existing Bun SQLite driver and schema. They preserve WAL, `synchronous=NORMAL`, the queue capacity limits, explicit event IDs, and the distinction between outbox acceptance and query visibility. The same-machine WAL and power-loss considerations in [the architecture guide](../ARCHITECTURE.md) still apply.

## Reproduce the comparison

The baseline used [1ebf8e7](https://github.com/ByKitsune/kitsune-router/commit/1ebf8e7fad76c1da0f99d4c7628b00cc5d6c706c). The candidate used that source with the three database modules linked above replaced. Both ran the same [benchmark](../../scripts/benchmark-sqlite-usage.mjs), Bun 1.4.5 and SQLite 3.54.1 on a shared Linux host. No provider credentials or existing state were used. For each account count the order was baseline, candidate, candidate, baseline. Timing and CPU availability varied between runs.

After installing the locked dependencies, run the following from the repository root with the default admission limits.

```sh
for accounts in 256 1024 1
do
  bun --no-env-file --tsconfig-override jsconfig.json scripts/benchmark-sqlite-usage.mjs accounting 8192 512 "$accounts"
done
```

Each run used a fresh temporary database and 16 waves of 512 events. Every event had a unique ID, seven input tokens and three output tokens. Acceptance throughput ends at the last durable receipt. Projection throughput uses total elapsed time through the final drain. Drain time starts at the last receipt. The two numbers within each cell follow run order.

| Account IDs | Source | Accepted events/s | Projected events/s | Drain ms |
|---:|---|---:|---:|---:|
| 1 | Baseline | 5,057 / 4,828 | 3,696 / 3,460 | 596 / 671 |
| 1 | Candidate | 5,123 / 4,701 | 4,083 / 3,830 | 408 / 396 |
| 256 | Baseline | 6,119 / 6,052 | 3,077 / 2,882 | 1,323 / 1,489 |
| 256 | Candidate | 5,826 / 7,334 | 4,210 / 4,411 | 540 / 740 |
| 1,024 | Baseline | 5,150 / 5,692 | 1,749 / 1,812 | 3,093 / 3,081 |
| 1,024 | Candidate | 5,978 / 5,968 | 3,736 / 3,904 | 822 / 726 |

The two revisions overlap on acceptance throughput, and the candidate's one-account acceptance rate was lower in the second run. The consistent improvement here was the shorter drain. At 1,024 accounts the candidate used 76 and 74 projection transactions, reaching 128 records in a batch. Every run reopened the database and verified all 8,192 IDs, 57,344 input tokens, 24,576 output tokens, matching account buckets, daily and lifetime totals, an empty outbox and `PRAGMA quick_check`. No run saw an admission refusal or commit failure.

## Observe queue pressure

The authenticated [metrics endpoint](../../src/app/api/metrics/route.js) publishes the following series under the prefix `kitsunerouter_background_queue_` with `queue="usage"`. These aggregate values contain no account, credential or event IDs.

| Suffix | Meaning |
|---|---|
| `active_admissions`, `waiting_admissions` | In-process jobs currently accepting a receipt and jobs waiting for a slot. Their sum is `accepting`. |
| `admission_bytes` | Bytes reserved for submitted snapshots in this process. |
| `depth`, `bytes`, `oldest_age_ms`, `failed_events` | Shared database outbox size, payload bytes, age of the oldest record and count with previous projection failures. |
| `projection_batches_total`, `projection_batch_max` | Local committed projection batches and the most events processed or scheduled for retry in one batch since opening this database. |

A rising wait count indicates pressure before acceptance. A rising outbox depth and oldest age indicate lag after acceptance. A persistent failed-event count warrants checking SQLite errors and disk availability. Retry rejected usage with the original event ID. Replaying the provider request can incur a second charge.

[Outbox tests](../../tests/unit/usage-outbox-recovery.test.js) cover concurrent writers, process death, ignored inserts, replay, rollback, byte bounds, leases, pricing and overload. [Metrics tests](../../tests/unit/reconciliation-metrics-events.test.js) verify the aggregate output and exclusion of private markers.
