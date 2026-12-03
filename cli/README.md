# Kitsune Router CLI

**Your models. Your routes.** A provider-neutral AI gateway maintained and
sponsored by [ByKitsune](https://bykitsune.com/).

The npm package installs the `kitsune-router` executable. [@bykitsune/router 1.1.1](https://www.npmjs.com/package/@bykitsune/router/v/1.1.1)

Version 1.1.1 prefers Bun for the server and uses its native SQLite driver. Node.js remains available for compatible installations. The launcher keeps existing state in the configured data directory. [1.1.1 release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1)

## Historical releases

Version 1.0.8 addressed the installer issue observed in 1.0.7. Its published npm package passed two offline starts with persisted keys and sessions on Node.js 24.19 and npm 11.17. [1.0.8 publication record](https://github.com/ByKitsune/kitsune-router/blob/v1.1.0/releases/RELEASE_NOTES_v1.0.8.md)

**Published 1.0.7 and known installer issue.** npm, canonical GHCR and GitHub
Release published immutable `b7f77d07`; original bytes/assets remain unchanged.
Sequential SQLite/tray `--no-save` installs prune siblings. The contained offline
CLI did not reach health in 30 seconds during synchronous self-heal; its final
driver/outcome was not observed, so a hard database failure is not established.
The successful Docker entrypoint smoke is a separate path. [1.0.7 publication record](https://github.com/ByKitsune/kitsune-router/blob/v1.1.0/releases/RELEASE_NOTES_v1.0.7.md)

**Historical 1.0.2 verification**, at immutable `65c8b97d783becab3f1e1210d2ab9ce67992e13b`:
9,041 passed, 100 skipped, zero failed assertions/suites; strict lint and builds
passed. **Its npm publication was blocked:** publish was denied with E403 requiring
two-factor authentication or a granular token with bypass 2fa enabled; public
readback remained HTTP 404. Secret replacement through GitHub's UI had not been
confirmed at that check. Original CI artifact `12718343077`
independently passed help/version/runtime/upgrade smoke, retained state/keys,
mode 0600 and graceful exit 0, but npm acceptance/readback remained blocked.
GHCR recovery published a verified and smoke-tested **private** container;
anonymous access was not confirmed at that check. See Docker
guidance for authorized access/digest pinning. No GitHub Release was created.
Both older attempt tags
remain immutable; the 1.0.1 npm failure cause remains unknown. See the
[1.0.2 notes](https://github.com/ByKitsune/kitsune-router/blob/v1.1.0/releases/RELEASE_NOTES_v1.0.2.md).
These records do not determine current-release availability.
Historical 0.x packages retain their original ZenRouter identities.

## Install and start

Install with npm on **Node.js >=22.19.0**. Installing Bun also makes it available to launch the server.

```sh
npx @bykitsune/router@1.1.1
# Or install once:
npm install -g @bykitsune/router@1.1.1
kitsune-router
```

For npm clients that request lifecycle-script approval, review the package's
`postinstall` hook. It prepares private state and managed runtime packages.
The following global install approves the hook for this exact release.

```sh
npm install -g --allow-scripts=@bykitsune/router@1.1.1 @bykitsune/router@1.1.1
```

This option is specific to npm's global installation workflow. Other npm clients
can use the standard commands above. [Installation guide](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/docs/INSTALLATION.md)

Open `http://localhost:20128/dashboard`, connect the providers you choose, and
generate a gateway key. No ByKitsune account or hosted API purchase is required.
Provider availability, account permissions, terms, and charges still apply.

## Launcher options

```text
Usage: kitsune-router [options]

  -p, --port <port>   Server port (default: 20128)
  -H, --host <host>   Bind address (default: 0.0.0.0)
  -n, --no-browser    Do not open the browser automatically
  -l, --log           Show server logs
  -t, --tray          Run in the system tray where supported
  --skip-update       Skip the update check
  --check-install     Verify the installed production bundle without starting the gateway
  -h, --help         Show help
  -v, --version      Show version

Commands:
  xai video --help   See asynchronous xAI video job options
```

The launcher binds all interfaces by default. Use `--host 127.0.0.1` for local-only
access and configure strong authentication before exposing it remotely.
Use an absolute `DATA_DIR` environment variable for a custom state location.

On Linux, a noninteractive service without a graphical display can run the following
command. It prints its URL, writes server logs, and skips the tray and terminal menu.
An explicit `--tray` still reports whether the desktop tray is available.

```sh
kitsune-router --no-browser --log --host 127.0.0.1
```

Current source waits for its server's managed HTTP/usage/database drain when
quitting, updating or replacing the foreground instance with a background tray.
The grace period follows `KITSUNE_ROUTER_SHUTDOWN_DEADLINE_MS` (15 seconds by
default), then a stuck owned process tree is terminated and failure is reported.
Windows uses a private launcher/server IPC channel because Node cannot catch its
termination signal there. These source changes do not alter older published
artifacts; native Windows behavior still requires platform-specific verification.

Current source also waits for an owned native tray child to acknowledge readiness
before reporting a working tray. A three-second handshake timeout, early exit or
startup error disposes the failed tray child while the gateway remains available;
the Hide action is refused without a ready tray. This lifecycle is covered by
synthetic process/HTTP fixtures, not a claim that a real Windows/macOS tray icon
was tested in the Linux cloud environment. See the
[source reconciliation audit](https://github.com/ByKitsune/kitsune-router/blob/v1.1.0/docs/audit/2026-11-17-upstream-reconciliation.md).

The launcher prefers Bun >=1.4.4 for the gateway when available. A Node
launcher can use `KITSUNE_ROUTER_RUNTIME=node` to retain Node.js. Bun uses
`bun:sqlite` first and needs no addon installation when its built-in engine is
available. Optional `better-sqlite3` 13.2.0 is Bun's native fallback and Node's
first choice. Node can also use `node:sqlite`. One data directory retains
settings, credentials and history across runtime changes. The bundled SQL.js fallback requires
`KITSUNE_ROUTER_SQLJS_SINGLE_PROCESS=true` and exclusive data directory ownership.

## Existing installations

Stop the old gateway and helpers, then back up the whole old data directory.
First startup discovers supported legacy state and copies it into
`~/.kitsune-router` (Windows: `%APPDATA%/kitsune-router`) if no target exists.
Database, runtime secrets, machine identity, auth keys and existing certificates
stay together. Originals remain available for rollback; busy, damaged or
ambiguous state fails closed. An explicit `DATA_DIR` remains authoritative.

Read the [migration guide](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/docs/MIGRATION.md)
before upgrading. Do not share data directories or secret values in issues.

## Source and license

- [Repository and source setup](https://github.com/ByKitsune/kitsune-router/tree/v1.1.1)
- [Release notes](https://github.com/ByKitsune/kitsune-router/releases)
- [Issues](https://github.com/ByKitsune/kitsune-router/issues)

MIT licensed. Existing upstream copyright and attribution notices remain in
`LICENSE`; ByKitsune sponsorship does not replace historical authorship.
