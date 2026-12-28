# Kitsune Router CLI

**Your models. Your routes.** A provider-neutral AI gateway maintained and
sponsored by [ByKitsune](https://bykitsune.com/).

The [published 1.1.2 launcher](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) is a separate package from the source dashboard. The npm registry distributes [@bykitsune/router](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2), which includes the production server and installs the `kitsune-router` command. Use **Bun >=1.4.4** to install and run it. The only SQLite driver is `bun:sqlite`; Node.js and the npm CLI are not supported runtimes or installation paths.

**Already running a gateway?** [Stop the old service and back up its private state](#existing-installations) before installing or starting another launcher. Older launchers can stop another instance. Do not use a second launch to check whether the first is running.

## Install and start

For a fresh installation, check `bun --version`, set a strong `INITIAL_PASSWORD` in the private launch environment and choose **one** method. The default bind address is `0.0.0.0`; these examples restrict access to the local machine.

Bun runs dependency lifecycle scripts only for trusted packages. Review the [postinstall hook](https://github.com/ByKitsune/kitsune-router/blob/v1.1.2/cli/hooks/postinstall.js) before approving trust. It can migrate state, prepare installation secrets and install the optional tray dependency. If it did not run or could not prepare state, startup checks again.

Run the pinned package without a global installation:

```sh
bunx @bykitsune/router@1.1.2 --host 127.0.0.1
```

Or install it globally under the account that will run the gateway:

```sh
bun add -g @bykitsune/router@1.1.2
kitsune-router --check-install
kitsune-router --host 127.0.0.1
```

`--check-install` checks the production bundle without starting it; it does not test the database, dashboard login or an upstream account. [Installation guide](https://github.com/ByKitsune/kitsune-router/blob/v1.1.2/docs/INSTALLATION.md)

### Connect a coding client

Open `http://127.0.0.1:20128/dashboard`, connect a provider you are authorized to use and create or copy a **gateway API key**. Keep upstream API keys and OAuth tokens on the server. Use an enabled ID from `/v1/models` or a configured combo.

- [Codex CLI](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md#codex-cli): set the provider key to `kitsunerouter`, use `http://127.0.0.1:20128/v1` and `wire_api = "responses"`. Supply the issued key through the client's `KITSUNE_ROUTER_API_KEY`.
- [Claude Code](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md#claude-code): set `ANTHROPIC_BASE_URL` to `http://127.0.0.1:20128` and `ANTHROPIC_AUTH_TOKEN` to the gateway key. Claude Code appends `/v1/messages`.
- OpenAI-compatible Chat clients usually take the `/v1` base and call `/v1/chat/completions`. The gateway translates compatible requests and replies; choose a destination that supports the tools and media you need.

No ByKitsune account or prescribed provider order is required. Local-first does not mean offline. Every upstream's account permissions, terms, quota and charges still apply. If a model or workspace refuses access, check the exact reason with the provider or administrator. A successful login or key check cannot grant a missing permission. Do not repeat a policy denial through another account.

**Third-party Antigravity or Gemini CLI OAuth can lead to suspension or a permanent ban.** Both profiles default to off. Review [Google OAuth risk](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-22-js-router.md#google-oauth-risk) before deciding. Only an explicit launch-time `KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED` setting naming `antigravity`, `gemini-cli` or both, comma-separated, opts in. Restart for changes. The decision covers every saved and new account of the selected profiles. An imported `DATA_DIR/.env` cannot opt you in. Consent is not provider authorization. Official clients and Gemini API keys use separate access paths.

## Launcher options

These options are for the pinned 1.1.2 package. For the additional flags on `master`, see [the source launcher](#supervised-launcher-in-a-source-checkout).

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

Use authenticated HTTPS and a reviewed firewall policy for remote access. On a headless Linux system with no graphical display or interactive terminal, use the published launcher's log option:

```sh
kitsune-router --no-browser --log --host 127.0.0.1
```

`kitsune-router xai video` is a client of an already running gateway, not another way to start it. Check `kitsune-router xai video --help` before submitting a potentially billable job.

## Existing installations

1. Before installation, finish outstanding requests and sign-ins. Stop the old gateway, tray and helpers through their normal controls. Check service and login startup entries so they cannot restart the old writer. Keep the same service account, absolute `DATA_DIR` and effective `JWT_SECRET`, `API_KEY_SECRET` and `MACHINE_ID_SALT`, including overrides supplied outside the directory.
2. Back up the **entire stopped directory** privately, including `db/`, `secrets.json`, legacy `secrets.env` and `.env` if present, `machine-id`, `auth/` and `mitm/`. A database export is not a credential or certificate backup. Do not regenerate secrets, replace trusted roots or copy a live SQLite file.
3. Upgrade the scoped package, not a package named after the binary. Start once with the original environment. The first 1.1.2 startup on older state upgrades usage to [SQLite schema 8](https://github.com/ByKitsune/kitsune-router/blob/v1.1.2/docs/MIGRATION.md#schema-8-client-keys-in-usage-records). Allow space for the verified snapshot and conversion. Usage labels become masked; stored configuration and old backups remain sensitive. Recorded costs are not automatically repriced.
4. Check `/api/health`, dashboard login, accounts, keys, combos and **Usage → Usage by API Key**. If a stream or tool call was interrupted, check provider activity and recorded usage before sending it again. A reported total does not establish a missing token split. An API-equivalent estimate for Codex or Claude Code is not a subscription invoice.

An explicit absolute `DATA_DIR` keeps state in place. Without one, a stopped `~/.zenrouter` or `~/.9router` installation can be copied into `~/.kitsune-router` (Windows: corresponding directories under `%APPDATA%`). Existing installations are not merged. Originals stay available for rollback. A busy, damaged or ambiguous source stops migration. On restricted Linux systems, missing permission to inspect same-user process descriptors also blocks relocation. After a verified backup, retain the stopped installation in place with its absolute `DATA_DIR` or request an ownership review; do not remove locks or weaken permissions.

If setup reports a permissions or secret-file error, check that the service user can read and write its own private state. The launcher resolves the three runtime secrets independently, using valid environment overrides, agreeing persisted values or generated values for missing keys. Each requires at least 32 characters. An explicit override does not rewrite an existing stored key. Keep supplying the same override until you reconcile the files privately.

For [rollback](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md#rollback), stop the new writer and restore a compatible copy with its matching secrets. Later activity does not merge back. Never share state, service environments or secret values in issues.

## Supervised launcher in a source checkout

These instructions cover **`master` after v1.1.2**, not the published package. Updating a checkout does not replace a globally installed launcher. Follow [source setup](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INSTALLATION.md#source-checkout) to install locked dependencies and build the production server with Bun. From the checkout root, check the bundle, then supply the existing private service environment when launching:

```sh
bun --no-env-file cli/cli.js --check-install
bun --no-env-file cli/cli.js --foreground --host 127.0.0.1 --skip-update
```

- `--foreground` (alias `--supervised`) forwards server logs and disables the tray, terminal menu and internal restarts. The supervisor owns restarts. Do not combine it with `--tray`. A noninteractive launch also skips the UI by default; use `--log` for server output if not using `--foreground`.
- `--no-logs` discards worker stdout and stderr even in the foreground. It conflicts with `--log` and does not hide the worker's failure status or disable usage accounting. `--smol` asks Bun to collect garbage more often in the server process; it is not a memory limit.
- For an interactive terminal without a tray, use `--no-tray` (alias `--disable-tray`). It overrides `TRAY_MODE=1`, removes **Hide to Tray** and conflicts with `--tray`. `--skip-update` does not select a tray.
- A busy address is a startup error. This source launcher does **not** kill an existing listener or trust a PID file as proof of ownership. Identify the owner. Stop your own service normally during a planned upgrade, or use a free `--port` and independent state for a separate evaluation.
- On exit the launcher requests a managed drain over private IPC. The server has `KITSUNE_ROUTER_SHUTDOWN_DEADLINE_MS` (15 seconds by default) to drain HTTP, flush accounting and close SQLite. Allow at least five extra seconds in the supervisor. Forced termination of a stuck owned child tree reports failure. [Transport and shutdown budgets](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md#transport-budgets)
- Missing tray permissions or a failed three-second readiness check at startup leave the server running. **Hide to Tray** requires a ready tray and does not enable login startup. On Linux and Windows, hiding drains the old server and waits for the background launcher to confirm both the listener and tray. If that handoff fails, check whether the gateway needs a manual restart. Opting into login startup separately saves the resolved `DATA_DIR`, bind address and port. [Synthetic lifecycle checks](https://github.com/ByKitsune/kitsune-router/blob/v1.1.0/docs/audit/2026-11-17-upstream-reconciliation.md) do not establish native Windows shutdown or Windows/macOS tray behavior.

### Version checks on current source

`--version` reports the launcher you invoked, not the worker already serving requests. With a packaged launcher, the dashboard compares the installed `@bykitsune/router` package with the registry. If a manual replacement changed the package on disk, reload the dashboard to see **Installed** and **Running** separately. Restart through the service that owns the gateway to activate the replacement. A source build needs its commit ID; an image needs its digest.

`--skip-update` skips only the interactive launcher's registry lookup. Tray and supervised launches already skip that lookup. Set `KITSUNE_ROUTER_DISABLE_UPDATE_CHECK=1` in the launch environment to suppress both launcher and dashboard update checks while keeping local version reporting. Choosing **Update** in the terminal shows an installer command and exits; it does not run the installer. Use your original installation method after backing up.

### Editing combos in the current terminal UI

Choose **Terminal UI → Combos → Create New Combo**. Enter a name, then select at least two model numbers in the order you want. `done` saves the full provider/model IDs, including nested paths and repeated selections; `cancel` abandons creation. For ordered fallback the first entry has priority. Rearranging combo cards in the browser does not change this chain.

In **Edit Combo**, selecting models replaces the chain. To rename only, enter the new name and leave the model picker without adding any models. Edits and deletions use the revision you reviewed. On **HTTP 409**, reload the list and compare the current name and members before retrying. Renaming a linked child can change its parent even if nobody edited the parent directly.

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

## Source and license

- [Repository](https://github.com/ByKitsune/kitsune-router) · [Current migration guide](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)
- [Historical 1.1.1 source](https://github.com/ByKitsune/kitsune-router/tree/v1.1.1) and [migration guide](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/docs/MIGRATION.md)
- [Release notes](https://github.com/ByKitsune/kitsune-router/releases)
- [Issues](https://github.com/ByKitsune/kitsune-router/issues)

MIT licensed. Existing upstream copyright and attribution notices remain in
`LICENSE`; ByKitsune sponsorship does not replace historical authorship.
