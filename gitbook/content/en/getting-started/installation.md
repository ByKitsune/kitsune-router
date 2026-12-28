# Installation

Run `bun --version` first. The [published 1.1.2 launcher](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2) and the source gateway require **Bun 1.4.4 or newer**. The package comes from the npm registry, but Node.js and npm are no longer supported for gateway installation or execution. Your editor or SDK keeps its own runtime.

**Upgrading?** Before installing, stop the old gateway, tray and helpers. Back up the entire private data directory and the service's effective secrets. Keep the same absolute `DATA_DIR` or container mount. Read [migration and rollback](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md) before starting a new writer. For an existing checkout use the [source update procedure](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-22-js-router.md#updating-a-running-source-installation), not the fresh secret generator below.

## Launcher 1.1.2

Set a strong `INITIAL_PASSWORD` privately before first use. Bun runs lifecycle scripts only for trusted packages. Review the launcher's `postinstall` hook before granting trust: it can prepare private state and the managed tray package. Don't use elevated privileges to bypass a permissions error.

For a one-off launch:

```bash
bunx @bykitsune/router@1.1.2 --host 127.0.0.1
```

Or install globally:

```bash
bun add -g @bykitsune/router@1.1.2
kitsune-router --check-install
kitsune-router --host 127.0.0.1
```

`--check-install` checks for a usable server bundle without starting it. Keep `--host 127.0.0.1` for local use; the launcher can otherwise listen on all interfaces. Inspect options with `kitsune-router --help` and global packages with `bun pm -g ls`. To remove just the launcher, use `bun remove -g @bykitsune/router`. This leaves your state in place.

## Source checkout

The default JavaScript `master` branch includes [changes after the release](/en/changelog/). For the exact published source choose [tag v1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) instead. Run from the repository root. Bun uses the committed `bun.lock`; CI and the source container pin Bun 1.4.5.

Record the commit you build. The tag and later checkouts can both display **1.1.2**. On later source, if you replace a packaged launcher while the gateway is running, the sidebar distinguishes **Installed** from **Running**. Restart the intended service before relying on a new feature. Setting `KITSUNE_ROUTER_DISABLE_UPDATE_CHECK=1` at launch skips optional registry checks and notices, not local version reporting. Containers skip npm notices automatically; verify images separately.

**Fresh source installation only** (POSIX shell): `next dev` does not provision secrets like the launcher. Login requires a strong `JWT_SECRET` of at least 32 characters. Generate the external `kitsune-router.source.env` once. Review the path first: this example selects a new absolute `.data` directory and will not relocate an older installation. Never commit, print or shell-source the secret file.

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

For production, stop the development server first. Keep private `.env` files out of the checkout and build with isolated state, not a live operator database. Use the same external runtime file on every restart. The standalone server changes working directory and reads `HOSTNAME` and `PORT` from its environment, not launcher flags.

```bash
build_state="$(mktemp -d)" &&
  DATA_DIR="$build_state" bun run build &&
  HOSTNAME=127.0.0.1 bun --env-file="$kitsune_env" .next/standalone/custom-server.js
```

See [source setup](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INSTALLATION.md#source-checkout) for environment loading and build isolation.

## State and migration

- **Default launcher state:** `~/.kitsune-router` or `%APPDATA%\kitsune-router` on Windows. Without `DATA_DIR`, startup can migrate stopped ZenRouter/9Router state by verifying a consistent SQLite snapshot and the copied files. It keeps the originals and refuses to overwrite existing state.
- **Explicit state:** An absolute `DATA_DIR` skips relocation, not schema updates. Keep `db/data.sqlite`, `secrets.json`, `machine-id`, `auth/`, `mitm/` and the effective `JWT_SECRET`, `API_KEY_SECRET` and `MACHINE_ID_SALT` together. A database export alone cannot restore installation keys or trusted roots.
- **First 1.1.2 startup:** Bun's built-in `bun:sqlite` upgrades older supported databases to [schema 8](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md#schema-8-client-keys-in-usage-records). The December 28 source still uses schema 8 and migration ledger 5. Allow space for a verified rollback snapshot and replacement index. Don't open the upgraded database with an older writer.

Check `/api/health`, sign in and verify saved providers, keys and usage before resuming traffic. See [quick start](/en/getting-started/quick-start/) or [container deployment](/en/deployment/cloud/).
