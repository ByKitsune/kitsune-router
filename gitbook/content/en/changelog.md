# Changelog

## After 1.1.2 — JavaScript source only

The `master` branch still reports 1.1.2 and uses SQLite schema 8. These later changes are **not** a new release or deployment. Updating a checkout does not update a running server, installed launcher or container.

- [Pause a connection](/en/features/smart-routing/) until a local time without disabling it. Account selection respects usage caps, retry limits and provider restrictions.
- [Trace a request](/en/troubleshooting/) by its exact ID across the console and recorded attempts, including nested combo paths. [Exclude individual token savers](/en/features/combos/) from selected chat combos.
- [Streaming clients](/en/integration/other-tools/) retain tool arguments and typed media across supported translations. Eligible Gemini API-key routes support native token counting and embeddings. Supported image routes accept JSON or multipart edits. An interrupted paid request is not permission to replay it.

**December 28, 2026 — unpublished source after 1.1.2.** The [source review](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-28-upstream-reconciliation.md) covers Google authorization checks, retry limits for exhausted accounts, linked combos, native Responses counting and compaction, and custom date ranges for per-key usage. SQLite remains at schema 8, migration ledger 5. These changes are not part of the published 1.1.2 artifacts.

## Kitsune Router 1.1.2 — December 23, 2026

