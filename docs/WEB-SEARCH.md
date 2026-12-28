# Web search routing and grounding

Use `POST /v1/search` to find sources or ask a model for a grounded answer. Use `POST /v1/web/fetch` to extract **one public page**. Both return JSON, not a Chat tool call or an SSE stream. Declaring a search tool in a chat request is a separate, destination-specific operation.

This guide describes `master` after [v1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2). In particular, do not assume the published launcher has the stricter redirect, access and [replay rules](audit/2026-12-28-upstream-reconciliation.md#routing-and-retries) below. [Installation](INSTALLATION.md) · [Migration](MIGRATION.md) · [Historical 1.0.2 status](CHANGELOG_v1.0.2.md)

## Request forms

Send `Content-Type: application/json` to the gateway (normally `http://127.0.0.1:20128`). If API keys are required, use `Authorization: Bearer <gateway-key>` or `x-api-key`, not a provider secret. The gateway checks access and inference limits before decoding the bounded body. **The selected provider receives your query or URL** and may charge for it. Keep credentials and private data out of both.

`GET /v1/models/web` lists `webSearch` and `webFetch` services and configured web combos. Use the returned ID for the matching operation. A listing is not proof of account access, quota or live availability.

| Search body | Meaning |
| --- | --- |
| `{"model":"gemini/search","query":"Current release notes"}` | The Gemini API-key [service default](../open-sse/providers/registry/gemini.js), `gemini-3.8-flash`. A bare `model:"gemini"`, `provider:"gemini"` or both set to `gemini` also select it. Neither `search` nor `gemini` is the upstream model name. |
| `{"provider":"gemini","model":"gemini-3.8-flash","query":"Current release notes"}` | An explicit grounding model. The combined selector `gemini/gemini-3.8-flash` is equivalent. |
| `{"model":"perplexity-agent/perplexity/sonar","query":"Current release notes"}` | Only the first slash separates the provider. The upstream model retains its namespace. |

Use a nonempty string for `query`. The router normalizes Unicode and whitespace. An explicit model must be a nonempty string. A combo member supplies its own selector, not the enclosing combo name. Dedicated search takes precedence when configured; a failed search is not silently repeated through a chat model. On both web routes, omit `stream` or set it to `false`. A retired grounding model returns `410 model_retired` rather than selecting a replacement.

- Dedicated routes include `brave-search`, `exa`, `glm`, `google-pse`, `jina-reader`, `linkup`, `ollama-search`, `searchapi`, `searxng`, `serper`, `tavily`, `xquik` and `youcom`.
- Grounding adapters use `gemini`, [Antigravity](#antigravity-grounded-search), `openai`, `xai`, `kimi`, `perplexity` and `perplexity-agent`. They default to at most 10 returned sources. [Kimi search](../open-sse/providers/registry/kimi.js) defaults to `kimi-k3` with the Moonshot `$web_search` tool. This is not evidence of a Kimi Code search allowance. A Codex, Claude Code or Copilot chat connection does not itself provide a `/v1/search` adapter.

For a hosted tool on [Copilot Grok 4.6/4.7 Responses](../tests/unit/copilot-grok-wire.test.js), ordinary `web_search` retains its filters. The router rejects `external_web_access: false` and `web_search_preview` rather than turning an offline or preview request into ordinary online search. This restriction does not apply to every Responses model.

## Dedicated search options

Set `max_results` to a positive integer. Exa and Tavily default to 5 and cap it at 100 and 20 respectively. Both accept `search_type: "web"` or `"news"`, `time_range` (`any`, `day`, `week`, `month`, `year`) and `domain_filter` (an array of names; prefix exclusions with `-`). Tavily also accepts `"finance"`. Nest native controls under `provider_options.exa` or `provider_options.tavily`, never API keys, headers or proxy settings.

```json
{
  "model": "exa/search",
  "query": "SQLite release notes",
  "domain_filter": ["sqlite.org"],
  "time_range": "month",
  "content_options": { "snippet": true, "max_characters": 2000 },
  "provider_options": {
    "exa": { "type": "auto", "contents": { "summary": { "query": "What changed?" } } }
  }
}
```

```json
{
  "provider": "tavily",
  "query": "Quarterly earnings announcements",
  "search_type": "finance",
  "language": "en",
  "content_options": { "full_page": true, "format": "text" },
  "provider_options": {
    "tavily": { "search_depth": "advanced", "include_answer": true, "include_usage": true }
  }
}
```

| Option group | Supported controls |
| --- | --- |
| `provider_options.exa` | `type`: `auto`, `lite`, `fast`, `instant`, `deep`, `deep-lite`, `deep-reasoning`. `category`: `company`, `publication`, `news`, `personal site`, `financial report`, `people`. Also `moderation`, `objective`, `systemPrompt`, `compliance: "hipaa"`, `startPublishedDate` and `endPublishedDate` with time zone, and `userLocation` (two-letter country or an object with `country` and/or paired `latitude` and `longitude`). `additionalQueries` requires a deep type and 1–10 strings. |
| `provider_options.exa.contents` | `text` and `highlights` accept booleans or objects with `maxCharacters` (1–1,000,000); highlights may include `query`. Also `summary.query`, `extras.links` and `extras.imageLinks` (0–1,000 each), `subpages` (0–100), `subpageTarget` (string or list), `livecrawlTimeout` (1–90,000 ms) and `maxAgeHours` (−1 to 720). Native streaming and `outputSchema` are not supported. |
| `provider_options.tavily` | `search_depth`: `basic`, `fast`, `ultra-fast`, `advanced`. `include_answer`: boolean, `basic` or `advanced`. `include_raw_content`: boolean, `markdown` or `text`. Also `include_images`, `include_image_descriptions`, `include_favicon`, `language`, `filter_by_language`, `auto_parameters`, `exact_match`, `include_usage`, `safe_search`, `chunks_per_source` and `include_domains_mode`. |

- **[Exa](https://exa.ai/docs/reference/search):** `country` overrides `userLocation`, a non-`any` range sets `startPublishedDate`, and news sets `category`. Use valid dates in chronological order. Text and highlights default on. Enabling `content_options.full_page` or `snippet` preserves native text limits and highlight queries; `false` disables the corresponding output. A positive `content_options.max_characters` overrides the native text limit. Exa **search** accepts `text`, not Markdown or HTML.
- **[Tavily](https://docs.tavily.com/documentation/api-reference/endpoint/search):** `country` is for web search only. Top-level `language` takes precedence; a non-`any` `time_range` goes to Tavily unchanged. Language filtering needs a language; image descriptions need images. Domain mode (`prefer` or `restrict`) needs an included domain. `safe_search: true` excludes fast and ultra-fast; `chunks_per_source` (1–3) excludes ultra-fast. `content_options.full_page: false` disables raw content. With `full_page: true`, the explicit format wins, then native `include_raw_content: "text"`, otherwise `markdown`.
- **[Jina Reader](https://jina.ai/reader):** `jina-reader/search` uses `s.jina.ai` for web or news results (default 5, maximum 20). It accepts `country`, `language` and included domains, not exclusions. It requests metadata and snippets, not page bodies. To extract a page, submit its URL separately to `jina-reader/fetch`. Neither operation is the `jina-ai` embedding service.
- **Other providers:** Google Programmable Search needs `cx` in the saved configuration or `provider_options.cx`. Linkup accepts `provider_options.depth` (`fast`, `standard`, `deep`). Positive `offset` is limited to `google-pse`, `searchapi`, `searxng` and `youcom`. Xquik uses `search_type: "x"`, `provider_options.queryType` (`Top` or `Latest`) and `provider_options.cursor` from `pagination.next_cursor`. Invalid combinations or unknown nested options return 400. [Option validation](../open-sse/handlers/search/options.js) · [Provider requests](../open-sse/handlers/search/callers.js)

## Results, citations and usage

Read `results[]` independently of `answer`, which can be `null`. Each result has a URL, title, snippet, one-based `position` and `citation` with `provider`, `retrieved_at` and `rank`. Invalid links and exact URL duplicates do not consume a rank or a result slot. The gateway does not visit links to validate citations. Treat all returned text, links and markup as untrusted.

- `results.length` is the returned page size. `metrics.total_results_available` is a valid provider-reported count, including `0`, or `null` if unknown. A failed or malformed result list is not an empty page. GLM's `web_search_prime` reply must match the current JSON-RPC request ID.
- Dedicated results can include `content: {format, text, length}`. A positive `content_options.max_characters` limits each returned page, not the snippet or the whole response. `provider_raw` contains selected fields only: Exa highlights with matching scores, summaries, subpages and public entity fields, or Tavily favicons and images. Tavily can also return top-level `images` and `answer.text`.
- Grounded search returns `answer` with `source`, `model` and `text`. [OpenAI](https://developers.openai.com/api/docs/guides/tools-web-search) uses Responses with a required hosted `web_search` tool. On Responses routes, assistant `output_text` supplies the answer. URL annotations precede additional search results and action sources; not every link was quoted. Perplexity Agent reads search items, not reasoning records. Sonar matches citations to metadata by exact URL, not position.
- Google uses the first candidate's visible text. A quoted snippet must match the cited part and valid UTF-8 boundaries. Invalid references do not remove uncited answer text or expose hidden thoughts. Repeated URLs can share evidence; `results[].content` can be a **string** of surrounding answer text, not an extracted page.

**Read the units separately.** `usage.queries_used` counts the query. A reported Exa dollar total, including zero, takes precedence over a configured estimate in `usage.search_cost_usd`. Tavily credits appear as `usage.provider_credits_used`. Xquik credits use the upstream row count before filtering, deduplication and the page cap. A configured rate is not an invoice; `null` means unknown, not free.

Grounded `usage.llm_tokens` preserves a reported total, including `0`, or returns `null`. It does not establish an input/output split. Do not add reasoning to an inclusive total. The gateway records measured generation once per attempt, including work reported with an error. A [token estimate](CLIENT-MODEL-RECONCILIATION.md#reading-current-prices) excludes separately billed searches; it does not convert provider credits or queries to dollars. A failed accounting acknowledgment is terminal.

## Extract a page

Send `POST /v1/web/fetch` with `provider` or `model`, a public HTTP(S) `url` without embedded credentials and an optional **top-level** `format`. Omit `format` for `markdown`. Use a positive integer `max_characters` to limit returned text.

```json
{ "model": "tavily/fetch", "url": "https://www.sqlite.org/changes.html", "format": "text", "max_characters": 4000 }
```

| Provider | Accepted `format` | Extraction request | Provider deadline |
| --- | --- | --- | --- |
| `exa` | `text`, `markdown` | `/contents` with one URL; Markdown requests full links | 15 s |
| `tavily` | `markdown`, `text` | `/extract` with one URL, basic depth | 15 s |
| `jina-reader` | `markdown`, `text`, `html` | JSON POST to `r.jina.ai` with `{ "url": … }` and `x-return-format`; no URL in the path | 30 s |
| `firecrawl` | `markdown`, `html` | v2 scrape with one requested format | 30 s |
| `ollama` | `markdown` | Ollama Cloud `web_fetch`, distinct from `ollama-search` and Ollama Local | 30 s |

The JSON reply includes `provider`, `url`, nullable `title`, `content`, `metadata`, `usage.fetch_cost_usd` and `metrics`. `content.format` identifies the returned representation. `content.length` counts UTF-16 units after truncation; the router never splits a surrogate pair. Exa's reported USD total takes precedence over an estimate. Tavily and Firecrawl can report `usage.provider_credits_used` separately. A configured zero for Jina Reader does not establish a recurring free allowance.

- Unsupported formats return 400 with `error.param: "format"` before account selection or refresh. This stops a combo rather than silently changing format.
- An explicit target failure inside an otherwise successful Exa, Tavily or Firecrawl reply returns 422. A mismatched echoed request URL returns 502. The gateway ignores URL fragments when comparing targets.
- Ollama Cloud can label its response with the fetched page's MIME type. The gateway still requires a complete JSON document with nonblank string `content`. A broken HTTP 200 returns 502 without a second submission or an account health reset.

## Network policy and deadlines

**Dedicated search and extraction** validate the provider's DNS answers and pin them to the outgoing connection. They refuse redirects, even on the same origin. A saved search credential limits `provider_options.baseUrl` to the configured HTTPS origin. Overrides cannot include credentials, a query or a fragment. Saved Ollama search endpoints also use the public guard. Fetch validates the **target URL** separately before selection; the extractor, not the gateway, retrieves that page.

These guarded calls use direct pinned connections, not an environment proxy. **Dedicated search only:** a resolved, non-strict account proxy can explicitly exclude the fixed registered API host via `connectionNoProxy`. The excluded request still uses pinned public DNS. This exception does not apply to extraction, an endpoint override, an unresolved pool, a relay, a strict proxy or an anonymous rotation plan. If the configured proxy must carry the request, the guarded transport returns 502 before credential refresh. It does not try an unpinned proxy, fall back to direct access or switch combo members.

**SearXNG** can reach a private address only for the operator's fixed, keyless `SEARXNG_URL` (default `http://localhost:8888/search`) when the server verifies an unforwarded loopback peer and a local origin if supplied. A client flag, `Host` header or reverse proxy cannot establish that trust. URL overrides always use public-address checks, even for local callers. The trusted path still pins DNS, denies metadata and redirects, and refuses an applicable environment proxy. If a search returns 502, check the configured endpoint, JSON output and engine availability. An empty page with unresponsive engines is not a confirmed zero-hit search. [Peer check](../src/dashboardGuard.js) · [Network guard](../src/shared/utils/ssrfGuard.js)

**Grounded search** uses the selected account's proxy, relay and strict-proxy policy at the registered endpoint, not a client base URL. A required proxy failure does not authorize a direct retry.

A dedicated search attempt uses its provider timeout capped at 15 seconds (10 seconds for Exa and Tavily). A native crawl setting does not extend it. Grounded search uses 15 seconds. Fetch allows 10 seconds for target validation, separate from the provider deadline above. Provider timers cover body reads, not just headers. Success requires a complete HTTP 200 body, valid UTF-8 and at most 8 MiB. A truncated, ranged or malformed response is not a successful empty result.

## Antigravity grounded search

**Third-party Antigravity or Gemini CLI OAuth use can lead to suspension or a permanent ban.** Both profiles require explicit server opt-in. Consent is not Google authorization. Prefer an official client or a separately authorized Gemini API key (`gemini`). [Google OAuth risk and controls](audit/2026-12-22-js-router.md#google-oauth-risk)

Antigravity (`ag`) checks the selected OAuth grant, tier, provider-issued project and grounding model before sending the query. A declared scope must include Cloud Platform; identity-only or AICode-only grants do not qualify. Missing legacy scope information still requires provider verification. An expired grant or conflicting project cannot borrow a cached result. A temporary discovery failure is not an empty model list or proof of a ban. Search does not authorize enrollment, an invented project or a different identity.

In a complete [account catalog](../open-sse/services/googleOAuthModels.js), `webSearchModelIds: []` marks all listed models as lacking search. An omitted list leaves individual declarations intact; a supplied list matches exact visible IDs and cannot override a model's explicit `false`. These are capability hints, not authorization.

The [search configuration](../open-sse/providers/registry/antigravity.js) defaults to `gemini-2.5-flash` at `daily-cloudcode-pa.sandbox.googleapis.com/v1internal:generateContent`, independent of the IDE chat catalog. A separate [grounding adapter](../open-sse/handlers/search/chatSearch.js) preserves `googleSearch`, the project, request/session IDs and `userAgent: "antigravity"` without adding `requestType: "search"`. For example, `ag/gemini-3.8-flash` resolves to wire model `gemini-3.8-flash-medium` with `thinkingLevel: "medium"`. The public answer retains the selected model name, not the wire suffix. This mapping does not establish entitlement. [Upstream sources](#sources)

## Error and account-state policy

- Honor `x-should-retry: false`. Cancellation stops selection, refresh waits, active reads and further attempts (499 if a response is still possible). A local timeout (504), unsafe transport or invalid success body (502) is not proof that the provider did no work. Do not automatically replay it or penalize the account. Results, extracted content, metered generation, charges or an explicit retry veto can stop account and combo fallback even on a 429 or 503.
- An eligible 429 or 503 can retain a confirmed reset on the web account lock and in `Retry-After` when accounts run out. Google can supply a typed `RetryInfo` delay. A confirmed GLM balance denial becomes `503 insufficient_credits`, not a new throttling window. A failed health update after success never authorizes another paid attempt.
- Google safety blocks return 400. Truncated answers, unfinished searches and malformed calls can return 502 even if an upstream HTTP 200 included text or sources. Measured work can still count.
- A Gemini `models/... is not found for API version` 404 or an ambiguous Antigravity `Requested entity was not found.` 404 stops after the selected account, without a credential cooldown or another project probe. The [three-account rule in 0.9.7](CHANGELOG_v0.9.7.md#grounded-web-search) is historical.
- Google 401/403 refusals stop the request. A model permission failure can temporarily block that model; it does not prove a suspension. A verified account policy or verification requirement, including one inside an HTTP 200 RPC envelope, can disable the affected registration. [Operator actions](OPERATIONS.md#provider-access-decisions)
- Eligible availability failures can use [configured fallback](LOAD-BALANCING.md). Ordinary search and fetch cooldowns use `websearch:<provider>` and `webfetch:<provider>`. Success does not clear unrelated active chat locks, even when `ollama-search` reuses an `ollama` key. Dedicated search logs provider and query length rather than query text and does not forward raw upstream error bodies.

## Verification boundaries

The [selector fixtures](../tests/unit/search-selector-wire.test.js), [relay cases](../tests/unit/search-real-proxy.test.js), [guarded transports](../tests/unit/account-search-webfetch-transport.test.js), [Exa/Tavily controls](../tests/unit/dedicated-search-controls.test.js), [extraction cases](../tests/unit/web-fetch-format-fidelity.test.js) and [dispatch, citation and retry cases](../tests/unit/web-retrieval-dispatch.test.js) cover local routing and response contracts. Earlier standalone checks used disposable provider rows and isolated SQLite for search-lock clearing and 404 handling. Neither loopback traffic nor fixtures establish live provider acceptance, pricing or quota.

## Sources

- [Antigravity search client implementation](https://github.com/NoeFabris/opencode-antigravity-auth/blob/16e0056431d0a1291ee66e5938c732720b13a851/src/plugin/search.ts)
- [Upstream search discussion, issue #384](https://github.com/NoeFabris/opencode-antigravity-auth/issues/384)
