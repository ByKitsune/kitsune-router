# Kitsune Router container

Version 1.1.1 runs the production gateway on Bun with native SQLite. New managed relays can follow the gateway’s built-in provider endpoint catalog. [1.1.1 release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1)

**Your models. Your routes.** A provider-neutral, local-first AI gateway maintained and sponsored by [ByKitsune](https://bykitsune.com).

## Run the image

The image targets Linux amd64 and includes Bun. Use the versioned image for installation. Its OCI manifest provides the immutable digest. [Image access and digest inspection](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/DOCKER.md#run-111)

Set the initial dashboard password in the invoking environment before starting the gateway.

```bash
docker run -d --name kitsune-router \
  --platform linux/amd64 \
  -p 127.0.0.1:20128:20128 \
  -v kitsune-router-data:/app/data \
  -e DATA_DIR=/app/data -e INITIAL_PASSWORD \
  --stop-timeout 20 \
  --restart unless-stopped \
  ghcr.io/bykitsune/kitsune-router:1.1.1
```

Open `http://localhost:20128/dashboard`, connect your chosen provider, create/copy a gateway API key, and use `http://localhost:20128/v1` in clients. No ByKitsune account, paid hosted service or prescribed provider order is required. Upstream account terms, costs, quotas and availability still apply.

## Persistent storage and migration

**Mount the effective `DATA_DIR`**, `/app/data` by default. Preserve SQLite configuration/usage at `db/data.sqlite` **and** canonical `secrets.json` (private, mode 0600), legacy `secrets.env` when present, `machine-id`, `auth/` and optional `mitm/` state. Stop the gateway/helpers and back up the whole directory privately before upgrades. Do not copy a live SQLite database, replace a volume with a new empty one, or delete trusted roots because of their old subject names.

The default container command preloads the CLI's shared resolver after dropping privileges. Each of the three runtime secrets independently uses a valid explicit environment override, otherwise matching persisted JSON/legacy-env values, otherwise a newly generated value. Legacy env files are parsed as literal data, never executed, and retained unchanged. Conflicting or invalid persisted keys stop startup unless the operator explicitly overrides that key; overrides do not rewrite existing stored values. All three keys require at least 32 characters; shorter historical values require deliberate review, not automatic rotation. See the Docker guide for supported literal syntax and reconciliation.

An explicit mounted `DATA_DIR` stays authoritative. Local automatic discovery from `~/.zenrouter` or `~/.9router` does not relocate a container volume. Use `kitsunerouter` for new client provider keys, `KITSUNE_ROUTER_*` for project-specific environment settings and `x-kitsune-router-*` for extension headers. Standard `/v1/*` and port 20128 remain unchanged.

The checkout's `start.sh` mounts its selected volume at the exact resolved absolute container `DATA_DIR`: exported environment first, then the selected Docker env file, then `/app/data`. Values are not shell-evaluated. Invalid targets are rejected before stopping the current container. Retain the existing volume name when upgrading; a renamed volume is empty state, not a migration.

Compose and `start.sh` bind the gateway to loopback by default. The update script retains the previous container until the replacement passes its health check. A failed update keeps the previous container stopped if SQLite changed or the readback is inconclusive. The Docker guide covers rollback and the optional Headroom profile.

Read the [migration guide](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md) and [Docker guide](https://github.com/ByKitsune/kitsune-router/blob/master/DOCKER.md). Historical 0.x images/packages retain their original names and provenance; they were not published as Kitsune Router 0.x.

## Security and verification limits

Use authenticated HTTPS for remote access, keep secrets out of source/logs and choose a strong initial password. Compression has no guaranteed savings; estimates are not invoices; synthetic tests do not establish entitlement or live availability.

The environment reference covers runtime configuration, native SQLite and deployment settings. The publication record contains the archived digests and access checks for previous versions. [Environment reference](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/.env.example) · [Publication history](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md)

MIT licensed; upstream copyright notices remain in [LICENSE](https://github.com/ByKitsune/kitsune-router/blob/master/LICENSE).
