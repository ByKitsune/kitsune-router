# December 7 runtime and upstream review

> **Later source, December 28, 2026:** [Current Bun verification](2026-12-28-upstream-reconciliation.md#verification).

> For current dependency and runtime contracts, use [the Bun cutover](2026-12-13-pure-bun.md) and [installation guide](../INSTALLATION.md#source-checkout).

The review compared 9Router and CLIProxyAPI changes with the Kitsune source at `02e9ec289` before applying fixes. It followed the inference request path from JSON intake and account selection through translation, upstream dispatch, reporting, SQLite projection and dashboard reads. It also checked dependency locks, readiness, container shutdown and the existing database upgrade path. The SQLite changes use the existing schema and retain the configured durability level. [Dependency review](2026-12-07-dependencies.md) · [Architecture](../ARCHITECTURE.md)

## Upstream triage

The GitHub searches spanned December 5 at 07:00 WIB through December 7 at 01:32 WIB. They returned 10 issues and 17 pull requests for 9Router, 47 issues and 19 pull requests for CLIProxyAPI, and zero new issues or pull requests for Kitsune. [9Router issues](https://github.com/decolua/9router/issues?q=is%3Aissue+created%3A%3E%3D2026-12-05) · [CLIProxyAPI issues](https://github.com/router-for-me/CLIProxyAPI/issues?q=is%3Aissue+created%3A%3E%3D2026-12-05) · [Kitsune issues](https://github.com/ByKitsune/kitsune-router/issues?q=is%3Aissue+created%3A%3E%3D2026-12-05)

9Router's npm release 0.5.128 corresponds to `1f3117cd`, 41 commits after v0.5.123. CLIProxyAPI v8.1.17 corresponds to `b2e9927fc`, 55 commits after v8.1.15. [9Router comparison](https://github.com/decolua/9router/compare/v0.5.123...v0.5.128) · [CLIProxyAPI v8.1.16](https://github.com/router-for-me/CLIProxyAPI/releases/tag/v8.1.16) · [CLIProxyAPI v8.1.17](https://github.com/router-for-me/CLIProxyAPI/releases/tag/v8.1.17)

| Report | Kitsune disposition |
| --- | --- |
| 9Router [#5986](https://github.com/decolua/9router/issues/5986), [#5987](https://github.com/decolua/9router/issues/5987) | Preserve an explicit voice for bare TTS model IDs, support per-model voice selection, and clear stale account health after a successful request only while the selected credential snapshot remains current. |
| 9Router [#5981](https://github.com/decolua/9router/issues/5981) | A Groq response that explicitly reports a single request exceeding its token budget can trigger configured model fallback. The account keeps its prior health. An ordinary HTTP 413 retains its request error. |
| CLIProxyAPI [#8891](https://github.com/router-for-me/CLIProxyAPI/issues/8891) | Recognize typed Antigravity quota details, including localized messages. A longer verified quota window takes precedence over a short edge retry header. |
| CLIProxyAPI [#8893](https://github.com/router-for-me/CLIProxyAPI/issues/8893), [#8894](https://github.com/router-for-me/CLIProxyAPI/issues/8894) | Preserve supported tool schema properties across alternative branches, including discriminator values. The legacy Antigravity schema carries a reduced projection. |
| 9Router [#5996](https://github.com/decolua/9router/issues/5996), [#5997](https://github.com/decolua/9router/issues/5997) | Tests cover Gemini and native Responses media. Accounts use their specific model catalog, including Antigravity's live resolver. Grok CLI's native executor still serializes structured tool results as text. Its account endpoint requires provider-specific media verification. |
| 9Router [#5994](https://github.com/decolua/9router/issues/5994), [#5993](https://github.com/decolua/9router/issues/5993) | Headroom closes each parent log descriptor once, reports spawn failures and protects a newer PID record. Host Python distributions enforcing PEP 668 still require installation verification. |
| 9Router [#5988](https://github.com/decolua/9router/issues/5988) | Discover `tailscaled` by executable name and validate the exact socket argument. Tests cover the subprocess calls and prevent a shell from matching itself. Native macOS process discovery remains unverified. |
| 9Router [#5989](https://github.com/decolua/9router/pull/5989), CLIProxyAPI [#8873](https://github.com/router-for-me/CLIProxyAPI/issues/8873), [#8864](https://github.com/router-for-me/CLIProxyAPI/issues/8864), [#8844](https://github.com/router-for-me/CLIProxyAPI/issues/8844), [#8833](https://github.com/router-for-me/CLIProxyAPI/issues/8833) | Existing local contracts cover Codex image strings and arrays, cancellation during stream handoff, Google terminal reason aggregation, and typed Gemini tool media. The CLIProxyAPI continuation worker and the Interactions plugin use distinct paths. |

## What the benchmarks exercise

Measurements used Bun 1.4.5 and native SQLite 3.54.1 on the Cloud runner. Each write run started with a fresh SQLite database, WAL and `synchronous=NORMAL`. The benchmark closes and reopens the database, checks unique event IDs, token totals, projected totals, an empty outbox, and SQLite integrity. The chat harness calls the deployed handler through Bun HTTP and uses a synthetic loopback provider with a 10 ms service delay.

| Workload | Before | After |
| --- | ---: | ---: |
| 100,000 usage events with 2,048 concurrent admissions | 4,836–4,990 projected events/s | 8,264–8,377 projected events/s |
| Drain after those 100,000 admissions | 12.25–12.39 s | 4.39–4.46 s |
| 12,000 usage events for 192 accounts with 512 concurrent admissions | 1,120–1,139 projected events/s | 5,417–5,686 projected events/s |
| 4,096 chat requests with 256 concurrent clients | 518–635 requests/s | 672–685 requests/s |
| All-time Usage stats on 200,000 rows | 2,272 ms median | 944 ms median |
| Seven-day Usage stats on 200,000 rows | 447 ms median | 202 ms median |
| 24-hour Usage stats on 200,000 rows | 87 ms median | 96 ms median |
| Warm readiness on 2,000 accounts | 19.78 ms p95 | 0.90 ms p95 |

The first four rows each use two runs per build, with baseline and candidate alternated on the same host. All runs accepted every entry without a retry. The p95 for the 100,000-event admission itself ranged from 157.8 to 195.5 ms before and 158.7 to 161.8 ms after. Chat p95 ranges overlapped, and the 24-hour read did not improve in that sample. The concurrency test verifies 20 same-period callers use one SQLite snapshot before the read starts. The request-intake benchmark separately timed batches of 32 small JSON bodies and measured p95 at 32.92 ms before and 8.70 ms after, without inference.

```sh
bun --no-env-file --tsconfig-override jsconfig.json scripts/benchmark-sqlite-usage.mjs accounting 100000 2048
bun --no-env-file --tsconfig-override jsconfig.json scripts/benchmark-sqlite-usage.mjs accounting 12000 512 192
bun --no-env-file --tsconfig-override jsconfig.json scripts/benchmark-sqlite-usage.mjs chat 4096 256
```

WAL allows simultaneous readers and a writer on the same host. SQLite serializes write transactions. The benchmark counts total events, the concurrency of each workload, and full projection throughput. Production results also depend on disk, account distribution, request payload, and upstream latency. [Bun SQLite](https://bun.com/docs/runtime/sqlite) · [SQLite WAL](https://www.sqlite.org/wal.html) · [SQLite savepoints](https://www.sqlite.org/lang_savepoint.html) · [Query plans](https://www.sqlite.org/eqp.html)
