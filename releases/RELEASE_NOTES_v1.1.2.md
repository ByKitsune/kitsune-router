# Kitsune Router 1.1.2

> **Later source, December 28, 2026:** [Unreleased changes after 1.1.2](../docs/audit/2026-12-28-upstream-reconciliation.md#scope-and-counts).

[Publication afterword](#publication-afterword-2026-12-25) · [Previous release: 1.1.1](RELEASE_NOTES_v1.1.1.md)

**Requires Bun 1.4.4 or newer.** Before upgrading, stop all gateway processes and back up your complete private `DATA_DIR`. Keep the existing installation secrets and absolute data path. First startup migrates usage history to SQLite schema 8.

Install the [versioned package](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2) with `bun add -g @bykitsune/router@1.1.2`, then run `kitsune-router --check-install`. Start locally with `kitsune-router --host 127.0.0.1`. Container publication is separate.

- [SQLite schema 8](../docs/MIGRATION.md#schema-8-client-keys-in-usage-records) replaces raw client keys in usage records with masked labels and stable identities. Stop all writers, back up the complete private data directory and allow disk space for the upgrade. The configuration and old backups still contain credentials.
- [Optional per-model attempt limits and account quotas](../docs/audit/2026-12-22-reliability.md) are available in Profile and Providers. Model discovery, account checks and Fusion panels can overlap independent calls within limits. The Usage page receives activity separately from period totals.
- **Endpoint → API Keys → Show usage** loads [the three per-key reporting windows](../docs/OPERATIONS.md#per-key-usage-reports) on demand. An empty installation now creates a single default key even when several tabs open together. A paused key is not replaced.
- Public model discovery lists configured and credential-free routes rather than advertising inactive paid providers. Custom OpenAI-compatible nodes can [request SSE upstream while serving JSON clients](../docs/INTEGRATIONS.md#providers-that-require-streaming). Optional [route headers](../docs/OPERATIONS.md#opt-in-route-headers) are off by default.
- [Quota Tracker](../docs/OPERATIONS.md#quota-tracker-and-codex-reset-credits) lets you hide accounts in one browser. Codex reset confirmation uses the earliest eligible credit, never a substitute. After an uncertain result, check the provider before trying again.
- [Command Code](../docs/INTEGRATIONS.md#command-code) supports the provider's session header. [AssemblyAI](../docs/INTEGRATIONS.md#assemblyai-pre-recorded-transcription) pre-recorded transcription adds STT-3.7 and corrects key validation. No subscription, quota or API access is included.
- Profile backup and restore now accept the credentials required by the server. After a restore or password change, sign in again. Existing gateway keys remain valid according to their stored activation state. [Dashboard administration](../docs/audit/2026-12-07-dashboard-administration.md)
- Gateway requests use consistent upload and decoding limits. OpenAI Speech respects supported audio formats and voices. The update also fixes Kiro live model discovery, Codex quota and tool replies, and Antigravity usage accounting. [Provider compatibility](../docs/audit/2026-12-07-provider-compatibility.md)
- GPT-6.3 Astra is available through the Codex and direct OpenAI API routes for eligible accounts. The December 12 models.dev snapshot refreshes model capabilities and pricing references, and the CLI Tools view shows updated publisher releases for Codex, Claude Code, and other compatible clients. [Model catalog](../docs/audit/2026-12-12-modelsdev-refresh.md) · [Client releases](../docs/audit/2026-12-12-client-releases.md)
- The model catalog adds 50 confirmed routes and automatically removes routes from active discovery at their documented shutdown dates. Usage Overview shows how much recorded requests would cost at today's available rates. SQLite stores refreshed price observations and imports older observations automatically on upgrade. [Model discovery](../docs/audit/2026-12-12-registered-model-discovery.md) · [Operations](../docs/OPERATIONS.md#health-and-model-discovery)
- The locked application, test and documentation dependencies include Next.js 16.5.1, Playwright 1.66.0 and Vite 8.4.2. CI uses Node 24.24.0 and Bun 1.4.5. [Tests](../tests/README.md)
- Usage charts handle local time boundaries, and dashboard and MCP streams close during managed shutdown so usage and logs can flush. Managed Headroom uses its own Python environment. [Operations](../docs/OPERATIONS.md)

For a source upgrade, preserve the complete private `DATA_DIR` and existing installation secrets. [Migration](../docs/MIGRATION.md) · [Technical changelog](../docs/CHANGELOG_v1.1.2.md)

## Publication afterword (2026-12-25)

The [GitHub release for v1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) was published on December 23, 2026 at 08:00:10 UTC. The npm registry lists [@bykitsune/router 1.1.2](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2). Install and run it with Bun, not npm or Node.js. Check the [container tag and digest](../docs/INSTALLATION.md#availability) independently.

Later changes on `master` are not part of that release, even where the checkout still reports `1.1.2`. If you are [switching from the package to source](../docs/MIGRATION.md#switching-from-112-to-current-source), record the commit and review saved provider connections before resuming traffic. In particular, [third-party Antigravity or Gemini CLI OAuth can lead to suspension or a permanent ban](../docs/audit/2026-12-22-js-router.md#google-oauth-risk).
