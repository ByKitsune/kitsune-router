# Balancing concurrent provider requests

A combo chooses **which model to try**. Account selection chooses **which eligible connection** can serve that model. Neither choice grants quota, overrides a provider restriction or makes it safe to repeat a request.

[Published v1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) includes [attempt limits and usage caps](audit/2026-12-22-reliability.md). Timed pauses, equal-timestamp rotation, session ranking and the [pool recovery controls](audit/2026-12-28-upstream-reconciliation.md#routing-and-retries) below describe later changes on `master`.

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

Each attempt reserves its account before the next waiter for that provider chooses. Independent requests can overlap. Ordinary fallback never races the same paid request across accounts. A stream counts as **one** active request through completion, error or cancellation, regardless of token volume. A fallback releases the old reservation before selecting again. Chat, Responses, Messages, embeddings, [web search and fetch](WEB-SEARCH.md), image and video generation, speech and transcription share this scheduling mechanism where they select saved accounts. An asynchronous provider job can outlive its HTTP request.

- **Automatic** can repeatedly select the same idle account. Choose **Least busy** to spread serial traffic too. Neither writes `lastUsedAt` just for scheduling.
- **Round Robin** applies the sticky limit only among the least busy candidates. When eligible rows have equal `lastUsedAt` timestamps, the worker remembers its last selection and advances cyclically after the sticky limit. It does not invent future timestamps. With three equally idle accounts and a limit of two, the order can be A, A, B, B, C, C even within one millisecond.
- **Session Sticky** ranks eligible account IDs for the conversation, not their current list positions. Reordering accounts or removing a non-winner leaves the choice intact. If A becomes unavailable, the same conversation consistently picks the next eligible account; A can win again when it returns. Existing conversations can move once on upgrade. There is no saved per-session assignment.
- An explicit conversation or session ID takes precedence over a changing client request ID. Child agents are distinguished within their parent conversation. An agent name alone is not a conversation. Kiro requires explicit session evidence for continuity. These hints neither authenticate a caller nor guarantee a cache hit.
- On chat generation routes, an eligible `x-connection-id` preference or a permitted same-account retry takes precedence over balancing. If the preferred connection is ineligible, normal selection can proceed. **Edit Connection** offers a separate, potentially billable model test that requires the selected account and cannot fall back to a sibling or combo. A read-only credential or catalog check does not prove inference access.
- [In-flight counts and tie history](../src/sse/services/accountLoad.js) belong to one worker and reset on restart or database import. They are separate from recorded usage. Workers schedule independently. This is not a cluster-wide concurrency limit, an equal-token allocation or a client API key limit.

## Pause an account or reserve quota

**Providers → Edit Connection → Pause routing until** takes a future time in your browser's local time zone. Save to stop new selections, including preferred-account requests. Clear the field to resume early. Expiry lifts only the pause: it does not enable a disabled account, clear a restriction or cooldown, reset quota or revoke a request already sent. Hiding an account in Quota Tracker does not pause it.

The management API accepts `pausedUntil` in `PUT /api/providers/{connectionId}` as a future timestamp with an explicit time zone, or `null` to clear it. Omit the field to leave it alone. To avoid overwriting a concurrent edit, include the previous value as `expectedPausedUntil`. On 409, reload the connection and review the change.

| Control or observation | What it means for selection |
| --- | --- |
| Advisory quota ranking | Where enabled, the router can prefer more reported headroom and skip exhausted blocking windows. An unavailable advisory read alone does not disqualify an uncapped account or prove any quota remains. |
| **Account usage limits** on Codex and Claude Code | Set a 5-hour and/or weekly percentage **used**, above 0 and at most 100. Leave a window blank for no operator cap. At 70%, the account is skipped once reported usage reaches 70%, not when 70% remains. |
| Missing or ambiguous evidence for a configured cap | Skip that account even if advisory ranking is off. A stale reading, wrong workspace, missing window or conflicting counters cannot authorize it. A later fresh reading below every applicable cap can restore eligibility. |
| **Require Claude usage credits to be off** (`quotaCaps.requireExtraUsageOff: true`) | Claude OAuth only. Skip even a preferred account unless a fresh account reading explicitly says extra usage is disabled. A zero balance is not proof. Change billing in Claude; this check neither switches off credits nor guarantees that traffic is covered or free. |
| Provider quota or capacity | The provider enforces its own allowance. A local cap is checked before admission, not reserved upstream. Concurrent calls or delayed reports can cross it. Removing a local cap cannot restore an exhausted allowance. |

A capped selection requires a fresh observation. Concurrent selectors can share a matching in-flight read; one caller leaving does not cancel another's check. The quota check runs outside the provider selection lock, with up to four probes at a time and a 1.5-second wait budget. The selector checks current eligibility again after waiting. A configured five-hour cap cannot be verified from a weekly-only response. Codex review/Spark and Claude model-specific weekly windows apply only to the corresponding routes. [Quota rules](../src/sse/services/quotaAwareSelection.js) · [Cap examples and limits](audit/2026-12-22-reliability.md#per-account-usage-caps)

**Auto-ping is a separate opt-in, not a read-only quota check.** On Claude Code and Codex OAuth accounts it can send a small request after a qualifying reset or idle window. It consumes quota and cannot guarantee a new session. Codex checks the current account catalog, then verifies the idle window again before a single capped send. It does not spend a reset credit. A paused, held, disabled or ineligible account is not a substitute target. Hiding a row in Quota Tracker does not switch off Auto-ping.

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

For a request through `fast`, each resolved OpenAI model can use **one account slot** within **3 seconds**. Another model gets its own counter. Registered aliases, nested members and concurrent Fusion seats that resolve to the same destination share applicable counters. Rules under a declared provider alias can tighten, not reset, the canonical provider limit. Every matching provider and parent-combo rule must allow the next attempt. Each new client request starts fresh.

- The window starts when routing begins for that model. Selection, refresh and backoff can use up the window. It limits **new sends**, not an active response or stream. Exhaustion returns 503 `attempt_budget_exhausted` for that model; a configured combo may still advance. It is not a provider quota reset or a reason to mark an account unhealthy.
- A permitted immediate retry of the same account shares its slot. **Skip transient retries on the same account** (`retry: false`) disables those retries, not eligibility checks or a distinct account selection. The API can selectively disable retry for 500, 502, 503 or 504, for example `"retry": {"502": {"attempts": 0}}`. These rules cannot grant a retry.
- The [attempt budget](../open-sse/services/attemptBudget.js) applies to the chat pipeline, including translated Messages and Responses. It is not a cap on HTTP calls, generated tokens, charges or separate web and media operations.

Two optional [server settings](../.env.example) control waits. Both are off with `0` or when unset:

- `KITSUNE_ROUTER_COMPUTED_COOLDOWN_MAX_MS` caps **calculated** transient and quota backoff. A positive ceiling has a one-second minimum. It cannot shorten an explicit provider deadline, billing restriction, pause or sign-in requirement.
- `KITSUNE_ROUTER_POOL_WAIT_MS` allows a direct chat request to wait **once before its first send** for a known quota or capacity opening. At most 64 requests per process can wait, for at most 30 seconds each and only within the remaining attempt window. The wait releases the selector, observes cancellation and ends with a fresh eligibility check. It does not delay combo fallback or a dashboard probe, and cannot repeat a rejected submission.

**Read the pool deadline, not the last account's error.** For each otherwise eligible account, the latest applicable block wins. The earliest of those openings is the pool's first known opportunity. For example, if A's five-hour cap resets in one minute but its weekly block lasts an hour, and B's only block ends in four minutes, the pool can report four minutes. Disabled, held or model-ineligible accounts cannot supply an earlier opening.

If every effective blocker is a **confirmed provider usage limit** and the first reset is **more than five minutes** away, the final Chat, Responses or Messages error is HTTP 429 with `retryable: false`, `x-should-retry: false`, `resets_at` and `resets_in_seconds`, without `Retry-After`. The reset is information, not an instruction to replay. At five minutes or less the normal countdown can apply. A long generic throttle, local cap, capacity problem or mixed evidence alone does not trigger that terminal rule. An independent provider veto always wins.

## Combo policy and terminal failures

**Combo Round Robin** and **Combo Sticky Limit** change which member starts, independently of account rotation. A per-combo strategy overrides the global choice. Ordinary fallback is sequential. For chat, combinations that preserve the input media take priority across nested branches. Tool and search support also affect ordering. Round Robin rotates the best matching group for the request's capabilities, not every incompatible member.

**Edit the route, not just the list.** Moving saved combos on the dashboard changes display order in this browser only. In the combo editor, select one or several model occurrences and move them to a one-based final position. Relative order and duplicates are retained. Save the draft to change ordered fallback. **Group selected** creates an unsaved parent with live references to the selected combos, not copies of their models or strategies.

For conditional API edits, read `GET /api/combos/{id}` and send `encodeURIComponent(updatedAt)` from the reviewed row as `x-kitsune-router-combo-updated-at` on `PUT` or `DELETE`. Dashboard and CLI supply it; omitting it cannot protect an older draft. A rename updates parent references and matching routing settings in the same transaction. On 409, reload and review the changed route or conflicting settings; remove parent, judge or capacity references before deleting a combo still in use.

**Fusion** can incur multiple charges. Nested panels share at most four concurrent panel calls per request. Panel calls ask for non-streaming answers without client tools. The judge receives answers in panel order, not arrival order. Even a lone surviving answer may need a separate final turn for the caller's streaming or tool contract. Cancellation, a terminal failure, the panel deadline or the grace period after quorum can stop queued calls. A failed judge or uncertain panel delivery cannot authorize an outer combo to repeat the panel. [Combo handling](../open-sse/services/combo.js)

| What happened | Routing and operator action |
| --- | --- |
| A model cannot accept the context, media or parameter | A recognized destination-specific incompatibility can advance to a compatible combo member without cooling healthy accounts. Correct an ordinary invalid request instead of retrying it. |
| An eligible route is temporarily unavailable | A confirmed uncharged availability failure can allow another eligible account or member within policy. A transient 500/502/503/504 without a deadline or veto may get one immediate retry at the chat account-selection layer. A response-header timeout after upload is not a failed dial. Respect `Retry-After` when present. |
| No selectable account | Chat can return 429 for measured exhaustion or reached caps. Unverifiable caps, unavailable capacity or mixed quota and capacity can return 503. A missing reset time is not evidence of an immediate reset. A local wait or pause is not a provider quota measurement. |
| The provider refuses a client, region, prompt or policy | Stop. Do not change identity, proxy or combo to repeat the refusal. A request-only denial or intermediary challenge is not evidence of an account suspension. |
| A saved connection shows `needs_reauth` | Reauthorize the matching account with a genuinely new grant. Resubmitting the rejected credential or toggling the connection does not repair it. Manual disablement, pauses, model selections, caps, proxy rules and unrelated deadlines survive reconnect. |
| A saved connection shows `restricted` | Resolve the confirmed suspension, verification requirement or organization policy with the provider. It takes precedence over a sign-in error. Neither token refresh nor a new login clears the hold. |
| Delivery or accounting is uncertain | Honor `x-should-retry: false`. Cancellation, accepted work, partial output, tool calls, incurred usage or `usage_acceptance_failed` forbid automatic replay. A stream can fail after HTTP 200. Keep the request ID and check provider history and local usage before taking further action. |

**Account health is separate from retry permission.** A 403 alone does not identify a ban. A Codex plan lacking one model can affect preference for that workspace and model without marking the account unhealthy. A confirmed Claude Code rejection of a shared five-hour or weekly window applies across models through the latest applicable reset, even when replay is forbidden. An overage-only rejection can instead cool one model. A long-context extra-usage requirement ends that request; a third-party usage notice proves neither exhaustion nor permission to spend.

For Antigravity and Gemini CLI, third-party OAuth can result in **suspension or a permanent ban** and requires [explicit server opt-in](audit/2026-12-22-js-router.md#google-oauth-risk). A failed project, tier or model check cannot authorize a different identity. Check restrictions directly with the provider. [Provider access decisions](OPERATIONS.md#provider-access-decisions)

**Streaming and accounting.** Optional `KITSUNE_ROUTER_STREAM_PREFLIGHT_MS` (off by default, maximum 1,000 ms) inspects a bounded prefix of upstream Chat or Google SSE before sending HTTP 200. A clean, uncharged empty terminator or a confirmed retryable rejection may permit fallback. Silence, a truncated body or the end of the inspection window does not. After handoff, a failure ends that stream. The router accepts observed usage under one event ID per incurred attempt before reporting terminal success. History can lag acceptance; a missing count is not a measured zero. [Per-key usage reports](OPERATIONS.md#per-key-usage-reports)

A late response must not clear a newer restriction or mark a replacement credential unhealthy. Check the exact model, account pause, quota window and connection status before changing the strategy. For a routed request, correlate the request ID, attempts and combo path in Console or Usage → Details when enabled. [Optional route headers](OPERATIONS.md#opt-in-route-headers) disclose routing names and do not count every internal HTTP exchange.

## Reproduce the burst check

From a source checkout with [test dependencies](../tests/README.md) installed, run:

```sh
bun run test tests/unit/account-load-balancing.test.js
```

The [local fixture](../tests/unit/account-load-balancing.test.js) holds headers until 24 requests overlap. It expects eight assignments to each of three synthetic accounts and 24 executor calls for Automatic, Least busy and Round Robin (sticky limit 20). It also checks equal timestamps, cancellation and reservation release. It needs no provider credentials.

The [December 22, 2026 loopback record](audit/2026-12-22-js-router.md#accounts-and-recording) documents the Bun 1.4.5 Automatic and Least busy runs. The separate [mixed JSON/SSE harness](../scripts/benchmark-sqlite-usage.mjs) checks pending work, per-account assignments, API key attribution, unique events and token totals in disposable SQLite. These are controlled checks, not predictions of the distribution or throughput of live traffic.
