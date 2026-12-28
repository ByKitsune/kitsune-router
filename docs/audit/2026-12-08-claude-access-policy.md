# Claude OAuth access decisions

> **Later source, December 28, 2026:** [Claude shared limits and credits](2026-12-28-upstream-reconciliation.md#routing-and-retries).

> For operator action on a hold, an organization policy or a rejected grant, use [access restrictions](../OPERATIONS.md#provider-access-decisions). Ordinary quota exhaustion does not authorize a new sign-in.

CLIProxyAPI has recorded structured OAuth refresh errors for a Claude account on hold. Kitsune recognizes HTTP 400 `invalid_grant` with the exact hold reason or the official restricted-account URL. It stops use of that credential and stores a fixed diagnostic. Editing the connection or receiving an older successful response cannot reopen it. Resolve an account hold or an organization access restriction with Anthropic. [CLIProxyAPI #8797](https://github.com/router-for-me/CLIProxyAPI/issues/8797) · [Pinned implementation](https://github.com/router-for-me/CLIProxyAPI/commit/e171b9ec8d62b6053ab682a572f62e6772b28faf)

The exact Claude OAuth `403 Request not allowed` response ends the current request and gives the connection a short cooldown. It skips token refresh and model or account fallback for that request. A generic permission response cannot establish an account hold. Explicitly expired, revoked, or reused refresh grants require a fresh sign-in through the existing provider authorization flow. An ordinary access-token 401 can still attempt refresh once. [OmniRoute #12859](https://github.com/cheaper-inference/OmniRoute/issues/12859) · [Pinned refresh change](https://github.com/cheaper-inference/OmniRoute/commit/95248b1b1113fa43c16c94fe99c7d13ed3171fcf)

A quota probe that confirms an account or organization restriction stops the current request before inference. A request-specific refusal on the usage endpoint only leaves its quota unknown.

9Router's reconnect change is a reference for operator-initiated OAuth recovery. In Kitsune the existing OAuth entry point starts a fresh provider authorization, and the previous restricted record stays disabled. All checks use synthetic responses. [9Router reconnect](https://github.com/decolua/9router/commit/84b88962266cd41f7fe8dd3bad2b1c7d53662c63) · [Anthropic error types](https://platform.claude.com/docs/en/api/errors#http-errors)
