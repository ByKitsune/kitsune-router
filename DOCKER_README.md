# Kitsune Router container

**Version 1.0.8 is published on npm, GitHub Release and canonical GHCR.** The
[publication receipt](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) records original-byte integrity, provenance and successful actual public-package
installation/runtime checks. GHCR publication/runtime verification is authenticated;
an anonymous pull grant returned HTTP 401, without establishing the visibility
setting. This patch fixes the managed-dependency retention issue recorded for
1.0.7 (`b7f77d07`). For npm 11.17, follow the [exact CLI lifecycle review guidance](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INSTALLATION.md#npm-1117-script-review).

**Your models. Your routes.** A provider-neutral, local-first AI gateway maintained and sponsored by [ByKitsune](https://bykitsune.com).

- Repository: [ByKitsune/kitsune-router](https://github.com/ByKitsune/kitsune-router)
- Canonical image target: **`ghcr.io/bykitsune/kitsune-router`**
- CLI package target: **`@bykitsune/router`**, command **`kitsune-router`**
- **Stable image:** `ghcr.io/bykitsune/kitsune-router:1.0.8`. Use it only after publication and registry readback are confirmed in the [publication receipt](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md). The receipt records version-specific digest, platform and access results; GitHub Release and npm have their own gates.
- **Historical 1.0.2 release status:** GHCR 1.0.2 is published from immutable runtime `65c8b97d783becab3f1e1210d2ab9ce67992e13b`; authenticated digest/provenance/SPDX readback and published-image smoke passed. The [package](https://github.com/orgs/ByKitsune/packages/container/package/kitsune-router) remains **private** at last read. The owner selected Public but has not confirmed completion; anonymous grants return HTTP 401. npm remains blocked, and Docker Hub is unverified.
- Publication platform: **linux/amd64 only**. The image supplies its own Node runtime; the launcher requires Node.js >=22.19.0.

`v1.0.1` stays at `745834026a5a9f55dffce40c0ad01bf3106e8237`. Its GHCR gate failed before login/push, so no canonical 1.0.1 image was published. npm's publish command failed with cause not yet known; public readback was HTTP 404 on 2026-10-27. `v1.0.0` stays at `390a65677c06a30084386d2a2adf8b0c48709281`, without npm/GHCR publication after its migration-test failure. Tags are not registry artifacts and will not be moved.

The 1.0.2 follow-up controls timestamp-sensitive cache tests and improves npm failure diagnostics without changing production priority ordering or fail-closed migration ownership checks. Bounded Linux evidence is not general non-root support; native Windows/macOS migration is unverified. Restricted operators must stop/back up state and keep it at explicit `DATA_DIR` without relocation, or seek privileged review—not ignore permission errors.

For published 1.0.8, use the access mode recorded in the [publication receipt](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) and set a strong `INITIAL_PASSWORD` in your private environment:

```bash
docker run -d --name kitsune-router \
  --platform linux/amd64 \
  -p 127.0.0.1:20128:20128 \
  -v kitsune-router-data:/app/data \
  -e DATA_DIR=/app/data -e INITIAL_PASSWORD \
  --restart unless-stopped \
  ghcr.io/bykitsune/kitsune-router:1.0.8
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

**Historical 1.0.2 verification:** Recovery `40485038668` published `1.0.2` and `latest` at index `sha256:7abd76eee998d516020cbe015e6989394085dbfc7c330559e945a2c21494d45b`. Independent published-image smoke passed all six path/secret-source restart scenarios, and private authorization applied at that readback. See the [Docker guide](https://github.com/ByKitsune/kitsune-router/blob/master/DOCKER.md) for digest pinning and [release evidence](https://github.com/ByKitsune/kitsune-router/blob/master/releases/RELEASE_NOTES_v1.0.2.md) for distinct artifact identities. At that readback, npm E403/token replacement remained unresolved; no production deployment or GitHub Release 1.0.2 was established. These observations do not determine 1.0.8 availability; use the current publication receipt above.

MIT licensed; upstream copyright notices remain in [LICENSE](https://github.com/ByKitsune/kitsune-router/blob/master/LICENSE).
