# Usage reporting and slow dashboard readers

> **Later source, December 28, 2026:** [Committed usage and revision boundaries](2026-12-28-upstream-reconciliation.md#usage-and-prices).

> The [schema 8 migration](../MIGRATION.md#schema-8-client-keys-in-usage-records) supersedes the raw-key index described here. Use [per-key reports](../OPERATIONS.md#per-key-usage-reports) with IDs, not embedded keys.

22 December 2026 · JavaScript master · baseline `b36fbd17`

## What changed

- [9Router #6226](https://github.com/decolua/9router/issues/6226), [#6227](https://github.com/decolua/9router/issues/6227) and [#6229](https://github.com/decolua/9router/pull/6229) cover reports scoped by key ID. Kitsune filtered the final result, but SQLite still grouped every key's history inside the summary. The upstream change assumes a key/time index. Schema 7 adds `idx_uh_key_ts` on non-null keys and timestamps. The selected ID now limits the aggregate itself. Missing IDs return no rows, unused configured keys retain their zero totals and unknown charges remain null.
- Single-key recent activity ranks IDs in the covering index, then loads at most 20 full records. This keeps commit order when recovery projects older events. The detailed breakdown compares canonical UTC strings directly after SQL timestamp validation. Clock and timezone handling for legacy inputs is unchanged.
- [9Router #3914](https://github.com/decolua/9router/pull/3914) covers live dashboard refresh. A local slow-reader reproduction found that a paused stream still serialized full snapshots indefinitely. Each stream now queues at most three SSE frames. Later commits and activity set separate flags. When the reader resumes, a single commit notification covers missed periods and the stream sends fresh totals and activity. Heartbeats wait for available space. The durable outbox, event identity and projection behavior are unchanged.

## Reproduction

Run the synthetic fixtures from the repository root with dependencies installed.

```sh
KITSUNE_BENCH_USAGE_KEYS=1 bun --no-env-file run test tests/unit/usage-key-query-plan.test.js
bun --no-env-file run test tests/unit/usage-key-report.test.js tests/unit/upstream-usage-dashboard-stream.test.js tests/unit/usage-cross-process-visibility.test.js tests/unit/deep-db-upgrade-recovery.test.js tests/unit/js-db-commands.test.js
```

Bun 1.4.5, SQLite in memory, 100,000 retained events one second apart, 128 synthetic keys, one 24-hour report per selected key. Each method ran once to warm up and then 20 times with different keys. Measurements below are milliseconds for local repository calls. The host was shared with other test jobs.

| Single-key report | Baseline median | Baseline p95 | Updated median | Updated p95 |
| --- | ---: | ---: | ---: | ---: |
| Summary | 123.11 | 177.07 | 6.00 | 8.94 |
| Detailed statistics | 150.99 | 243.63 | 26.60 | 47.25 |

The default test uses 8,192 rows and checks query plans instead of wall-clock thresholds. The baseline summary searched `idx_uh_ts` and built a temporary grouping tree across all keys. All five filtered reads now seek by key. The tail query checks both the covering index and primary-key lookup. The fixture deliberately inserts descending timestamps so the latest commit and the latest event differ.

The paused-reader test allows each refresh to finish before emitting the next update. With 100 commit/activity pairs, the old handler made 101 aggregate reads including initialization. The regression test allows at most three while paused and verifies delivery after resumption. In a separate 100-event activity-only test, the old handler made 100 activity reads. The new limit is three before the reader resumes.

## Upgrade and limits

The existing pre-change backup and additive schema synchronization install the index. The migration ledger stays at 4. The offline JavaScript tools accept schema versions 6 and 7 with ledger 4 and report the actual version. The upgrade fixture checks the indexed database and the original backup, then drains queued usage and reopens the database without double-counting. Older installations that reject schema 7 require a verified pre-upgrade backup for rollback.

The index takes disk space, costs one index update per keyed history write and can lengthen startup while SQLite builds it. It uses the existing key column. [9Router #6159](https://github.com/decolua/9router/pull/6159) describes a separate migration to remove raw keys from historical usage. That migration remains outside this change. Protect database files and backups as credentials. The detailed report still processes all retained events for the selected key and period. The stream limit counts frames, whose size depends on the number of report groups. The benchmark does not measure network latency, provider throughput or production disk performance.
