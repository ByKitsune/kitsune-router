# Smart Routing

Kitsune Router routes to the models and accounts **you configure**. There is no mandatory subscription → cheap → free ladder, no preference for ByKitsune and no required ByKitsune account.

## Model and account selection

A direct model request stays on that route. A [combo](/en/features/combos/) chooses a model according to its strategy. The gateway then selects an eligible account **within that provider**. A direct model does not inherit a global chain of unrelated alternatives.

```text
Client requests my-route
  → configured member A → eligible account
  → eligible retry/fallback when permitted
  → configured member B, or a truthful terminal error
```

Create `my-route` with exact enabled models. Under **Settings → Routing Strategy → Account selection**, check the global strategy and the individual provider's override. **Automatic** favors fewer active requests, using priority and quota to break ties. **Least busy** rotates tied accounts even for serial traffic. **Session Sticky** favors conversation continuity; **Fill First** follows priority and quota order regardless of load. See [all strategies](https://github.com/ByKitsune/kitsune-router/blob/master/docs/LOAD-BALANCING.md).

A stream counts as active until completion or cancellation. Each worker tracks its own load. Independent requests can overlap; ordered fallback does not race several paid models. On current source, simultaneous refreshes for the same credentials and transport can share one operation without serializing unrelated accounts.

On post-1.1.2 source, **Session Sticky** uses the conversation identifier and eligible account IDs. Removing an unrelated account does not reshuffle the conversation. If the preferred account becomes unavailable, another eligible account can take over; the original can be selected again when it recovers. A conversation may change accounts once when you upgrade.

## Control new attempts

- **Routing Strategy → Chat attempt limits:** choose a provider or combo and set the maximum accounts per resolved model, an attempt window, or both. The tighter applicable rule wins, including in nested combos. The window governs new attempts and backoff; it does not cut off a running response. Skip transient retries on the same account for faster failover.
- **Post-1.1.2 source:** in **Providers → Edit Connection → Pause routing until**, set a future time in your local time zone. Clear it to resume early. A pause prevents new selections; it does not revoke work already sent. Disabled accounts, model cooldowns and [usage caps](/en/features/quota-tracking/) still apply.

On current source, filter or sort the provider's accounts to distinguish a manual pause, automatic cooldown and a hold requiring action. Shift-click or use Shift-Space to select a range in the displayed order. Bulk actions target eligible rows on the visible page only. Sorting by health does not change routing priority.

For direct chat requests, an operator can set `KITSUNE_ROUTER_POOL_WAIT_MS` to wait **once before the first send** for a known opening. The gateway rechecks eligibility after the wait. The limit is 30 seconds and 64 waiting requests per server; it never extends the attempt deadline or delays combo fallback or dashboard tests. The default is off. `KITSUNE_ROUTER_COMPUTED_COOLDOWN_MAX_MS` caps only calculated backoff, never a provider reset, billing restriction or account hold.

## Failure boundaries

- Honor `x-should-retry: false` and stop automatic retries. On current source, when confirmed usage limits block the whole eligible pool for more than five minutes, Chat, Responses and Messages return 429 with that header and no `Retry-After`. For ordinary throttling, honor `Retry-After` when supplied. A local backoff timer does not prove quota will be restored.
- Don't retry malformed requests, cancellations or policy refusals. A combo may try a different capable model for a destination-specific incompatibility without penalizing the current account.
- Partial output or incurred usage can mean a request already cost money. Check [request details](/en/troubleshooting/) before considering another submission.
- Routing does not bypass provider terms, regional restrictions, billing or entitlement. Multiple providers can all be unavailable.

Review [usage](/en/features/quota-tracking/) and the [architecture](https://github.com/ByKitsune/kitsune-router/blob/master/docs/ARCHITECTURE.md) for implementation details. Costs are estimates; retries can incur upstream usage. No zero-downtime, never-exceed-budget or fixed-savings guarantee is made.
