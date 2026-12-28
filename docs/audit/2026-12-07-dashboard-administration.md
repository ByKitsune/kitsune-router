# Dashboard administration and session handling

> **Later source, December 28, 2026:** [Administrative actions and client settings](2026-12-28-upstream-reconciliation.md#operators-and-local-clients).

> For an active session, follow [current dashboard access rules](../OPERATIONS.md#local-and-remote-access). Signing out, changing credentials and restoring state have distinct session consequences.

The protected controls for dashboard login, gateway API keys, dashboard access through tunnels, and the global outbound proxy now update through `/api/settings/security`. The endpoint requires a dashboard session and returns the saved settings. Operators who view the dashboard in local no-login mode can sign in at `/login?reauth=1` to change these controls. `REQUIRE_API_KEY=true` still takes precedence over the stored preference.

The Profile backup form requires an authenticated dashboard session, the current dashboard password, and an active gateway API key. It passes the API key in a request header and clears the form credentials after submission. The dashboard sends the password in JSON to `POST /api/settings/database/export`, preserving Unicode and leading or trailing whitespace. Existing clients can keep using `GET /api/settings/database` with the password header. The export contains gateway and provider credentials. Store downloaded backups with the same protections as `DATA_DIR`.

The password form verifies the effective current password, including `INITIAL_PASSWORD` before a replacement hash is saved. Password changes and resets, sign-in configuration changes, and successful database imports invalidate previously issued dashboard sessions. Log out revokes the current session only. Revocation is persisted in SQLite and applies across processes using the same database. Gateway API keys keep their independent lifecycle.

The global outbound proxy change is applied in the process that handles the settings request. In deployments with multiple processes sharing state, restart the other processes to pick up the stored outbound proxy environment.
