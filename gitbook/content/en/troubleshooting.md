# Troubleshooting

Note the client, exact route, HTTP status, error code and `x-request-id` when present. Identify the [published 1.1.2 launcher](/en/getting-started/installation/), source commit or container digest you actually started. The version number alone cannot distinguish the release from later JavaScript source.

## Startup and migration

- **Launcher missing or incomplete:** check `bun --version` (minimum 1.4.4), `bun pm -g ls` and `kitsune-router --check-install` for a global installation. Node.js cannot run this gateway. Check [container access](/en/deployment/cloud/) separately.
- **Source login fails:** verify that the running service loads its private external environment with a strong `JWT_SECRET` of at least 32 characters. Restore the existing secrets, not a fresh generated set. After a password change or database restore, sign in again.
- **Port in use:** dashboard/API share 20128. Identify the owner and stop it gracefully; avoid broad `pkill` or `kill -9` recipes.
- **Empty state:** inspect absolute `DATA_DIR` and container `/app/data` mount before adding accounts. Explicit paths disable automatic relocation.
- **Migration refused:** stop legacy gateway/helpers, inspect source safety/integrity/ownership and destination. Don't remove locks or overwrite either directory blindly. [Migration guide](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md).
- **Restricted Linux ownership scan:** production still fails closed for unreadable same-UID ownership. Test-only isolation/clock changes do not generally allow non-root relocation. After stopping/backing up, use explicit `DATA_DIR` without relocating or request privileged review. Do not ignore permission failures; bounded UID 65534 evidence is not general support, and native Windows/macOS migration remains unverified.

## Client and upstream errors

```bash
curl http://localhost:20128/api/health
curl http://localhost:20128/v1/models \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY"
```

Use an issued gateway key, not an upstream refresh token. OpenAI-compatible clients use `/v1`; Claude Code uses the origin and appends `/v1/messages`; Codex uses TOML with provider `kitsunerouter` and Responses wire. The executable is `kitsune-router`. Preserve unrelated tool settings.

| Symptom | Next step |
| --- | --- |
| Health works, inference fails | Check the gateway key first. For an upstream access denial, verify the account, product, region and permissions. Don't retry a policy refusal or rotate identities. |
| `unsupported_parameter` or invalid input | Check the rejected field, tool call or attachment and use a supporting route. Correct the request explicitly rather than stripping content or retrying unchanged. |
| 404 or 410 | Verify the exact model ID, service kind and retirement notice. A denial on one account does not prove global retirement. On current source, retired Gemini Developer API Veo 3.1 preview IDs return 410, not a paid [Omni video](/en/integration/other-tools/) request. |
| 415 on a compressed JSON request | Check the client's and proxy's `Content-Encoding`. On current source use uncompressed JSON or one layer of `gzip`, `x-gzip` or `zstd` (8 MiB maximum window). Don't stack encodings. |
| 429 with `x-should-retry: false` | Stop automatic retries. On post-1.1.2 source, Chat, Responses and Messages omit `Retry-After` when confirmed usage limits block every eligible account for more than five minutes. Check the earliest reset, not just the last account tried. |
| Other 429 or 503 | Check [quota windows and caps](/en/features/quota-tracking/), connection eligibility and [chat attempt limits](/en/features/smart-routing/). Honor retry vetoes and `Retry-After` when supplied. A failed quota probe is not a reset; don't launch parallel retries. A 503 with `Retry-After: 1` can also mean the standalone server's [upload budget](/en/deployment/cloud/) is full. |
| Stream ends early or a job times out | A successful HTTP status or initial event is not a completed answer. Check for a terminal error, prior output, usage and provider job status before resubmitting. Never replay accepted or uncertain paid work automatically. |
| `usage_acceptance_failed` | Check local storage and accounting capacity. Honor `x-should-retry: false`; resending inference cannot repair a failed usage write. |

## Trace one request on post-1.1.2 source

In **Console log**, filter by the exact request ID. Select the ID to open **Usage → Request details** and compare the recorded attempts and combo path. Detail collection is optional and off on fresh installs. It records diagnostic metadata, not a prompt transcript. Missing detail is not evidence that a request was never billed.

For latency diagnosis, `KITSUNE_ROUTER_REQUEST_TIMING=1` adds aggregate preparation and upstream-header timings. `KITSUNE_ROUTER_STREAM_DIAGNOSTICS=1` logs a metadata-only summary when a live SSE or NDJSON stream ends. A queued final event does not prove the client received it. For Chat and Google SSE, `KITSUNE_ROUTER_STREAM_PREFLIGHT_MS` can check for an empty stream or an early error before sending HTTP 200. It defaults to off and waits at most 1,000 ms. It does not make uncertain or paid work safe to replay.

Keep `KITSUNE_ROUTER_ROUTE_HEADERS` off unless all clients may see internal route names. `KITSUNE_ROUTER_LOG_OMIT_SENSITIVE_HEADERS=1` omits sensitive and control header names from new request-log files, not existing files or network traffic. `KITSUNE_ROUTER_REQUEST_LOG_MAX_BYTES` limits opt-in file writes per process without deleting old files. After manual cleanup, restart to recalculate the budget. See the [environment reference](https://github.com/ByKitsune/kitsune-router/blob/master/.env.example).

## Costs and reporting

Unknown cost is not free; estimates are not invoices. Keep debug captures private. Share only sanitized reproduction steps, version or source SHA and the relevant error in an [issue](https://github.com/ByKitsune/kitsune-router/issues). Never attach prompts, full logs, data directories, `.env`, keys or certificates. [Operations](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md) · [Integrations](/en/integration/other-tools/).
