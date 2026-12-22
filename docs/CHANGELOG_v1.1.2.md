# Technical changes in Kitsune Router 1.1.2

These changes describe the source candidate. Package and container publication have their own verification and distribution steps.

## 9Router follow-up

The [second review](audit/2026-12-22-reliability.md) adds optional chat attempt limits and fresh quota checks for capped Claude and Codex accounts. It extends scoped tool selections, corrects Ollama custom calls, completes TokenRouter model discovery and avoids redundant catalog reads. SQLite schema 7 indexes retained usage by key and timestamp. Paused readers of the live Usage stream consume a bounded queue.

The [upstream review](audit/2026-12-22-9router-ports.md) records the original PRs, the local reproductions and differences in behavior. Nested combos now exhaust compatible branches first. Tool selection survives name compression and compatible format changes. Messages usage separates cache reads consistently in JSON and streaming. The dashboard tracks overlapping calls independently and reports prefix conflicts before saving.

Jina Reader gains web and news search. OpenRouter gains account quota reporting and 54 speech models on the dedicated speech endpoint. Existing connections and stored usage records require no conversion.

## Administration and credentials

- Protected dashboard settings persist through a dedicated authenticated route and display the server's saved values. Database backup and restore require a dashboard session, the current password and an active key. Dashboard export sends the password as UTF-8 JSON and legacy GET clients retain their existing route. [Dashboard administration](audit/2026-12-07-dashboard-administration.md)
- Logout revokes the current session. Password and sign-in policy changes and successful restores invalidate prior dashboard sessions through SQLite. The CLI and gateway coordinate atomic installation identity creation. New gateway keys use a 128-bit random identifier with compatibility for existing active keys. [Security](../SECURITY.md)
- The standalone listener bounds uploads before request decoding. Credentialed search uses the configured HTTPS origin for caller overrides and keeps public redirects on that origin. [Operations](OPERATIONS.md) · [Web search](WEB-SEARCH.md)

## Protocol and provider compatibility

- Register 50 publisher-confirmed routes across chat, image, agent and video services. Discovery and request admission enforce reviewed provider-specific shutdown schedules. Existing combo definitions can use their remaining eligible routes. [Registered models](audit/2026-12-12-registered-model-discovery.md) · [Retirement policy](audit/2026-12-12-model-retirement-enforcement.md)
- Codex and OpenAI API discovery list GPT-6.3 Astra for their respective connections. The two products use separate capability limits and pricing. The refreshed models.dev references preserve the earlier snapshot for historical requests. [Astra evidence](audit/2026-12-12-gpt-6.3-astra.md) · [Catalog and pricing](audit/2026-12-12-modelsdev-refresh.md)
- The CLI Tools view lists the latest reviewed publisher releases. Claude Code dashboard configuration uses the profile selected through `CLAUDE_CONFIG_DIR`. Public API-key requests carry Kitsune's user agent and discard stale client identity headers from transport configuration. [Release review](audit/2026-12-12-client-releases.md) · [Integration guide](INTEGRATIONS.md)
- Gateway transport identities now track the December 13 publisher review: Claude Code 2.1.346, VS Code 1.150.0/Copilot Chat 0.78.0, Cursor 3.34.14, Antigravity CLI 1.5.30, Gemini CLI 0.73.0, Kiro 1.7.25/3.10.2, Grok 1.0.106, Kimchi 1.59.0, Command Code 1.96.1, CodeBuddy CN 2.191.0, Qoder 1.1.111, Zed 1.32.0, and Devin desktop 3.17.16, with unverified pins (Antigravity IDE MITM surface, CodeBuddy INTL) deliberately retained and documented. The refreshed models.dev capture (2026-12-13 local) preserves the December 12 observation for recorded-time quotes. [Wire refresh](audit/2026-12-13-client-wire-refresh.md) · [Catalog refresh](audit/2026-12-13-modelsdev-refresh.md)
- Inference handlers authenticate and apply the shared request budget before bounded decoding. Gemini reads the input once, and media handlers carry the caller's abort signal through account selection. OpenAI Speech forwards supported output formats and voices and validates streamed audio before clearing stale account health.
- Kiro live discovery uses the API key's configured region and token type. Codex retains interleaved tool results and distinguishes Subscription Sharing quota from invalid requests. Antigravity keeps measured usage when a terminal frame carries a placeholder. [Upstream issues and publisher versions](audit/2026-12-07-provider-compatibility.md)
- Codex keeps upstream retry timing, applies sharing limits across the serving credential, and avoids replay after Responses acceptance. Claude recognizes explicit access restrictions, and Antigravity stops routing when a typed refusal arrives in-band. Gemini exposes individual generation-model details with known token limits. Codex Images validates legacy stream output before returning it. [December 8 upstream follow-up](audit/2026-12-08-upstream-follow-up.md)
- Kiro preserves counters across partial frames. The combo picker retains registered and live image models that share an identifier with a chat model. [December 8 upstream follow-up](audit/2026-12-08-upstream-follow-up.md#kiro-accounting-and-typed-model-selection)
- The startup scheduler and manual models.dev refresh share an active run across server bundles. Managed shutdown cancels its work. [Model discovery](OPERATIONS.md#health-and-model-discovery)

## State, performance and packaging

- Import existing catalog pricing observations into SQLite during upgrade. Usage Overview compares retained requests at current model prices and refreshes the estimate while open. Recorded cost and provider-reported charges remain available to compare. [Migration](MIGRATION.md#sqlite-schema-upgrades) · [Pricing coverage](audit/2026-12-12-registered-pricing-coverage.md)
- Frozen dependency installations use the refreshed lockfiles. The application and GitBook use Next.js 16.5.1, browser tests use Playwright 1.66.0, and CI pins Bun 1.4.5 (Node 24.24.0 remains only as the ESLint subprocess runtime). [Installation](INSTALLATION.md) · [Test guide](../tests/README.md)
- The runtime is now Bun-only end to end: SQLite uses only the built-in `bun:sqlite` driver (better-sqlite3/node:sqlite/sql.js adapters and dependencies removed), the installer/updater/CLI require Bun, tests and CI run on Bun, and Node.js/npm installation is no longer supported (`--runtime node` is rejected with a migration message). Two documented exceptions remain: the ESLint subprocess (ESLint 10 requires `node:module.registerHooks`, absent in Bun 1.4.5) and immutable tagged-source recovery gates. [Pure-Bun migration](audit/2026-12-13-pure-bun.md)
- The managed server closes dashboard and MCP subscriptions before draining HTTP and flushing accounting and SQLite. The Usage charts preserve local day boundaries and aggregate hourly buckets through indexed SQLite ranges. [Local measurements](PROCESSING-SPEED.md#local-runtime-work)
- Headroom `0.46.0` uses isolated managed Python profiles and retains proxy dependencies while switching extras. Older managed profiles can update from the Setup panel. Its embedded dashboard keeps navigation inside the configured proxy. GitBook deploys with its locked local Wrangler. [Operations](OPERATIONS.md)
- The SSE parser allocates a data-line array for multiline events only. Token Saver adapts selected RTK `1.3.0` filter fixes, follows Caveman `5.1.0` and Ponytail `5.4.0` prompt sources, and pins the optional PXPIPE installer to `0.18.4`. [SSE measurements](audit/2026-12-08-upstream-follow-up.md#sse-parsing) · [Token Saver sources](audit/2026-12-12-token-saver-components.md)

[Release notes](../releases/RELEASE_NOTES_v1.1.2.md)
