# Security policy

Security fixes are developed on the current `master` branch of
[ByKitsune/kitsune-router](https://github.com/ByKitsune/kitsune-router).
Historical tags and published artifacts retain their original identities;
backports and future response times are not guaranteed.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting option if it is available on the
repository's Security tab. Its availability depends on repository settings.
Otherwise, use the project's published support contact,
[esa@bykitsune.com](mailto:esa@bykitsune.com), to request private coordination
before sending sensitive exploit details. This is the existing project contact,
not a separately established security inbox or response SLA.

Include the affected commit/version, runtime and deployment mode, a minimal
reproduction with synthetic credentials, expected versus observed behavior,
and the relevant trust boundary. Do not put live keys, cookies, tokens,
private state, customer request contents or working exploit details in a public
issue. Ordinary non-sensitive bugs can use the repository's Issues page.

## Deployment and update guidance

Set strong private credentials before exposing the gateway. Keep the complete
private `DATA_DIR` and effective secrets during an upgrade; follow
[the migration guide](docs/MIGRATION.md). Only configured, trusted administrators
should choose provider/proxy/compression endpoints. Provider access and paid
inference remain separate from local test results.

Log out to revoke the current dashboard session. Changing dashboard credentials or restoring the database invalidates previous dashboard sessions. A downloaded database backup includes stored gateway and provider credentials and needs the same protection as `DATA_DIR`. [Dashboard administration](docs/audit/2026-12-07-dashboard-administration.md)

New gateway API keys use a 128-bit random identifier. Existing active keys retain their compatibility, so older keys can be replaced one client at a time.

Public API-key requests to configured native provider origins identify Kitsune Router and discard unrelated client identity headers. Credentialed account traffic refuses redirects. [Publisher and API identity review](docs/audit/2026-12-12-client-releases.md)

The December 12 dependency review records the resolved packages and audit scope. The migration guide covers state backups and recovery. Earlier findings and mitigations remain available in the audit index. [Dependency review](docs/audit/2026-12-12-dependency-refresh.md) · [Migration and recovery](docs/MIGRATION.md) · [Audit index](docs/audit/README.md)
