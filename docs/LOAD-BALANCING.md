# Balancing concurrent provider requests

A combo chooses **which model to try**. Account selection chooses **which eligible connection** can serve that model. Neither choice grants quota, overrides a provider restriction or makes it safe to repeat a request.

[Published v1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) includes [attempt limits and usage caps](audit/2026-12-22-reliability.md). Timed pauses, equal-timestamp rotation and the stricter access checks below describe later changes on `master`.

Choose **Settings → Routing Strategy → Account selection** (`/dashboard/profile#settings-routing`). On a provider page, select an override or **Use global strategy**. With neither set, Kitsune uses Automatic. An explicit Fill First setting stays in effect.

| Dashboard option | `fallbackStrategy` | How it picks an eligible account |
| --- | --- | --- |
| Automatic | `auto` | Prefers fewer active requests, with priority and quota order breaking ties. Serial calls keep their usual preferred account. |
| Least busy | `least-loaded` | Prefers fewer active requests, rotating tied accounts by least recent selection. This also spreads serial calls. |
| Round Robin | `round-robin` | Applies the sticky limit within the least busy group. Another account can take the next request early when its load is lower. |
| Session Sticky | `session-sticky` | Uses a conversation key for cache affinity even under load. Without a key or usable conversation history, it takes the first eligible account. |
| Fill First | `fill-first` | Uses the first eligible account in priority and quota order regardless of load. |

For example, rotate ties globally, keep OpenAI conversations together and give DeepSeek a sticky limit of two. For authenticated `PATCH /api/settings`, merge these fields into the existing `providerStrategies` map first. Preserve other providers and unrelated settings such as proxy policies.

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

The [selector](../src/sse/services/auth.js) filters disabled or restricted accounts, pauses, locks, quota blocks and previous exclusions before balancing. A nonempty saved model selection on Codex or Antigravity limits that account to the selected routes. A list used for model discovery on another provider is not necessarily an access rule. Slow setup or refresh can change eligibility, so the router rechecks before sending.

Each attempt reserves its account before the next waiter chooses. Upstream requests can still run concurrently. A stream counts as **one** active request through completion, error or cancellation, regardless of token volume. A fallback releases the old reservation before selecting again. Chat, Responses, embeddings, [web search and fetch](WEB-SEARCH.md), image and video generation, speech and transcription share this scheduling mechanism where they select saved accounts. An asynchronous provider job can outlive its HTTP request.

- **Automatic** can repeatedly select the same idle account. Choose **Least busy** to spread serial traffic too. Neither writes `lastUsedAt` just for scheduling.
- **Round Robin** applies the sticky limit only among the least busy candidates. When eligible rows have equal `lastUsedAt` timestamps, the worker remembers its last selection and advances cyclically after the sticky limit. It does not invent future timestamps. With three equally idle accounts and a limit of two, the order can be A, A, B, B, C, C even within one millisecond.
- **Session Sticky** can remap when the eligible pool changes. On chat routes, an eligible `x-connection-id` preference or a permitted same-account retry takes precedence over load. The header is not a guarantee: if that connection is ineligible, normal selection can proceed. A diagnostic requiring an exact account cannot silently test a different one.
- [In-flight counts and tie history](../src/sse/services/accountLoad.js) belong to one worker and reset on restart or database import. They are separate from recorded usage. Workers schedule independently. This is not a cluster-wide concurrency limit, an equal-token allocation or a client API key limit.

## Pause an account or reserve quota

**Providers → Edit Connection → Pause routing until** takes a future time in your browser's local time zone. Save to stop new selections, including preferred-account requests. Clear the field to resume early. Expiry lifts only the pause: it does not enable a disabled account, clear a restriction or cooldown, reset quota or revoke a request already sent. Hiding an account in Quota Tracker does not pause it.

The management API accepts `pausedUntil` in `PUT /api/providers/{connectionId}` as a future timestamp with an explicit time zone, or `null` to clear it. Omit the field to leave it alone. To avoid overwriting a concurrent edit, include the previous value as `expectedPausedUntil`. On 409, reload the connection and review the change.

| Control or observation | What it means for selection |
| --- | --- |
| Advisory quota ranking | Where enabled, the router can prefer more reported headroom and skip exhausted blocking windows. An unavailable advisory read alone does not disqualify an uncapped account or prove any quota remains. |
| **Account usage limits** on Codex and Claude Code | Set a 5-hour and/or weekly percentage **used**, above 0 and at most 100. Leave a window blank for no operator cap. At 70%, the account is skipped once reported usage reaches 70%, not when 70% remains. |
| Missing or ambiguous evidence for a configured cap | Skip that account even if advisory ranking is off. A stale reading, wrong workspace, missing window or conflicting counters cannot authorize it. A later fresh reading below every applicable cap can restore eligibility. |
| Provider quota or capacity | The provider enforces its own allowance. A local cap is checked before admission, not reserved upstream. Concurrent calls or delayed reports can cross it. Removing a local cap cannot restore an exhausted allowance. |

A capped selection requires a fresh observation. Concurrent selectors can share a matching in-flight read; one caller leaving does not cancel another's check. The quota check runs outside the provider selection lock, with up to four probes at a time and a 1.5-second wait budget. The selector checks current eligibility again after waiting. A configured five-hour cap cannot be verified from a weekly-only response. Codex review/Spark and Claude model-specific weekly windows apply only to the corresponding routes. [Quota rules](../src/sse/services/quotaAwareSelection.js) · [Cap examples and limits](audit/2026-12-22-reliability.md#per-account-usage-caps)

## Limit new chat attempts

