# Kitsune Router 1.1.1

> **Later source, December 28, 2026:** [Relay, retry and authorization boundaries](../docs/audit/2026-12-28-upstream-reconciliation.md#routing-and-retries).

Cloudflare, Deno and Vercel managed relays can now follow Kitsune's built-in provider endpoints. Automatic routing covers known service hosts, including separate inference and OAuth refresh endpoints. The gateway signs each catalog request, so future catalog changes can take effect when you upgrade the gateway.

## Upgrade a relay

1. Upgrade the gateway, preserving its data directory, volume and installation secrets.
2. Open **Dashboard → Proxy pools → Deploy relay**. Use a new deployment name and select **Provider catalog (automatic)**. Leave **Additional HTTPS origins** empty for built-in endpoints. Add up to 32 exact origins if you use tenant-specific or custom hosts. Select **Custom origins only** to supply the entire list yourself.
3. Run **Test proxy**, assign one provider connection to the new pool and check that connection with a model your account can use. Move the remaining connections after that check passes. Relays deployed with 1.1.0 retain their original destination lists.

The dashboard proxy test checks reachability and authentication between Kitsune and the relay. A successful OAuth refresh confirms that the refresh host is reachable. Kitsune reports a confirmed relay destination or authentication rejection as a routing error. For a bare HTTP 403, check deployment access and provider access. A Codex HTTP 400 explicitly saying the account does not support a model requires choosing an available model. [Relay operations](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/docs/OPERATIONS.md#network-workspace-and-managed-relays)

## Install

> **For 1.1.2**, use the [Bun launcher](../docs/INSTALLATION.md#launcher-112) rather than the 1.1.1 command below. Stop all writers and back up the full private data directory before the [usage-key migration](../docs/MIGRATION.md#schema-8-client-keys-in-usage-records). Changing relay deployments is a separate operation.

Use `npm install -g @bykitsune/router@1.1.1` or the Linux amd64 image `ghcr.io/bykitsune/kitsune-router:1.1.1`. The production container runs Bun and uses its built-in SQLite driver. [Installation](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/docs/INSTALLATION.md) · [Docker](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/DOCKER.md) · [Technical changelog](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/docs/CHANGELOG_v1.1.1.md)
