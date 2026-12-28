# Kitsune Router product context

**Document version:** v4

## Product overview
Kitsune Router is a self-hosted, provider-neutral AI gateway and dashboard maintained and sponsored by [ByKitsune](https://bykitsune.com/). Connect a coding tool to one local gateway, choose eligible accounts and models, and review usage by route. The operator controls fallback order.

**Local-first** describes where the gateway manages configuration, credentials and usage. Requests, including tool results and attachments, can reach the selected upstreams and enabled external services. There is no automatic cloud sync. Do not promise offline operation or that all data stays on the device.

The software is [MIT licensed](../LICENSE). Infrastructure costs, upstream terms, account access, quotas and charges are separate. The provider library highlights ByKitsune's optional hosted API (`https://api.bykitsune.com/v1`) and links to [account and key management](https://bykitsune.com/dashboard?tab=keys). No ByKitsune account or purchase is required to use the gateway.

## Audience and use cases
- Developers connecting [Codex CLI, Claude Code and other clients](../docs/INTEGRATIONS.md) to supported providers.
- Operators managing local credentials, routing, fallback and usage in one place.
- Existing ZenRouter or 9Router users planning a [verified migration](../docs/MIGRATION.md) with a private backup and rollback path.

## Positioning and voice
- Product name: **Kitsune Router**; organization: **ByKitsune**.
- Tagline: **Your models. Your routes.**
- Technical description: **A provider-neutral AI gateway.**
- Plain, specific, developer-friendly language. Describe supported behavior and its limits.
- Do not promise unlimited/free provider access, zero downtime, universal compatibility, guaranteed savings, or provider endorsement.
- ByKitsune is the official provider highlighted in the library. Visual prominence does not connect accounts or change routing, pricing, account order or defaults.

### Claims to check before publishing

- **Compatibility:** name the client endpoint, provider, service and model. Codex CLI uses Responses (`/v1/responses`); Claude Code uses Messages (`/v1/messages`). The gateway translates supported formats, not every tool, media type or option. A catalog entry is not proof of access.
- **Account safety:** Google may suspend or permanently ban an account for third-party use of Antigravity or Gemini CLI OAuth. Both profiles are off by default and require [explicit operator opt-in](../docs/audit/2026-12-22-js-router.md#google-oauth-risk). Consent is not provider authorization. Never promote fallback as a way around any provider's restrictions.
- **Usage:** distinguish provider-reported counts, local estimates and partial reports. A reported total does not prove an input/output split. Show unpriced requests alongside any known subtotal. Codex and Claude Code API-equivalent estimates are optional comparisons, not subscription invoices or guaranteed savings.

- **Issue counts:** use the [disposition rules](../docs/audit/2026-12-28-upstream-reconciliation.md#scope-and-counts). Say which Kitsune behavior changed. Do not turn matching reports, existing support or partial coverage into counts of bugs eliminated or tickets closed upstream.
- **Speed:** compare like-for-like local workloads. A warm catalog read is not cold discovery, and a simulated streaming fixture does not measure the provider's response time. Parallel discovery does not mean racing paid requests.

## Identity targets
- [GitHub repository](https://github.com/ByKitsune/kitsune-router) · [published release v1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2).
- [npm registry package `@bykitsune/router@1.1.2`](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2); executable: `kitsune-router`. Use [Bun ≥1.4.4 for installation and runtime](../docs/INSTALLATION.md).
- Canonical container: `ghcr.io/bykitsune/kitsune-router`. Confirm the requested tag, digest and pull access separately.
- Private packages: `kitsune-router-app`, `kitsune-router-docs`, `kitsune-router-tests`.
- Default data directory: `~/.kitsune-router` / `%APPDATA%/kitsune-router`.
- Environment prefix: `KITSUNE_ROUTER_`; HTTP header prefix: `x-kitsune-router-`.
- Client provider identifier: `kitsunerouter`. It is neither the executable nor the secret gateway API key. Use the local gateway on port `20128`, not the sponsor's hosted API, in gateway setup examples.

## Evidence and constraints
- Distinguish the published launcher from the later JavaScript source on `master`. For example, identify the source commit when demonstrating timed connection pauses or following a request ID from Console log to Usage. Do not attribute them to the published 1.1.2 package.
- Use the [brand guide](../docs/BRAND.md) and [screenshot inventory](../images/README.md). Label synthetic data and local demonstrations; neither establishes live provider performance.
- Existing upstream attributions, copyright notices, historical release names, signed provider identities, and evidence paths are historical facts; do not erase or falsify them.
- Database migration must preserve runtime secrets, machine identity, auth keys, certificates, configuration and usage. Never test against production state.
- Name lookups establish only a point-in-time absence of public listings, not legal clearance or reservation.

## Changelog
- v4 — Added evidence rules for tracker counts and performance comparisons.
- v3 — Distinguished the published Bun launcher from later source and clarified provider access, privacy and usage claims.
- v2 (2026-10-31) — Aligned current positioning with the user-approved official ByKitsune provider highlight while preserving operator-controlled routing.
- v1 (2026-10-27) — Recorded the user-approved product/organization names and neutral positioning; technical names remain subject to registration checks.
