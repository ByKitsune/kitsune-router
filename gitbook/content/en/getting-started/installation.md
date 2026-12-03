# Installation

**Kitsune Router 1.1.0**. Check the release tag, the exact npm package and the versioned image before installation. [GitHub Release v1.1.0](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.0) · [@bykitsune/router@1.1.0](https://www.npmjs.com/package/@bykitsune/router/v/1.1.0) · [ghcr.io/bykitsune/kitsune-router:1.1.0](https://github.com/orgs/ByKitsune/packages/container/package/kitsune-router)

The npm launcher requires Node.js 22.19.0 or later. Use Bun for the source checkout.

**Historical 1.0.2 distribution readback:**

**1.0.2 source verified; container published privately; npm blocked.** Runtime tag stays `65c8b97d`. Recovery `40485038668` published GHCR with authenticated digest/provenance/SPDX readback and published-image smoke passed. The package remains **private**; Public was selected but not confirmed, anonymous grants HTTP 401. Use source installation or authorized [container access](/en/deployment/cloud/). npm `@bykitsune/router` remains E403-denied with public readback HTTP 404; user-managed token replacement is not confirmed. Those observations did not establish npm availability; the old release required its own publication/readback verification. [Evidence](/en/changelog/).

Both old tags remain immutable. v1.0.1 at `74583402` passed SSH/CI, but its GHCR gate failed before login/push and npm publish failed (cause not yet known; public readback HTTP 404 on 2026-10-27). No canonical GHCR 1.0.1 image was published and no GitHub Release was created. v1.0.0 at `390a6567` did not publish npm/GHCR after its migration-test failure. See [release history](/en/changelog/); source tags are not registry artifacts.

## Launcher 1.1.0 — after publication and readback

```bash
npx @bykitsune/router@1.1.0
# Or:
npm install -g @bykitsune/router@1.1.0
kitsune-router
```

Use `npm ls -g @bykitsune/router` to inspect the installed package and `npm uninstall -g @bykitsune/router` to remove the launcher without deleting state. Do not run arbitrary npm lifecycle scripts as root to work around a permissions problem.

The launcher can bind to all interfaces by default. For local-only use, append `--host 127.0.0.1`; inspect supported options with `kitsune-router --help`. Local-first is not an automatic network-isolation guarantee.

## Source checkout

Run at the root of the confirmed repository or an existing checkout, not an `app/` subdirectory.

For a **fresh** source install only, generate the session secret once in private external `kitsune-router.source.env` (POSIX shell/Bun). `next dev` does not use the launcher's generator: dashboard login fails without a strong `JWT_SECRET` of at least 32 characters. For upgrades retain the effective existing JWT/API/identity secrets and absolute `DATA_DIR` using the [migration guide](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md). Review other example values only for fresh setup; never commit or print `kitsune-router.source.env`.

Use Bun for source development and production. [Bun source setup](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INSTALLATION.md#source-checkout)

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

For production source builds use `bun run build` followed by `HOSTNAME=127.0.0.1 bun --env-file="$kitsune_env" .next/standalone/custom-server.js`; keep `DATA_DIR` absolute because standalone execution changes working directory. No build/test result is implied by these commands.

## State and migration

Defaults are `~/.kitsune-router` or `%APPDATA%\kitsune-router` on Windows. An explicit `DATA_DIR` stays authoritative. Active state is SQLite at `db/data.sqlite`, not `db.json`; retain `secrets.json`, `machine-id`, `auth/` and `mitm/` too.

Stop ZenRouter/9Router and helpers, back up the whole private directory, and read the [migration guide](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md). Default startup can verify/copy legacy state without deleting originals or overwriting an existing destination. Preserve secrets, crypto derivation constants and trusted roots. Containers keep the same volume/mount at the effective `DATA_DIR` (`/app/data` by default); retain supported custom paths rather than replacing them.

Set a strong `INITIAL_PASSWORD` before exposure; then follow [quick start](/en/getting-started/quick-start/). For canonical GHCR access and linux/amd64 limitations, see [Docker](https://github.com/ByKitsune/kitsune-router/blob/master/DOCKER.md).
