# Technical changes in Kitsune Router 1.1.0

> **Later source, December 28, 2026:** [Current SQLite and queue measurements](audit/2026-12-28-upstream-reconciliation.md#verification).

> **After schema 5:** [1.1.2 removed the Node.js compatibility drivers](audit/2026-12-13-pure-bun.md#sqlite). The [upgrade sequence](MIGRATION.md#sqlite-schema-upgrades) adds pricing observations and a key index, then converts usage records and pending receipts to masked key identities. Keep the pre-upgrade backup and matching secrets for rollback.

## Storage and runtime

The production container starts Bun. The CLI prefers Bun when available. Bun opens local state through `bun:sqlite`, and the Node.js compatibility path retains its own drivers. Schema version 5 adds an index on `usageOutbox(acceptedAt)` for ordered processing and a partial index for failed attempts. Both indexes are additive. Upgrading an established database uses the existing verified backup path. Keep the same absolute data directory and installation secrets. [Installation](INSTALLATION.md) · [Migration](MIGRATION.md)

Each SQLite database file admits one active write transaction. WAL allows readers to continue during writes. Event IDs support retries, and processing commits history, daily totals, lifetime totals and removal from the durable queue in the same transaction.

Capacity tests report the admitted requests, overload responses, throughput, memory and reconciled usage records for each workload. [SQLite capacity measurements](audit/2026-12-04-native-sqlite-capacity.md)

## Routing and dependencies

- Cloudflare, Deno and Vercel relay templates stream requests and responses, propagate cancellations, respect provider throttles and preserve the representation of compressed and ranged responses. [Network workspace audit](audit/2026-12-03-network-workspace.md)
- The OpenCode CLI dashboard registers the main and explorer models for both supported configuration formats. Zen and Go use product-scoped metadata and quota handling. [OpenCode integration](INTEGRATIONS.md#opencode)
- The bundled catalog incorporates the December 3 models.dev observation and separately records provider-specific limits, prices and retirements. [Model inventory](audit/2026-12-03-model-inventory.md)
- Root, CLI, tests and GitBook dependencies were checked against their stable registry releases. The dependency review records changed packages, upstream notes and compatibility checks. [Dependency review](audit/2026-12-04-dependency-refresh.md)

## Configuration and console

The environment reference groups settings by where they take effect. Keep the same effective secrets and absolute data directory on upgrade. Terminal and dashboard logs redact credentials, honor the request log level and retain their sequence across reconnects. On headless Linux, an explicit noninteractive `--no-browser` start skips system tray setup. [Environment reference](../.env.example) · [Container configuration](../DOCKER.md)
