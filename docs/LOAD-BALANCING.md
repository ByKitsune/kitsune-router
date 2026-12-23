# Balancing concurrent provider requests

In **Settings → Routing Strategy → Account selection** (`/dashboard/profile#settings-routing`), choose a global strategy. On an individual provider page, choose an override or **Use global strategy**. If neither is set, Kitsune uses Automatic. An existing explicit Fill First setting continues to apply.

| Dashboard option | `fallbackStrategy` | How it picks an eligible account |
| --- | --- | --- |
| Automatic | `auto` | Prefers fewer active requests, with priority and quota order breaking ties. Serial calls keep their usual preferred account. |
| Least busy | `least-loaded` | Prefers fewer active requests, rotating tied accounts by least recent selection. This also spreads serial calls. |
| Round Robin | `round-robin` | Applies the sticky limit within the least busy group. Another account can take the next request early when its load is lower. |
| Session Sticky | `session-sticky` | Preserves conversation affinity for prompt caching, even during bursts. |
| Fill First | `fill-first` | Uses the first eligible account in priority and quota order regardless of load. |

For example, these settings rotate ties globally, preserve conversation affinity on OpenAI, and use a sticky limit of two on DeepSeek. Merge these fields with existing provider overrides when updating settings via the API.

```json
{
  "fallbackStrategy": "least-loaded",
  "providerStrategies": {
    "openai": { "fallbackStrategy": "session-sticky" },
    "deepseek": { "fallbackStrategy": "round-robin", "stickyRoundRobinLimit": 2 }
  }
}
```

## Scope and limits

- The scheduler balances upstream connections within each provider. Client API key limits, combo model selection and maximum concurrency are separate controls. Eligibility checks, locks, retry exclusions and explicit eligible connection pins still apply.
- Each attempt reserves its account during selection, before sending the request. The reservation lasts through processing and streaming. Completion, errors, cancellation and retries release it. A long stream counts as one active request regardless of token volume.
- Counters are local to one server worker. Restarting or importing a database clears them. Separate processes and hosts schedule independently. Least busy keeps bounded tie history in memory. Automatic and Least busy add no account usage timestamp writes for scheduling. Normal request accounting still applies.
- Account selection covers chat and responses, embeddings, web search and fetch, image and video generation, speech and transcription. An asynchronous job can keep running at the provider after its HTTP request completes.
- A Fusion panel admits at most four concurrent model calls across nested panels
  in one request. Answers retain panel order. An expired deadline, cancellation
  or terminal failure stops queued calls. A short quorum grace can end before
  every seat starts. Ordinary ordered fallback does not run competing paid
  requests in parallel.

## Reproduce the burst check

From a checkout with test dependencies installed, run `bun run test --maxWorkers=1 tests/unit/account-load-balancing.test.js`. This uses the chat handler and credential selector with mocked storage and a local executor. The executor holds upstream headers until all 24 requests have arrived. No account credentials or external traffic are needed.

The local test with three eligible accounts and Bun 1.4.5 observed the following assignment counts.

| Strategy | A | B | C | Executor calls |
| --- | ---: | ---: | ---: | ---: |
| Automatic | 8 | 8 | 8 | 24 |
| Least busy | 8 | 8 | 8 | 24 |
| Round Robin, sticky limit 20 | 8 | 8 | 8 | 24 |

This checks overlapping work and duplicate dispatches. In live traffic, differing completion times, pins and eligibility can produce different totals.

For a loopback check through the actual Chat route with three synthetic
accounts, run:

```sh
bun --no-env-file --tsconfig-override jsconfig.json scripts/benchmark-sqlite-usage.mjs chat-mixed 96 96 3
```

The arguments are request count, concurrency and account count. Requests
alternate between JSON and SSE. The check validates replies, one upstream
submission per request and an empty pending set. It reopens a disposable
SQLite database and compares per-account assignments, key attribution,
unique events and token totals. It reports the observed distribution rather
than requiring equal counts under different completion timings.
