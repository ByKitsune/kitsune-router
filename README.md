<div align="center">
  <img src="public/brand/bykitsune-favicon.png" width="96" height="96" alt="Kitsune Router — ByKitsune" />
  <h1>Kitsune Router</h1>
  <p><strong>Your models. Your routes.</strong></p>
  <p>A provider-neutral, local-first AI gateway. Maintained and sponsored by <a href="https://bykitsune.com">ByKitsune</a>.</p>
  <p><a href="https://github.com/ByKitsune/kitsune-router">GitHub</a> · <a href="https://github.com/ByKitsune/kitsune-router/releases">Releases</a> · <a href="CHANGELOG.md">Changelog</a> · <a href="LICENSE">MIT license</a></p>
</div>

Kitsune Router connects coding tools, agents and SDKs to the providers **you choose** through a local dashboard and compatible APIs. Configure accounts, model combos, fallback, translation and usage tracking without a required ByKitsune account or a prescribed provider order. Requests still go to the upstreams you configure; local-first does not mean offline inference.

## JavaScript on master

[**Update an existing installation**](docs/audit/2026-12-22-js-router.md#updating-a-running-source-installation) · [Balance concurrent requests](docs/LOAD-BALANCING.md) · [Bun CLI and JSON profiles](docs/audit/2026-12-22-js-router.md#source-cli) · [Rust alpha](https://github.com/ByKitsune/kitsune-router/tree/rust/gateway)

The dashboard, gateway and SQLite driver run on Bun. Choose **Least busy** for overlapping requests or **Session Sticky** to prefer the same eligible account across turns. The [December 28 comparison](docs/audit/2026-12-28-upstream-reconciliation.md) maps 9Router and CLIProxyAPI reports to changes **on master after the 1.1.2 release**. The published 1.1.2 package does not contain these changes.

**Google can suspend or permanently ban accounts for third-party Gemini CLI or Antigravity OAuth use.** Both profiles require [explicit opt-in](docs/audit/2026-12-22-js-router.md#google-oauth-risk). The router can stop using a restricted account. It cannot guarantee safety, reverse a suspension or confer access.

| If you need to… | Start here on master |
| --- | --- |
| Reserve an account until a particular time | **Providers → Edit Connection → Pause routing until**. This is separate from [quota limits and account restrictions](docs/OPERATIONS.md#provider-access-decisions). |
| Understand a failed tool call or a stream that ended after HTTP 200 | Keep the `x-request-id` and [trace the request](docs/OPERATIONS.md#trace-a-failed-request). Do not replay a generation if delivery is uncertain. |
| Preserve the exact input of one workflow | [Exclude the relevant savers](docs/OPERATIONS.md#token-saver-scope) for its combo. This does not turn off endpoint translation. |
| Count input without generating a reply | [Compare the two counting paths](docs/audit/2026-12-28-upstream-reconciliation.md#translation-and-tools). Messages returns a local estimate. Responses requires a supported direct OpenAI API-key route. |
| Interpret a partial token report | [Check the recorded total and its components](docs/audit/2026-12-28-upstream-reconciliation.md#usage-and-prices). A missing split or price is not zero. |
| Inspect one key's usage | In **Usage**, choose **Select API key**. The [report API](docs/OPERATIONS.md#per-key-usage-reports) takes a non-secret key ID, never the bearer key. |

## Version 1.1.2

The Bun launcher uses [SQLite schema 8](docs/MIGRATION.md#schema-8-client-keys-in-usage-records). Stop all writers, back up the complete private `DATA_DIR` and retain your installation secrets before upgrading. [1.1.2 release notes](releases/RELEASE_NOTES_v1.1.2.md) · [Changelog](CHANGELOG.md#112)

The [December 22 model inventory](docs/audit/2026-12-22-model-pricing.md) includes pricing by provider, model and service. Open **Usage → Update usage estimates** to [preview a history update](docs/audit/2026-12-22-price-history.md). Public API equivalents for Codex and Claude Code are optional. Purchased Codex credits are shown separately. [Client releases](docs/audit/2026-12-12-client-releases.md)

Version 1.1.1 lets Cloudflare, Deno and Vercel relays follow the built-in provider endpoint catalog. Leave additional origins empty for built-in endpoints or add an exact HTTPS origin for a custom host. To enable automatic routing on an existing installation, deploy a new relay and move its provider connections. [Release notes](releases/RELEASE_NOTES_v1.1.1.md) · [1.1.1 release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1)

## Quick start

From source, use **Bun >=1.4.4** — Bun is the only supported runtime (Node.js/npm support was removed).
The source container and CI pin Bun **1.4.5**.

```bash
# Run the versioned CLI:
bunx @bykitsune/router@1.1.2 --host 127.0.0.1

# Or install the launcher globally:
bun add -g @bykitsune/router@1.1.2
kitsune-router --host 127.0.0.1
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

For a production build, run `bun run build` and start it with `bun --env-file="$kitsune_env" .next/standalone/custom-server.js`. Bun installs from the committed `bun.lock`. See the [source installation guide](docs/INSTALLATION.md#source-checkout).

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

Use the **linux/amd64** image from GHCR only after checking its availability and provenance separately. Set `KITSUNE_ROUTER_IMAGE_DIGEST` to the verified `sha256:…` digest, not the npm version or a source commit. [Docker guide](DOCKER.md)

```bash
docker run -d --name kitsune-router \
  --platform linux/amd64 \
  -p 127.0.0.1:20128:20128 \
  -v kitsune-router-data:/app/data \
  -e DATA_DIR=/app/data \
  -e INITIAL_PASSWORD \
  --restart unless-stopped \
  "ghcr.io/bykitsune/kitsune-router@${KITSUNE_ROUTER_IMAGE_DIGEST:?verify the image digest first}"
```

Set `INITIAL_PASSWORD` securely in the invoking environment first. The example uses default `/app/data`; for a supported custom absolute `DATA_DIR`, keep the same existing volume mounted at that exact effective path. Do not substitute an empty volume just to rename the service. See [Docker](DOCKER.md).

## Capabilities and limits

- **Multi-provider routing:** explicit model combos and account pools, with quota-aware fallback and cancellation/error handling. No bypass of provider quotas, regional restrictions or terms.
- **Protocol translation:** Chat Completions, Responses, Anthropic Messages, Gemini and Ollama-compatible surfaces, with route-specific support. Unrepresentable controls or documents may be rejected rather than silently discarded.
- **Local state:** SQLite configuration/usage plus installation secrets and optional auth/certificate files. Protect the whole data directory; do not assume all stored provider keys are encrypted at rest.
- **Optional token-saving tools** include JavaScript RTK filters based on `v1.2.1` with selected `v1.3.0` fixes, Caveman `v5.1.0` and Ponytail `v5.4.0` prompt projections, managed Headroom `v0.46.0`, and opt-in PXPIPE `v0.18.4`. Savings, answer quality, and latency depend on the workload. [Component releases](docs/audit/2026-12-12-token-saver-components.md) · [Headroom setup](docs/OPERATIONS.md#local-and-remote-access)
- **Usage visibility:** measured tokens, known cost subtotals and unknown prices are distinct. See [per-key usage reports](docs/OPERATIONS.md#per-key-usage-reports) for the dashboard and authenticated API. Estimates are not invoices; subscription credits are not API-dollar charges.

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
- [Model inventory and pricing](docs/audit/2026-12-22-model-pricing.md) · [Network workspace](docs/audit/2026-12-03-network-workspace.md)
- [Upstream issue evidence](docs/audit/data/2026-12-28-upstream.json) · [Current limitations](docs/audit/2026-12-28-upstream-reconciliation.md#limits-and-remaining-work) · [Audit index](docs/audit/README.md) · [Release history](CHANGELOG.md)

The [historical 1.0.2 evidence](docs/CHANGELOG_v1.0.2.md) separates its runtime,
recovery tooling, npm tarballs and published image. Historical 1.0.8 publication and
access results belong to the [publication follow-up](docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md).

**Languages:** [简体中文](README.zh-CN.md) · [Español](i18n/README.es.md) · [فارسی](i18n/README.fa_IR.md) · [Français](i18n/README.fr.md) · [Indonesia](i18n/README.id-ID.md) · [日本語](i18n/README.ja-JP.md) · [Português](i18n/README.pt-BR.md) · [Русский](i18n/README.ru.md) · [ไทย](i18n/README.th.md) · [Tiếng Việt](i18n/README.vi.md)

## Maintainers, acknowledgments and license

[ByKitsune](https://bykitsune.com) maintains and sponsors Kitsune Router with the community and is highlighted as its primary official provider in the provider library. The highlight does not automatically connect accounts or change routing; users choose their providers and routes.

Kitsune Router continues ZenRouter and its 9Router lineage. Credit remains with their authors and contributors, including Joy, and with [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI), [RTK](https://github.com/rtk-ai/rtk), [Caveman](https://github.com/JuliusBrussee/caveman) and [Ponytail](https://github.com/DietrichGebert/ponytail) for the acknowledged implementations and ideas. The rebrand does not replace upstream copyright notices or historical artifact provenance. See [LICENSE](LICENSE).
