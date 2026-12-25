# Web search routing and grounding

Use `POST /v1/search` to find sources or ask a model for a grounded answer. Use `POST /v1/web/fetch` to extract **one public page**. Both return JSON, not a Chat tool call or an SSE stream. Declaring a search tool in a chat request is a separate, destination-specific operation.

This guide describes `master` after [v1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2). In particular, do not assume the published launcher has the stricter redirect, access and replay rules below. [Installation](INSTALLATION.md) · [Migration](MIGRATION.md) · [Historical 1.0.2 status](CHANGELOG_v1.0.2.md)

## Request forms

Send `Content-Type: application/json` to the gateway (normally `http://127.0.0.1:20128`). If API keys are required, use `Authorization: Bearer <gateway-key>` or `x-api-key`, not a provider secret. The gateway checks access and inference limits before decoding the bounded body. **The selected provider receives your query or URL** and may charge for it. Keep credentials and private data out of both.

`GET /v1/models/web` lists `webSearch` and `webFetch` services and configured web combos. Use the returned ID for the matching operation. A listing is not proof of account access, quota or live availability.

| Search body | Meaning |
| --- | --- |
| `{"model":"gemini/search","query":"Current release notes"}` | The service default. A bare `model:"gemini"`, `provider:"gemini"` or both set to `gemini` also select it. Neither `search` nor `gemini` is the upstream model name. |
| `{"provider":"gemini","model":"gemini-3.8-flash","query":"Current release notes"}` | An explicit grounding model. The combined selector `gemini/gemini-3.8-flash` is equivalent. |
| `{"model":"perplexity-agent/perplexity/sonar","query":"Current release notes"}` | Only the first slash separates the provider. The upstream model retains its namespace. |

Use a nonempty string for `query`. The router normalizes Unicode and whitespace. An explicit model must be a nonempty string. A combo member supplies its own selector, not the enclosing combo name. Dedicated search takes precedence when configured; a failed search is not silently repeated through a chat model.

