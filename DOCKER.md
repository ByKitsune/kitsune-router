# Kitsune Router on Docker

**Your models. Your routes.** Maintained and sponsored by [ByKitsune](https://bykitsune.com).

The 1.1.0 image runs Bun and native SQLite on linux/amd64. [1.1.0 release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.0)

### Historical 1.0.8 publication

**Published version 1.0.8:** `ghcr.io/bykitsune/kitsune-router:1.0.8`,
**linux/amd64** only. Authenticated publication, default/custom-data entrypoint
runtime and latest promotion pass. The [publication receipt](docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md)
records source/provenance and the exact digest below. An anonymous pull grant
returned HTTP 401 at 20:02 UTC; this does not establish the package visibility
setting. Use authorized registry access; Docker Hub remains unverified and optional.

### Published 1.0.7 and installer limitation

**Published 1.0.7 and known installer issue.** npm, canonical GHCR and GitHub
Release published immutable `b7f77d07`; original bytes/assets remain unchanged.
Sequential SQLite/tray `--no-save` installs prune siblings. The contained offline
CLI did not reach health in 30 seconds during synchronous self-heal; its final
driver/outcome was not observed, so a hard database failure is not established.
The successful Docker entrypoint smoke is a separate path. See the publication
receipt for cryptographic, runtime, access and cancellation-race evidence.

The 1.0.7 Docker workflow **42076884964** passed authenticated source/provenance,
actual default/custom-data runtime and latest promotion. Anonymous pull-grant
readback returned HTTP 401; it does not establish a visibility setting or workflow
write failure. This image result does not certify the distinct CLI installer.

### Historical 1.0.2 distribution record

**`ghcr.io/bykitsune/kitsune-router:1.0.2` was published privately.** Recovery `40485038668` used tooling `802c61bf` to build immutable runtime `65c8b97d783becab3f1e1210d2ab9ce67992e13b`; build/push, revision labels, SLSA v1/SPDX, `latest` promotion, independent authenticated readback and published-image smoke passed. At that readback, `1.0.2` and `latest` resolved to index **`sha256:7abd76eee998d516020cbe015e6989394085dbfc7c330559e945a2c21494d45b`**. The [package](https://github.com/orgs/ByKitsune/packages/container/package/kitsune-router) was private and anonymous grants returned HTTP 401. These historical results do not determine 1.0.7 visibility. See [1.0.2 evidence](docs/CHANGELOG_v1.0.2.md).

`v1.0.1` remains at `745834026a5a9f55dffce40c0ad01bf3106e8237`: its GHCR exact-source gate failed before login/push, so **no canonical GHCR 1.0.1 image was published**. npm's publish command also failed; its cause is not yet known. `v1.0.0` stays at `390a65677c06a30084386d2a2adf8b0c48709281`, without npm/GHCR publication after the ownership-test failure. Neither tag moves. See [1.0.2 notes](releases/RELEASE_NOTES_v1.0.2.md) for the deterministic test/diagnostic follow-up; production ordering and fail-closed ownership checks are unchanged.

## Run 1.1.0

Set `INITIAL_PASSWORD` in the invoking environment. Keep the same volume and effective data directory when upgrading.

```bash
docker run -d --name kitsune-router \
  --platform linux/amd64 \
  -p 127.0.0.1:20128:20128 \
  -v kitsune-router-data:/app/data \
  -e DATA_DIR=/app/data \
  -e INITIAL_PASSWORD \
  --restart unless-stopped \
  ghcr.io/bykitsune/kitsune-router:1.1.0
```

Using the registry access confirmed for your account, inspect the versioned image:

```bash
docker buildx imagetools inspect ghcr.io/bykitsune/kitsune-router:1.1.0
```

Use the digest returned by the inspection command to pin the 1.1.0 image.

### Historical 1.0.8 digest

The verified **1.0.8** index digest is:

```text
ghcr.io/bykitsune/kitsune-router@sha256:b2d6206350b38c3ffb568b470640d57c740222a413e9e72f3b010a416c90cf5d
```

Both actual default/custom-data entrypoint cases pass on Node 22.23.4 as UID 1000:
health/login/1,082 models, retained session/key/secret bytes and 0600 modes, graceful
exit 0 and cleanup, with zero runtime warnings/errors. Authenticated SLSA/SPDX
gates pass; independent OCI/source/hash parsing is separate from raw attached
predicates, which were not independently available. See the versioned receipt
before using the image.

### Historical 1.0.7 digest and authenticated runtime

The following is the verified **1.0.7** reference, not a 1.0.8 pin. Use the
[publication receipt](docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md)
to check source/provenance evidence when inspecting the historical image:

```text
ghcr.io/bykitsune/kitsune-router@sha256:f355a82c6a4978f78df82e981af7a511b5bfe4ad01d9314e86172b8c589d450d
```

The authenticated Actions receipt has SHA-256
`649dcf31dd39d0816da9661aefaf79a03dcb0cf03b645183102be0d4d40a765b`.
Its real default/custom-data entrypoint cases pass on Node 22.23.4 with
health/authentication/catalog, restart/session/API-key/secret persistence and
0600 database/secret modes. The anonymous HTTP 401 observation and independent raw-attestation readback
remain separate from authenticated runtime proof. The historical 1.0.2 digest above is not a 1.0.7 pin.

Digest pinning does not bypass private-package authorization. Dashboard: `http://localhost:20128/dashboard`. Client API base: `http://localhost:20128/v1`. Loopback publishing is intentional; use authenticated HTTPS and a reviewed reverse proxy for remote access. The gateway does not require a ByKitsune account or prescribe a provider; GHCR download authorization, when required, is separate.

### Compose 1.1.0

```yaml
services:
  kitsune-router:
    image: ghcr.io/bykitsune/kitsune-router:1.1.0
    platform: linux/amd64
    restart: unless-stopped
    ports:
      - "127.0.0.1:20128:20128"
    volumes:
      - ./data:/app/data
    environment:
      DATA_DIR: /app/data
      PORT: "20128"
      INITIAL_PASSWORD: ${INITIAL_PASSWORD:?Set a strong dashboard password}
```

## Keep all persistent state

The image defaults to `DATA_DIR=/app/data`. Mount the **effective `DATA_DIR`**, including a supported custom absolute path; a mount at `/root/.kitsune-router` only works if that is also the explicitly selected `DATA_DIR`. Do not create a separate usage volume. Active configuration and usage share SQLite at `db/data.sqlite`; secrets and auth files are also needed (default layout below):

```text
/app/data/
├── db/data.sqlite
├── secrets.json          # canonical runtime secrets; private, mode 0600
├── secrets.env           # legacy Docker secrets, when present; retained unchanged
├── machine-id
├── auth/                 # installation keys, when present
└── mitm/                 # optional certificate/private-key state
```

Stop the service and its helpers before taking a private full-directory backup. A database-only export is not a credential/certificate backup. Never copy a live SQLite file with ordinary file copying. Do not expose state through a web directory or commit it.

When moving from ZenRouter/9Router, **keep the existing volume and explicit `DATA_DIR`**. Host-side automatic discovery cannot see a legacy directory that is not mounted. Renaming a Compose volume creates new state; it does not migrate it. Existing crypto salts and trusted certificate roots must remain usable. See [MIGRATION.md](docs/MIGRATION.md).

If restricted Linux process visibility prevents ownership verification, do not bypass the denial. Stop/back up the source, retain the old state in place via explicit `DATA_DIR` and its matching mount, or obtain privileged review. The test harness change does not grant general non-root relocation permission.

### Runtime secrets across CLI and container upgrades

The default container command uses the CLI's shared secret resolver **after dropping privileges**, before loading the application. It resolves `JWT_SECRET`, `API_KEY_SECRET` and `MACHINE_ID_SALT` independently: a valid explicit environment value wins; otherwise existing `secrets.json` and legacy `secrets.env` must agree for that key. Only missing keys are generated. A valid explicit JWT does not skip the other two keys.

Legacy `secrets.env` is parsed as data, never sourced or executed. It accepts only the three known keys with literal assignments (optionally simple quotes), blank lines and full-line comments; it does not expand variables or run commands. Existing valid legacy values are imported into canonical `secrets.json` under the shared startup lock, using a durable private write. Legacy bytes and existing JSON key values are retained; a complete JSON file is not rewritten. Keep **both** files in backups while the legacy file exists.

Malformed documents, invalid persisted values, or differing persisted values fail closed. A valid explicit override may resolve an invalid/conflicting **individual key**, but does not rewrite that original key; keep supplying the override until you deliberately reconcile the private files. Unknown keys or malformed file structure require local review. The minimum is 32 characters for all three keys; older Docker-generated 64-character values are supported. A shorter historical API secret or machine salt is not silently replaced—review it deliberately before starting. Do not post either secret file or its values in logs/issues.

When overriding the source image's command, retain the preload with `bun --no-env-file --preload ./cli/hooks/containerEntrypoint.js custom-server.js`. The entrypoint execs Bun directly so the application receives shutdown signals. The preload leaves helper process configuration alone.

## Operations

```bash
docker logs --tail 100 kitsune-router
docker stop kitsune-router
docker start kitsune-router
```

Redact credentials and private payloads before sharing logs. To upgrade, stop and back up first, pull the verified new version, and recreate the service with **the same mount and secrets**. Do not delete volumes. Rollback requires stopping the new writer and using the original state; new activity is not automatically merged back.

Project-specific variables use `KITSUNE_ROUTER_*`; `DATA_DIR`, `JWT_SECRET`, `API_KEY_SECRET`, `MACHINE_ID_SALT` and other unprefixed settings retain their meanings. Keep existing values. Consult [.env.example](.env.example) for supported settings rather than reusing a historical environment matrix.

## Optional Headroom sidecar

The Compose gateway starts on its own with `docker compose up -d`. To add Headroom, run `docker compose --profile headroom up -d` and enable it in the dashboard's Token Saver controls. The profile uses the verified `ghcr.io/headroomlabs-ai/headroom:0.45.0` image by digest. The sidecar shares the gateway's network namespace and listens on the internal loopback at `http://127.0.0.1:8787`. Set `HEADROOM_URL` to use a separately managed instance. Compression savings depend on the workload.

## Build from this checkout

The source image runs Bun 1.4.5 and uses its built-in `bun:sqlite` driver by default. Run from the repository root with a disposable state volume for evaluation.

```bash
docker build -t kitsune-router:local .
docker run --rm -p 127.0.0.1:20128:20128 \
  -v kitsune-router-evaluation:/app/data \
  -e DATA_DIR=/app/data -e INITIAL_PASSWORD \
  kitsune-router:local
```

`./start.sh` builds before stopping the current container and reuses `KITSUNE_ROUTER_DATA_VOLUME` (default `kitsune-router-data`). It reads the selected env file (`KITSUNE_ROUTER_ENV_FILE`, otherwise the checkout's `.env`) without executing it. An exported `DATA_DIR` takes precedence over that file; if neither supplies one, the target is `/app/data`. The script passes the resolved path explicitly to Docker and mounts the same volume at **that exact path**, so a source-style `.env` with `DATA_DIR=/var/lib/kitsune-router` remains persistent. This setting is a path **inside the container**, not a host bind-mount path. Relative, non-normalized and unusable mount targets are rejected before the running container is stopped. Docker env-file values are literal: do not quote or interpolate `DATA_DIR` there.

Compose and `./start.sh` publish the gateway on `127.0.0.1:20128` by default. Set `KITSUNE_ROUTER_BIND_ADDRESS` and `KITSUNE_ROUTER_PORT` for a different host interface or port. The container keeps internal port 20128.

The update script retains the stopped previous container until the replacement passes a local `/api/health` check. On failure it removes the replacement and restores the previous container's name. It restarts a previously running container only when the SQLite schema and migration stamps match the readback taken before startup. If that generation changed or cannot be verified, both the stopped container and current persistent state are available for recovery from your verified full-state backup.

If recovery leaves a stopped container with a `-previous-` suffix, inspect its mount and the replacement's health before removing the stopped container by name. Use `docker container rm <previous-container>` to keep the persistent volume. If the update detected a changed SQLite generation, preserve a separate copy of the current stopped volume and restore a verified backup compatible with the old image before starting it.

When switching from a historical container, set `KITSUNE_ROUTER_CONTAINER` and `KITSUNE_ROUTER_DATA_VOLUME` to the existing stopped installation's names rather than assuming the new defaults migrate it. For a manually invoked `docker run`, keep the `-v` target and `-e DATA_DIR` identical; for the repository Compose file, its explicit `DATA_DIR=/app/data` is authoritative.

## Historical 1.0.2 runtime evidence

The verified source's **local** image `sha256:92aeda74d937e440bae4643523beaac9bc33addab1e9d5b18544c0ce6d0dfbec` passed six restart/secret-preservation scenarios: default `/app/data` and custom `/var/lib/kitsune-router`, each with fresh JWT, CLI JSON and legacy ENV secrets; all keys retained at mode 0600. This is a local image ID, not a GHCR digest, scan result or published artifact. See [release evidence](docs/CHANGELOG_v1.0.2.md).

The **published registry image**, config `sha256:af6416b66810127f938479f8bf837ab338fd857ba366dfbaeef66a9f9ba04f51`, independently passed six real SSH start/restart scenarios for the same two paths and three secret sources. All 16 compressed-layer digests and rootfs diff hashes were verified before loading; each scenario was healthy at version 1.0.2, with keys stable and secrets mode 0600. This is separate from local image `92aeda74`; manifest, config and index identities are recorded in [release evidence](docs/CHANGELOG_v1.0.2.md).

Recovery published unchanged release source without a version bump or tag move. Earlier preflight/context failures remain [historical](docs/OPERATIONS.md#publication-recovery-without-moving-the-tag). That record's npm publication was denied with E403; it does not predict the 1.0.7 workflow result. Authenticated registry publication and runtime smoke do not establish anonymous access or production deployment.
