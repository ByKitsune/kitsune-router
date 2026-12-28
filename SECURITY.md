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

For a routing incident, include the server-generated `x-request-id`, endpoint,
time with time zone, HTTP status and whether output or a tool call had
already started. Remove verification and appeal links, query strings,
tunnel names, screenshots of account lists, raw request logs, prompt or
tool content and database exports. If a credential was disclosed, revoke
it with its issuer and replace it in dependent clients. Deleting a log
entry is not revocation.

For an interrupted stream, report whether the gateway sent headers, output
or a terminal event. A sanitized failure category and timing are more useful
than a body dump. Do not include OAuth callbacks, device codes, verification
proofs, session files, client profiles or provider billing records. A gateway
request ID can correlate attempts; share an upstream ID only with the provider
through its official support channel.

## Provider access and diagnostics

**Provider policy still applies.** In particular, Google may suspend or ban an
account for third-party Code Assist OAuth use. Use the provider's supported
client or an independently authorized API. [Google risk and scope](docs/audit/2026-12-22-js-router.md#google-oauth-risk)

Antigravity and Gemini CLI OAuth default to off. The launch-time
`KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED` choice applies to **all saved and new
accounts** on each named profile. A copied `DATA_DIR/.env` cannot opt in.
Neither consent nor a cached model listing grants a missing scope, project,
license or account permission. [Current Google authorization boundaries](docs/audit/2026-12-28-upstream-reconciliation.md#google-authorization)

On current `master`, a verified restriction stops automatic use of the
affected credential. A rejected prompt, incomplete response or relay error
is not evidence of a permanent ban. Resolve holds through the provider or
organization, not by changing headers, proxies or account rotation. Check
[the action guide](docs/OPERATIONS.md#provider-access-decisions) before
reenrolling an account or sending a potentially billable request again.

Keep each sign-in in its originating session. A successful OAuth save
confirms the registration, not inference access. A fresh matching grant can
resolve a credential failure, not an independent account restriction.
Cancellation or a missing reply can leave a rotating token already consumed.
Do not replay it through another connection. The gateway's protection against
unconfirmed exchanges is process-local, not a durable cross-worker lock.

The optional Translator workspace can send edited input with stored
credentials and incur charges. Leave `ENABLE_TRANSLATOR` unset unless its
operators are trusted. Keep browser exports private and inspect old server
captures when upgrading. Restrict access to compression helpers and any
service receiving prompt data.

Treat console history, usage reports and `DATA_DIR/logs` as private even when
redaction is enabled. Names, timing and request identifiers can identify a
customer. `KITSUNE_ROUTER_STREAM_DIAGNOSTICS=1` enables metadata summaries,
not a transcript. `KITSUNE_ROUTER_REQUEST_LOG_MAX_BYTES` limits new request-file
writes per process; it does not delete old files or limit SQLite history.
Use a filesystem quota for shared storage. Redaction cannot protect arbitrary
free text, old captures or third-party logs. [Diagnostic retention](docs/OPERATIONS.md#logging-bounds-and-sharing)

## Deployment and update guidance

Bind to loopback unless remote access is intentional. Before exposure, use
authenticated HTTPS, replace the initial dashboard password and require
gateway API keys. For a fresh source deployment, supply a strong `JWT_SECRET`
of at least 32 characters. Keep the complete private `DATA_DIR` and effective
secrets during an upgrade; follow [the migration guide](docs/MIGRATION.md).
Only trusted administrators should choose provider, proxy or compression
endpoints and edit host-side client profiles. Provider access and paid
inference remain separate from local test results.

The bundled server uses the socket peer and accepts a valid rightmost
`X-Forwarded-For` address only from a loopback proxy. Configure that proxy to
append the actual peer. A lone `X-Real-IP` is not trusted. Turning off
**Require login** does not exempt remote or proxied dashboard traffic. An
inference key alone cannot read [per-key usage reports](docs/OPERATIONS.md#per-key-usage-reports).
Protect the local CLI's `x-kitsune-router-cli-token` as a management credential,
not as a client API key.

Apply request size and time limits at ingress as well as in the gateway.
The optional standalone `KITSUNE_ROUTER_HTTP_MAX_IN_FLIGHT_BODY_BYTES`
budget counts concurrent uploads and decoder allowances until responses
finish or close. It is not a process memory limit. Keep host, container and
proxy limits in place. [Transport budgets](docs/OPERATIONS.md#transport-budgets)

Log out to revoke the current dashboard session. Changing dashboard credentials or restoring the database invalidates previous dashboard sessions. A downloaded database backup includes stored gateway and provider credentials and needs the same protection as `DATA_DIR`. [Dashboard administration](docs/audit/2026-12-07-dashboard-administration.md)

New gateway API keys use a 128-bit random identifier. Existing active keys retain their compatibility, so older keys can be replaced one client at a time.

Masked usage labels and non-secret key IDs do not encrypt the database or
erase older backups. Protect the original provider credentials, the matching
`auth/mitm-password.key` for v2 MITM passwords and any copied state. Replacing
the database without the corresponding installation secrets is not a complete
restore.

Public API-key requests to configured native provider origins identify Kitsune Router and discard unrelated client identity headers. Publisher version displays are informational, not authority to present another client identity. Credentialed account traffic refuses redirects, including same-origin redirects. A rejected selected proxy or relay is not permission to send the credential directly. Verify the exact destination before saving a compatible endpoint. HTTP on a private network still lacks TLS confidentiality. [Publisher and API identity review](docs/audit/2026-12-12-client-releases.md)

The December 12 dependency review records the resolved packages and audit scope. The migration guide covers state backups and recovery. Earlier findings and mitigations remain available in the audit index. [Dependency review](docs/audit/2026-12-12-dependency-refresh.md) · [Migration and recovery](docs/MIGRATION.md) · [Audit index](docs/audit/README.md)
