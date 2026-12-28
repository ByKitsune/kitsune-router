# Welcome to Kitsune Router

**Your models. Your routes.** Connect your coding tools and SDKs to one local gateway. Choose the upstream accounts, models and fallback order in the dashboard. [ByKitsune](https://bykitsune.com) maintains and sponsors Kitsune Router, but you don't need a ByKitsune account or a hosted API purchase. Requests still go to the upstreams you configure; local-first does not mean offline inference.

[Start with the published launcher](/en/getting-started/quick-start/) or [upgrade an existing installation](/en/getting-started/installation/). Both the launcher and source server require **Bun 1.4.4 or newer**.

## Official ByKitsune provider

The current source highlights ByKitsune as the primary official provider. That highlight doesn't connect an account or change routing priority. To use it, select **Providers → Connect ByKitsune**, add a key from [the ByKitsune key dashboard](https://bykitsune.com/dashboard?tab=keys), then select **Fetch Models**. The upstream uses `https://api.bykitsune.com/v1` with Bearer authentication. Give your tools the **gateway** URL and key, and choose a listed `bykitsune/<model-id>` route.

## Release status

[GitHub Release v1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) and [@bykitsune/router@1.1.2](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2) are published. [The changelog](/en/changelog/) separates that release from later changes on the JavaScript `master` branch. Those changes aren't a new package or deployment. Check the [container tag and digest](/en/deployment/cloud/) separately.

| Surface | Identity |
| --- | --- |
| Repository | [ByKitsune/kitsune-router](https://github.com/ByKitsune/kitsune-router) |
| npm registry package, installed with Bun | `@bykitsune/router` |
| Command | `kitsune-router` |
| Client provider key | `kitsunerouter` |
| Canonical image | `ghcr.io/bykitsune/kitsune-router` |

## What the gateway does

- Compatible Chat, Responses, Messages, Gemini and Ollama surfaces with route-specific translation limits. On current `master`, [Ollama Chat](/en/integration/other-tools/) uses `POST /v1/api/chat`, not the unversioned `/api/chat`.
- [Model combos](/en/features/combos/) choose routes. [Account selection](/en/features/smart-routing/) chooses an eligible connection for each route.
- Local SQLite configuration and usage, plus private secrets/auth/certificate state.
- Optional token-saving controls. Savings depend on workload, not a promised percentage.
- [Usage by gateway key](/en/features/quota-tracking/) lets you compare clients. On post-1.1.2 source, select a date range and a key ID without entering the key's secret. Estimates are not invoices, and unknown is not free.

No unlimited quota, free-forever upstream service, zero downtime or universal model entitlement is guaranteed. Provider terms, regions and prices remain applicable. Legacy cloud sync is removed; remote access is an operator-managed deployment, not a bundled hosted endpoint.

## Start here

- [Quick start](/en/getting-started/quick-start/) · [Installation](/en/getting-started/installation/)
- [Integrations](/en/integration/other-tools/) · [Combos](/en/features/combos/) · [Usage](/en/features/quota-tracking/)
- [Migration guide](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md) · [Operations](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md)

MIT licensed; upstream notices and ZenRouter/9Router contributor credit remain in the repository's [LICENSE](https://github.com/ByKitsune/kitsune-router/blob/master/LICENSE) and [README](https://github.com/ByKitsune/kitsune-router#maintainers-acknowledgments-and-license).
