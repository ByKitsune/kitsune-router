<div align="center">
  <img src="public/brand/bykitsune-favicon.png" width="96" height="96" alt="Kitsune Router — ByKitsune" />
  <h1>Kitsune Router</h1>
  <p><strong>Your models. Your routes.</strong></p>
  <p>A provider-neutral, local-first AI gateway. Maintained and sponsored by <a href="https://bykitsune.com">ByKitsune</a>.</p>
  <p><a href="https://github.com/ByKitsune/kitsune-router">GitHub</a> · <a href="https://github.com/ByKitsune/kitsune-router/releases">Releases</a> · <a href="CHANGELOG.md">Changelog</a> · <a href="LICENSE">MIT license</a></p>
</div>

Kitsune Router connects coding tools, agents and SDKs to the providers **you choose** through a local dashboard and compatible APIs. Configure accounts, model combos, fallback, translation and usage tracking without a required ByKitsune account or a prescribed provider order. Requests still go to the upstreams you configure; local-first does not mean offline inference.

## Rust gateway · 2.0.0-alpha.1

[`master`](https://github.com/ByKitsune/kitsune-router/tree/master) contains the Rust gateway and its compatibility worker. [`js`](https://github.com/ByKitsune/kitsune-router/tree/js) preserves the previous JavaScript source at `d22352d`. The default gateway keeps the dashboard and provider adapters running on a local Bun worker. Standalone Rust covers a subset of the API. See the [endpoint matrix](gateway/research/endpoints.md) and [test results](gateway/research/validation.md).

Build from the repository root with stable Rust, a C compiler, Python 3 and Bun 1.4.5. Use a fresh data directory for this alpha. The worker can migrate an existing database on startup.

```sh
cargo build --release --locked --manifest-path gateway/Cargo.toml
python3 gateway/tools/build_worker.py
./gateway/start.sh
```

Open the [dashboard](http://localhost:20128/dashboard). For standalone Rust, skip the worker build and follow the [configuration guide](gateway/README.md#rust-mandiri). Review the [provider updates](gateway/research/client-updates.md) and [November and December upstream review](gateway/research/9router.md).

**Google account warning.** Using Gemini CLI or Antigravity OAuth in a third-party gateway can cause suspension or a permanent ban. Both profiles are disabled by default. [The operator guide](gateway/research/google.md) explains the separate opt-ins, their effect on saved accounts and the official client options.

## JavaScript application · version 1.1.1

The rest of this page covers the bundled v1 application. Published `1.1.1` artifacts contain the JavaScript version. [1.1.2 source changes](CHANGELOG.md#112)

The source branch includes the December 12 publisher release review, updated models.dev pricing and capability references, and separate Codex and OpenAI API routes for GPT-6.3 Astra. [Client releases](docs/audit/2026-12-12-client-releases.md) · [Model inventory](docs/audit/2026-12-12-modelsdev-refresh.md)

Version 1.1.1 lets Cloudflare, Deno and Vercel relays follow the built-in provider endpoint catalog. Leave additional origins empty for built-in endpoints or add an exact HTTPS origin for a custom host. To enable automatic routing on an existing installation, deploy a new relay and move its provider connections. [Release notes](releases/RELEASE_NOTES_v1.1.1.md) · [1.1.1 release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1)

## Quick start

From source, use **Bun >=1.4.4** — Bun is the only supported runtime (Node.js/npm support was removed).
The source container and CI pin Bun **1.4.5**.

```bash
# Run the versioned CLI:
bunx @bykitsune/router@1.1.1

# Or install the launcher globally:
bun add -g @bykitsune/router@1.1.1
kitsune-router
```

Bun runs lifecycle scripts only for trusted packages. The CLI's `postinstall`
prepares private state and the managed tray package; review that hook before
approving trust for a global installation.

For a source checkout, run these commands from the repository root (there is no `app/` subdirectory):

For a **fresh** source install, generate the session secret once in a private external `kitsune-router.source.env` as below (POSIX shell and Bun). `next dev` does **not** use the launcher's automatic secret setup; without a strong `JWT_SECRET` of at least 32 characters dashboard login fails. For an upgrade/migration, retain the existing effective `JWT_SECRET`, `API_KEY_SECRET`, `MACHINE_ID_SALT` and absolute `DATA_DIR` instead; follow [migration](docs/MIGRATION.md) before starting.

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

The canonical repository is available; an existing checkout can also be used. The launcher can bind beyond loopback by default; for a local-only session use `kitsune-router --host 127.0.0.1` (or append `--host 127.0.0.1` to bunx). Set a strong `INITIAL_PASSWORD` in your private environment before exposing the service. Open `http://localhost:20128/dashboard`, connect a permitted upstream, create/copy a gateway API key, and select a model actually listed by your installation.

For a production build, run `bun run build` and start it with `bun --env-file="$kitsune_env" .next/standalone/custom-server.js`. Bun imports the committed npm lockfile during frozen installation. See the [source installation guide](docs/INSTALLATION.md#source-checkout).

Application and documentation fonts are included in their locked dependency trees; their builds do not fetch Google Fonts. Install dependencies before building.

Keep the external configuration file private. Use a writable absolute data directory and retain the existing secrets and state path on upgrade. The environment reference describes optional settings for logging, routing, storage and deployment. [Environment reference](.env.example)

The example file sits outside the checkout so production tracing cannot embed
it. The development parent parses it as data and starts Next without copying
`--env-file` into a worker's `NODE_OPTIONS`; do not source this JSON-quoted env
file as shell code. For production build/start commands, external configuration upgrades and
restricted-cache installation guidance, follow [source installation](docs/INSTALLATION.md#source-checkout).

| Address | Purpose |
| --- | --- |
| `http://localhost:20128/dashboard` | Provider, credential, combo and usage management |
| `http://localhost:20128/v1` | OpenAI-compatible client base URL |
| `http://localhost:20128/v1/messages` | Anthropic-compatible Messages endpoint |
| `http://localhost:20128/v1/models` | Available model/route discovery |
| `http://localhost:20128/api/health` | Health probe; not proof of upstream availability |

### Official ByKitsune provider

Open **Providers → Connect ByKitsune**, add an API key from
[ByKitsune's key dashboard](https://bykitsune.com/dashboard?tab=keys), then use
**Fetch Models** to load the live catalog. The upstream base URL is
`https://api.bykitsune.com/v1`; authentication uses `Authorization: Bearer <key>`.
Use the listed `bykitsune/<model-id>` routes in clients. The catalog comes from
the authenticated deployment rather than a bundled seed list.

### Containers

Use the **linux/amd64** image from GHCR. Inspect its version digest before deployment. [Docker guide](DOCKER.md) · [1.1.1 release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1)

```bash
docker run -d --name kitsune-router \
  --platform linux/amd64 \
  -p 127.0.0.1:20128:20128 \
  -v kitsune-router-data:/app/data \
  -e DATA_DIR=/app/data \
  -e INITIAL_PASSWORD \
  --restart unless-stopped \
  ghcr.io/bykitsune/kitsune-router:1.1.1
```

Set `INITIAL_PASSWORD` securely in the invoking environment first. The example uses default `/app/data`; for a supported custom absolute `DATA_DIR`, keep the same existing volume mounted at that exact effective path. Do not substitute an empty volume just to rename the service. See [Docker](DOCKER.md).

## Capabilities and limits

- **Multi-provider routing:** explicit model combos and account pools, with quota-aware fallback and cancellation/error handling. No bypass of provider quotas, regional restrictions or terms.
- **Protocol translation:** Chat Completions, Responses, Anthropic Messages, Gemini and Ollama-compatible surfaces, with route-specific support. Unrepresentable controls or documents may be rejected rather than silently discarded.
- **Local state:** SQLite configuration/usage plus installation secrets and optional auth/certificate files. Protect the whole data directory; do not assume all stored provider keys are encrypted at rest.
- **Optional token-saving tools** include JavaScript RTK filters based on `v1.2.1` with selected `v1.3.0` fixes, Caveman `v5.1.0` and Ponytail `v5.4.0` prompt projections, managed Headroom `v0.46.0`, and opt-in PXPIPE `v0.18.4`. Savings, answer quality, and latency depend on the workload. [Component releases](docs/audit/2026-12-12-token-saver-components.md) · [Headroom setup](docs/OPERATIONS.md#local-and-remote-access)
- **Usage visibility:** measured tokens, known cost subtotals and unknown prices are distinct. Estimates are not invoices; subscription credits are not API-dollar charges.

## Migrating from ZenRouter / 9Router

Stop the old gateway and its helpers, then back up the **entire** state directory. Without an explicit `DATA_DIR`, first startup can migrate `~/.zenrouter` or `~/.9router` to `~/.kitsune-router` (Windows uses `%APPDATA%`). It verifies a consistent database snapshot and retained files, leaves originals in place, and refuses to overwrite an existing destination. `DATA_DIR` remains authoritative.

Preserve `secrets.json`, `machine-id`, `auth/`, and `mitm/` as well as the database. Encryption derivation constants and existing trusted certificate roots are intentionally retained. Rename project environment settings to `KITSUNE_ROUTER_*`, re-apply client presets using `kitsunerouter`, and use extension headers named `x-kitsune-router-*`. Standard `/v1/*` paths and port **20128** do not change. There is no required old-command/provider-key alias. Read [MIGRATION.md](docs/MIGRATION.md) before switching.

## Documentation and development

- [Installation](docs/INSTALLATION.md) · [Integrations](docs/INTEGRATIONS.md) · [Operations](docs/OPERATIONS.md)
- [Architecture](docs/ARCHITECTURE.md) · [Processing speed](docs/PROCESSING-SPEED.md) · [Reasoning](docs/REASONING-BUDGETS.md) · [Web search](docs/WEB-SEARCH.md)
- [Tests and verification boundaries](tests/README.md) · [UI design and responsive review](docs/UI-DESIGN.md)
- [Deep stability audit](docs/audit/2026-11-17-deep-stability-audit.md): old-state database upgrades, native Codex Images, logging and cross-format repairs.
- [Agent skills and API workflows](skills/README.md) · [Contributor/agent guidance](CLAUDE.md)
- [Environment settings](.env.example) · [Dependency compatibility](docs/audit/2026-12-04-dependency-refresh.md) · [Native SQLite capacity and queue tuning](docs/audit/2026-12-04-native-sqlite-capacity.md)
- [Model inventory and pricing](docs/audit/2026-12-03-model-inventory.md) · [Network workspace](docs/audit/2026-12-03-network-workspace.md)
- [Upstream issue inventory](docs/audit/2026-12-02-upstream-issue-inventory.md) · [Production roadmap](docs/audit/2026-12-02-production-roadmap.md) · [Audit index](docs/audit/README.md) · [Release history](CHANGELOG.md)

The [historical 1.0.2 evidence](docs/CHANGELOG_v1.0.2.md) separates its runtime,
recovery tooling, npm tarballs and published image. Historical 1.0.8 publication and
access results belong to the [publication follow-up](docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md).

**Languages:** [简体中文](README.zh-CN.md) · [Español](i18n/README.es.md) · [فارسی](i18n/README.fa_IR.md) · [Français](i18n/README.fr.md) · [Indonesia](i18n/README.id-ID.md) · [日本語](i18n/README.ja-JP.md) · [Português](i18n/README.pt-BR.md) · [Русский](i18n/README.ru.md) · [ไทย](i18n/README.th.md) · [Tiếng Việt](i18n/README.vi.md)

## Maintainers, acknowledgments and license

[ByKitsune](https://bykitsune.com) maintains and sponsors Kitsune Router with the community and is highlighted as its primary official provider in the provider library. The highlight does not automatically connect accounts or change routing; users choose their providers and routes.

Kitsune Router continues ZenRouter and its 9Router lineage. Credit remains with their authors and contributors, including Joy, and with [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI), [RTK](https://github.com/rtk-ai/rtk), [Caveman](https://github.com/JuliusBrussee/caveman) and [Ponytail](https://github.com/DietrichGebert/ponytail) for the acknowledged implementations and ideas. The rebrand does not replace upstream copyright notices or historical artifact provenance. See [LICENSE](LICENSE).
