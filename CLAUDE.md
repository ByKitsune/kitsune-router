# CLAUDE.md

**Version 1.0.8 is published on npm, GitHub Release and canonical GHCR.** The
[publication receipt](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) records original-byte integrity, provenance and successful actual public-package
installation/runtime checks. GHCR publication/runtime verification is authenticated;
an anonymous pull grant returned HTTP 401, without establishing the visibility
setting. This patch fixes the managed-dependency retention issue recorded for
1.0.7 (`b7f77d07`). For npm 11.17, follow the [exact CLI lifecycle review guidance](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INSTALLATION.md#npm-1117-script-review).

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Kitsune Router (`kitsune-router-app`) — a local AI routing gateway + Next.js dashboard. It exposes compatible endpoints under `/v1/*` and routes traffic across upstream providers with format translation, model-combo fallback, multi-account fallback, OAuth/API-key credential management, token refresh and quota/usage tracking. Legacy cloud-sync fields remain, but the sync implementation was removed.

Two artifact types live in this repository. Current 1.0.8 availability for GitHub Release, npm and GHCR is recorded separately in the [publication receipt](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md); source versions and tags alone do not establish publication:
- The **dashboard + gateway** (root `package.json`, `kitsune-router-app`) — the Next.js server that does the actual routing.
- The **CLI launcher** (`cli/`, intended npm package `@bykitsune/router`, binary `kitsune-router`) — a separate package that installs/starts the server and manages the tray. It has its own manifest and build; the release guard requires all four package versions and lockfiles to match the release tag.

The code lives in `src/` (Next.js app + dashboard/compat APIs), `open-sse/` (the provider-agnostic routing/translation engine), `cli/` (the launcher package), and `tests/`.

### Identity and migration contract

- **Current source version: 1.0.8 (2026-11-05).** All four package/lock pairs are synchronized. See `docs/CHANGELOG_v1.0.8.md`, `releases/RELEASE_NOTES_v1.0.8.md` and `docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md` for source scope and publication gates. Source verification is separate from npm/GHCR publication and production deployment; the immutable 1.0.2 artifact history below remains historical.
- **Kitsune Router — Your models. Your routes.** Maintained/sponsored by [ByKitsune](https://bykitsune.com); provider-neutral and local-first, with no mandatory ByKitsune account or preferred provider order.
- Target repository: `https://github.com/ByKitsune/kitsune-router`; npm `@bykitsune/router`; executable `kitsune-router`; canonical image `ghcr.io/bykitsune/kitsune-router`. **Client provider keys are `kitsunerouter`**, not the hyphenated executable or a bare JavaScript identifier with a hyphen.

**Historical 1.0.6 source:** Tag `v1.0.6` remains immutable at `f9d4c50c`. Its publication attempts stopped before artifact publication; preparing 1.0.8 does not change that source or establish any channel’s availability. The publication receipt above records the actual outcomes.

**Historical distribution observations:** The 1.0.2 and older results below describe their recorded readbacks, not current credentials or 1.0.8 registry availability. Keep those tags and artifact identities unchanged.

- **1.0.2 source verified; GHCR container published privately; npm blocked.** Tag `v1.0.2` stays at `65c8b97d783becab3f1e1210d2ab9ce67992e13b`; PR #2 merged at `23375bf121e926f2d2b1330d3c2b8c124a639b40`. Exact runtime: 9,041 passed, 100 skipped, zero failures; strict lint, 18 docs tests/static export, app build and pack passed. Local tarball and original CI artifact `12718343077` are distinct bytes and independently passed install/help/version/runtime/upgrade smoke, original state/keys retained, secrets 0600 and graceful exit 0. See `docs/CHANGELOG_v1.0.2.md` for full identities/evidence.
- npm `40469972263` remains **E403**-denied (2FA or granular token with bypass 2fa required), public readback HTTP 404. The user will replace `NPM_TOKEN` directly in GitHub's UI but has not confirmed completion; never request/echo credentials, collect OTPs or change 2FA policy. Recovery `40485038668` used tooling `802c61bf` against runtime `65c8b97d`, passed exact runtime gates (9,041/100 skip/zero fail), published GHCR and verified labels/SLSA v1/SPDX/`latest`. Authenticated index digest is `sha256:7abd76eee998d516020cbe015e6989394085dbfc7c330559e945a2c21494d45b`; published image `af6416b6` independently passed layer/rootfs verification and six real SSH start/restart scenarios, version 1.0.2 and stable mode-0600 keys. This is not local image `92aeda74` or a tooling-suite count. Package `16308407` is **private** at last read; owner selected Public but completion is unconfirmed, anonymous grants HTTP 401. Visibility requires GitHub's UI (no supported REST write). Earlier failures remain historical. No GitHub Release 1.0.2 (existing Create step not reached), refreshed docs preview or production deployment occurred.
- Keep v1.0.0 at `390a65677c06a30084386d2a2adf8b0c48709281` and v1.0.1 at `745834026a5a9f55dffce40c0ad01bf3106e8237` immutable. Earlier source counts/publication failures remain historical; the **1.0.1 npm cause is still unknown**, not retroactively the new 1.0.2 E403 diagnostic. Source tags/local images and saved tarballs are not published registry artifacts.
- The 1.0.2 cache-test fix controls the child clock and covers equal/different timestamps with real fresh-cache/repository writes; **production priority/`updatedAt` ordering is unchanged**. Production migration ownership checks also remain fail-closed for unreadable same-UID state. Historical migration coverage is **58 total including eight denials**, not 58 plus eight; bounded UID 65534 Linux evidence is not general non-root certification, and native Windows/macOS migration remains unverified. ByKitsune integration PR #6 merged at `73a14982` without production deployment. Do not move old tags or relabel artifacts.
- Read `docs/MIGRATION.md` before changing state initialization. `cli/hooks/dataDirectory.js` resolves `DATA_DIR` authoritatively; otherwise it can migrate stopped `~/.zenrouter`/`~/.9router` state to `~/.kitsune-router` (`%APPDATA%` on Windows). Keep originals, native Node/Bun SQLite-consistent snapshots, copied-file verification, destination lock/incomplete-marker refusal, secrets/auth/certificates and no-overwrite behavior. Never replace derivation salts, an existing SAML issuer or trusted root just to rename it. Fresh SAML uses `urn:kitsunerouter:sp`; existing implicit legacy entity IDs are preserved.
- New project environment names use `KITSUNE_ROUTER_*`, extension headers `x-kitsune-router-*`. Unprefixed operator secrets keep their values; standard `/v1/*` and port 20128 are unchanged. Old binary/provider-key aliases are not required. Historical audit paths, hashes, upstream product identities and legal notices are provenance, not branding bugs.

## Commands

Dashboard/gateway (run from repo root):

The source server (`next dev`, source production/standalone) is not the CLI launcher's secret-provisioning path. `JWT_SECRET` must be a strong value of at least 32 characters or dashboard login fails. The initialization below is for a **fresh** source install with POSIX shell and Bun. On upgrades, retain the effective existing JWT/API/identity secrets and absolute `DATA_DIR`; use `docs/MIGRATION.md` rather than generating replacements. Keep the external `kitsune-router.source.env` private/uncommitted and replace other public example defaults only for a fresh installation.
```bash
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
bun run build
HOSTNAME=127.0.0.1 bun --env-file="$kitsune_env" .next/standalone/custom-server.js
```
- All ports are aligned to **20128** (dashboard at `/dashboard`, API at `/v1`). The standalone server reads `PORT` from its process environment and ignores CLI args; load the external env file explicitly and keep `DATA_DIR` ABSOLUTE when running the standalone/bun build (it chdirs into `.next/standalone`; a relative DATA_DIR silently creates a fresh empty DB).
- Source development and builds use Bun >=1.4.4. Frozen Bun installs import the committed npm lockfiles. For Node compatibility, use `npm ci` and the `dev:node`, `build:node`, and `start:node` scripts.
- Lint: `npm run lint -- --max-warnings=0`. The composed runner applies Oxlint's Next.js policies (`.oxlintrc.json`) and ESLint's React/import/accessibility policies (`eslint.config.mjs`). Running ESLint alone does not cover the Next.js rules. Run `npm run lint:policy` after changing either policy or the runner.

CLI package (`cli/`):
```bash
bun install --cwd=cli --frozen-lockfile --ignore-scripts
bun run cli:pack       # Bun build plus npm tarball from root
cd cli && bun run dev  # Bun watch mode
```

Tests (Vitest lives in `tests/`, an **independent** ESM package, also exposed by root `npm test`):
```bash
bun install --frozen-lockfile              # Install application dependencies first
cd tests && bun install --frozen-lockfile  # Install the isolated Vitest project
npx vitest run                          # all tests; auto-discovers tests/vitest.config.js
npx vitest run unit/capabilities.test.js   # single file (path relative to tests/)
```
> From the repository root, use `npm test` after installing both dependency sets, or `npm --prefix tests test`. The committed Vitest configuration resolves the repository root and `open-sse`/`@/` aliases regardless of the invocation directory. It does not load repository `.env` files (`envDir: false`); supply synthetic configuration or deliberate live-test opt-ins explicitly through the process environment. Do not point test state at a production `DATA_DIR`.
> Source `prebuild`/`pretest` hooks reject installed direct-dependency drift from the lockfile. `node scripts/check-installed-dependencies.mjs . tests cli gitbook` checks all four installed projects. Restore them with `bun install --frozen-lockfile` or `npm ci` for Node compatibility. Never lower locked versions to match a stale install. These metadata checks do not replace integrity checks or security audits.
>
> **Report actual case and suite failures from the current run**, rather than relying on an old expected count. Notes:
> - `unit/embeddings.cloud.test.js.skip` targets the private `cloud/` worker — rename back to `.test.js` only when that checkout exists.
> - Live-provider suites are opt-in (`RUN_LIVE_TESTS=1`) or self-skip without credentials.
> - Judge regressions with `tests/__baseline__/verify-no-regression.mjs <vitest-json>`; count suite-level failures too (`numFailedTestSuites`), not just test counts.
- Run `npm run test:compat` for the CJS HTTP/2-upgrade compatibility tests; they are not included in Vitest's `*.test.js` glob. The report gate rejects unsuccessful/empty/inconsistent reports and collection failures. CI retains SHA-bound JSON evidence; `it.fails` and skipped cases remain separate from verified working behavior.
- `*.real.test.js` under `tests/translator/real/` make live provider calls — skip unless credentials are set.
- Regression baselines: `tests/__baseline__/verify-*.mjs` compare against committed snapshots (providers, aliases, OAuth URLs). Run these after touching provider registry / alias logic.

## Architecture

Two authoritative docs already exist — read them before working in these areas rather than re-deriving:
- `docs/ARCHITECTURE.md` — request lifecycle, combo/account fallback, OAuth + token refresh, data model and legacy boundaries.
- `open-sse/AGENTS.md` — the routing/translation engine's own conventions and "how to add a provider/executor/translator". **Read this before editing anything under `open-sse/`.**

### Request flow (the thing to understand first)
`src/app/api/v1/*` route (Next rewrite maps `/v1/*` → `/api/v1/*` in `next.config.mjs`)
→ `src/sse/handlers/chat.js` (parse, combo expansion, account-selection loop)
→ `open-sse/handlers/chatCore.js` (detect source format, translate request, dispatch to executor, retry/refresh, stream setup)
→ `open-sse/executors/*` (per-provider upstream call; `default.js` handles any OpenAI-compatible provider)
→ `open-sse/translator/*` (client format ↔ provider format)
→ SSE back to client.

`src/sse/` is the app-side entry glue; `open-sse/` is the provider-agnostic engine. Some engine modules import app persistence/logging through `@/`; it is not an independently installable library. Cross that boundary consciously.

### Translator engine (`open-sse/translator/`)
- Pivots through **OpenAI as the intermediate format**. A translator registered on an exact `source:target` pair (e.g. `claude:kiro`) runs as a **direct route**, skipping the lossy double-hop. Prefer a direct route for fragile pairs (thinking blocks, tool ids, non-base64 images, `is_error`).
- Translators **self-register** via `register(from, to, reqFn, resFn)` as an import side effect — a new translator file MUST be imported in `open-sse/translator/index.js` or it never runs.
- Never hardcode role/block/model strings — use `open-sse/translator/schema/` and `open-sse/config/` constants. Config-driven and DRY is enforced by convention here.

### Provider registry (`open-sse/providers/registry/*`)
- One file per provider. `providers/registry/index.js` is a checked-in static import list and array. When adding a provider, add both its import and array entry while preserving deliberately hidden entries. No checked-in index generator has been identified; `scripts/migrate-registry.mjs` and `scripts/injectDisplayToRegistry.mjs` do not generate it.
- Add a provider: copy `providers/REGISTRY_TEMPLATE.js` and declare its models in the provider's registry entry. `providers/index.js` builds `PROVIDER_MODELS` from the registry plus special TTS tables, and `config/providerModels.js` re-exports it; do not maintain a separate model matrix there. Only add an executor for non-OpenAI-compatible upstreams.
- After changing provider identities, aliases or declared upstream model IDs, run `node scripts/generate-provider-identity.mjs` and verify with `node scripts/generate-provider-identity.mjs --check`. This generates `open-sse/providers/identity.js`, not the registry index.

### Persistence
State uses SQLite under `src/lib/db/`. The driver order on Bun is
`bun:sqlite`, optional `better-sqlite3`, then opt-in SQL.js. On Node the
order is optional `better-sqlite3`, `node:sqlite`, then opt-in SQL.js.
SQL.js requires `KITSUNE_ROUTER_SQLJS_SINGLE_PROCESS=true` and sole database
access. Native handle reservations and the SQL.js owner marker coordinate
participating adapters. Stop old processes and external tools before switching
engines. [SQLite ownership and recovery](docs/MIGRATION.md#sqlite-engine-ownership-and-recovery)
- `src/lib/localDb.js` is a **backward-compat shim** re-exporting `src/lib/db/index.js`. New code should import from `@/lib/db/index.js`; per-entity logic lives in `src/lib/db/repos/*`. Schema/migrations in `src/lib/db/migrations/`.
- DB file location resolves via `src/lib/db/paths.js` (`DATA_DIR`, else `~/.kitsune-router/`).
- Usage/request logs use the same SQLite repository layer and absolute `DATA_DIR`; `usage.json` is a legacy import source, not the active usage database.
- Full database import bypasses ordinary repository mutations. The process-local `src/lib/db/helpers/importGeneration.js` still advances only after commit; persisted scope revisions additionally fence native SQLite workers and dependent caches. Rollbacks retain warmed references. Preserve refresh of MITM aliases and connection/project/quota state, and do not claim success if post-commit alias synchronization failed.
- Usage acceptance (`enqueueRequestUsage`) freezes tokens, recorded time, resolved pricing and delivered-tier costs into a bounded outbox. Projection commits history, daily totals, lifetime count and outbox removal together using a unique event ID. `saveRequestUsage` additionally waits for history visibility. Retain one ID per incurred routed attempt, reuse it on terminal retries and surface failed acceptance. Native WAL with `synchronous=NORMAL` can lose recent commits after system failure or power loss. Request/detail/file logs are best-effort telemetry.
- Native WAL supports shared connections on a same-host local filesystem with
  working SQLite locks. Write transactions serialize. A synchronous call can block
  on the busy timeout, even with passive checkpoints. Check the loaded SQLite
  engine for the WAL-reset fix on every participant. Route selection mutexes and
  pending requests are process-local. Active usage streams poll for committed
  sibling writes. The CLI launcher can stop another
  instance, so supervise deliberate replicas as separate production servers.
  [Shared deployment requirements](docs/INSTALLATION.md#shared-sqlite-state-on-one-host)
- `custom-server.js` owns managed process shutdown: stop scheduling/admission, drain HTTP, flush durable usage, flush best-effort logs, close upstream pools, then checkpoint/close SQLite within one deadline. Direct adapter consumers retain their independent lifecycle by default.
- Native prepared-statement caches retain at most 256 SQL templates with LRU
  reuse. Transaction callbacks are synchronous: a returned Promise/thenable must
  throw before commit/release and roll back writes, including nested savepoints.
  Do not extend a transaction across asynchronous work.
- OAuth single-flight capacity never evicts an active rotating-token grant.
  Completed results may be evicted; a new key can receive
  `TOKEN_REFRESH_CAPACITY_EXCEEDED` until capacity is available. Existing waiters
  keep their shared result and independent cancellation semantics.
- The later [deep stability audit](docs/audit/2026-11-17-deep-stability-audit.md)
  starts from `c787fb45`; do not reuse that base's test counts as final proof.
  Declarative schema/backup target 4 and versioned migration ledger 3 are
  distinct. Migration 3 canonicalizes valid explicit-zone historical index times
  in bounded pages, retaining changed literals in `sourceTimestamp`; never
  reprice old costs/quotes or invent times for unknown legacy timestamps. Existing state upgrades additively; failed fresh JSON import must
  retain sources and withhold schema/import stamps. An established schema upgrade
  requires a verified rollback snapshot before applying changes.
- Codex images use native JSON `images/generations` or `images/edits` under the
  Codex backend. Registered legacy text-image aliases map explicitly to
  `gpt-image-2`; do not route them by stripping `-image` into a text Responses
  request, fabricate entitlement, or replay accepted/ambiguous paid generations.
- Console/request diagnostic logs have byte/count/backpressure limits and known
  credential redaction. Opt-in metadata files use `DATA_DIR/logs`; their historic
  session retention remains operator-managed. Diagnostics are best-effort,
  distinct from durable usage, and cannot guarantee arbitrary third-party captures.
- Video caller aborts are terminal through account selection, refresh and body
  reads. Successful metadata must be complete bounded UTF-8 JSON; truncated
  success is not a successful job or evidence of an unhealthy account.

### Token Saver modules (`open-sse/rtk/`)
The checked-in integrations track the latest stable upstream releases reviewed on 2026-11-22: RTK **v1.2.1**, Caveman **v4.2.0**, Ponytail **v5.3.3**, and Headroom **v0.45.0**. Final-provider-body hooks run after translation/native preparation and before dispatch. They mutate request projections in place and fail open: compression or prompt injection errors leave the original body untouched. RTK skips `is_error`/`status:"error"` results to preserve traces. Caveman and Ponytail prompts are adapted from their official stable skills for gateway system-instruction injection; they do not rewrite user prompts. Claude identity text remains first in a single cached system block so OAuth-backed Opus/Sonnet routes retain their provider contract.

## Conventions & gotchas

- Plain JavaScript (ESM), no TypeScript. `@/*` path alias → `src/*` (`jsconfig.json`).
- `custom-server.js` derives client IP from the TCP socket, accepting only a valid rightmost `X-Forwarded-For` address appended by a loopback reverse proxy. A lone `X-Real-IP` is not trusted. Preserve the proxy marker even when its address is rejected; proxy traffic must not gain loopback-only privileges.
- Security-sensitive env: `JWT_SECRET` (session cookie), `INITIAL_PASSWORD` (set a strong value before exposure), `API_KEY_SECRET`, `MACHINE_ID_SALT`. Full env contract in `.env.example` and ARCHITECTURE.md's env matrix. Back up the whole private `DATA_DIR`, not just a database export, and do not claim all stored provider keys are encrypted at rest.
- Server-side provider probes and model catalogs must use `fetchPublic` or, only after `isLocalRequest`, `fetchTrustedLocal`. A separate DNS check followed by global `fetch` is not safe. Preserve metadata denial, pinned DNS, redirect checks, cancellation and bounded body reads. Image retrieval has its own engine-side public IP policy in `open-sse/config/mediaConfig.js`; it must not import the app layer.
- The MITM certificate API is asynchronous and uses WebCrypto plus `@peculiar/x509`, not `node-forge`. Await root loading and leaf generation. Existing PKCS#1/PKCS#8 keys and unexpired trusted roots must remain usable without trust-store changes; test only with temporary certificate directories.
- OpenCode configuration writes use `src/shared/utils/opencodeConfig.js` for JSONC-preserving, serialized atomic updates. Parse/read errors must never become an empty replacement config. Preserve user model/agent settings and use disposable HOME/XDG directories in tests; coexisting `.json`/`.jsonc` files require the operator to resolve the ambiguity.
- Kiro EventStream and Cursor protobuf require executor-level coverage. CommandCode uses the registered OpenAI-to-CommandCode request translator; its executor decodes upstream NDJSON into OpenAI SSE using the response translator. Test both translation and executor behavior.
- Codex Responses rejects some valid JSON Schema keywords. `open-sse/utils/codexToolSchema.js` strips only provider-proven unsupported constraints such as Unicode-property `pattern` escapes and `uniqueItems` on the Codex dispatch path; preserve the caller's schema for every other provider.
- **Security-first on PRs**: Security is the top priority when reviewing or creating PRs. Audit authentication, credential/token storage & leaks, header manipulation (`X-Forwarded-For`), and SSRF risks before functional logic. Always include explicit security warnings/notes when reporting PR reviews or changes to the user.
- Versioning: root, `cli/`, `tests/` and `gitbook/` manifests and lockfiles must agree before release. `scripts/bump-version.mjs` updates all four manifest/lock pairs but not release notes or publication. Upstream client identities in `open-sse/config/clientVersions.js` are a separate version line. Commit style is Conventional Commits (`fix(translator): …`, `feat(...)`).
- Catalog provenance: `docs/audit/data/catalog-review-20261017.json` records the October 17 models.dev commit, capture/reconstruction hashes, comparison coverage and unresolved fields. Use exact provider/product identities and primary-source overrides; do not turn missing catalog rows into retirements or assign 1M output because a model has a 1M context window.
- Vision regressions: keep tool media attached internally until destination-specific serialization; hoisting images before all parallel tool replies can fabricate missing results. Explicit hybrid `tool_result` blocks require native lowering even on final Chat normalization. Gemini `response.result`/`response.output` arrays can contain typed media, but ordinary JSON records and nested examples must remain data. See `tests/unit/vision-large-tool-wire.test.js` and `tests/translator/translator-media-*.test.js`.
- No-auth proxy plans are scoped to the request's exclusion set and snapshot the configured pool budget. Virtual `noauth:` connection IDs are routing identities, not persistent accounts. Do not write account health for them or retry quota/abuse denials via another egress. A configured pool never silently falls back to direct transport.
- Provider thinking and processing speed use independent persisted maps (`providerThinking`, `providerServiceTier`) admitted by both settings allowlists. Native `service_tier` is not `reasoning.effort`; explicit Standard/Auto must not be replaced by a paid default. Dashboard probes own their request budget, whereas real client caps must remain untouched.
- Cost estimates use the confirmed delivered tier, not just the request. Native OpenAI 30m/12h cache writes are separate from Anthropic 5m/1h. Unknown complete totals remain null; `costCoverage` is only a labeled known subtotal. Do not automatically reprice historical usage or turn a subscription multiplier into an API-dollar invoice.
- Time-dependent pricing resolves from the recorded usage timestamp before operator override merging. The native DeepSeek calendar is finite; unsupported years/timestamps stay unknown. Date-only published replacement rates use a documented UTC estimate boundary. Guaranteed-minimum promotions are not automatic expiries, and token-hour/image/character rates never become text-token prices.
- MITM password v2 ciphertext needs `${DATA_DIR}/auth/mitm-password.key` as well as the DB. New encryption uses a random installation key, never a machine-ID/fixed-salt fallback. Legacy reads do not silently migrate settings. Database config export is not a full secret/key backup.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
