# Welcome to Kitsune Router

**Kitsune Router 1.1.1**. Check the release tag, the exact npm package and the versioned image before installation. [GitHub Release v1.1.1](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1) · [@bykitsune/router@1.1.1](https://www.npmjs.com/package/@bykitsune/router/v/1.1.1) · [`ghcr.io/bykitsune/kitsune-router:1.1.1`](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/DOCKER.md)

**Your models. Your routes.** A provider-neutral, local-first AI gateway maintained and sponsored by [ByKitsune](https://bykitsune.com). Choose your own upstream accounts, models and fallback order. No ByKitsune account or hosted API purchase is required. Requests still go to the upstreams you configure; local-first does not mean offline inference.

## Official ByKitsune provider

ByKitsune is highlighted as the primary official provider. In **Providers**, select **Connect ByKitsune**, add a key from [the ByKitsune key dashboard](https://bykitsune.com/dashboard?tab=keys), then select **Fetch Models**. The API base URL is `https://api.bykitsune.com/v1` with Bearer authentication; use the discovered `bykitsune/<model-id>` routes. Accounts and routing order remain your choice.

This integration describes the current source checkout.

## Release status

[Changes in 1.1.1](/en/changelog/)

| Surface | Identity |
| --- | --- |
| Repository | [ByKitsune/kitsune-router](https://github.com/ByKitsune/kitsune-router) |
| npm | `@bykitsune/router` |
| Command | `kitsune-router` |
| Client provider key | `kitsunerouter` |
| Canonical image | `ghcr.io/bykitsune/kitsune-router` |

## What the gateway does

- Compatible Chat, Responses, Messages, Gemini and Ollama surfaces with route-specific translation limits.
- Configurable model combos and account fallback, with cancellation, quota/reset and error handling.
- Local SQLite configuration and usage, plus private secrets/auth/certificate state.
- Optional token-saving controls. Savings depend on workload, not a promised percentage.
- Usage and known/unknown cost visibility. Estimates are not invoices, and unknown is not free.

No unlimited quota, free-forever upstream service, zero downtime or universal model entitlement is guaranteed. Provider terms, regions and prices remain applicable. Legacy cloud sync is removed; remote access is an operator-managed deployment, not a bundled hosted endpoint.

## Start here

- [Quick start](/en/getting-started/quick-start/) · [Installation](/en/getting-started/installation/)
- [Integrations](/en/integration/other-tools/) · [Combos](/en/features/combos/) · [Usage](/en/features/quota-tracking/)
- [Migration guide](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md) · [Operations](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md)

MIT licensed; upstream notices and ZenRouter/9Router contributor credit remain in the repository's [LICENSE](https://github.com/ByKitsune/kitsune-router/blob/master/LICENSE) and [README](https://github.com/ByKitsune/kitsune-router#maintainers-acknowledgments-and-license).
