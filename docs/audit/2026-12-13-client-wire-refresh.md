# Client wire refresh — December 13, 2026

> **Later source, December 28, 2026:** [Client profile and authentication scope](2026-12-28-upstream-reconciliation.md#operators-and-local-clients).

> Use [live registry pins](../../open-sse/config/clientVersions.js) and the [client setup guide](../INTEGRATIONS.md) to troubleshoot the current source. These historical version checks do not establish account eligibility.

This review aligns the gateway's transport identities in
[`clientVersions.js`](../../open-sse/config/clientVersions.js) with publisher
releases verified on December 13, 2026, and refreshes the publisher inventory
in [`clientReleases.json`](../../open-sse/config/clientReleases.json). The
December 12 review updated the inventory only; this pass applies the same
evidence standard to the wire pins — publisher tag/manifest, integrity-checked
artifact, tagged source, or live wire capture — and records every deliberate
retention. The Codex catalog gating behind the earlier Astra failure is
documented in the [GPT-6.3 Astra review](2026-12-12-gpt-6.3-astra.md) and was
fixed by raising the Codex pin to 0.177.4 (PR #11); its prompt-cache TTLs
(`30m`/`12h`) and Native Images contract were re-verified unchanged at
`rust-v0.177.4`.

## Pins bumped

| Surface | Previous | Now | Evidence |
| --- | --- | --- | --- |
| Claude Code | 2.1.322 | 2.1.346 | npm `latest`/`next` (2026-12-11); platform artifact SHA-512 integrity; wire capture shows UA pattern unchanged and Stainless package version still 0.128.0. Publisher `stable` dist-tag is 2.1.332 — the pin follows the same `latest` policy as the previous pin. |
| VS Code / Copilot Chat | 1.146.0 / 0.74.0 | 1.150.0 / 0.78.0 | Stable update API and tagged `extensions/copilot/package.json` at `c1c08d4bc`. `@vscode/copilot-api` mixin version (`2026-08-01`) and token API date (`2025-04-01`) source-verified unchanged. |
| Cursor | 3.29.15 | 3.34.14 | Official download redirect to the 3.34.14 CDN build (2026-12-11). |
| Antigravity CLI | 1.5.6 | 1.5.30 | Installer manifest and GitHub release (2026-12-12) agree; the docs changelog CLI section still labels 1.5.16 as latest and lags the installer. |
| Gemini CLI | 0.68.0 | 0.73.0 | Tag `v0.73.0` (2026-12-08); core manifest re-verified: `@google/genai` 1.30.0 and `google-auth-library` 10.9.0 unchanged, so only the CLI version component moved. |
| Kiro IDE / CLI | 1.4.154 / 3.2.1 | 1.7.25 / 3.10.2 | Official update manifests (2026-12-11 / 2026-12-10). The downloads page still links the old IDE installers. |
| Grok (stock) | 1.0.77 | 1.0.106 | Stock stable pointer and npm `@xai-official/grok` agree (2026-12-06). |
| Kimchi | 1.34.2 | 1.59.0 | `getkimchi/kimchi` latest release (2026-12-12). |
| Command Code | 1.88.5 | 1.96.1 | npm `latest` (2026-12-08). |
| CodeBuddy CN | 2.183.0 | 2.191.0 | npm `@tencent-ai/codebuddy-code` latest (2026-12-10). |
| Qoder CLI | 1.1.87 | 1.1.111 | npm `@qoder-ai/qodercli` latest (2026-12-11). |
| Zed | 1.28.1 | 1.32.0 | Stable release `v1.32.0` (2026-12-09); fallback-only pin. |
| Devin desktop | 3.12.43 | 3.17.16 | Official desktop changelog (2026-12-09). |

## Deliberately retained pins

- **Antigravity IDE 2.6.0** (latest IDE release is 2.10.0): this pin feeds
  only the opt-in MITM fingerprint override, whose behavior was verified at
  2.6.0. The retention contract is encoded in `client-release-migrations`.
- **CodeBuddy INTL wire 2.161.1**: that value is a CLI release; the INTL IDE
  app is 5.0.0. No publisher source establishes the INTL transport identity,
  so the legacy wire pin is retained unchanged rather than guessed.
- **Grok unified channel**: `x.ai/cli/unified/latest` points at 2.0.15, but
  official source defines a different pager identity for the unified client.
  Adopting it is a wire-protocol change, not a version bump, and is not done
  here; the stock channel pin above remains the gateway identity.
- **Cursor Connect-ES 1.6.1**: Cursor is closed-source and publishes no
  bundled Connect-ES version; the wire observation is retained unverified.
- **Kiro AWS SDK wrapper 3.0.0**: no publisher statement of the bundled SDK
  version exists; retained as a legacy wire pin (third-party bundle audits
  are not publisher evidence).
- **Windsurf extension 1.48.2**: independently observed for desktop 3.12.43;
  no publisher evidence confirms it for 3.17.16.
- **Claude beta flags**: 2.1.346 wire captures show additional conditional
  flags (`thinking-token-count-2026-05-13`, `per-turn-control-2026-07-01`,
  `mid-conversation-tool-changes-2026-07-01`, `extended-cache-ttl-2025-04-11`,
  `afk-mode-2026-01-31`) emitted per model/auth/permission mode. Universal
  acceptance for every enrolled account is unverified, so the always-sent set
  is unchanged; see the doctrine in `clientVersions.js`.
- **Trae 3.6.13**: the official INTL changelog tops out at 3.6.13 while the
  installer API reports bundle 3.6.24 under separate numbering. The provider
  is inactive; the changelog-backed pin is retained.
- **iFlow**: publisher shutdown on 2026-04-17 re-confirmed; the static
  identity is unchanged.

## Inventory and dependencies

Inventory-only entries refreshed from live publisher feeds: `amp`,
`antigravity-cli` (1.5.30), `codex` (0.177.4 tag; the GitHub Release object
was still pending at review time and its bundled catalog is byte-identical
to 0.177.3), `hermes` (1.0.3), `jcode` (1.7.0), `kimchi` (1.59.0), and
`qwen` (0.29.10). The other 29 entries were re-verified unchanged. The only
direct dependency with a newer stable release was `lucide-react`
(1.91.0; root and GitBook ranges/lockfiles). Node 24.24.0 remains the latest
v24 release, so CI pins are unchanged. `npm audit` reports zero
vulnerabilities in all four projects.

## Verification

- `verify-providers`, `verify-alias`, and `verify-oauth-urls` baselines pass;
  the providers baseline diff is limited to the bumped header literals.
- Focused wire suites (primary/secondary refresh, client-release migrations,
  Claude current contract, Antigravity usage headers, Grok, Google identity,
  Codex protocol/identity, Windsurf, publisher releases, Command Code
  headers) pass after literal alignment.
- Account authenticity (entitlement, quota, live upstream acceptance) still
  requires connected-account evidence per route; a publisher version bump
  does not assert it.