- Dedicated routes include `brave-search`, `exa`, `glm`, `google-pse`, `jina-reader`, `linkup`, `ollama-search`, `searchapi`, `searxng`, `serper`, `tavily`, `xquik` and `youcom`.
- Grounding adapters use `gemini`, [Antigravity](#antigravity-grounded-search), `openai`, `xai`, `kimi`, `perplexity` and `perplexity-agent`. They default to at most 10 returned sources. A chat connection such as Codex or Claude Code does not itself provide a `/v1/search` adapter.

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

- **Exa:** `country` overrides `userLocation`, a non-`any` range sets `startPublishedDate`, and news sets `category`. Text and highlights default on. `content_options.full_page` and `snippet` override those switches. Exa search returns page content as `text`, not converted Markdown or HTML.
- **Tavily:** `country` is for web search only. Top-level `language` takes precedence. Language filtering needs a language; image descriptions need images. Domain mode (`prefer` or `restrict`) needs an included domain. `safe_search: true` excludes fast and ultra-fast; `chunks_per_source` (1–3) excludes ultra-fast. `content_options.full_page: false` disables raw content; otherwise `full_page: true` or a format requests it in `markdown` (default) or `text`.
- **Other providers:** filters are not universal. Jina accepts included domains only. Google Programmable Search needs `cx` in the saved configuration or `provider_options.cx`. Linkup accepts `provider_options.depth` (`fast`, `standard`, `deep`). Positive `offset` is limited to `google-pse`, `searchapi`, `searxng` and `youcom`. Xquik uses `search_type: "x"`, `provider_options.queryType` (`Top` or `Latest`) and `provider_options.cursor` from `pagination.next_cursor`. Invalid combinations or unknown nested options return 400. [Option validation](../open-sse/handlers/search/options.js) · [Provider requests](../open-sse/handlers/search/callers.js)

## Results, citations and usage

Read `results[]` independently of `answer`, which can be `null`. Each result has a URL, title, snippet, one-based `position` and `citation` with `provider`, `retrieved_at` and `rank`. Invalid links and exact URL duplicates do not consume a rank or a result slot. The gateway does not visit links to validate citations. Treat all returned text, links and markup as untrusted.

- Dedicated results can include `content: {format, text, length}`. A positive `content_options.max_characters` limits each returned page, not the snippet or the whole response. `provider_raw` contains selected fields only, such as Exa highlights, summaries and subpage links or Tavily favicons and images. Tavily can also return top-level `images` and `answer.text`.
- Grounded search returns `answer` with `source`, `model` and `text`. OpenAI uses Responses with a required hosted `web_search` tool. Assistant `output_text` supplies the answer; URL annotations precede additional action sources, so not every link was quoted in the answer. Google merges support for repeated URLs and can return visible answer context as a **string** in `results[].content`, not an extracted page. Hidden thought parts are excluded.
- `usage.queries_used` counts the query, not tokens. A reported Exa dollar total can supply `usage.search_cost_usd`; Tavily credits appear separately as `usage.provider_credits_used`. A configured rate is an estimate and `null` is unknown, not free. Grounded `usage.llm_tokens` preserves the reported total, including a measured `0`, or returns `null` when unavailable. A total does not establish an input/output split. Do not add reasoning tokens to an inclusive total.

On current source, measured LLM usage for a grounded query is recorded once per attempt, including when a provider reports work with an error. The token estimate excludes separately billed search calls and does not convert Tavily credits or a count of queries to dollars. A missing LLM total remains unknown in the search response. A failed accounting acknowledgment is terminal, not an invitation to try a second search provider.

## Extract a page

Send `POST /v1/web/fetch` with `provider` or `model`, a public HTTP(S) `url` without embedded credentials and an optional **top-level** `format`. Omit `format` for `markdown`. Use a positive integer `max_characters` to limit returned text.

```json
{ "model": "tavily/fetch", "url": "https://www.sqlite.org/changes.html", "format": "text", "max_characters": 4000 }
```

| Provider | Accepted `format` | Extraction request | Provider deadline |
| --- | --- | --- | --- |
| `exa` | `text`, `markdown` | `/contents` with one URL; Markdown requests full links | 15 s |
| `tavily` | `markdown`, `text` | `/extract` with one URL, basic depth | 15 s |
| `jina-reader` | `markdown`, `text`, `html` | Reader POST with `x-return-format` | 30 s |
| `firecrawl` | `markdown`, `html` | v2 scrape with one requested format | 30 s |
| `ollama` | `markdown` | Ollama Cloud `web_fetch`, distinct from `ollama-search` and Ollama Local | 30 s |

The JSON reply includes `provider`, `url`, nullable `title`, `content`, `metadata`, `usage.fetch_cost_usd` and `metrics`. `content.format` identifies the returned representation. `content.length` counts UTF-16 units after truncation; the router never splits a surrogate pair. Unsupported formats return 400 with `error.param: "format"` before account selection or refresh. This stops a combo rather than silently changing format. An explicit failed target in a successful Exa or Tavily envelope returns 422, not an empty document.

## Network policy and deadlines

**Dedicated search and extraction** validate the provider's DNS answers and pin them to the outgoing connection. They refuse redirects, even on the same origin. A saved search credential limits `provider_options.baseUrl` to the configured HTTPS origin. Overrides cannot include credentials, a query or a fragment. Saved Ollama search endpoints also use the public guard. Fetch validates the **target URL** separately before selection; the extractor, not the gateway, retrieves that page.

These guarded calls use direct pinned connections, not an environment proxy. A configured account proxy, pool, relay or strict-proxy requirement that this transport cannot honor stops the request with 502 before credential refresh. There is no unpinned proxy attempt, direct fallback or switch to another combo member. A no-auth pool or rotation plan cannot override this restriction.

**SearXNG** can reach a private address only for the operator's fixed, keyless `SEARXNG_URL` (default `http://localhost:8888/search`) when the server verifies an unforwarded loopback peer and a local origin if supplied. A client flag, `Host` header or reverse proxy cannot establish that trust. URL overrides always use public-address checks, even for local callers. The trusted path still pins DNS, denies metadata and redirects, and refuses an applicable environment proxy. [Peer check](../src/dashboardGuard.js) · [Network guard](../src/shared/utils/ssrfGuard.js)

**Grounded search** uses the selected account's proxy, relay and strict-proxy policy at the registered endpoint, not a client base URL. A required proxy failure does not authorize a direct retry.

A dedicated search attempt uses its provider timeout capped at 15 seconds (10 seconds for Exa and Tavily). A native crawl setting does not extend it. Grounded search uses 15 seconds. Fetch allows 10 seconds for target validation, separate from the provider deadline above. Provider timers cover body reads, not just headers. Success requires a complete HTTP 200 body, valid UTF-8 and at most 8 MiB. A truncated, ranged or malformed response is not a successful empty result.

## Antigravity grounded search

**Third-party Antigravity or Gemini CLI OAuth use can lead to suspension or a permanent ban.** Both profiles require explicit server opt-in. Consent is not Google authorization. Prefer an official client or a separately authorized Gemini API key (`gemini`). [Google OAuth risk and controls](audit/2026-12-22-js-router.md#google-oauth-risk)

Antigravity (`ag`) checks the selected OAuth account, tier, provider-issued project and grounding model before sending the query. Missing or conflicting access evidence does not authorize enrollment, an invented project or a different identity.

The [search configuration](../open-sse/providers/registry/antigravity.js) defaults to `gemini-2.5-flash` at `daily-cloudcode-pa.sandbox.googleapis.com/v1internal:generateContent`, independent of the IDE chat catalog. A separate [grounding adapter](../open-sse/handlers/search/chatSearch.js) preserves `googleSearch`, the project, request/session IDs and `userAgent: "antigravity"` without adding `requestType: "search"`. For example, `ag/gemini-3.8-flash` resolves to wire model `gemini-3.8-flash-medium` with `thinkingLevel: "medium"`. The public answer retains the selected model name, not the wire suffix. This mapping does not establish entitlement. [Upstream sources](#sources)

## Error and account-state policy

- Honor `x-should-retry: false`. Cancellation stops selection, refresh waits, active reads and further attempts (499 if a response is still possible). A local timeout (504), unsafe transport or invalid success body (502) is not proof that the provider did no work. Do not automatically replay it or penalize the account.
- A Gemini `models/... is not found for API version` 404 or an ambiguous Antigravity `Requested entity was not found.` 404 stops after the selected account, without a credential cooldown or another project probe. The [three-account rule in 0.9.7](CHANGELOG_v0.9.7.md#grounded-web-search) is historical.
- Google 401/403 refusals stop the request. A model permission failure can temporarily block that model; it does not prove a suspension. A verified account policy or verification requirement, including one inside an HTTP 200 RPC envelope, can disable the affected registration. [Operator actions](OPERATIONS.md#provider-access-decisions)
- Eligible availability failures can use [configured fallback](LOAD-BALANCING.md). Ordinary search and fetch cooldowns use `websearch:<provider>` and `webfetch:<provider>`. Success does not clear unrelated active chat locks, even when `ollama-search` reuses an `ollama` key. Dedicated search logs provider and query length rather than query text and does not forward raw upstream error bodies.

## Verification boundaries

The [selector fixtures](../tests/unit/search-selector-wire.test.js), [relay cases](../tests/unit/search-real-proxy.test.js), [guarded transports](../tests/unit/account-search-webfetch-transport.test.js), [Exa/Tavily controls](../tests/unit/dedicated-search-controls.test.js) and [extraction cases](../tests/unit/web-fetch-format-fidelity.test.js) cover local routing and response contracts. Earlier standalone checks used disposable provider rows and isolated SQLite for search-lock clearing and 404 handling. Neither loopback traffic nor fixtures establish live provider acceptance, pricing or quota.

## Sources

- [Antigravity search client implementation](https://github.com/NoeFabris/opencode-antigravity-auth/blob/16e0056431d0a1291ee66e5938c732720b13a851/src/plugin/search.ts)
- [Upstream search discussion, issue #384](https://github.com/NoeFabris/opencode-antigravity-auth/issues/384)
