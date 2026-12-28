# Upstream issue batch — 2026-12-16

> The [December 22 port list](2026-12-22-9router-ports.md) and [two-tracker review](2026-12-28-upstream-reconciliation.md#scope-and-counts) record later results. Their reviewed sets overlap this one.

Triage and fixes for issues created 2026-12-08..16 in the three related
projects, mapped onto Kitsune Router code (pure-Bun fork of 9router):

- `decolua/9router` — 43 open issues in window
- `cheaper-inference/OmniRoute` — 111 open issues in window (heavily
  extended 9router fork; most subsystems do not exist here)
- `router-for-me/CLIProxyAPI` — 9 open issues in window (Go; only
  portable concepts apply)

Method: five parallel research subagents fetched every issue body and
verified each mechanism against local code before classification
(APPLIES / ALREADY-FIXED / NOT-APPLICABLE / CONCEPT). 31 commits ship
37 issue references. Verification per topic: targeted Vitest suites
under Bun, plus full-suite/lint/baseline/build gates before push.

## Shipped (commit → issues)

| Commit | Issues |
|---|---|
| `f51e3661` mcp__ cloaking rewrite | 9router#6099 |
| `dd88a97c` OAuth workspace-line scrub | 9router#6119 |
| `ec7c5dd2` refresh-retry gate (`canRefreshCredentials`) | 9router#6120 |
| `472cbf1c` MITM gzip inspection copies | 9router#6126 |
| `eb99f2ae` Gemini early-usage terminal carry | CLIProxyAPI#9094 |
| `96f203fc` trusted-endpoint Claude connection status | OmniRoute#22815 |
| `905d69df` earliest-expiring Codex reset credit | 9router#6088 |
| `bc89982b` UTC time-of-day reset parsing | 9router#6085 |
| `98862bb4` client-refusal/account-state/entitlement/monthly classification | OmniRoute#22950, #22785, #22817, #22816; CLIProxyAPI#9104 |
| `ccd7e339` empty-Codex-stream account rotation | 9router#6031 |
| `6e8c7774` SSE→JSON idle stall bound | 9router#6039 |
| `63aaa516` Codex instructions → developer prefix | 9router#6124 |
| `e457e441` Kiro effort-level reasoning visibility | 9router#6077 |
| `4a190fb2` Gemini googleSearch grounding translation | 9router#6060 |
| `dd6c0e4e` x-claude-1p-request-class header | CLIProxyAPI#9100 |
| `61b47e07` muse-* family fallback regex | OmniRoute#22684 (residual) |
| `e8ce0325` Command Code DeepSeek vision declarations | OmniRoute#22620 |
| `b719ab7a` video_read preservation (model-gated) | OmniRoute#22723; CLIProxyAPI#9046 (executor part) |
| `adc1e6fc` quota-aware GLM/Ollama selection | 9router#6105 |
| `9baaa17a` synthetic-reasoning provider opt-out | CLIProxyAPI#9099 |
| `2902216e` usage today-chart truncation + stepAfter | 9router#6093 |
| `ec763d66` getUsageHistory cursor paging | OmniRoute#22825, #22717 (analog) |
| `b8bbfbd0` numeric token-limit modal inputs | 9router#6044 |
| `15ee97cf` usage-details only-non-zero filter | 9router#6068 |
| `68518701` vision-capability combo advancement | OmniRoute#22558 |
| `338450c5` unlisted listing-only models | CLIProxyAPI#8945 |
| `7c312f22` topology measured seeding (+ layout extraction) | 9router#6091 |
| `b06b8b87` connection-row memoization (slice 1) | 9router#6100 |
| `7b976f48` media keepalive padding | 9router#6032 |
| `0ca18ea1` SOCKS4/5 transport pool support (+ `socks` dep) | 9router#6117 |
| `e75f8429` verified Kilocode zero tariffs | OmniRoute#22966 (Kilocode half) |

## Verified already-fixed / not applicable (no change)

9router: #6125 (canonical token fields both views), #6101 (usage-only
chunks captured pre-gate), #6113 + #6058 (no chatgpt/muse provider
here), #6115 + #6057 (no liquid-glass design system), #6061 (pin
already 0.177.4 > requested 0.177.1), #6034 (Codex paths already
proxy-pool strict), #6028 (no requestScoped early-return remains),
#6071 (pure-Bun fetch converts FormData), #6037 (no textual repro),
#6054 (Bun-only by design), #6043 (link-only body).

