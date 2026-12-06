# Kitsune Router on Docker

**Your models. Your routes.** Maintained and sponsored by [ByKitsune](https://bykitsune.com).

The 1.1.1 image runs Bun and native SQLite on linux/amd64. [1.1.1 release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1)

## Run 1.1.1

Set `INITIAL_PASSWORD` in the invoking environment. Keep the same volume and effective data directory when upgrading.

```bash
docker run -d --name kitsune-router \
  --platform linux/amd64 \
  -p 127.0.0.1:20128:20128 \
  -v kitsune-router-data:/app/data \
  -e DATA_DIR=/app/data \
  -e INITIAL_PASSWORD \
  --stop-timeout 20 \
  --restart unless-stopped \
  ghcr.io/bykitsune/kitsune-router:1.1.1
```

Using the registry access confirmed for your account, inspect the versioned image:

```bash
docker buildx imagetools inspect ghcr.io/bykitsune/kitsune-router:1.1.1
```

Use the digest returned by the inspection command to pin the 1.1.1 image.

Open the dashboard at `http://localhost:20128/dashboard`. Point clients at
`http://localhost:20128/v1`. The example publishes to loopback. To provide
remote access, configure an authenticated HTTPS endpoint.

### Compose 1.1.1

```yaml
services:
  kitsune-router:
    image: ghcr.io/bykitsune/kitsune-router:1.1.1
    platform: linux/amd64
    restart: unless-stopped
    stop_grace_period: 20s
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
docker stop --timeout 20 kitsune-router
docker start kitsune-router
```

Redact credentials and private payloads before sharing logs. To upgrade, stop and back up first, pull the verified new version, and recreate the service with **the same mount and secrets**. Do not delete volumes. Rollback requires stopping the new writer and using the original state; new activity is not automatically merged back.

The gateway has up to 15 seconds to drain active HTTP requests and pending accounting before closing SQLite. The supplied Compose configuration gives Docker 20 seconds. If you raise `KITSUNE_ROUTER_SHUTDOWN_DEADLINE_MS`, set `KITSUNE_ROUTER_STOP_GRACE_PERIOD` in Compose or `--stop-timeout` for Docker to the application deadline rounded up to seconds plus at least five seconds. Docker returns as soon as the process exits.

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

The update script waits for the previous container using its own configured application shutdown deadline and preserves any longer Docker stop timeout. The replacement takes its deadline from the invoking environment or selected environment file and gets a matching Docker stop timeout. The script retains the stopped previous container until the replacement passes a local `/api/health` check. On failure it removes the replacement and restores the previous container's name. It restarts a previously running container only when the SQLite schema and migration stamps match the readback taken before startup. If that generation changed or cannot be verified, both the stopped container and current persistent state are available for recovery from your verified full-state backup.

If recovery leaves a stopped container with a `-previous-` suffix, inspect its mount and the replacement's health before removing the stopped container by name. Use `docker container rm <previous-container>` to keep the persistent volume. If the update detected a changed SQLite generation, preserve a separate copy of the current stopped volume and restore a verified backup compatible with the old image before starting it.

When switching from a historical container, set `KITSUNE_ROUTER_CONTAINER` and `KITSUNE_ROUTER_DATA_VOLUME` to the existing stopped installation's names rather than assuming the new defaults migrate it. For a manually invoked `docker run`, keep the `-v` target and `-e DATA_DIR` identical; for the repository Compose file, its explicit `DATA_DIR=/app/data` is authoritative.

## Historical release evidence

| Versions | Record |
| --- | --- |
| 1.0.6–1.0.8 | Published image digests, installer behavior, runtime checks and registry access observations. [Publication record](docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) |
| 1.0.0–1.0.2 | Immutable tags, local and published image identities, migration tests and the original npm and GHCR results. [1.0.2 changelog](docs/CHANGELOG_v1.0.2.md) |
