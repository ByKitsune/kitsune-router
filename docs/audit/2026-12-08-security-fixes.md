# Security follow-up on December 8, 2026 WIB

> **Later source, December 28, 2026:** [Deployment responsibilities and limits](2026-12-28-upstream-reconciliation.md#limits-and-remaining-work).

> Use [the current disclosure procedure](../../SECURITY.md#reporting-a-vulnerability) for new reports. The current [logging boundary](../OPERATIONS.md#logging-bounds-and-sharing) also covers historical imported data.

This note records the local fixes made after the audit snapshot in
[`04-security-audit.md`](04-security-audit.md) and
[`03-app-surface-and-request-flow.md`](03-app-surface-and-request-flow.md).
Those documents remain historical observations of their review commits; the
status column below describes the current source.

## Closed items

| Prior finding | Current status | Evidence |
| --- | --- | --- |
| S4 / §7 — `POST /api/settings/proxy-test` had an unrestricted caller-chosen `testUrl`. | **Closed.** The target is validated before the `HEAD` request: cloud metadata hosts/IPs, private and non-loopback IPv4/IPv6 ranges, internal hostnames and DNS-rebinding suffixes are rejected. Loopback stays allowed for local proxy diagnostics. | `src/lib/network/proxyTest.js`, `tests/unit/proxy-diagnostic-connect.test.js` |
| S5 / R9 — `/api/headroom/proxy/**` was a general outbound relay because `headroomUrl` could name any http(s) origin. | **Closed.** The target must be an http(s) URL without embedded credentials on a loopback host. Non-loopback Headroom origins are no longer accepted by this UI shim; viewer credentials are still stripped from forwarded headers. | `src/app/api/headroom/proxy/[...path]/route.js`, `tests/unit/headroom-proxy-credential-boundary.test.js` |
| R8 — authenticated admin routes returned raw `error.message`, including upstream/provider text. | **Reduced.** The auth and OAuth routes that surface upstream or credential-bearing errors now use a shared binder that redacts `Bearer`/keys/tokens/passwords, URL credentials, e-mail and private paths, and clamps the message. The original error remains in the operator console. | `src/shared/utils/adminError.js`, `tests/unit/admin-error-redaction.test.js`, `src/app/api/auth/*`, `src/app/api/oauth/*` |

## Retained limitations

- Provider credentials are still stored as plaintext fields in the local
  SQLite database (file `0600`, directory `0700`, dual-authenticated export).
  Do not describe this as encryption at rest; a full `DATA_DIR` backup remains
  sensitive. A database export is not a full secret/key backup.
- `requireLogin=false` intentionally skips dashboard login for loopback
  requests that carry the trusted-peer proof. It does not open `/api/*` to
  remote anonymous callers. The documentation warning about this mode stays.
- Login lockout uses a shared bucket when no trusted reverse proxy supplies a
  client address, and a restart clears lockouts. This is a documented
  trade-off, not a new regression.
- API keys may still be supplied through the `?key=` query parameter on the
  LLM API path; prefer an `Authorization`/`x-api-key` header so keys do not
  reach access logs.
- The remaining admin routes still use `{ error: error.message }`. They are
  authenticated and were outside this focused pass; a full sweep requires
  route-by-route review so provider diagnostics are not silently dropped.

## Verification

Lint reported 0 warnings and 0 errors across the source tree. Focused Vitest
files covering the changed routes passed. A full Vitest run reported 13,542
passed, 120 skipped and 1 failed test plus 3 failed files: two browser files
could not launch Playwright Chromium because the browser binary is not present
in the environment, and one fixture reported `bad port` under parallel load
but passed when run alone. Those failures are unrelated to the files changed
above.
