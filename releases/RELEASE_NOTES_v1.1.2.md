# Kitsune Router 1.1.2 source candidate

This source update improves dashboard security, backup and restore, provider protocol handling, and graceful shutdown. Published installer and container availability follow the corresponding release records.

- Profile backup and restore now accept the credentials required by the server. After a restore or password change, sign in again. Existing gateway keys remain valid according to their stored activation state. [Dashboard administration](../docs/audit/2026-12-07-dashboard-administration.md)
- Gateway requests use consistent upload and decoding limits. OpenAI Speech respects supported audio formats and voices. The update also fixes Kiro live model discovery, Codex quota and tool replies, and Antigravity usage accounting. [Provider compatibility](../docs/audit/2026-12-07-provider-compatibility.md)
- Usage charts handle local time boundaries, and dashboard and MCP streams close during managed shutdown so usage and logs can flush. Managed Headroom uses its own Python environment. [Operations](../docs/OPERATIONS.md)

For a source upgrade, preserve the complete private `DATA_DIR` and existing installation secrets. [Migration](../docs/MIGRATION.md) · [Technical changelog](../docs/CHANGELOG_v1.1.2.md)
