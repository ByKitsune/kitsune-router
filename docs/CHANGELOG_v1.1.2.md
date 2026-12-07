# Technical changes in Kitsune Router 1.1.2

These changes describe the source candidate. Package and container publication have their own verification and distribution steps.

## Administration and credentials

- Protected dashboard settings persist through a dedicated authenticated route and display the server's saved values. Database backup and restore require a dashboard session, the current password and an active key. Dashboard export sends the password as UTF-8 JSON and legacy GET clients retain their existing route. [Dashboard administration](audit/2026-12-07-dashboard-administration.md)
- Logout revokes the current session. Password and sign-in policy changes and successful restores invalidate prior dashboard sessions through SQLite. The CLI and gateway coordinate atomic installation identity creation. New gateway keys use a 128-bit random identifier with compatibility for existing active keys. [Security](../SECURITY.md)
- The standalone listener bounds uploads before request decoding. Credentialed search uses the configured HTTPS origin for caller overrides and keeps public redirects on that origin. [Operations](OPERATIONS.md) · [Web search](WEB-SEARCH.md)

## Protocol and provider compatibility

- Inference handlers authenticate and apply the shared request budget before bounded decoding. Gemini reads the input once, and media handlers carry the caller's abort signal through account selection. OpenAI Speech forwards supported output formats and voices and validates streamed audio before clearing stale account health.
- Kiro live discovery uses the API key's configured region and token type. Codex retains interleaved tool results and distinguishes Subscription Sharing quota from invalid requests. Antigravity keeps measured usage when a terminal frame carries a placeholder. [Upstream issues and publisher versions](audit/2026-12-07-provider-compatibility.md)
- The startup scheduler and manual models.dev refresh share an active run across server bundles. Managed shutdown cancels its work. [Model discovery](OPERATIONS.md#health-and-model-discovery)

## State, performance and packaging

- The managed server closes dashboard and MCP subscriptions before draining HTTP and flushing accounting and SQLite. The Usage charts preserve local day boundaries and aggregate hourly buckets through indexed SQLite ranges. [Local measurements](PROCESSING-SPEED.md#local-runtime-work)
- Headroom `0.45.0` uses isolated managed Python profiles and retains proxy dependencies while switching extras. Its embedded dashboard keeps navigation inside the configured proxy. GitBook deploys with its locked local Wrangler. [Operations](OPERATIONS.md)

[Release notes](../releases/RELEASE_NOTES_v1.1.2.md)
