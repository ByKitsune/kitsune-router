# Subscription and OAuth Providers

Kitsune Router can connect supported OAuth/subscription-backed providers alongside API-key and local-compatible services. Subscription is a connection/billing category, not a mandatory first routing tier.

## Before using Google OAuth

**Google may suspend access or permanently ban an account** for Gemini CLI or Antigravity OAuth through a third-party gateway. Both profiles are off by default. Gemini API keys and Vertex AI use separate authorization.

Only an operator who accepts that risk should set `KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED` to `gemini-cli`, `antigravity` or `antigravity,gemini-cli` in the server launch environment and restart. This applies to **all saved and new accounts** on the selected profiles. An imported `DATA_DIR/.env` cannot grant consent. Read the [risk and provider policy notes](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-22-js-router.md#google-oauth-risk) first.

This is your risk decision, not Google's permission. On post-1.1.2 source, Code Assist still requires the appropriate OAuth scope, an authorized tier and a matching provider-issued project. Reading a catalog does not enroll an account. If Google requires verification or restricts the account, stop and resolve it with Google. Reconnecting does not clear a confirmed restriction. A refusal for one model alone is not proof of a ban. [Google authorization checks](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-28-upstream-reconciliation.md#google-authorization)

## Connect an account

1. Open Providers in `http://localhost:20128/dashboard`.
2. Choose the actual supported product (for example Codex, Claude Code, Gemini CLI or Copilot) and follow its OAuth/device flow.
3. Check account status and the models available to that account or workspace. Reauthorize confirmed invalid or revoked credentials. A failed quota read or temporary throttle is not proof that sign-in expired.
4. Add a direct route or combo in your chosen order and use a **gateway key** in clients, not the upstream refresh token.

Product plans and transports differ. A public API subscription, coding-plan allowance and IDE entitlement are not interchangeable. No fixed monthly quotas/prices or universal model access are asserted here. Confirm the provider's current terms, region, plan and automation permissions before use. Routing does not create entitlement or evade limits.

## Quotas and cost

For Codex and Claude Code, **Edit Connection → Account usage limits** can reserve part of the five-hour or weekly allowance. A capped account is skipped if its usage cannot be verified. On post-1.1.2 source, **Pause routing until** stops new selections until a local time without disabling the account or cancelling requests already sent. [Quota and reset guidance](/en/features/quota-tracking/)

For a Claude OAuth connection on current source, select **Require Claude usage credits to be off** to skip that account unless a fresh check explicitly reports extra usage disabled. Change billing in Claude itself. This option does not turn off credits, authorize third-party traffic or guarantee zero charges.

Check which limit Claude reported. A confirmed shared five-hour or weekly limit can block several models. An overage-only refusal for one model does not establish that the entire subscription is exhausted.

Fast/Ultrafast selection is separate from reasoning and may consume more allowance. Optional USD API equivalents compare token costs; they do not measure a subscription bill or remaining credits.

No ByKitsune account or hosted purchase is required, and no sponsor is automatically prioritized. [API-key providers](/en/providers/cheap/) and [free/local options](/en/providers/free/) can be ordered as you choose. Preserve OAuth/secrets during [migration](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md); not all locally stored credentials are guaranteed encrypted at rest.
