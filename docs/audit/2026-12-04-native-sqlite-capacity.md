# Native Bun SQLite capacity, December 4, 2026

> **Later source, December 28, 2026:** [Current SQLite and queue checks](2026-12-28-upstream-reconciliation.md#resource-measurements).

> Later work adds [grouped durable usage acceptance](2026-12-22-usage-throughput.md) and [schema 8 identity handling](../MIGRATION.md#schema-8-client-keys-in-usage-records). Do not extrapolate these throughput numbers to a different disk or runtime.

Kitsune 1.1.0 uses Bun’s built-in SQLite driver for these measurements. SQLite runs in WAL mode with synchronous level NORMAL. Readers can continue during a writer transaction. SQLite serializes writes to each database file. The gateway overlaps pricing, HTTP and queue processing while each committed write retains its transaction boundary. Use a local filesystem with SQLite locking when several gateway processes share the same database. [Shared SQLite deployment](../INSTALLATION.md#shared-sqlite-state-on-one-host) · [SQLite WAL](https://sqlite.org/wal.html)

## What was measured

The accounting workload submits one small token-usage event per logical operation through the production `enqueueRequestUsage` API. The event has an OpenAI GPT-5 price quote, seven input tokens, three output tokens and a unique ID. The load generator submits complete waves without awaiting individual calls. It waits for each durable receipt and retries an explicit admission rejection with the same ID. If the durable queue reaches its byte limit, the harness drains through `flushUsageQueue` before retrying. The measured wall time includes retries and projection of all records into history. Admission latency includes waiting for a slot and any retries. Queued work in memory still needs its SQLite commit before the caller receives a durable receipt.

The HTTP workload uses two loopback HTTP listeners for the actual `/v1/chat/completions` route and a synthetic, authenticated OpenAI-compatible provider. The provider waits 10 ms and echoes the request sequence number and exact token usage. The client reads the entire JSON response and verifies the echoed sequence. The test counts concurrently active route handlers, checks every upstream call once and reopens SQLite to verify all history rows, unique event IDs, daily counts, token sums, lifetime total, empty outbox and `PRAGMA quick_check`. The test uses the normal API-key check with local rate limits sized for the run. Request-detail logging is disabled. The load client, route and synthetic provider share a process. The production Next.js HTTP wrapper, TLS, streaming model generation, remote provider latency and paid inference are outside this benchmark.

Linux x86-64 on a shared AMD EPYC host provided four CPU-equivalents, 16 GiB of cgroup memory and a per-process soft limit of 16,384 file descriptors. The database lived on the local overlay filesystem. Each measurement used a fresh directory and included cold-start pricing work. Other workspace processes could run at the same time. These results bound this fixture and include scheduler variation. Use representative payloads, storage, provider latency and the intended number of processes when sizing a deployment.

## Results

All successful runs verified the exact expected number of rows and distinct event IDs, the daily and lifetime totals, and an empty durable outbox after reopening. For 100,000 accounting events this gave 700,000 input tokens and 300,000 output tokens. Re-submitting a projected accounting event with its original ID produced a duplicate receipt and preserved those totals.

| HTTP workload | Client concurrency | Peak active handlers | Full responses and unique upstream calls | Client p95 | Completed and projected per second | Peak RSS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 2,048 calls | 1,024 | 1,024 | 2,048 | 9.58 s | 112 | 297 MiB |
| 4,096 calls | 2,048 | 2,048 | 4,096 | 14.02 s | 185 | 465 MiB |

The 1.0.8 baseline processed the 2,048-call workload at 212/s with a 5.40 s p95. In these shared-host samples the newer end-to-end run was slower. HTTP latency includes the transport, gateway routing and work competing for CPU. The SQLite projection measurements below isolate the usage repository. The largest HTTP run exercised 2,048 concurrent handlers. The 100,000-operation burst exercised the accounting API in process.

| Accounting burst | First-attempt refusals | Durable-admission p95 | Time to all projections | Completed and projected per second | Peak RSS |
| --- | ---: | ---: | ---: | ---: | ---: |
| 100,000 total, window of 2,048, default limits | 0 | 1.56 s | 53.76 s | 1,860 | 321 MiB |
| 100,000 simultaneously submitted, default limits | 95,904 | 33.42 s | 75.13 s | 1,331 | 826 MiB |
| 100,000 simultaneously submitted, opt-in 100,000-event/128 MiB pending limit | 0 | 26.84 s | 48.45 s | 2,064 | 696 MiB |

Default limits kept 4,096 first-attempt submissions eligible. The harness retried the remaining 95,904 using the original IDs and a bounded window. The opt-in case admitted all 100,000 on their first attempt. These figures include the load generator allocating all 100,000 calls in one burst. The in-memory waiting list can hold a request well before a SQLite commit, so first-attempt success does not imply an immediate durable receipt.

### Comparison with 1.0.8

At 10,000 events in waves of 1,024, two runs for each source used the sequence baseline, candidate, candidate, baseline. The load generator retried original IDs after an explicit capacity refusal. [Baseline source](https://github.com/ByKitsune/kitsune-router/commit/2abf46474aa877a2c72ee9416e08cc4211403109) · [SQLite changes](https://github.com/ByKitsune/kitsune-router/commit/46b081056)

| Source | First-attempt refusals per run | Completion including projection | Time draining after admissions |
| --- | ---: | ---: | ---: |
| 1.0.8 | 7,440 of 10,000 | 358–962 events/s | 7.02–22.80 s |
| 1.1.0 | 0 of 10,000 | 1,139–2,613 events/s | 1.80–4.47 s |

The 1.0.8 workload of 100,000 events at a submission window of 2,048 reached the 128 MiB durable byte ceiling. Its five-minute drain timed out. Within that interval a read-only observer saw 4,670 projected events and 91,950 still durable in the outbox. The old run therefore has no completed throughput or restart-verification result at this scale.

## Admission and overload

By default, one process can retain up to 4,096 pending usage admissions and 16 MiB of serialized input snapshots. At most 256 pricing/admission jobs run at a time. The optional settings `USAGE_ADMISSION_MAX_EVENTS` and `USAGE_ADMISSION_MAX_BYTES` can raise those pending-work ceilings to 100,000 events and 128 MiB per process. JavaScript objects, client promises, socket buffers, quotes and the database cache also consume memory. The high-volume fixture measures the peak RSS of the entire Bun process, including the load generator.

The durable outbox independently allows up to 100,000 events and 128 MiB in the database. Its byte ceiling can bind first for large quoted records. A full in-memory queue returns `USAGE_ACCEPT_BUSY`. A full SQLite outbox returns `USAGE_OUTBOX_FULL`. Retry the **accounting event** with its original event ID after capacity becomes available. A completed provider generation can already have been billed. Replaying that generation can duplicate charges and tool actions. A graceful database close and reopen checks persistence and consistency here. Power-loss behavior follows SQLite’s documented WAL and synchronous settings. [SQLite synchronous setting](https://sqlite.org/pragma.html#pragma_synchronous)

## Reproduction

Run from the repository root with its locked application dependencies installed. Commands create and remove their own temporary database. The final line contains JSON with measured rates, latencies, pressure counters and verified history totals. Production SQL.js fallback and external credentials are unnecessary. [Benchmark script](../../scripts/benchmark-sqlite-usage.mjs)

```sh
bun --no-env-file --tsconfig-override jsconfig.json scripts/benchmark-sqlite-usage.mjs chat 2048 1024
bun --no-env-file --tsconfig-override jsconfig.json scripts/benchmark-sqlite-usage.mjs chat 4096 2048
bun --no-env-file --tsconfig-override jsconfig.json scripts/benchmark-sqlite-usage.mjs accounting 10000 1024
bun --no-env-file --tsconfig-override jsconfig.json scripts/benchmark-sqlite-usage.mjs accounting 100000 2048
bun --no-env-file --tsconfig-override jsconfig.json scripts/benchmark-sqlite-usage.mjs accounting 100000 100000
USAGE_ADMISSION_MAX_EVENTS=100000 USAGE_ADMISSION_MAX_BYTES=134217728 \
  bun --no-env-file --tsconfig-override jsconfig.json scripts/benchmark-sqlite-usage.mjs accounting 100000 100000
```

## December 5 follow-up on admission commits

The accounting queue now writes priced events in one SQLite transaction per group of up to 64 events or 512 KiB. Each group checks the durable queue limits under the writer lock and resolves receipts after the commit and any required disk export. The existing unique event ID resolves retries across workers. A rolled-back group receives no successful receipt, and its events can be submitted again with the same IDs. The authenticated metrics endpoint exposes counts for committed groups, grouped receipts, the largest committed group, and failed group commits.

Two additional runs per revision used isolated checkouts in baseline, candidate, candidate, baseline order. The baseline was `c125c9d63`. The candidate changed the admission queue and the usage repository call site. Both used the same benchmark, Bun 1.4.5, SQLite 3.54.1 and fresh WAL files. Other work on the shared host contributed to timing variation. [Baseline source](https://github.com/ByKitsune/kitsune-router/commit/c125c9d63a3b27c5ec593b454f92c04c262f2a57) · [Benchmark script](../../scripts/benchmark-sqlite-usage.mjs)

| Workload | Source | Durably admitted or HTTP completed per second | Fully projected per second | p95 |
| --- | --- | ---: | ---: | ---: |
| 100,000 accounting events, window of 2,048 | Baseline | 6,479–6,547 | 3,031–3,389 | 403.9–407.7 ms |
| 100,000 accounting events, window of 2,048 | Grouped commits | 7,141–9,009 | 2,427–3,812 | 245.2–387.1 ms |
| 2,048 loopback chat calls, window of 1,024 | Baseline | 170 | 170 | 4.67–7.87 s |
| 2,048 loopback chat calls, window of 1,024 | Grouped commits | 194–230 | 194–230 | 4.68–5.30 s |

Each candidate accounting run used **1,564 successful commits for 100,000 receipts**, with a maximum group of 64. Both accounting revisions accepted every submission in this windowed workload. Each HTTP run exercised 1,024 simultaneous route handlers and sent one provider call per request. Each candidate HTTP receipt used its own commit. The measured reduction in commit count applies to the accounting workload.

Every run confirmed exact history, unique event IDs, daily and lifetime totals, an empty outbox and `PRAGMA quick_check` after reopening the database. The accounting rows retained 700,000 input and 300,000 output tokens. Group admission and replay tests also exercise count and byte limits, loss of an uncommitted group, and four concurrent SQLite writer processes. SQLite continues to serialize writes to each file.
