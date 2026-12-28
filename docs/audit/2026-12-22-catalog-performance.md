# Provider discovery and catalog performance, 2026-12-22

> The [current measurement report](2026-12-28-upstream-reconciliation.md#resource-measurements) measures separate request-path work. It does not claim that the long catalog rebuild outlier below disappeared.

Reviewed [9router #6201](https://github.com/decolua/9router/issues/6201), [PR #6216](https://github.com/decolua/9router/pull/6216), [#6224](https://github.com/decolua/9router/issues/6224) and [#1675](https://github.com/decolua/9router/issues/1675) against upstream `e6214d7`, including [7c6e4c5](https://github.com/decolua/9router/commit/7c6e4c5a1e665850a0b53e1f88fef3f95b204556).

## Behavior

- Kitsune already caches glob patterns and serves OpenCode Free from a local snapshot. An anonymous lookup needs no OpenCode network call. The catalog file reader now checks the modification time at most once per five seconds, including when no file exists. A successful local sync forces an immediate recheck. Discovery reuses the capability lookup and static ID index.
- A literal `"*"` in the provider's disabled IDs blocks discovery before contacting a provider, including free providers. Removing just the wildcard by canonical ID or alias preserves earlier per-model blocks. Clearing all IDs still resets the provider.
- An initial TokenRouter validation and a saved-account retest make the same authenticated GET to the registered models endpoint. A rate limit or service failure is reported separately from an invalid credential. Discovery uses the first active account and preserves explicit selections. The existing union of live IDs and curated seeds remains a catalog of suggestions. An advertised ID alone does not establish account entitlement.
- The dashboard's manual refresh distinguishes a valid empty response, malformed payload and upstream HTTP status. A successful refresh invalidates the server's 30-second list cache. Legacy adapters retain their own parser and expire the corresponding API key's public catalog entry. Previously cached HTTP responses elsewhere can remain until their HTTP cache lifetime expires.
- Generic catalog results use a bounded five-minute in-memory cache keyed by provider, authentication profile and credential digest. Concurrent ordinary lookups share a request. Explicit refreshes, caller-cancelable reads and configured proxy routes have separate requests. A five-second deadline includes response body reads. Ordinary transient failures receive a 30-second cooldown, scoped to the same identity. An explicit refresh bypasses it. A database import fences outstanding lookups.

## Reproduction

Run from the project root with the normal test dependencies installed.

```sh
bun --no-env-file run test --maxWorkers=4 --testTimeout=30000 tests/unit/catalog-performance-6201.test.js
bun --no-env-file run test --maxWorkers=4 --testTimeout=30000 tests/unit/catalog-request-isolation.test.js tests/unit/tokenrouter-live-6224.test.js tests/unit/db-concurrent.test.js
```

The benchmark calls the real `buildModelsList(["llm"])` beneath the response cache with synthetic storage and HTTP. It uses 166 connections, 16 configured providers, 77 connections on a single compatible node, 8 combos, 50 custom declarations, one mocked live provider and 210 resulting rows. The cold burst runs 12 simultaneous builders. Each process then measures 15 warm rebuilds and counts file checks on a separate invalidated pass.

Three alternating runs used Bun 1.4.5, the same test copied into an archive of `b36fbd17`, and the patched tree. The original fails the new assertions as expected. Times below are medians of the three runs. The benchmark tests counts and content, without timing thresholds.

| Measurement | b36fbd17 | Patched |
| --- | ---: | ---: |
| Catalog file status checks per invalidated rebuild | 1,326 | 1 |
| Live requests for the cold burst | 12 | 1 |
| Cold burst wall time | 1,046.74 ms | 479.56 ms |
| Warm median wall time | 40.67 ms | 28.54 ms |
| Warm median process CPU | 45.76 ms | 35.31 ms |
| Warm p95 wall time | 48.22 ms | 253.90 ms |

Other test jobs shared the machine. Each run's p95 is the slowest of only 15 observations. The patched runs measured 39.41, 623.70 and 253.90 ms for that statistic, so **tail latency regressed in this sample**. The measurements establish lower request and file-check counts. Production latency, paid account behavior and a sustained tail-latency improvement remain unverified.

## Follow-up with a fixed CPU and larger samples

The small-sample p95 increase did **not recur** in a longer run. Each of six fresh Bun processes ran one test file pinned to Linux CPU 4. The run order was baseline, patched, patched, baseline, baseline, patched. After the cold burst, each process discarded 25 warmups and measured 150 rebuilds. Each version contributed 450 individual warm samples. The table uses nearest-rank percentiles across those samples.

| Warm rebuild statistic | b36fbd17 | Patched |
| --- | ---: | ---: |
| Wall p50 | 36.76 ms | 24.33 ms |
| Wall p95 | 70.98 ms | 58.00 ms |
| Wall p99 | 335.46 ms | 198.95 ms |
| Process CPU p50 | 36.37 ms | 24.08 ms |
| Process CPU p95 | 70.93 ms | 47.06 ms |
| Process CPU p99 | 287.54 ms | 179.15 ms |
| Rebuilds over 100 ms | 15 of 450 | 7 of 450 |
| Longest wall time | 691.81 ms | 722.46 ms |

Individual run wall p95 values were 74.69, 75.93 and 66.48 ms before the patch and 44.14, 51.14 and 66.38 ms after. Each run produced 210 rows. The file checks and request counts matched the first table.

CPU affinity fixes placement but leaves other jobs and Bun threads free to share that CPU. The Linux scheduler recorded 317.59 and 343.34 ms of main-thread run-queue wait during the longest baseline and patched iterations, respectively. That wait can overlap other threads' process CPU time. The shared cgroup also recorded throttling during four of six runs. These observations constrain comparisons of individual peaks.

We ran one additional traced process per version with JavaScriptCore GC logging. Of four rebuilds over 100 ms, three had no GC log entry between their start and end markers, including the slowest rebuild in both versions. That trace does not establish GC as the cause. Trace runs are excluded from the table. Occasional large outliers remain in both versions, and these samples cannot establish the cause of the original 15-iteration spike.

A second diagnostic pair enabled both GC and JIT compilation logs. Its wall p95 rose from 101.34 to 134.06 ms even as process CPU p95 fell from 100.14 to 52.32 ms. Main-thread queue wait p95 increased from 38.34 to 94.66 ms. The longest patched iteration in this pair took 219.4 ms, with 170.5 ms of queue wait and no logged GC event. This illustrates how scheduling affects individual runs. Tracing changes execution and the traced pairs are not included in the main comparison.

For the longer comparison, use an available CPU number in both trees. Copy the same test into the baseline tree. The baseline intentionally fails the request-count and wildcard assertions after writing the timing records. The regular suite keeps the 15-iteration smoke test. Set `BUN_JSC_logGC=1` on separate diagnostic runs to include GC events and sample markers on stderr. Add `BUN_JSC_reportCompileTimes=1` to record JIT compilation.

```sh
KITSUNE_CATALOG_BENCH=1 taskset -c 4 bun --no-env-file run test --maxWorkers=4 --testTimeout=30000 tests/unit/catalog-performance-6201.test.js
```
