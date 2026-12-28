# November 2026 upstream issue triage

> The [current evidence ledger](2026-12-28-upstream-reconciliation.md#scope-and-counts) records local behavior separately from the upstream open or closed state. Triage alone is not a delivered fix.

This review covers every issue created during November 2026 UTC in 9Router and
CLIProxyAPI. It reconciles **1,168 unique GitHub issue IDs** to the previous
complete metadata and description snapshots. The December 2 refresh at 13:28
UTC returned the same November counts and states. Three newer CLIProxyAPI
issue updates concerned records created outside November. The refreshed checks
found zero new issue IDs. [Full inventory and December triage](2026-12-02-upstream-issue-inventory.md)

| Repository | Open | Closed | Total | New November records at refresh |
| --- | ---: | ---: | ---: | ---: |
| [9Router](https://github.com/decolua/9router/issues?q=is%3Aissue+created%3A2026-11-01..2026-11-30) | 142 | 26 | 168 | 0 |
| [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI/issues?q=is%3Aissue+created%3A2026-11-01..2026-11-30) | 10 | 990 | 1,000 | 0 |
| **Total** | **152** | **1,016** | **1,168** | **0** |

| Created during November UTC | 9Router | CLIProxyAPI |
| --- | ---: | ---: |
| 1–7 | 36 | 93 |
| 8–14 | 58 | 94 |
| 15–21 | 40 | 237 |
| 22–28 | 32 | 559 |
| 29–30 | 2 | 17 |

The companion scratch ledger has one dated disposition per issue. Its fields
include repository, issue number and node ID, URL, creation/update dates,
upstream state, topic, classification basis, and the local evidence for the
explicit source comparisons. It stores no titles, descriptions, comments,
personal data, or diagnostic excerpts. The ledger SHA-256 is
`7770a43d44276ac22045eb7715601e651a98df781f96ed55b9ea7311b0078ae4`.

The triage directly compared 31 reports against Kitsune source, fixtures, or
the earlier linked audit. The other 1,137 received a conservative topic screen
from titles, labels, and up to 16,000 characters of description, with common
fenced code blocks ignored. Of the 1,168 description records, 1,164 contained
text. Each screened row directs the reader toward a specific kind of review.
Source confirmation is limited to the explicit comparisons.

| Topic | 9Router | CLIProxyAPI |
| --- | ---: | ---: |
| Account and auth | 32 | 188 |
| Defensive maintainer review | 0 | 2 |
| Deployment and configuration | 10 | 14 |
| Feature requests | 5 | 12 |
| Provider policy and identity boundaries | 0 | 2 |
| Protocol and media | 45 | 164 |
| Release quality and tooling | 4 | 28 |
| Streaming | 21 | 108 |
| Tools and schema | 16 | 120 |
| Upstream implementation | 0 | 333 |
| Usage and catalogs | 16 | 24 |
| Needs manual context | 19 | 5 |

| Disposition | 9Router | CLIProxyAPI |
| --- | ---: | ---: |
| Local capability present by source comparison | 12 | 9 |
| Local mismatch confirmed against the initial review baseline | 1 | 1 |
| Source-compared candidate needing route validation | 5 | 3 |
| Topic-screened report needing local route validation | 112 | 591 |
| Compare against upstream implementation only where a path is shared | 0 | 333 |
| Needs deployment context | 10 | 14 |
| Release or tooling review | 4 | 28 |
| Feature scope review | 5 | 12 |
| Needs private defensive maintainer review | 0 | 2 |
| Outside the compatibility adaptation boundary | 0 | 2 |
| Needs manual context | 19 | 5 |

## Source comparisons that changed the review

| Report | Local conclusion |
| --- | --- |
| OIDC-only dashboard setup | The initial review confirmed a login regression. The profile saves the selected OIDC login mode as `sso`, the password route honors that mode, and the OIDC runtime gate accepted only the legacy `oidc` mode or `both`. The follow-up source uses a shared active SSO mode resolver, retaining the selected provider boundary for both exclusive and combined sign-in. [9Router #5845](https://github.com/decolua/9router/issues/5845) · [OIDC runtime](../../src/lib/auth/oidc.js) |
| Legacy Gemini enum whitespace | The initial synthetic check reproduced retention of whitespace-only string enum members. The follow-up legacy Schema cleaner rejects blank members and preserves meaningful literals, including their significant whitespace. This concerns the legacy cleaner. [CLIProxyAPI #8571](https://github.com/router-for-me/CLIProxyAPI/issues/8571) · [Gemini translation](../../open-sse/translator/formats/gemini.js) |
| Nginx buffering and nullable Claude stream preference | Kitsune's public Chat and Responses streams already emit `X-Accel-Buffering: no`. Claude stream selection treats JSON null as non-streaming. [CLIProxyAPI #7801](https://github.com/router-for-me/CLIProxyAPI/issues/7801) · [#8222](https://github.com/router-for-me/CLIProxyAPI/issues/8222) · [SSE headers](../../open-sse/utils/sseConstants.js) · [Stream selection](../../open-sse/handlers/chatCore/streamMode.js) |
| Missing tool-output call ID | An existing Kitsune fixture exercises pairing a missing output call ID with its pending function call. [CLIProxyAPI #7341](https://github.com/router-for-me/CLIProxyAPI/issues/7341) · [Tool pairing fixture](../../tests/unit/openai-responses-missing-tool-call-id.test.js) |
| Responses-to-Claude custom output caps and Antigravity function-call survival | These require routed tests. Check whether an operator-declared output limit reaches the translation and whether a native Antigravity tool call reaches Responses alongside measured usage. [CLIProxyAPI #7899](https://github.com/router-for-me/CLIProxyAPI/issues/7899) · [9Router #5815](https://github.com/decolua/9router/issues/5815) · [Chat core](../../open-sse/handlers/chatCore.js) |
| Existing November runtime adaptations | The reconciled code covers native Codex startup, genuine assistant phases, guarded Firecrawl v2, multipart audio, bounded Antigravity inline text, and numeric Gemini RPC stream failures. [Changelog reconciliation](2026-12-02-upstream-reconciliation.md) · [Prior issue comparisons](2026-12-02-upstream-issue-inventory.md#selected-november-comparisons) |
