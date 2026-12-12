# Kitsune Router 1.1.2 source candidate

This source update improves dashboard security, backup and restore, provider protocol handling, and graceful shutdown. Published installer and container availability follow the corresponding release records.

- Profile backup and restore now accept the credentials required by the server. After a restore or password change, sign in again. Existing gateway keys remain valid according to their stored activation state. [Dashboard administration](../docs/audit/2026-12-07-dashboard-administration.md)
- Gateway requests use consistent upload and decoding limits. OpenAI Speech respects supported audio formats and voices. The update also fixes Kiro live model discovery, Codex quota and tool replies, and Antigravity usage accounting. [Provider compatibility](../docs/audit/2026-12-07-provider-compatibility.md)
- GPT-6.3 Astra is available through the Codex and direct OpenAI API routes for eligible accounts. The December 12 models.dev snapshot refreshes model capabilities and pricing references, and the CLI Tools view shows updated publisher releases for Codex, Claude Code, and other compatible clients. [Model catalog](../docs/audit/2026-12-12-modelsdev-refresh.md) · [Client releases](../docs/audit/2026-12-12-client-releases.md)
- The model catalog adds 50 confirmed routes and automatically removes routes from active discovery at their documented shutdown dates. Usage Overview shows how much recorded requests would cost at today's available rates. SQLite stores refreshed price observations and imports older observations automatically on upgrade. [Model discovery](../docs/audit/2026-12-12-registered-model-discovery.md) · [Operations](../docs/OPERATIONS.md#health-and-model-discovery)
- The locked application, test and documentation dependencies include Next.js 16.5.1, Playwright 1.66.0 and Vite 8.4.2. CI uses Node 24.24.0 and Bun 1.4.5. [Tests](../tests/README.md)
- Usage charts handle local time boundaries, and dashboard and MCP streams close during managed shutdown so usage and logs can flush. Managed Headroom uses its own Python environment. [Operations](../docs/OPERATIONS.md)

For a source upgrade, preserve the complete private `DATA_DIR` and existing installation secrets. [Migration](../docs/MIGRATION.md) · [Technical changelog](../docs/CHANGELOG_v1.1.2.md)
