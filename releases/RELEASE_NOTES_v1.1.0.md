# Kitsune Router 1.1.0

> **Later source, December 28, 2026:** [SQLite and delivery checks](../docs/audit/2026-12-28-upstream-reconciliation.md#resource-measurements).

Kitsune Router 1.1.0 uses Bun for the production gateway and its built-in SQLite driver for local state. It also updates the provider catalog, streaming relays, OpenCode client support and usage accounting.

> **Upgrading from 1.1.0:** [1.1.1 introduced signed relay catalogs](RELEASE_NOTES_v1.1.1.md#upgrade-a-relay) without changing existing workers. The [1.1.2 launcher](../docs/INSTALLATION.md#launcher-112) requires Bun instead of the npm install procedure below. Before first start, stop all writers and back up the complete private state for the [schema 8 upgrade](../docs/MIGRATION.md#schema-8-client-keys-in-usage-records).

## What changed

- The usage writer drains pending events in indexed order. Existing databases receive the new indexes automatically. Usage history and aggregate accounting are committed together.
- A noninteractive Linux service can start the CLI with `--no-browser` on a host without a graphical display. The launcher prints its URL and skips tray setup. An explicit `--tray` still reports tray availability.
- The console applies redaction before writing to the terminal or publishing an entry to the dashboard. Reconnecting to the console stream preserves the log sequence.
- Managed Cloudflare, Deno and Vercel relays retain uploads, cancellations and rate-limit headers. OpenCode V1 and V2 can use Kitsune as a gateway. Credentials, quotas and the model's actual capabilities determine availability.
- Provider metadata now distinguishes context, input, output and cache limits and rates for each supported product. Historical pricing observations remain available for earlier requests.
- The dashboard and documentation use Next.js 16.5.0 and Lucide React 1.87.0. CI tests Bun 1.4.5 and Node.js 24.23.0.

## SQLite capacity

On Bun 1.4.5, the large-queue profile accepted 100,000 concurrently submitted small usage events without a retry. After shutdown and reopen, the database contained 100,000 distinct event IDs and the expected token totals. Durable admission p95 was 26.84 seconds. Projection completed in 48.45 seconds. These numbers describe the local database workload. The capacity report separately measures authenticated HTTP chat requests.

The default admission limits are 4,096 events and 16 MiB of serialized records per process. Operators can tune these limits for their workload and memory budget. [Workloads, configuration and measurements](https://github.com/ByKitsune/kitsune-router/blob/v1.1.0/docs/audit/2026-12-04-native-sqlite-capacity.md)

## Upgrade

Keep the same data directory, encryption keys and mounted volume. Stop existing writers and take a full backup before upgrading. The first start validates the database and applies the schema changes. To adopt the updated hosted relay template, create and test a new deployment before moving provider connections.

The CLI and container generate private installation secrets in the data directory. For an existing installation, retain its secrets when setting environment overrides. Source deployments can use the environment example to configure a private environment file. It describes the admission limits in events and bytes, the request log level and the shutdown deadline. [Environment example](https://github.com/ByKitsune/kitsune-router/blob/v1.1.0/.env.example)

Install the npm package with `npm install -g @bykitsune/router@1.1.0`. The Docker image for Linux amd64 is `ghcr.io/bykitsune/kitsune-router:1.1.0`. The installation guide covers npm lifecycle approvals and running the launcher with Bun. [Installation](https://github.com/ByKitsune/kitsune-router/blob/v1.1.0/docs/INSTALLATION.md) · [Docker](https://github.com/ByKitsune/kitsune-router/blob/v1.1.0/DOCKER.md)

[Technical changelog](https://github.com/ByKitsune/kitsune-router/blob/v1.1.0/docs/CHANGELOG_v1.1.0.md) · [Complete changelog](https://github.com/ByKitsune/kitsune-router/blob/v1.1.0/CHANGELOG.md) · [Model inventory](https://github.com/ByKitsune/kitsune-router/blob/v1.1.0/docs/audit/2026-12-03-model-inventory.md)