[GitHub Release v1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) · [Published @bykitsune/router@1.1.2](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2) · [Release notes](https://github.com/ByKitsune/kitsune-router/blob/master/releases/RELEASE_NOTES_v1.1.2.md)

Use **Bun 1.4.4 or newer** for the launcher and gateway. Container publication is independent; [verify the image](/en/deployment/cloud/) before deploying. Stop all writers and back up the complete private data directory before upgrading. [Schema 8](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md#schema-8-client-keys-in-usage-records) replaces raw client keys in usage records with stable identifiers and masked labels. Configuration and older backups can still contain credentials.

The release adds per-model attempt limits, optional Codex and Claude Code usage caps, per-key usage reports and a preview for [updating historical estimates](/en/features/quota-tracking/). Upgrading does not reprice recorded charges.

### Kitsune Router 1.1.2 — Source candidate

The pre-release review covered dashboard database backups, which require a signed-in session, the current password and an active gateway API key. Headroom extras use an isolated Python environment, and its dashboard links stay within the Kitsune proxy. Compatibility fixes preserve Kiro account catalogs, Codex tool results and Antigravity token usage. [Technical changelog](https://github.com/ByKitsune/kitsune-router/blob/master/docs/CHANGELOG_v1.1.2.md)

The CLI Tools dashboard shows the reviewed publisher version. Model discovery includes additional Chat routes, provider retirement notices and updated input, output and cache pricing. [Client versions](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-12-client-releases.md) · [Models and prices](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-12-modelsdev-refresh.md)

The December 12 catalog adds distinct GPT-6.3 Astra routes for Codex and the OpenAI API. The dependency refresh includes Next.js 16.5.1 and Playwright 1.66.0.

## Kitsune Router 1.1.1

New Cloudflare, Deno and Vercel relays can use Kitsune’s provider catalog for API and OAuth refresh requests. The gateway authorizes each catalog request for its HTTP method, origin and path. Relay diagnostics distinguish local policy errors from upstream responses.

[GitHub Release v1.1.1](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1) · [@bykitsune/router@1.1.1](https://www.npmjs.com/package/@bykitsune/router/v/1.1.1) · [`ghcr.io/bykitsune/kitsune-router:1.1.1`](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/DOCKER.md)

## Kitsune Router 1.1.0

Use Bun for source deployments and native SQLite storage. The gateway streams uploads and responses through the managed relays and preserves provider rate limits. OpenCode V1 and V2 can select Kitsune as their gateway. The application and documentation now use Next.js 16.5.

[GitHub Release v1.1.0](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.0) · [@bykitsune/router@1.1.0](https://www.npmjs.com/package/@bykitsune/router/v/1.1.0) · [`ghcr.io/bykitsune/kitsune-router:1.1.0`](https://github.com/ByKitsune/kitsune-router/blob/v1.1.0/DOCKER.md)

## Source snapshot on November 17, 2026

The November 17 checkout used version **1.0.8**. The entries below describe that checkout.

- Refresh stable dependencies and explicit direct imports; bound SQLite statements,
  OAuth refreshes and login tracking; preserve cancellation and complete responses.
- Adapt reviewed upstream fixes for STT multipart, keyless SearXNG selection,
  read-only Fal key validation, Claude reset auto-ping, Qoder catalog visibility,
  tray readiness and loopback-only Headroom. Kimi live limits use exact returned
  metadata rather than a blanket static context-window guess.
- Keep client release inventory distinct from signed protocol, SDK/API identity
  and provider entitlement. No anti-detection or account-restriction bypass is added.

- Carry account proxy/cancellation policy explicitly across media operations; guarded search, web fetch and remote-image reads reject proxy routes that cannot preserve pinned DNS, private-address and redirect checks.

See the [dependency/runtime audit](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-11-17-dependency-runtime-audit.md) and
[upstream reconciliation](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-11-17-upstream-reconciliation.md) for source evidence, regression results,
intentional policy changes and remaining platform/live-account limits.

### Deeper stability follow-up

- Adapt existing database state through additive schema synchronization, retaining
  credentials/history and testing old-schema recovery, query plans and backups.
  Keep parallel pending counts and newly recorded UTC timestamps consistent.
- Use native Codex Images JSON generation/edit endpoints with `gpt-image-2`;
  keep existing text-image aliases as explicit compatibility routes without a
  bulk database rewrite or account-entitlement bypass.
- Bound/redact console and request diagnostics, isolate slow/failed subscribers,
  and keep opt-in metadata below `DATA_DIR/logs`; historical session retention
  remains operator-managed.
- Preserve tool/content/cache/usage semantics across translators and harden
  executor/OAuth cancellation, credential scope and redirect refusal.

The [deep stability audit](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-11-17-deep-stability-audit.md)
keeps this later phase, actual-issue survey and its validation separate from the
earlier November 17 source results and published artifacts.

## Kitsune Router 1.0.8 — 2026-11-05

### Initial preparation snapshot

Retain exact optional SQLite/tray pins atomically before fast paths, adopt old
unsaved states and validate installed versions. N-API paths avoid native build
tools; successful retained fixtures perform no second-start npm installs. The
runtime graph, including Undici 8.12.4, is unchanged. Focused coverage passes
23 tests, including 12 new regressions covering real npm retention/upgrade and
invalid-manifest preservation. Four malformed-manifest cases run no npm; actual
npm cases use local registry fixtures and never load the fake native binary.
These are not published-package runtime checks.

Publisher visibility checks allow 24 read attempts / 571 seconds of backoff,
with no repeated writes; 54 focused tests pass. The working-tree local ordinary
install/two-start precheck passes, but exact-source CI and a normally installed
final candidate remain required before tag/publication. Actual channel outcomes
are recorded in the [publication receipt](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md).
### Tagged-source verification

Immutable `v1.0.8` identifies source `1314af7b228e91226be4e8bbc3beff962dd5ae60`.
Both CI runs, [manual 42094761177](https://github.com/ByKitsune/kitsune-router/actions/runs/42094761177)
and [push 42094761905](https://github.com/ByKitsune/kitsune-router/actions/runs/42094761905),
pass with 11,042 tests, 99 gated skips, zero failures across 866 files and
32 browser cases without retries each. Separate fresh CI-candidate global installs
on Node 22.19 and Node 24.19/npm 11.17 pass four offline CLI starts with retained
state and no observed startup npm calls or runtime warnings/errors. These results
concern the CI candidate, not a published archive. Check the [publication receipt](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md)
for actual per-channel outcomes; all 1.0.7-and-older history remains intact.

## Kitsune Router 1.0.7 — 2026-11-05 publication-gate follow-up

The publisher workflows install Chromium matching the locked Playwright version
and require browser checks before publication. The native SQLite fixture gets a
30-second test-harness budget; production migration behavior is unchanged. The
runtime dependency graph, including **Undici 8.12.4**, is unchanged.

The [publication receipt](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md)
records actual GitHub Release, npm and GHCR outcomes separately. This preparation
does not establish artifact availability; the immutable 1.0.6 tag and the
historical source record below remain unchanged.

**Actual 1.0.7 outcome and known issue:** npm, GHCR and GitHub Release published
immutable `b7f77d07`; cancellation completed after Release creation. Sequential
SQLite/tray `--no-save` installs prune siblings. The contained offline CLI made
four npm `ENETUNREACH` retries and did not reach health within 30 seconds during
synchronous self-heal. Its final driver/outcome was unobserved, with no SQL.js
opt-in; this is not a proven hard database failure. Published bytes remain
unchanged and the [actual receipt](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md)
keeps this separate from the successful Docker entrypoint path.

## Kitsune Router 1.0.6 — 2026-11-05 source follow-up

This source revision strengthens request/account isolation, original signed
history, OAuth/project validation and credential checks. It includes the
121-provider catalog review, translation/SSE CPU improvements, CLI SQL.js/local
runtime repairs and scoped routing after observed Codex model-plan denials.
The dependency refresh aligns the reviewed stable snapshot, including Next
16.4.5, Vite 8.3.6 and Vitest 5.1.0.

Source verification does not establish npm/GHCR publication, deployment or live
account entitlement. Earlier artifact records and private-state requirements
remain unchanged.

[Technical source notes](https://github.com/ByKitsune/kitsune-router/blob/master/docs/CHANGELOG_v1.0.6.md) · [Source/artifact status](https://github.com/ByKitsune/kitsune-router/blob/master/releases/RELEASE_NOTES_v1.0.6.md).

The later stable publisher readback selects **Undici 8.12.4**. Source/runtime
checks and publication/readback are separate gates. The [publication receipt](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md)
records the actual GitHub Release, npm and GHCR outcomes; this entry does not
claim availability before the corresponding artifact is verified.

## Kitsune Router 1.0.5 — 2026-10-31 source closing

Version 1.0.5 consolidates the dated source-development entries below. It adds
explicit OIDC nonce verification, bounds Kiro catalog resource lifetime, preserves
terminal model-stream errors and retains Cloudflare vision content. It includes
the ByKitsune integration, verified provider-specific client/catalog updates,
recorded usage/pricing accuracy and smoother dashboard navigation.

Source versions, local verification and published artifacts are separate. This
entry does not establish new npm/GHCR publication, a GitHub Release or deployment.
Earlier 1.0.2 artifact records and tags remain unchanged; blocked provider feeds
and unknown prices retain their documented limits.

[Technical source notes](https://github.com/ByKitsune/kitsune-router/blob/master/docs/CHANGELOG_v1.0.5.md) · [Source/artifact status](https://github.com/ByKitsune/kitsune-router/blob/master/releases/RELEASE_NOTES_v1.0.5.md).

The stable npm dependency refresh also aligns Next/React, handles SAML/PKI compatibility and repairs the CI dependency audit while keeping its security checks active.

[Dependency / CI evidence](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/27-dependency-upgrade-and-ci-repair-2026-10-31.md).

## Unreleased — pricing, capability and localization audit

- Enumerate all 1,302 configured registry rows against a pinned official
  models.dev source reconstruction. Remove unsupported generic token limits,
  correct exact-product capability facts and align CommandCode/combo output
  declarations with their gateway limits.
- Add validated immutable pricing observations and six-hour refresh attempts.
  Recorded request time selects an observation within its 24-hour window;
  unknown, subscription and non-token costs do not become free charges.
- Explain effective pricing sources and reference/expiry gaps in a read-only
  diagnostics view and the editor. Missing or invalid costs remain unknown.
- Preserve native Ollama cache counters and adapt Cloud balance/quota fallback.
- Repair dynamic text/attribute localization, preserve code and identifiers,
  register source UI literals and expand dictionary coverage.

[Complete audit, row reports and limits](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/22-pricing-capability-localization-2026-10.md).

## Unreleased — 2026-10-29 source follow-up

These source changes are separate from the 1.0.2 artifacts; they do not establish
a release, deployment, live-provider access or invoice accuracy.

- Add GPT-6.1 Terra to the OpenAI and Codex catalogs; the OpenAI route uses
  Responses to preserve tools. Public API prices are estimates, not Codex invoices.
- Align CommandCode 1.88 headers and keep translated request sessions isolated
  while retaining each thread across retries.
- Preserve valid Google schema array bounds and distinguish the observed Copilot
  context-window error from an account quota failure.
- Debounce committed usage updates into selected-period statistics and chart
  refreshes; stale snapshots retain their period labels and failures offer retry while
  live request fields stream independently. The browser root cause is unconfirmed.
- Ollama Local speech and embeddings require an active connection, with an optional
  API key. Speech defaults to WAV, supports PCM and JSON-wrapped WAV, and rejects
  MP3; listed tags and embedding discovery do not prove models are installed.
- Removing unscoped price fallbacks reduces future coverage: some previously
  numeric subscription or gateway routes are now unknown; stored history stays
  unchanged. Selected exact provider/model catalog references are not invoices;
  only a narrow text-only subset supplies estimates within 24 hours of capture.

[Dated source review and limitations](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/21-upstream-9router-2026-10-29.md#2026-10-29-source-follow-up)

## Unreleased — dashboard, mobile navigation and agent skills

Current source development refreshes the dashboard layout, local DM Sans fonts,
Usage transitions, official ByKitsune artwork, mobile quick navigation and the
searchable language picker. All nine project agent skills document
gateway discovery, authentication, requests and response handling.
These changes do not move the immutable 1.0.2 tag or imply a new npm/container,
hosted docs or production deployment. See the [source changelog](https://github.com/ByKitsune/kitsune-router/blob/master/CHANGELOG.md#unreleased)
and [UI design guide](https://github.com/ByKitsune/kitsune-router/blob/master/docs/UI-DESIGN.md).

## Kitsune Router 1.0.2 — private container published; anonymous pulls pending; npm blocked

Immutable `v1.0.2` is **`65c8b97d783becab3f1e1210d2ab9ce67992e13b`**; PR #2 merged at `23375bf1`. Exact-source SSH: **9,041 passed, 100 skipped, zero failed assertions/suites**; strict lint, 18 docs tests/static export, app build and pack passed. CI `40468830176` was green on a matching source tree. Local tarball install/runtime/upgrade, six container restart scenarios and exact-source browser checks passed within their recorded scope. The cache test mocks only child `Date`, not production ordering; warning-level logging affects npm publish only, not pack.

npm `40469972263` passed source/docs/pack gates, then publish was denied **E403**: `Two-factor authentication or granular access token with bypass 2fa enabled is required to publish packages.` Public readback remained HTTP 404. Original CI artifact `12718343077`, tarball SHA-256 `a52d736ade6b8cbcf17ba114c9b55018956a7f1b35c4280edcae2912de8a3114`, is distinct from the local tarball; both independently passed install/runtime/upgrade smoke. User-managed token replacement via GitHub UI is not confirmed; the 1.0.1 npm cause remains unknown.

Earlier GHCR `40469972099` stopped before build/push on missing-manifest classification; first recovery `40483141695` failed before registry work on caller `GITHUB_SHA` context. PR #4 merged at `802c61bf` with explicit API source verification. Successful recovery **`40485038668`** used that tooling against unchanged runtime `65c8b97d`, passed 9,041 tests / 100 skips / zero failures, published and verified revision labels/SLSA v1/SPDX, then promoted `latest`. Independent authenticated readback confirmed `1.0.2`/`latest` index **`sha256:7abd76eee998d516020cbe015e6989394085dbfc7c330559e945a2c21494d45b`**. Published image `af6416b6` passed 16-layer/rootfs verification and six real SSH start/restart scenarios, version 1.0.2, stable keys and secrets 0600.

The package remains **private** at last read; owner-selected Public visibility is unconfirmed and anonymous grants HTTP 401. Authorized private access is distinct from anonymous availability. npm remains blocked; no GitHub Release 1.0.2 or production deployment occurred and the preview still serves older docs. Runtime/tag, tooling counts, both tarballs and local/published image identities remain separate. [1.0.2 evidence](https://github.com/ByKitsune/kitsune-router/blob/master/releases/RELEASE_NOTES_v1.0.2.md) · [Technical details](https://github.com/ByKitsune/kitsune-router/blob/master/docs/CHANGELOG_v1.0.2.md) · [Recovery](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md#publication-recovery-without-moving-the-tag).

## Kitsune Router 1.0.1 — immutable attempt; publication not established

Tag `v1.0.1` stays at **`745834026a5a9f55dffce40c0ad01bf3106e8237`**; PR #1 merged to master at `ce752a9f`. SSH: **9,039 passed, 100 skipped, zero failures**; [CI 40463259397](https://github.com/ByKitsune/kitsune-router/actions/runs/40463259397) passed. [GHCR 40465152324](https://github.com/ByKitsune/kitsune-router/actions/runs/40465152324) failed its exact-source gate with **9,038 passed, one failed** at `db-scoped-cache:216`, before login/push: no canonical GHCR 1.0.1 image was published.

[npm 40465152995](https://github.com/ByKitsune/kitsune-router/actions/runs/40465152995) passed the exact gate/docs build/pack, then publish failed. Saved original artifact `12716498091`, tarball SHA-256 `f00e2f581631065a9afa4719999487bf2f5eba31c096393d2a9141fb13bd55e8`. The final error was obscured by truncated verbose output; cause is not yet known, not an established E401/E403/two-factor error. Public npm readback returned **HTTP 404 on 2026-10-27**; no GitHub Release was created. [Attempt record](https://github.com/ByKitsune/kitsune-router/blob/master/releases/RELEASE_NOTES_v1.0.1.md) · [Technical evidence](https://github.com/ByKitsune/kitsune-router/blob/master/docs/CHANGELOG_v1.0.1.md).

Migration coverage was **58 total cases including eight denials**; production remains fail-closed for unreadable same-UID ownership. Bounded UID 65534 Linux evidence is not general non-root support; native Windows/macOS migration is unverified. ByKitsune integration PR #6 merged at `73a14982`, with no production deployment. The [docs preview](https://rebrand-candidate.kitsune-router-docs.pages.dev/en/) is not release/DNS evidence.

## Kitsune Router 1.0.0 — attempted tag retained; npm/GHCR not published

Immutable `v1.0.0` remains at `390a65677c06a30084386d2a2adf8b0c48709281`. Its workflow failed on the non-root ownership scan, before npm/GHCR publication. Its recorded **9,029 passing tests** are historical candidate evidence, not verification of 1.0.1. The scope below is retained as an attempt record, not a registry release.

**Your models. Your routes.** Maintained and sponsored by [ByKitsune](https://bykitsune.com), with no required account or provider order. Targets: `ByKitsune/kitsune-router`, npm `@bykitsune/router`, executable `kitsune-router`, provider key `kitsunerouter`, canonical image `ghcr.io/bykitsune/kitsune-router`.

Stop old writers and back up all state before migration. Default startup can verify/copy `~/.zenrouter` or `~/.9router` to `~/.kitsune-router`, preserving originals and refusing existing destination overwrite. Explicit `DATA_DIR` stays authoritative. Preserve secrets, auth, crypto derivation inputs and trusted certificates. Project settings become `KITSUNE_ROUTER_*`, extension headers `x-kitsune-router-*`; standard `/v1/*` and port 20128 stay stable.

The failed attempt did not establish published npm/GHCR artifacts. Preserve its original tag, scope and evidence; see the current pending 1.0.2 follow-up above. [Attempt record](https://github.com/ByKitsune/kitsune-router/blob/master/releases/RELEASE_NOTES_v1.0.0.md) · [Historical technical changelog](https://github.com/ByKitsune/kitsune-router/blob/master/docs/CHANGELOG_v1.0.0.md) · [Migration](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md).

> **Archive boundary:** entries below preserve the original ZenRouter names, artifacts, URLs and dated test claims. They are not retroactive Kitsune 0.x publications or verification of the renamed source. Use [current installation](/en/getting-started/installation/), not archived upgrade commands. The following historical source work was recorded before the rebrand proposal.

## Historical pre-rebrand source work — October reconciliation

- Fix recursive calls between Next.js's fetch wrapper and the gateway transport, restoring chat, OAuth refresh, usage and catalog requests without changing account/proxy policy.
- Check installed direct dependencies against committed lockfiles before source builds/tests. Reinstall with `npm ci` rather than packaging stale Next.js/Undici dependencies. Published 0.9.13 artifacts remain unchanged.

[Transport recovery and reproducible source builds](https://github.com/ZenRouter/ZenRouter/blob/master/docs/audit/20-fetch-transport-recovery-2026-10.md)

- Reject unsupported Codex/Antigravity-Claude PDF input before dispatch; preserve typed Gemini documents and ordinary JSON tool results rather than silently dropping data.
- Standardize inference errors and retry metadata without exposing secrets or turning quoted validation input into account quota locks. Preserve missing-model and retirement statuses separately.
- Echo requested model IDs consistently, keep endpoint-owned JSON/SSE framing and measured usage, and preserve readable upstream reasoning summaries. Explicit thinking/output budgets remain unchanged; unsupported controls and unrepresentable structured output fail locally.
- Filter rejected built-in routes and private build/evidence metadata from discovery. Keep unknown input ceilings and subscription costs honest; API USD references are not Codex credit invoices.

- Refresh verified stable upstream client identities and model catalogs; audit exact provider prices and native media billing units. Native time-of-use and published replacement rates use recorded usage time before operator overrides.
- Make every registered model's effective or unknown price discoverable, with provider/model search that preserves edits. Account plans, client surfaces and subscription credits remain separate from API invoices.
- Correct exact TokenHarbor free-route estimates and provider-scoped delivered-speed tariffs; preserve separate native cache-write lifetimes, unknown charges and explicit operator overrides.
- Show known subtotals and unpriced request counts without replacing unknown totals or repricing recorded history.
- Reconcile authorization, private persistence, cancellation/proxy policy, inference limits and truthful failure metrics; selectively adapt verified October upstream protocol and CLI fixes.
- Align source-verification and publication guards. These changes are not included retroactively in immutable 0.9.13 artifacts and do not establish live-provider availability or invoice parity.

[Scope, sources and verification limits](https://github.com/ZenRouter/ZenRouter/blob/master/docs/audit/17-october-reconciliation-2026-10.md)

## 0.9.13: 2026-10-19

- Fix false thinking-budget errors in Antigravity Claude model tests; persist provider thinking defaults without changing real clients' output caps.
- Add independent OpenAI/Codex Auto, Standard, Fast and Ultrafast controls with native `service_tier` requests and correct Responses routing.
- Preserve uploaded files and tool attachments; skip only known-ineligible accounts without health penalties or lowering the selected tier.
- Guard saved selections and model-test results against stale asynchronous updates. Keep requested/actual tiers and unknown premium costs distinct.
- Implementation verification: 6,248 ordinary tests passed on Node 22/24, plus 3 expected failures and 100 optional skips. Synthetic tests do not prove live entitlement, throughput or billing; faster tiers can cost more.

[Release notes](https://github.com/ZenRouter/ZenRouter/blob/v0.9.13/releases/RELEASE_NOTES_v0.9.13.md) · [Technical changelog](https://github.com/ZenRouter/ZenRouter/blob/v0.9.13/docs/CHANGELOG_v0.9.13.md)

## 0.9.12: 2026-10-19

- Preserve typed tool screenshots and thinking choices across native and translated requests, including Ollama and CommandCode.
- Keep OpenCode JSONC settings intact; refresh authentication, model and quota caches after database imports.
- Remove the node-forge dependency chain, harden proxy/DNS boundaries, and stop retries on cancellation.
- Include Antigravity Argon CLI/quota support and reviewed model pricing/lifecycle corrections without inventing context or output limits.
- Implementation verification: 6,052 passing tests on Node 22/24, 100 optional cases skipped, zero failures; four lockfile audits report zero advisories. This does not prove live-provider access or guarantee security.

[Release notes](https://github.com/ZenRouter/ZenRouter/blob/v0.9.12/releases/RELEASE_NOTES_v0.9.12.md) · [Technical changelog](https://github.com/ZenRouter/ZenRouter/blob/v0.9.12/docs/CHANGELOG_v0.9.12.md)

## 0.9.11: 2026-10-17

This release repairs multi-turn vision, reasoning controls, native failures and cache-aware cost estimates in the customized ZenRouter gateway.

- Keep recognized images typed through tool results, compacted history, compression and cross-provider conversion instead of serializing base64 into text.
- Preserve thinking settings, tool IDs, signatures and SSE/JSON failures. Unsupported native controls fail explicitly; invalid requests do not cool down healthy accounts.
- Reconcile exact provider/model metadata against the October 17 models.dev snapshot. Keep context, input and output independent; preserve unknown charges and explicit free zeroes.
- Save only edited pricing overrides. Gemini 2.5 Pro and Flash-Lite remain listed for eligible existing projects: the older global-retirement conclusion was incorrect.

**Security warning:** [node-forge GHSA-86w9-cpqp-85rv](https://github.com/advisories/GHSA-86w9-cpqp-85rv) remains unresolved in the app and CLI; GitHub lists no patched release. Protocol tests do not establish live account entitlement or invoices.

[Release notes](https://github.com/ZenRouter/ZenRouter/blob/v0.9.11/releases/RELEASE_NOTES_v0.9.11.md) · [Technical changelog](https://github.com/ZenRouter/ZenRouter/blob/v0.9.11/docs/CHANGELOG_v0.9.11.md)

## 0.9.10 — 2026-10-16

Patch release for changes made while re-verifying the audit findings against the code, after 0.9.9 was published. npm versions are immutable, so these were in no released version until now. No breaking API change; two database columns are added automatically on first boot.

### Fixed

**Retired models are no longer advertised.** `gemini-2.5-pro` and `gemini-2.5-flash-lite` both answer 404 *"is no longer available to new users"* — reproduced 5/5 and 2/2, and corroborated by 30 days of production logs. Both were listed and looked callable. They are now hidden while the ids stay in the registry, so a stored combo resolves into a clear failure instead of a 404.

**Fifteen `deprecated` models were still being offered.** The flag existed and was documented, but was consumed only by the dashboard UI — no filter existed on the API path. Reproduced with one active deepseek connection: two retired compatibility aliases were listed. Now filtered, with an important distinction: a **provider-level** `deprecated: true` is a ToS risk notice for claude/codex/antigravity/… and must not hide that provider's models.

**Gemini context windows were withheld, not unknown.** Eleven records declared the window unverified, which nulled it; since `/v1/models` only emits `context_length` when finite, **17 of 334 models** reached clients with no window at all. models.dev's official entries publish 1,048,576 for these ids and the routes are served, so removing the number was the worst option. Now **12** models lack a window, each genuinely unservable or genuinely unverified.

**Two silent-data-loss translation bugs.** `openai-to-cursor` overwrote the client's `max_tokens` with a hardcoded 32000 — a client asking for 200 received 32000; the constant is now a floor, not an override. `openai-to-commandcode` turned malformed tool arguments into `{}` with no signal, so the model received a tool call with no parameters and nothing indicated the loss.

### Added

**TTFT is finally measurable.** The streaming handler computed time-to-first-token and printed it, but never stored it — which is why the audit had to parse 304 log lines to report a 5,471 ms median. It is now persisted as nullable columns (written as NULL, never 0, so unmeasured requests do not drag the median down) and exposed as `zenrouter_ttft_ms{quantile=...}` on `/api/metrics`.

### Note

Three findings in this release came from re-checking an earlier conclusion rather than trusting it: the audit reported **3** models with a null `context_length` and the real count was **17**; `gemini-3.5-flash-lite` appeared alongside genuinely retired models but returns **HTTP 200** (an earlier 429 was quota); and 250,000 turned out to be the *Antigravity bridge* cap for `claude-sonnet-4-6`, not the Anthropic API window, which is 1,000,000.

## 0.9.9 — 2026-10-15

> **Upgrading from 0.9.7? This release also contains 0.9.8.** The 0.9.8 batch was prepared on 2026-10-13 but not published then; it was **backfilled on 2026-10-16** as its own release, with `latest` left on 0.9.9 in every registry. 0.9.9 is 45 commits between `v0.9.7` and `v0.9.9`, so it contains everything 0.9.8 has — the critical dependency-advisory removal and Tier-1 upstream ports — plus everything below. **Prefer 0.9.9:** 0.9.8 has none of the audit fixes below.

Answers an external audit (11 prompt documents) plus a full catalog verification against [models.dev](https://models.dev). Every finding was reproduced against the running gateway before being changed, and each fix ships with a regression test. Requires **Node.js >=22.19.0**. The package remains `@joyccn/zenrouter`, with binary `zenrouter`. No breaking API change.

### Security

**A client can no longer drain every provider.** The `apiKeys` table had no quota column at all and `validateApiKey()` returned a plain boolean, so nothing bounded what a *client* consumed — the only limits were the dashboard login limiter and the upstream account cooldowns. `/v1` now has per-key rate limiting (600 RPM, 120/s burst, `V1_RATE_LIMIT_RPM`/`V1_RATE_LIMIT_BURST`), with hashed bucket keys, a bounded counter table, and `Retry-After` plus `x-ratelimit-*` on 429. Defaults came from measured traffic (peak ~246 req/min → ~30x headroom).

**Internal routing detail stopped leaking.** Production returned `"No active credentials for provider: openai"`, naming the upstream provider. The same phrasing existed in the image, video, search, tts, stt, embeddings, fetch and Gemini-native handlers. Clients now get a neutral message; machine-readable diagnostics Zen itself produces (`output_budget_exhausted` and friends) are still forwarded.

**Account emails left the logs.** Journald carried 589 lines with 27 unique addresses, because `connectionName` resolves to `displayName || name || email || id`. Identities are now a salted short hash — greppable and distinguishable, not reversible.

**Revoked tokens are permanent, not transient.** `token_revoked` matched no rule and fell through to the generic 401 cooldown, so a dead account was retried every 2 minutes — 31 events across 8h in production, one account retried 16 times. Now a 1h cooldown plus a `needs_reauth` status. The refresh attempt is deliberately kept: unlike an org-policy denial, a revoked token may still be recoverable.

**Baseline security headers and an explicit CORS allowlist.** The gateway is published through a Cloudflare tunnel (`zen.hlcyn.xyz` → `127.0.0.1:20128`), so this is not cosmetic.

### Fixed

**Self-update works again.** The code queried npm for the bare name `zenrouter`, which is unclaimed (404), so `/api/version` always reported `latestVersion: null` and the updater's install command would have failed. The scoped `@joyccn/zenrouter` is now a single shared constant used by the version route, the updater and the landing page.

### Routing and errors

**Context overflow stops reporting itself as 502.** An over-long prompt arrived as `context_length_exceeded` inside a 200-OK SSE stream and was converted to 503 → 502. ByKitsune retries 502, so a prompt that could never succeed was retried while every healthy account was locked for 30s in turn. It is now a 400 with `invalid_request_error`, without rotating accounts.

**Context windows were under-reported by up to 778k tokens.** `/v1/models` published the Codex CLI ceiling (872,000; 272,000 for GPT-5.6) as `context_length`. Measured live: 402,486 tokens accepted for a model advertised at 272,000, and 902,486 for one advertised at 872,000, with the real ceiling at 922,000. GPT-6/GPT-5.6 now report the API specification (1,050,000 / 922,000 / 128,000); CLI ceilings stay under `limits.cliDefaultContext`/`cliMaxContext`.

**A mid-stream failure now marks the account.** Previously an account that failed after the 200 header stayed in rotation, so every request returned 200 with truncated content and no failover — an outage invisible to status-based monitoring. A client disconnect cannot reach that path.

**Provider `Retry-After` was dead code.** `checkFallbackError` accepted a `Response` to read the header, but no caller passed it, so a provider answering `Retry-After: 3600` was retried after seconds.

**Unexpected exceptions were logged.** A bare `catch {}` returned a generic 500 with a `serverRequestId` that appeared nowhere in the logs. The error name, message and stack are now logged with that id. Prompt and response content never are.

### Translation

`top_p`, `stop`/`stop_sequences`, `seed` and `metadata.user_id` were dropped on several hops, so a client setting `stop: ["</end>"]` received untruncated output whenever the gateway routed to Claude. A failed tool result was signalled through a non-standard `is_error` field that OpenAI tool messages do not have, so the receiving model could conclude the tool succeeded; it is now an in-content `[tool_error]` marker.

### Catalog

Five windows corrected against models.dev's official vendor entries: `gpt-4.1*` (1,000,000 → 1,047,576), `command-a-translate-08-2025` (128,000 → 8,000, a 16x over-promise), `ministral-3b/8b/14b` (128,000 → 131,072/262,144), `codestral-latest` (128,000 → 256,000). A naive comparison reported 206 differences; excluding unit conventions (256000 vs 262144) and route-scoped bridge caps left 5 real ones. Four Codex routes the ChatGPT account rejects (`gpt-5.5`, `gpt-5.4`, `gpt-5.4-mini`, `gpt-5.3-codex-spark`) now carry `routeAvailable: false` with a machine-readable reason.

### New endpoints

`GET /api/health` is now a real probe — a database read, **503** when storage is unreachable, plus uptime, version, locked-account and needs-reauth counts. `GET /api/metrics` serves Prometheus text (models in use, failures per status, in-flight requests), token-gated and strictly aggregate.

### Verification and limits

Isolated suite: **1,436 files, 4,525 cases — 4,424 passed, 0 failed**; `npx eslint .` clean. Registry baselines byte-for-byte equal. Runtime-verified on an isolated `DATA_DIR`: health JSON, security headers, CORS allowlist, 429 with `Retry-After`, and metrics returning 401 unauthenticated. Catalog work is metadata: it does not establish entitlement or live availability, and 448 rows have no models.dev reference. Not vulnerability-free — the `node-forge` advisory still has no upstream fix and its affected path remains unreachable, asserted by a test.

## 0.9.8 — 2026-10-13

Clears the critical dependency advisory and lands the Tier-1 batch from the 9router upstream sync analysis. Twenty changes, each committed and tested separately. Requires **Node.js >=22.19.0**. The package remains `@joyccn/zenrouter`, with binary `zenrouter`. No breaking API change.

### Security

**Critical cleared:** `proxy-addr` (GHSA-jqcg-44mw-7w3h, IP spoofing via an IPv4-mapped IPv6 trust subnet) entered only through `express`, which was declared in `dependencies` but imported nowhere in the repository. The dependency was removed rather than pinned around; the lockfile loses 40 transitive packages. `marked` (its consumer was deleted when changelog rendering moved to `react-markdown`) and `selfsigned` (test-only, now a devDependency) went with it.

**Not vulnerability-free, and not claimed to be.** `node-forge` GHSA-86w9-cpqp-85rv (high) has no patched release upstream (1.4.0 is newest). Its only production consumer parses, generates, signs and serializes certificates but never calls a signature verifier, so the affected RSA PKCS#1 v1.5 verification path is unreachable here — now asserted by a test rather than left as a comment. A dev-graph `braces` advisory remains and does not ship in the production install. A new dependency-hygiene test keeps all of this from regressing.

### Usage and accounting

Streaming OpenAI-compatible chat calls request `include_usage`, so cache hits bill at the cache rate instead of a character-count estimate. Codex image requests report their real tokens into usage history. Effort-annotated model ids price at the base model rate instead of `$0`.

### Routing and fallback

A 400 meaning "out of credits" advances to the next combo member instead of failing the request; an ordinary bad request still stops it. Chat endpoints honor `x-connection-id` account pinning with automatic fallback, matched only inside the resolved provider's own active accounts. The model picker no longer offers providers whose connections are all disabled, nor registry-hidden no-auth entries.

### Translation and protocol

Strict tool declarations survive translation in both directions. Chat `response_format` maps to Responses `text.format`, and the Responses-only `text` field is stripped on the way back with its JSON-mode intent carried over as `response_format`. CommandCode output is clamped to its real 200k schema limit. The GitHub Responses route strips parameters that endpoint rejects.

### Catalog

Antigravity Claude Sonnet 5.5 / Opus 5.5, CodeBuddy CN `kimi-k2.8-preview` and `deepseek-v4.1-flash` (with `maxOutput` corrections and a thinking-level glob fix), LongCat 2.5, the MITM map aligned to the 3.8 generation, and ParalonCloud as a new OpenAI-compatible provider. Catalog entries are declarations: they do not establish account entitlement or live availability.

### Verification

Isolated suite: **1,386 files, 4,335 cases — 4,234 passed, 100 skipped, 1 todo, 0 failed** on Node 24.19.0; zero-warning lint. Registry baselines byte-for-byte equal. Production build and a standalone smoke run on an isolated `DATA_DIR` pass; no production account or billable inference was used.

[GitHub release](https://github.com/ZenRouter/ZenRouter/releases/tag/v0.9.8) · [Complete changelog](https://github.com/ZenRouter/ZenRouter/blob/master/CHANGELOG.md) · [Technical details](https://github.com/ZenRouter/ZenRouter/blob/master/docs/CHANGELOG_v0.9.8.md) · [Release notes](https://github.com/ZenRouter/ZenRouter/blob/master/releases/RELEASE_NOTES_v0.9.8.md) · [Previous release 0.9.7 (historical)](https://github.com/ZenRouter/ZenRouter/blob/master/releases/RELEASE_NOTES_v0.9.7.md)

---

## 0.9.7 — 2026-10-06

This release collects the previously merged maintenance batch; the version bump adds no separate product feature. Requires **Node.js >=22.19.0**. The package remains `@joyccn/zenrouter`, with binary `zenrouter`.

### Catalog and client identities

Add **120 provider/model entries** (100 chat, 8 image, 6 embedding, 6 TTS) and **342 sourced metadata records**; **827 historical entries remain not individually verified**. Keep API versus IDE/OAuth/coding-plan limits, prices and unknowns separate. Repair provider/pricing aliases, model transport, no-auth discovery, cross-kind IDs, live/operator capabilities, separate input/context/output limits and long-context/custom pricing. Non-token prices are not token tariffs; unknown prices are not free. Reconcile researched client pins and endpoint-specific Gemini/Copilot headers without granting beta entitlements.

### Reasoning and usage

Preserve explicit/nullable output caps and native thinking through final serialization; do not silently increase a paid cap. Keep Responses reasoning fields and effective Claude interleaving support, including rejected-beta retries. Account exhausted attempts, fold Gemini thoughts once, retain incomplete terminals/partial output/refusals, prevent terminal-then-cancel double persistence and false empty-combo replay. No automatic larger-budget retry is added. Codex OAuth, OpenCode Muse and Cursor still do not enforce the public API cap; a token cap is not a total monetary budget.

### Grounded search

Bare provider names and `provider/search` select defaults, not upstream model names. Validate explicit/combo ownership before dispatch. Antigravity uses its dedicated sandbox, real project/request/session IDs, model/thinking mapping, Google Search and per-account strict proxy. Exclude `thought: true` from answers and citation context. The specific Gemini model 404 uses one account attempt; the exact ambiguous Antigravity resource 404 uses at most **three**, without healthy-account cooldowns. Success clears only the matching search scope; other auth/quota fallback remains.

### Dependencies, installer and interface

Refresh React **19.3.0**, ESLint **10.12.0**, Vitest **5.0.3**/Vite **8.3.2** and Undici **8.11.2**. Preserve Node 22 dispatchers, CONNECT, DNS pinning, cancellation and fail-closed proxy policy; remove unused dependencies. The installer verifies the exact runtime minimum and freshly linked CLI. Bundle Monaco **0.57.0** and same-origin workers, fix docs markdown/language switching and React warnings without losing drafts/hydration safety. Narrow ESM boundaries leave CommonJS launchers unchanged; optional SQLite fallback stays available.

### Release publication

Manual npm/Docker workflows require the actual stable tag and exact source commit; npm provenance also matches the dispatch ref/SHA. Persisted original tarballs are recovered with registry SHA512 verification. Global serialization and numeric version checks stop older retries from replacing newer `latest`; missing recovery artifacts fail closed.

### Verification, security and upgrade limits

Prior verification includes isolated tests, zero-warning lint, app/CLI builds, docs export, browser checks and real loopback/standalone SQLite search/usage acceptance. Final local release verification: **494 test files, 4,091 passed, 100 skipped, 1 todo, zero failures** on Node 22.23.2; zero-error/zero-warning lint, CLI packaging and Docker smoke checks pass. No production accounts, live provider inference, new spending retries or automatic deployment were used. Catalog research **does not establish account entitlement or live availability**.

TLS verification remains enabled; self-signed fixture exceptions are per-request, not global. **node-forge and braces advisories remain**: this is not a vulnerability-free release. After publication, install `@joyccn/zenrouter@0.9.7` or use the pinned `joyccn/zenrouter:0.9.7` image. Container publication targets **linux/amd64 only**; persist **/app/data** and back it up before upgrading. Documentation does not certify publication or tag availability.

---

[GitHub release](https://github.com/ZenRouter/ZenRouter/releases/tag/v0.9.7) · [Complete changelog](https://github.com/ZenRouter/ZenRouter/blob/master/CHANGELOG.md) · [Technical details](https://github.com/ZenRouter/ZenRouter/blob/master/docs/CHANGELOG_v0.9.7.md) · [Release notes](https://github.com/ZenRouter/ZenRouter/blob/master/releases/RELEASE_NOTES_v0.9.7.md) · [Previous release 0.9.6 (historical)](https://github.com/ZenRouter/ZenRouter/blob/master/releases/RELEASE_NOTES_v0.9.6.md)