OmniRoute/CLIProxyAPI concepts already handled by Kitsune's diverged
architecture include: deterministic tool-call ids (#22766), Cursor
per-segment usage estimates (#22874), Kiro profileArn handling
(#22870), Responses tool output stringification (#22805), tariff-only
history cost (#22760), AbortSignal listener cleanup (#22633),
Connection: close patching (#22476), cache-read preservation (#22562),
reasoning visibility/effort split (#22721), Astra identity contracts
(#22705, #22734), stored-config revisions (#9068, SQLite-native), and
RPC-plugin signature scrubbing (#9001, opposite-by-design fail-closed
policy). OmniRoute-only subsystems (semantic cache, PII vault,
banked-reset policy, admission control, opencode-plugin-v2, gemini-web,
muse-spark-web, orchestrator/playground sprawl) have no Kitsune
equivalent to patch.

Deliberate non-change: 9router#6069 (Codex gpt-6.2 recorded $0).
Kitsune reviewed metadata intentionally prices Codex subscription
models as plan credits with null USD rates (contract-tested in
`gpt-6.3-astra-contract.test.js`); recorded cost is unknown/null, not
$0. Changing that doctrine was out of scope for this batch.

## Deferred (documented, with reason)

- 9router#6100 remainder — list virtualization (variable row heights
  need measured-height redesign); memoization slice shipped.
- 9router#6097 — icon-font subsetting/GA audit (large blast radius in
  ligature icons; GA already opt-in here).
- 9router#6059 — proxy-pool-aware dedicated search (SSRF-sensitive
  fetchPublic routing; needs its own reviewed change). Kitsune fails
  closed (502) rather than leaking direct today.
- 9router#6122 Copilot Fusion, #6118 credential scheduling, #6106
  per-connection budgets, #6075 AI Horde, #6042 Qwen Token Plan
  media/SystemOne — feature-sized additions (L), not patch fixes.
- OmniRoute#22939 — atem:/antml: XML tool-call converter does not
  exist here at all; needs a new concern + streaming holdback design.
- OmniRoute#22792 — Cursor effort parameter ids are per-model proto
  fields; needs live capture evidence before emitting them.
- OmniRoute#22965 — CommandCode reasoning-off spelling on
  /alpha/generate needs a live probe; OmniRoute evidence is from a
  different endpoint and does not transfer.
- OmniRoute#22764 (session→combo-model binding), #22694 (combo
  skip-diagnostics), #22711 (auto-demote), #22718 (runtime-balanced
  strategy) — routing-semantics features (M/L) deferred as designs.
- OmniRoute#22966 NVIDIA half — NIM zero rows need an in-repo
  primary-source capture consistent with provenance doctrine (today
  they resolve as unknown, never wrong-nonzero).
- CLIProxyAPI#9046 remainder — videoInput capability declaration and
  combo video routing for Astra (beyond the shipped executor
  preservation).
- CLIProxyAPI#8996 — Antigravity CLI compatibility profile beyond the
  current minimal 1.5.30 identity (fingerprint evidence required).
- 9router#6031 boundary — handshake-only streams (response.created
  seen, then EOF) keep the intentional exact-replay contract;
  downstream terminal validation owns them. Only completely empty
  bodies rotate in the peek.
- CLIProxyAPI#9104 remainder — exact monthly reset derivation via
  getUsagePerUserQuota (no such fetcher here yet); shipped bounded
  24h credential-wide cadence.
