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

## Control new attempts

- **Routing Strategy → Chat attempt limits:** choose a provider or combo and set the maximum accounts per resolved model, an attempt window, or both. The tighter applicable rule wins, including in nested combos. The window governs new attempts and backoff; it does not cut off a running response. Skip transient retries on the same account for faster failover.
- **Post-1.1.2 source:** in **Providers → Edit Connection → Pause routing until**, set a future time in your local time zone. Clear it to resume early. A pause prevents new selections; it does not revoke work already sent. Disabled accounts, model cooldowns and [usage caps](/en/features/quota-tracking/) still apply.

## Failure boundaries

- Honor `Retry-After` when supplied. A provider reset and a local retry delay are different: a backoff timer does not prove quota will be restored.
- Don't retry malformed requests, cancellations or policy refusals. A combo may try a different capable model for a destination-specific incompatibility without penalizing the current account.
- Partial output or incurred usage can mean a request already cost money. Check [request details](/en/troubleshooting/) before considering another submission.
- Routing does not bypass provider terms, regional restrictions, billing or entitlement. Multiple providers can all be unavailable.

Review [usage](/en/features/quota-tracking/) and the [architecture](https://github.com/ByKitsune/kitsune-router/blob/master/docs/ARCHITECTURE.md) for implementation details. Costs are estimates; retries can incur upstream usage. No zero-downtime, never-exceed-budget or fixed-savings guarantee is made.
