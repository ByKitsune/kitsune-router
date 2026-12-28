# Install Kitsune Router

**Your models. Your routes.** Kitsune Router is maintained and sponsored by [ByKitsune](https://bykitsune.com). You choose the upstreams and routing order; no ByKitsune account is required.

## Availability

The `@bykitsune/router` 1.1.2 package includes the production server and requires Bun >=1.4.4. The linux/amd64 image `ghcr.io/bykitsune/kitsune-router` has an independent publication workflow. Check its tag and digest separately. [npm package](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2) · [1.1.2 release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2)

The source branch has [changes after the 1.1.2 tag](audit/2026-12-25-upstream-reliability.md), including [later installer, launcher and dashboard changes](audit/2026-12-28-upstream-reconciliation.md#operators-and-local-clients). To test them, use a [source checkout](#source-checkout) and record its commit. The package version alone does not identify a source build. Updating a checkout does not replace an installed launcher or running container.

### Historical distribution records

**1.0.2 source verified; container published privately; npm denied at that check.** Runtime tag stays at `65c8b97d783becab3f1e1210d2ab9ce67992e13b` (9,041 passed, 100 skipped, zero failures). Recovery `40485038668` published GHCR `1.0.2` and `latest`, with independent authenticated digest/provenance/SPDX readback and published-image smoke. The package was **private** at that recorded readback and anonymous grants returned HTTP 401. npm publication received E403 with public readback HTTP 404; token replacement had not been confirmed. No GitHub Release 1.0.2 or production deployment was established. These historical results do not determine current-release availability. See [1.0.2 evidence](CHANGELOG_v1.0.2.md).

`v1.0.1` remains at `745834026a5a9f55dffce40c0ad01bf3106e8237`: its GHCR gate failed before login/push; npm publish failed with cause not yet known and public readback HTTP 404 on 2026-10-27. No canonical GHCR 1.0.1 image was published and no GitHub Release was created. `v1.0.0` remains at `390a65677c06a30084386d2a2adf8b0c48709281`, without npm/GHCR publication after its migration-test failure. Neither tag moves. See [1.0.2 status](../releases/RELEASE_NOTES_v1.0.2.md), not archived attempt commands. Original 0.x artifacts are unchanged.

### npm 11.17 script review

This applies only to the historical 1.0.8 transaction. The [original review and evidence](audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md#npm-1117-review-and-transaction-scope) explain its script policy. Do not carry an npm approval into a Bun installation.

## Launcher 1.1.2

Use **Bun >=1.4.4**. Check `bun --version` first. Node.js/npm installation is no
longer supported; the package is published to the npm registry but installed
and run with Bun only.

```bash
bunx @bykitsune/router@1.1.2
```

Or install globally:

```bash
bun add -g @bykitsune/router@1.1.2
kitsune-router
```

Bun runs lifecycle scripts only for trusted packages. The launcher's
`postinstall` prepares private state and the managed tray package; review
that hook before approving trust for a global installation.

The launcher can bind to all interfaces by default. For local-only use, run `kitsune-router --host 127.0.0.1`, or `bunx @bykitsune/router@1.1.2 --host 127.0.0.1`. Inspect supported options with `kitsune-router --help`.

The package name and binary differ. Update/uninstall the **scoped package**, not a nonexistent bare `kitsune-router` package:

```bash
bun pm -g ls
bun remove -g @bykitsune/router
```

Removing the package does not remove your state. Do not delete data as a troubleshooting step.

## Source checkout

Use **Bun >=1.4.4** from the checkout root. `bun install --frozen-lockfile` reads the project's committed `bun.lock`. Keep `package-lock.json` synchronized for dependency and release checks. For existing services, follow the [source upgrade procedure](audit/2026-12-22-js-router.md#updating-a-running-source-installation).
The installer provisions Bun 1.4.5 when it needs to install Bun. Current CI and source container builds use the same runtime pin, and the test suite runs on Bun.

The initialization below is for a **fresh source install** (POSIX shell and Bun). `next dev` does not run the CLI's secret generator, and source/standalone execution must not assume automatic secret provisioning. A strong `JWT_SECRET` of at least 32 characters is required; otherwise dashboard login fails. Generate it once into private external `kitsune-router.source.env`, reuse it on restarts, and never commit or print it. For existing state, retain the original effective `JWT_SECRET`, `API_KEY_SECRET`, `MACHINE_ID_SALT` and absolute `DATA_DIR` using [migration](MIGRATION.md), not new generated values.

```bash
git clone https://github.com/ByKitsune/kitsune-router.git
cd kitsune-router
# Keep runtime secrets outside the checkout and standalone build.
kitsune_env="$(dirname "$PWD")/kitsune-router.source.env"
bun - "$kitsune_env" "$PWD/.data" <<'BUN'
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const values = {
  JWT_SECRET: randomBytes(32).toString("hex"),
  API_KEY_SECRET: randomBytes(32).toString("hex"),
  MACHINE_ID_SALT: randomBytes(32).toString("hex"),
  INITIAL_PASSWORD: randomBytes(24).toString("hex"),
  DATA_DIR: process.argv[3],
};
try {
  writeFileSync(process.argv[2], Object.entries(values).map(([key, value]) =>
    `${key}=${JSON.stringify(value)}`).join("\n") + "\n", { flag: "wx", mode: 0o600 });
} catch (error) {
  if (error.code !== "EEXIST") throw error; // Preserve an existing installation.
}
BUN
chmod 600 "$kitsune_env"
bun install --frozen-lockfile
bun run check:deps
bun --env-file="$kitsune_env" run dev --hostname 127.0.0.1
```

Bun reads the private env file as data and expands unescaped `$NAME` references. Export existing values that contain literal dollar signs before starting. Keep the file outside the checkout and do not source it through a shell.

For production source builds, keep runtime secrets outside the checkout, then run:

```bash
bun run build
HOSTNAME=127.0.0.1 bun --env-file="$kitsune_env" .next/standalone/custom-server.js
```

The standalone entry reads its environment, not launcher flags. Do not leave a private `.env` or `.env.*` in the checkout during a production build: Next can trace/copy it, and the postbuild guard correctly refuses embedded state or secrets. If upgrading a setup that already uses `.env`, preserve its exact effective values securely outside the checkout before changing the configuration path. Do not generate replacement credentials or delete the only copy.

Use an **absolute `DATA_DIR`**: the standalone server changes working directory. Automatic SQLite migration requires the Bun runtime with its built-in `bun:sqlite`; there is no unsafe raw-file fallback when the snapshot API is unavailable.

Build-time page collection can initialize local SQLite state even though it does
not need operator credentials. If the default home/state directory is read-only,
give only the build process a writable absolute `DATA_DIR` belonging to an
isolated build directory. For example,
`DATA_DIR=/absolute/private/kitsune-build-state bun run build` selects build state;
it does not change the runtime file's existing `DATA_DIR`. Do not point automated
builds/tests at an operator database or copy runtime credentials into the build.

The gateway requires the built-in `bun:sqlite` driver and the Bun runtime; there is no alternative SQLite engine, and the Bun Docker image contains no SQLite addon. Use the same absolute
`DATA_DIR` after stopping the old processes to switch runtimes.
[Migration and recovery](MIGRATION.md)

Node.js/npm installation is no longer supported. Existing Node-based installations must move their state to a Bun (>=1.4.4) install (see [Migration and recovery](MIGRATION.md)); `KITSUNE_ROUTER_RUNTIME` is no longer consulted.

The current source CLI can also launch the completed root standalone build. Before the final command, supply the same absolute `DATA_DIR` and private settings in the launch environment. `--no-env-file` does not load the external file used above.

```bash
bun install --frozen-lockfile
bun run build
bun --no-env-file cli/cli.js --check-install
bun --no-env-file cli/cli.js --host 127.0.0.1 --no-browser --skip-update
```

`--check-install` checks for the generated production entry and build ID without
creating state, generating secrets, starting the gateway or calling an upstream.
Version 1.1.1 includes this check. Normal CLI startup keeps its documented private
secret setup. A version response alone does not establish a usable server build.

**Choosing the installer channel.** The current [`install.sh`](../install.sh) tries `bun add -g @bykitsune/router` first, then falls back to source if global installation fails. This is not a pin to 1.1.2. Use the [pinned launcher commands](#launcher-112) for that release, or `--source` to skip the registry package. `--skip-deps` disables automatic system dependency installation; `--runtime node` is rejected.

For source, `--branch` defaults to `master` and `--dir` selects the checkout, not `DATA_DIR`. Use a new or empty directory, or a clean checkout already on the requested branch. The installer only fast-forwards; it will not switch branches, stash local changes or retry a missing branch against the default. If it stops, preserve local work and resolve the reported conflict before retrying. A failed clone or build stays on disk for diagnosis. Locked dependency or build failures stop installation. `--no-build` requires an existing production bundle; it does not enable development mode or check that the bundle matches the new commit.

The Bun installer pins the wrapper to the selected Bun executable and installed CLI entry point. Verification invokes the launcher users will run. Source verification also requires `--check-install`. That verifies the installation layout, not provider authorization or a particular platform's tray behavior.

Bun launchers are installed with mode `0755`. On repeat global installation the installer temporarily retains only its own marked wrapper so Bun can recreate the package bin; if the package command fails before replacing that bin, the old wrapper is restored. An unrelated regular command is not retired as a managed wrapper. A directory or a symlink to a directory cannot be used as the launcher destination. Keep the reported backup if Bun changes the destination and then fails; inspect that result before retrying.

Source `--check-install` also requires the custom server's startup files (`custom-server.js`, `shutdown-lifecycle.cjs`, and `cli/hooks/dataDirectory.js`) alongside the generated `server.js` and build ID. These entries must be files. Partial source output is skipped in favor of a complete packaged `cli/app`, when present; otherwise the check fails with rebuild/reinstall guidance.

Review the external `kitsune-router.source.env` before starting. On a fresh install choose a writable absolute state path, a strong initial password, and fresh private API/identity secrets instead of published example values. On upgrades keep all effective existing values; changing them can invalidate stored credentials and sessions. A commented or too-short existing `JWT_SECRET` must be corrected deliberately, not assumed usable because the file exists.

### Supervised source launcher

On current `master`, a service manager can run the built checkout without a desktop menu or tray:

```bash
bun --no-env-file cli/cli.js --foreground --host 127.0.0.1 --no-browser --skip-update
```

Supply the existing absolute `DATA_DIR` and secrets in the service environment. The supervisor owns restarts. Do not combine `--foreground` with `--tray`. To keep the interactive terminal but disable tray setup, use `--no-tray` instead of `--foreground`. A bind conflict is a startup failure, not authorization to close the listener. Identify the existing service before stopping it. Send a normal termination signal and allow the [shutdown window](OPERATIONS.md#transport-budgets) before escalation.

For the standalone server, `KITSUNE_ROUTER_HTTP_BODY_DEADLINE_MS` is an absolute upload deadline (30 seconds by default), not a stream timeout. The optional `KITSUNE_ROUTER_HTTP_MAX_IN_FLIGHT_BODY_BYTES` budget is per process, disabled at zero or unset. It counts encoded uploads plus decoder space until responses finish or disconnect. Capacity exhaustion returns 503 with `Retry-After: 1`; exceeding a single request's size or read deadline returns 413 or 408 respectively. Size this separately from process memory and [upstream response deadlines](OPERATIONS.md#transport-budgets).

### Updates and shutdown on current source

**Check what is running before updating.** `kitsune-router --version` identifies the launcher on your path. In a packaged installation, each dashboard version request reads the installed `@bykitsune/router` version even when the registry result is cached. If **Installed** and **Running** differ, check who replaced the package and restart through the original service manager rather than installing again. A source build reports its bundled version. Images built from this checkout skip npm notices and do not query GHCR; [verify the digest separately](../DOCKER.md#run-a-verified-image).

`--skip-update` skips only the interactive launcher's optional registry check. Set `KITSUNE_ROUTER_DISABLE_UPDATE_CHECK=1` in the launch environment to disable checks and notices in both the launcher and dashboard. Local version reporting still works. A failed lookup also produces no notice, so verify the installed version independently.

A dashboard shutdown request targets the current server, not every process using the same port. HTTP 202 acknowledges the request. It does not establish that the server has stopped. If the result is uncertain, check the running process before issuing another command.

Automatic replacement requires the supported global Bun launcher with a separate state directory. A source checkout, externally supervised service, local installation or installation with state or `.env` files inside the package needs a manual update. Stop the relevant service, back up the entire private `DATA_DIR` and external settings, update by the original installation method and verify readiness after restart. Do not run a second instance to force a listener off the port.

For a supported update, the launcher checks the installed version before and after draining its own server. If the version changes or another process claims the address, installation stops. Success requires the replacement to confirm its version, bind address, port and requested tray mode. Treat the returned `statusToken` as a temporary secret. The loopback status request to `http://127.0.0.1:20129/update/status` requires it as a bearer token, not as a URL parameter. A rejected installation or an unconfirmed listener after restart can require manual recovery. Do not assume the new version is running from HTTP 202 alone.

## First configuration

1. Set a strong `INITIAL_PASSWORD` in a private environment before exposure. Keep generated secrets stable; consult [`.env.example`](../.env.example).
2. Open `http://localhost:20128/dashboard`.
3. Connect a provider account/API key you are permitted to use. The gateway does not grant upstream subscriptions or quota.
4. Create/copy a gateway API key; do not give clients upstream OAuth refresh tokens.
5. Discover active routes and choose an exact model ID or your configured combo:

```bash
curl http://localhost:20128/api/health
curl http://localhost:20128/v1/models \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY"
```

`KITSUNE_ROUTER_API_KEY` here is a **client-side environment variable holding an issued gateway key**, not a server setting that creates one. A health response checks gateway/storage health, not upstream inference or entitlement.

On current `master`, [the interactive CLI](../cli/README.md#editing-combos-in-the-current-terminal-ui) saves combo members in selection order, including repeats. Changing the dashboard display order does not change fallback priority. If an edit or deletion returns 409, reload and review the saved combo before trying again.

## State and upgrades

Version 1.1.2 upgrades existing SQLite state to [schema 8](MIGRATION.md#schema-8-client-keys-in-usage-records). This replaces raw client keys in usage records with masked labels and stable identities. It does not scrub old backups or remove credentials from configuration.
To move a 1.1.0 managed relay to automatic destinations, deploy a new relay, test it and reassign the provider connections. [Relay upgrade steps](OPERATIONS.md#network-workspace-and-managed-relays)

Keep the same absolute `DATA_DIR`, credentials, installation secrets and mounted
volume when updating. Stop existing processes before upgrading and keep a verified
full-state backup. An upgrade of an established SQLite schema requires a verified
rollback snapshot that includes committed WAL changes. Startup stops before
applying the upgrade if snapshot creation or verification fails.
Fresh legacy JSON imports stop on invalid/unreadable input before publishing
schema stamps or the import marker, preserving the source for repair and retry.
Established SQLite state does not re-import obsolete retained JSON on every boot.
The historical-time migration also canonicalizes valid explicit-zone index
timestamps while retaining changed originals in nullable `sourceTimestamp`.
Invalid or zone-unknown values remain stored and do not fabricate a date-window
match. Existing monetary/daily history and frozen quotes are retained. Fresh
legacy missing/null timestamps and costs stay unknown; explicit zero costs stay zero.
The versioned migration ledger is separate from the declarative backup target;
do not manually change either metadata version to force startup.
See the [deep stability audit](audit/2026-11-17-deep-stability-audit.md) for actual
upgrade fixtures and the distinction between local checks and published artifacts.

Defaults: `~/.kitsune-router` on macOS/Linux and `%APPDATA%\kitsune-router` on Windows. `DATA_DIR=/absolute/path` overrides discovery and relocation. Configuration and usage live in `db/data.sqlite`; retain `secrets.json`, `machine-id`, `auth/` and `mitm/` alongside it. Not all provider credentials are guaranteed encrypted at rest. Protect the directory and backups.

For ZenRouter/9Router, stop the source and its helpers and back up the entire directory. First startup can discover `~/.zenrouter` or `~/.9router`, verify a consistent snapshot and copied files, then create the new directory without deleting originals. Existing destinations are never merged/overwritten. See [MIGRATION.md](MIGRATION.md) for source selection, skip controls, certificate/key preservation and rollback.

Directory migration stops if it cannot verify native or same-UID ownership. On restricted Linux, stop the old process, back up its state and set an explicit `DATA_DIR` to keep it in place, or request a privileged review. The historical Linux checks cover only the documented configurations. Native Windows and macOS directory migration still await validation. See the [1.0.7 source notes](../releases/RELEASE_NOTES_v1.0.7.md) for the original checks and the [release history](../CHANGELOG.md) for version-specific artifact records.

For containers use [DOCKER.md](../DOCKER.md), keep the same volume mounted at the effective absolute `DATA_DIR` (`/app/data` by default or a supported custom path), and verify the canonical image/version before pulling. Remote access requires authenticated HTTPS and a reviewed proxy/firewall policy. See [integrations](INTEGRATIONS.md) and [operations](OPERATIONS.md).

### Shared SQLite state on one host

Native SQLite processes can share the same absolute `DATA_DIR` on one host with
a local filesystem that supports SQLite file locks and WAL shared memory. Mount
the whole data directory so each process sees the same database and the
`data.sqlite-wal` and `data.sqlite-shm` sidecars. Use separate state for gateways on
different hosts and for deployments using network filesystems such as NFS or SMB.
SQLite allows readers alongside a writer and serializes write transactions
across connections. A synchronous database call can block its own gateway
thread while waiting for a lock and may return `SQLITE_BUSY`. [SQLite WAL](https://sqlite.org/wal.html)

For shared WAL, verify the loaded engine in every participant, including backup
or maintenance tools that write or checkpoint the database. Use SQLite 3.51.3
or later, or a build with the vendor's WAL-reset fix such as 3.50.7 or 3.44.6.
Bun 1.4.5 bundles SQLite 3.54.1 on Linux; Bun on macOS uses the system SQLite.
Check the `[DB] Driver` startup message and query `SELECT sqlite_version()`
through the engine actually in use.
[SQLite WAL-reset fix](https://sqlite.org/wal.html#the_wal_reset_bug) ·
[Bun SQLite](https://bun.com/docs/runtime/sqlite#wal-sidecar-file-cleanup)

Older launchers can stop another process during startup. Current source
launchers no longer sweep the machine for port owners. For deliberately
managed same-host replicas, start each production server directly
under a supervisor with its own listener and coordinate upgrades and auxiliary
processes. Use the same time zone for all replicas so local-day usage buckets
align. Each gateway tracks its own active requests and in-flight account
coordination. An open usage dashboard detects committed usage from other
gateways. [SQLite ownership and recovery](MIGRATION.md#sqlite-engine-ownership-and-recovery)