Open **Settings → Routing Strategy → Chat attempt limits**. Choose a canonical provider ID or combo name, enter **Maximum accounts per model** and/or **Attempt window (ms)**, then **Save limit**. Both numeric limits are positive integers. **Remove limit** removes that rule, not a provider's hard quota, account hold or normal retry protections.

For example, an operator can set the following rules with `PATCH /api/settings`. Each supplied map replaces that scope; retain any other rules.

```json
{
  "providerAttemptBudget": {
    "openai": { "maxAttempts": 2, "maxWindowMs": 8000, "retry": false }
  },
  "comboAttemptBudget": {
    "fast": { "maxAttempts": 1, "maxWindowMs": 3000 }
  }
}
```

For a request through `fast`, each resolved OpenAI model can use **one account slot** within **3 seconds**. Another model gets its own counter. The same destination reached through registered aliases, nested members or concurrent Fusion seats shares applicable counters. Every provider and parent-combo rule must allow the next attempt. Each new client request starts fresh.

- The window starts when routing begins for that model. Selection, refresh and backoff can use up the window. It limits **new sends**, not an active response or stream. Exhaustion returns 503 `attempt_budget_exhausted` for that model; a configured combo may still advance. It is not a provider quota reset or a reason to mark an account unhealthy.
- A permitted immediate retry of the same account shares its slot. **Skip transient retries on the same account** (`retry: false`) disables those retries, not eligibility checks or a distinct account selection. The API can selectively disable retry for 500, 502, 503 or 504, for example `"retry": {"502": {"attempts": 0}}`. These rules cannot grant a retry.
- The [attempt budget](../open-sse/services/attemptBudget.js) applies to the chat pipeline, including translated Messages and Responses. It is not a cap on HTTP calls, generated tokens, charges or separate web and media operations.

## Combo policy and terminal failures

**Combo Round Robin** and **Combo Sticky Limit** change which member starts, independently of account rotation. A per-combo strategy overrides the global choice. Ordinary fallback is sequential. For chat, combinations that preserve the input media take priority across nested branches. Tool and search support also affect ordering. Round Robin rotates the best matching group for the request's capabilities, not every incompatible member.

**Fusion** can incur multiple charges. Nested panels share at most four concurrent panel calls per request. Panel calls ask for non-streaming answers without client tools; the final turn can use the caller's tools and streaming contract. Answers retain panel order. Cancellation, a terminal failure, the panel deadline or the grace period after quorum can stop queued calls before every member starts. A failed judge does not authorize an outer combo to repeat a paid panel. [Combo handling](../open-sse/services/combo.js)

| What happened | Routing and operator action |
| --- | --- |
| A model cannot accept the context, media or parameter | A recognized destination-specific incompatibility can advance to a compatible combo member without cooling healthy accounts. Correct an ordinary invalid request instead of retrying it. |
| An eligible route is temporarily unavailable | A confirmed uncharged availability failure can allow another eligible account or member within policy. A transient 500/502/503/504 can get one immediate retry at the chat account-selection layer, not a blanket retry for all 5xx responses. Respect `Retry-After` when present. |
| No selectable account | Chat can return 429 for measured exhaustion or reached caps. Unverifiable caps, unavailable capacity or mixed quota and capacity can return 503. A missing reset time is not evidence of an immediate reset. A local wait or pause is not a provider quota measurement. |
| The provider refuses a client, region, prompt or authorization | Stop. Do not change identity, proxy or combo to repeat the refusal. A request-only denial is not an account suspension. A confirmed suspension, verification requirement, organization restriction or revoked credential can instead disable that registration as `restricted` or `needs_reauth`. |
| Delivery or accounting is uncertain | Honor `x-should-retry: false`. Cancellation, partial output, tool calls, incurred usage or `usage_acceptance_failed` do not authorize replay. A stream can fail after HTTP 200. Keep the request ID and check provider history and local usage before taking further action. |

**Account health is separate from retry permission.** A 403 alone does not identify a ban. A Codex plan lacking one model can affect preference for that account and model without marking the workspace unhealthy. Claude Code's confirmed extra-usage exhaustion can cause a model cooldown, but a third-party usage notice is not proof of exhaustion and token refresh cannot fix an organization denial. For Antigravity and Gemini CLI, third-party OAuth can result in **suspension or a permanent ban** and requires [explicit server opt-in](audit/2026-12-22-js-router.md#google-oauth-risk). Check restrictions directly with the provider. [Provider access decisions](OPERATIONS.md#provider-access-decisions)

A late response must not clear a newer restriction or mark a replacement credential unhealthy. Check the exact model, account pause, quota window and connection status before changing the strategy. For a routed request, correlate the request ID, attempts and combo path in Console or Usage → Details when enabled. [Optional route headers](OPERATIONS.md#opt-in-route-headers) disclose routing names and do not count every internal HTTP exchange.

## Reproduce the burst check

From a source checkout with [test dependencies](../tests/README.md) installed, run:

```sh
bun run test --maxWorkers=1 tests/unit/account-load-balancing.test.js
```

The [local fixture](../tests/unit/account-load-balancing.test.js) holds headers until 24 requests overlap. It expects eight assignments to each of three synthetic accounts and 24 executor calls for Automatic, Least busy and Round Robin (sticky limit 20). It also checks equal timestamps, cancellation and reservation release. It needs no provider credentials.

The [December 22, 2026 loopback record](audit/2026-12-22-js-router.md#accounts-and-recording) documents the Bun 1.4.5 Automatic and Least busy runs. The separate [mixed JSON/SSE harness](../scripts/benchmark-sqlite-usage.mjs) checks pending work, per-account assignments, API key attribution, unique events and token totals in disposable SQLite. These are controlled checks, not predictions of the distribution or throughput of live traffic.
