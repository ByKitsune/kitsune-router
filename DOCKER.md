# Kitsune Router on Docker

**Your models. Your routes.** Maintained and sponsored by [ByKitsune](https://bykitsune.com).

The [1.1.2 GitHub release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) and [npm registry package](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2) are published. Neither verifies a container. The [Bun launcher](cli/README.md) is a separate package; the container runs the standalone gateway directly. For changes on `master` after the tag, [build this checkout](#build-from-this-checkout) and record the commit.

**Upgrading?** Stop the existing gateway and helpers through their service manager, then [back up the entire installation](#keep-all-persistent-state) before starting a replacement. Record the image digest, volume or bind mount, absolute `DATA_DIR` and private environment. The fresh examples below must not replace an existing installation's storage.

<a id="run-111"></a>

## Run a verified image

Check the requested tag with your registry access **before** changing the running service:

```bash
docker buildx imagetools inspect ghcr.io/bykitsune/kitsune-router:1.1.2
```

Verify the intended image and `linux/amd64` platform. If the tag or digest cannot be verified, do not substitute `latest`; use a reviewed local build or the [published launcher](docs/INSTALLATION.md). For a fresh install, export `gateway_digest` with the verified `sha256:…` digest and `INITIAL_PASSWORD` with a strong, unique dashboard password in your private shell environment. Use an unused container name, volume and port.

```bash
: "${INITIAL_PASSWORD:?Export a strong dashboard password}"
docker run -d --name kitsune-router \
  --platform linux/amd64 \
  -p 127.0.0.1:20128:20128 \
  -v kitsune-router-data:/app/data \
  -e DATA_DIR=/app/data -e INITIAL_PASSWORD \
  --stop-timeout 20 --restart unless-stopped \
  "ghcr.io/bykitsune/kitsune-router@${gateway_digest:?Export the verified digest}"
```

The gateway listens on `0.0.0.0:20128` **inside** the container. The example publishes only on host loopback. For remote access, require authenticated HTTPS, enforce gateway keys with `REQUIRE_API_KEY=true` and review the proxy and firewall policy. Restrict Docker administration access: container environment values can be inspected.

<a id="compose-111"></a>

### Compose with a pinned image

The repository's [docker-compose.yml](docker-compose.yml) references `:latest`; it does not build the checkout. With the same exported values, save this override as `compose.pin.yaml` next to it. Use Compose with support for optional `env_file` entries.

```yaml
services:
  kitsune-router:
    image: "ghcr.io/bykitsune/kitsune-router@${gateway_digest:?Export the verified digest}"
    platform: linux/amd64
    environment:
      INITIAL_PASSWORD: "${INITIAL_PASSWORD:?Set a strong dashboard password}"
```

Before startup, check the volume mapping. The base file mounts the named volume `kitsune-router-data` at `/app/data`. Set `KITSUNE_ROUTER_DATA_VOLUME` to the **existing volume name** when reusing one. If you used the earlier `./data:/app/data` example, keep that bind mount instead. Switching to a named volume does not copy your files.

Compose explicitly sets `DATA_DIR=/app/data`, `PORT=20128` and `HOSTNAME=0.0.0.0` even if the optional project `.env` says otherwise. Keep that file private. Reuse the same override on subsequent Compose commands.

```bash
docker compose -f docker-compose.yml -f compose.pin.yaml up -d
```

### Connect clients and check access

Open `http://127.0.0.1:20128/dashboard`, connect a provider you may use, and issue a **gateway** API key. Keep upstream keys and refresh tokens on the server. Configure clients on the host, not in the container's home directory.

- [Codex CLI](docs/INTEGRATIONS.md#codex-cli) uses `kitsunerouter`, `http://127.0.0.1:20128/v1` and the Responses protocol. OpenAI-compatible Chat clients normally use the same base with Chat Completions.
- [Claude Code](docs/INTEGRATIONS.md#claude-code) takes `http://127.0.0.1:20128` and appends `/v1/messages`. Translation does not grant model access or make every tool available on every route. Use an enabled model ID from `/v1/models` or a configured combo.

**Third-party Antigravity or Gemini CLI OAuth can lead to suspension or a permanent ban.** Both profiles default to off. Review [Google OAuth risk](docs/audit/2026-12-22-js-router.md#google-oauth-risk) before deciding. An operator's explicit `KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED` launch setting names `antigravity`, `gemini-cli` or both, comma-separated. It applies to **all existing and new accounts** of those profiles. A mounted `DATA_DIR/.env` cannot grant consent. To change the choice, update the container environment and recreate the service with the same state. Consent does not supply Google permissions, a project or an eligible tier. An official client or a separate Gemini API key is a different access path.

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

Stop all writers and helpers before taking a private full-directory backup. Keep any SQLite sidecars with the database and save external environment files and overrides separately. A database-only export is not a credential/certificate backup. Never copy a live SQLite file with ordinary file copying. Do not expose state through a web directory or commit it.

Version 1.1.2 upgrades older databases to [schema 8](docs/MIGRATION.md#schema-8-client-keys-in-usage-records); this checkout retains it. Allow disk space for the verified pre-upgrade snapshot, WAL and replacement index. Usage records retain masked labels and stable key identities. Configuration, old backups and SQLite pages can still contain credentials. The conversion does not reprice history.

The [source entrypoint](Dockerfile) creates the state directory, recursively changes its ownership to `bun:bun`, then runs the gateway as `bun`. Mount only a dedicated directory. A read-only mount, forced user or filesystem that denies ownership changes can prevent startup. Review the mount and service permissions rather than widening access or pointing at an empty directory.

When moving from ZenRouter/9Router, **keep the existing volume and explicit `DATA_DIR`**. Host-side automatic discovery cannot see a legacy directory that is not mounted. Renaming a Compose volume creates new state; it does not migrate it. Existing crypto salts and trusted certificate roots must remain usable. See [MIGRATION.md](docs/MIGRATION.md).

If restricted Linux process visibility prevents ownership verification during relocation, stop and back up the source. Keep the old state in place via explicit `DATA_DIR` and its matching mount, or obtain an operator review of inspection permissions. Do not remove ownership markers to force a move.

### Runtime secrets across CLI and container upgrades

The default container command uses the CLI's shared secret resolver **after dropping privileges**, before loading the application. It resolves `JWT_SECRET`, `API_KEY_SECRET` and `MACHINE_ID_SALT` independently: a valid explicit environment value wins; otherwise existing `secrets.json` and legacy `secrets.env` must agree for that key. Only missing keys are generated. A valid explicit JWT does not skip the other two keys.

Legacy `secrets.env` is parsed as data, never sourced or executed. It accepts only the three known keys with literal assignments (optionally simple quotes), blank lines and full-line comments; it does not expand variables or run commands. Existing valid legacy values are imported into canonical `secrets.json` under the shared startup lock, using a durable private write. Legacy bytes and existing JSON key values are retained; a complete JSON file is not rewritten. Keep **both** files in backups while the legacy file exists.

Malformed documents, invalid persisted values, or differing persisted values fail closed. A valid explicit override may resolve an invalid/conflicting **individual key**, but does not rewrite that original key; keep supplying the override until you deliberately reconcile the private files. Unknown keys or malformed file structure require local review. The minimum is 32 characters for all three keys; older Docker-generated 64-character values are supported. A shorter historical API secret or machine salt is not silently replaced—review it deliberately before starting. Do not post either secret file or its values in logs/issues.

When overriding the source image's command, retain the preload with `bun --no-env-file --preload ./cli/hooks/containerEntrypoint.js custom-server.js`. The entrypoint execs Bun directly so the application receives shutdown signals. The preload leaves helper process configuration alone.

## Operations

Check the local gateway and inspect logs privately:

```bash
curl -fsS http://127.0.0.1:20128/api/health
docker logs --tail 100 kitsune-router
```

Health checks the gateway and storage, not provider access. Verify login, keys, model discovery and [per-key usage reports](docs/OPERATIONS.md#per-key-usage-reports) after an upgrade. If authorized, make a small request on the intended route; it can incur charges. For Codex, Claude Code and other providers, a missing model permission is not proof of an account ban. Honor account restrictions and [check the reason](docs/OPERATIONS.md#provider-access-decisions) before reconnecting. If a stream or tool call broke off, check the request ID, provider activity and recorded usage before considering a retry. A total token count alone cannot establish the input/output split or exact cost.

Images built from `master` after 1.1.2 set `KITSUNE_ROUTER_INSTALL_TYPE=docker`. Keep that setting. `/api/version` reports the bundled version without consulting npm or GHCR. The dashboard does not offer the launcher's package update and shutdown prompt. A matching version number cannot identify the running image or tell you whether a newer digest exists.

Redact credentials and private payloads before sharing logs. `docker stop --timeout 20 kitsune-router` stops the example at its default deadline; `docker start kitsune-router` starts **that same container**, not a new image or environment. To upgrade, stop and back up first, then recreate with the verified new image and **the same mount and secrets**. Never delete the volume. For [rollback](docs/MIGRATION.md#rollback), stop the new writer, preserve newer activity separately and use a compatible copy of the original state. Later writes do not merge back.

The gateway has up to 15 seconds to drain active HTTP requests and pending accounting before closing SQLite. The supplied Compose configuration gives Docker 20 seconds. If you raise `KITSUNE_ROUTER_SHUTDOWN_DEADLINE_MS`, set `KITSUNE_ROUTER_STOP_GRACE_PERIOD` in Compose or `--stop-timeout` for Docker to the application deadline rounded up to seconds plus at least five seconds. Docker returns as soon as the process exits.

Project-specific variables use `KITSUNE_ROUTER_*`; `DATA_DIR`, `JWT_SECRET`, `API_KEY_SECRET`, `MACHINE_ID_SALT` and other unprefixed settings retain their meanings. Keep existing values. Consult [.env.example](.env.example) for supported settings rather than reusing a historical environment matrix.

### Connection and queue limits in this checkout

These are settings for the **current source build**, not a compatibility promise for a tagged image. Supply server variables through the service environment, a private Compose `.env` or Docker's `--env-file`; recreate the container to apply changes. Set ingress proxy limits separately. [Transport budgets](docs/OPERATIONS.md#transport-budgets)

| Where pressure occurs | Controls and defaults |
| --- | --- |
| Between client requests | `KITSUNE_ROUTER_HTTP_KEEP_ALIVE_MS` defaults to 65,000 ms idle. The server sets its incoming header timeout to at least 66,000 ms and at least one second above keep-alive. |
| One HTTP upload | `KITSUNE_ROUTER_HTTP_MAX_BODY_BYTES` defaults to 128 MiB; encoded inference requests still cap at 32 MiB. `KITSUNE_ROUTER_HTTP_BODY_DEADLINE_MS` is an absolute read deadline (30,000 ms by default), not an idle timer. Expect 413 for excess size or 408 for a late body. |
| Concurrent uploads | `KITSUNE_ROUTER_HTTP_MAX_IN_FLIGHT_BODY_BYTES` is an optional byte budget shared by all listeners in one process, including h2c. Zero or unset disables it. Exhaustion returns 503 with `Retry-After: 1` rather than queuing the upload. |
| Legacy `Upgrade: h2c` | The listener handles the request as HTTP/1.1, not a native HTTP/2 session. `KITSUNE_ROUTER_H2C_MAX_BODY_BYTES` defaults to 16 MiB, subject to the HTTP caps and a separate 64 MiB buffer budget per listener. `KITSUNE_ROUTER_H2C_READ_DEADLINE_MS` defaults to 30,000 ms for the upgrade body. |
| New upstream connections | `KITSUNE_ROUTER_MAX_CONNECTING_PER_ORIGIN` limits simultaneous dials, at most `UPSTREAM_CONNECTIONS_PER_ORIGIN` (50 by default). `UPSTREAM_MAX_QUEUED_PER_ORIGIN` and `UPSTREAM_MAX_QUEUED_TOTAL` default to 256 and 2,048 per process. |
| Waiting for upstream response headers | `FETCH_CONNECT_TIMEOUT_MS` defaults to 60,000 ms, separate from `UPSTREAM_CONNECT_TIMEOUT_MS` for socket setup. `KITSUNE_ROUTER_STREAM_HEADERS_TIMEOUT_MS` follows the **upstream** streaming format, even for a JSON client. `KITSUNE_ROUTER_MINIMAX_CODE_HEADERS_TIMEOUT_MS` targets both MiniMax Code regions. An explicit provider timeout takes precedence. |
| Recording usage | `USAGE_ADMISSION_MAX_EVENTS` and `USAGE_ADMISSION_MAX_BYTES` bound active plus waiting submissions per process (4,096 events and 16 MiB by default), not historical retention. |

**Sizing the upload budget.** The server reserves `Content-Length` up front or counts chunked bytes as they arrive. Add 256 KiB per gzip or x-gzip body and 8 MiB per zstd body. Reservations last until the **response** finishes or the connection closes, so long streams can keep capacity occupied. This is an admission limit, not a container memory or RSS cap. The shared inference JSON reader separately limits input to 32 MiB on the wire, 64 MiB decoded and 30 seconds to read, decode and parse. Routes can be stricter. Unsupported or stacked content encodings return 415.

**Diagnosing a timeout.** A failed socket connection before dispatch may allow another eligible destination. A response-header timeout after sending a POST leaves acceptance uncertain: the shared Chat path returns 504 rather than repeating the request. Check provider activity before resubmitting. Once headers arrive, `KITSUNE_ROUTER_JSON_TIMEOUT_MS` limits the total read of a complete upstream JSON body (360,000 ms by default). For streams, `STREAM_FIRST_CHUNK_TIMEOUT_MS` and `STREAM_STALL_TIMEOUT_MS` govern the first body chunk and subsequent gaps, not the total duration of the answer.

For diagnosis, `KITSUNE_ROUTER_REQUEST_TIMING=1` enables aggregate phase timings. Leave `KITSUNE_ROUTER_ROUTE_HEADERS` off unless all clients may see the selected route names. `KITSUNE_ROUTER_LOG_OMIT_SENSITIVE_HEADERS=1` omits sensitive and internal header names from new request-log files; it does not change HTTP traffic or clean up old logs.

## Optional Headroom sidecar

The gateway runs without Headroom. To add it to the pinned Compose setup:

```bash
docker compose -f docker-compose.yml -f compose.pin.yaml --profile headroom up -d
```

The profile pins `ghcr.io/headroomlabs-ai/headroom:0.46.0` by digest and shares the gateway's network namespace at `http://127.0.0.1:8787`. Set `HEADROOM_URL` for a separately managed instance. Review which prompt data that service may receive before enabling Headroom in **Token Saver**. Compression savings depend on the workload.

## Build from this checkout

The [Dockerfile](Dockerfile) pins Bun 1.4.5, installs from the frozen lockfile and builds the standalone server with isolated build state. The only SQLite driver is `bun:sqlite`. Keep operator state and secrets out of the build context. From the repository root, use an unused host port and a separate evaluation volume; export a fresh `INITIAL_PASSWORD` privately first.

```bash
: "${INITIAL_PASSWORD:?Export a strong evaluation password}"
docker build -t kitsune-router:local .
docker run --rm -p 127.0.0.1:20130:20128 \
  -v kitsune-router-evaluation:/app/data \
  -e DATA_DIR=/app/data -e INITIAL_PASSWORD --stop-timeout 20 \
  kitsune-router:local
```

Open `http://127.0.0.1:20130/dashboard` for this example. `--rm` removes the container, **not** the named evaluation volume.

### Updating a locally built container

[`./start.sh`](start.sh) is a **replacement** command, not an isolated test. It builds `KITSUNE_ROUTER_IMAGE` (default `ghcr.io/bykitsune/kitsune-router:local`) locally before stopping the container named by `KITSUNE_ROUTER_CONTAINER` (default `kitsune-router`). Verify that you own that container and its named volume, stop writers and back up first. Do not use it to take over a Compose deployment, a bind-mounted installation or another service with the same name.

Export host controls in the invoking shell. The script passes `KITSUNE_ROUTER_ENV_FILE` (default: the checkout's `.env`, if present) to Docker. Put server settings such as `INITIAL_PASSWORD` in this private file, not just the shell. Docker reads literal `KEY=value` lines; do not quote or interpolate `DATA_DIR`. An exported `DATA_DIR` wins over the file, then the default is `/app/data`. The script mounts `KITSUNE_ROUTER_DATA_VOLUME` (default `kitsune-router-data`) at that exact absolute **container** path. It rejects relative, non-normalized or unusable targets before stopping a running container.

Compose and `./start.sh` publish the gateway on `127.0.0.1:20128` by default. Set `KITSUNE_ROUTER_BIND_ADDRESS` and `KITSUNE_ROUTER_PORT` for a different host interface or port. The container keeps internal port 20128.

The script honors the old container's application drain deadline and any longer Docker stop timeout. It sets the replacement's stop timeout from the new deadline (exported value first, then the selected file). It retains the previous container until the candidate passes a local `/api/health` check. After a failed start it tries to remove only the candidate and restore the old name. A previously stopped container stays stopped. If the candidate might have written state, the script restarts a previously running container only if it can verify the same SQLite schema and version stamps. This check cannot undo data changes or replace a backup.

If recovery leaves a stopped container with a `-previous-` suffix, inspect its mount and the replacement's health before removing the stopped container by name. Use `docker container rm <previous-container>` to keep the persistent volume. If the update detected a changed SQLite generation, preserve a separate copy of the current stopped volume and restore a verified backup compatible with the old image before starting it.

When switching from a historical container, set `KITSUNE_ROUTER_CONTAINER` and `KITSUNE_ROUTER_DATA_VOLUME` to the existing stopped installation's names rather than assuming the new defaults migrate it. For a manually invoked `docker run`, keep the `-v` target and `-e DATA_DIR` identical; for the repository Compose file, its explicit `DATA_DIR=/app/data` is authoritative.

## Historical release evidence

| Versions | Record |
| --- | --- |
| 1.1.1 | [Release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1) and [original Docker instructions](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/DOCKER.md#run-111), including the earlier Compose bind mount. |
| 1.0.6–1.0.8 | Published image digests, installer behavior, runtime checks and registry access observations. [Publication record](docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) |
| 1.0.0–1.0.2 | Immutable tags, local and published image identities, migration tests and the original npm and GHCR results. [1.0.2 changelog](docs/CHANGELOG_v1.0.2.md) |
