# Kitsune Router container

**Your models. Your routes.** A provider-neutral, local-first AI gateway maintained and sponsored by [ByKitsune](https://bykitsune.com).

The [1.1.2 release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) and [npm package](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2) are published. Check the container independently. The package is a separate launcher requiring Bun >=1.4.4; the container includes Bun and runs the standalone gateway with native SQLite. No ByKitsune account or prescribed provider order is required. Requests still go to the upstreams you select. New managed relays can follow the gateway's built-in provider endpoint catalog.

## Run the image

**Upgrading?** Read [Persistent storage and migration](#persistent-storage-and-migration) before starting anything. For a fresh install, first check the requested tag, digest and `linux/amd64` platform using your registry access:

```bash
docker buildx imagetools inspect ghcr.io/bykitsune/kitsune-router:1.1.2
```

If you cannot verify that image, [build a reviewed checkout](https://github.com/ByKitsune/kitsune-router/blob/master/DOCKER.md#build-from-this-checkout) or use the [Bun launcher](https://github.com/ByKitsune/kitsune-router/blob/master/cli/README.md). Do not guess the digest or substitute `latest`. To run a verified image, export `gateway_digest` with the selected `sha256:…` digest and `INITIAL_PASSWORD` with a strong private dashboard password. Use a free port and unused container and volume names.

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

Open `http://127.0.0.1:20128/dashboard`, connect an authorized provider and issue a **gateway API key**. Keep upstream credentials on the server. On the host, Codex CLI uses `http://127.0.0.1:20128/v1` with Responses. Claude Code appends `/v1/messages` to `http://127.0.0.1:20128`. Use a configured model or combo that supports the client's tools. [Client setup](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md)

**Antigravity and Gemini CLI OAuth through a third-party gateway can lead to suspension or a permanent account ban.** Both profiles default to off. An explicit launch-time decision applies to every saved and new account of each selected profile. A mounted `DATA_DIR/.env` cannot grant consent. Read [Google OAuth risk and alternatives](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-22-js-router.md#google-oauth-risk). Operator consent is not upstream authorization.

## Persistent storage and migration

**Mount the effective `DATA_DIR`**, `/app/data` by default. Preserve SQLite configuration/usage at `db/data.sqlite` **and** canonical `secrets.json` (private, mode 0600), legacy `secrets.env` when present, `machine-id`, `auth/` and optional `mitm/` state. Stop the gateway/helpers and back up the whole directory privately before upgrades. Do not copy a live SQLite database, replace a volume with a new empty one, or delete trusted roots because of their old subject names.

The default container command preloads the CLI's shared resolver after dropping privileges. Each of the three runtime secrets independently uses a valid explicit environment override, otherwise matching persisted JSON/legacy-env values, otherwise a newly generated value. Legacy env files are parsed as literal data, never executed, and retained unchanged. Conflicting or invalid persisted keys stop startup unless the operator explicitly overrides that key; overrides do not rewrite existing stored values. All three keys require at least 32 characters; shorter historical values require deliberate review, not automatic rotation. See the Docker guide for supported literal syntax and reconciliation.

An explicit mounted `DATA_DIR` stays authoritative. Local automatic discovery from `~/.zenrouter` or `~/.9router` does not relocate a container volume. Use `kitsunerouter` for new client provider keys, `KITSUNE_ROUTER_*` for project-specific environment settings and `x-kitsune-router-*` for extension headers. Standard `/v1/*` and port 20128 remain unchanged.

Version 1.1.2 upgrades older databases to [schema 8](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md#schema-8-client-keys-in-usage-records). Allow space for the verified snapshot and usage conversion. Masked usage labels do not encrypt configuration or scrub backups. Preserve external secrets and any overrides. Roll back only with a compatible backup after stopping all writers.

**Check for image updates in the registry.** In builds from `master` after 1.1.2, the dashboard shows the bundled version and skips npm update notices automatically. It does not check GHCR or identify a digest. Installing the launcher on the host or restarting the same container does not update the gateway. Verify the replacement digest, then recreate the container with the original mount and private environment.

The [Docker guide](https://github.com/ByKitsune/kitsune-router/blob/master/DOCKER.md) covers digest-pinned Compose, rollback and optional Headroom. Compose fixes `DATA_DIR=/app/data`. In the current checkout, `start.sh` **replaces the named container** with a local build. It mounts the selected named volume at the absolute container `DATA_DIR` (shell, then literal Docker env file, then `/app/data`). Verify ownership and storage first. Neither a renamed volume nor a switch from a bind mount migrates your state. Both methods publish on host loopback by default.

The script rejects invalid mount targets before stopping the old container and retains it until the replacement passes `/api/health`. If a failed start may have changed SQLite and matching schema/version stamps cannot be verified, the old container stays stopped for [recovery](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md#rollback). Health does not verify model permissions, credentials or usage history.

## Security and verification limits

Use authenticated HTTPS for remote access. Restrict access to Docker, mounted state and logs. Upstream terms, quotas, costs and account restrictions apply to every provider. Synthetic tests do not establish entitlement or live availability. A missing token split is not a zero charge. Check provider activity and **Usage** before repeating an interrupted generation or tool call. Compression has no guaranteed savings; estimates are not invoices.

In the current source, `KITSUNE_ROUTER_HTTP_BODY_DEADLINE_MS` limits time to read an upload, not time to generate an answer. The optional `KITSUNE_ROUTER_HTTP_MAX_IN_FLIGHT_BODY_BYTES` budget holds capacity through response completion or disconnect. A full budget returns 503 with `Retry-After: 1`; it does not cap process memory. Check the [environment reference](https://github.com/ByKitsune/kitsune-router/blob/master/.env.example) and [transport limits](https://github.com/ByKitsune/kitsune-router/blob/master/DOCKER.md#connection-and-queue-limits-in-this-checkout) for h2c, idle connections and upstream deadlines. Do not assume a tagged image has later source controls.

[1.1.1 release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1) · [1.1.1 Docker instructions](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/DOCKER.md#run-111) · [1.1.1 environment](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/.env.example) · [Publication history](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md)

Historical 0.x images/packages retain their original names and provenance; they were not published as Kitsune Router 0.x.

MIT licensed; upstream copyright notices remain in [LICENSE](https://github.com/ByKitsune/kitsune-router/blob/master/LICENSE).
