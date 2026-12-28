// Only JSON search controls belong here. Never spread client options into
// RequestInit, authentication, routing, or a provider's unvalidated payload.
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const flag = value => typeof value === "boolean";
const string = value => typeof value === "string" && value.trim().length > 0;
const integer = (min, max) => value => Number.isSafeInteger(value) && value >= min && value <= max;
const oneOf = (...choices) => value => choices.includes(value);
const isoCountry = value => typeof value === "string" && /^[a-z]{2}$/i.test(value);
function timestamp(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(value) ||
      !Number.isFinite(Date.parse(value))) return false;
  // Date.parse otherwise normalizes nonexistent dates into the next month.
  return new Date(value.slice(0, 10)).toISOString().slice(0, 10) === value.slice(0, 10);
}
const fields = rules => value => record(value) && Object.keys(value).every(key =>
  Object.hasOwn(rules, key) && rules[key](value[key]));
const location = fields({ country: isoCountry,
  latitude: n => Number.isFinite(n) && Math.abs(n) <= 90,
  longitude: n => Number.isFinite(n) && Math.abs(n) <= 180 });
const text = fields({ maxCharacters: integer(1, 1_000_000) });
const highlights = fields({ maxCharacters: integer(1, 1_000_000), query: string });
const target = value => string(value) && value.length <= 100;
const extrasCount = integer(0, 1000);

// https://exa.ai/docs/reference/search — stream, outputSchema and beta
// options are not part of this endpoint's normalized JSON result contract.
const exa = fields({
  type: oneOf("auto", "lite", "fast", "instant", "deep", "deep-lite", "deep-reasoning"),
  category: oneOf("company", "publication", "news", "personal site", "financial report", "people"),
  userLocation: value => isoCountry(value) || (location(value) && (value.country || value.latitude != null)
    && (value.latitude == null) === (value.longitude == null)),
  moderation: flag,
  additionalQueries: value => Array.isArray(value) && value.length > 0 && value.length <= 10 && value.every(string),
  objective: value => string(value) && value.length <= 4096,
  systemPrompt: string,
  compliance: oneOf("hipaa"),
  startPublishedDate: timestamp,
  endPublishedDate: timestamp,
  contents: fields({
    text: value => flag(value) || text(value),
    highlights: value => flag(value) || highlights(value),
    summary: fields({ query: string }),
    extras: fields({ links: extrasCount, imageLinks: extrasCount }),
    subpages: integer(0, 100),
    subpageTarget: value => target(value) || (Array.isArray(value) && value.length <= 100 && value.every(target)),
    livecrawlTimeout: integer(1, 90_000),
    maxAgeHours: integer(-1, 720),
  }),
});

// https://docs.tavily.com/documentation/api-reference/endpoint/search
const tavily = fields({
  search_depth: oneOf("basic", "fast", "ultra-fast", "advanced"),
  chunks_per_source: integer(1, 3),
  include_answer: oneOf(true, false, "basic", "advanced"),
  include_raw_content: oneOf(true, false, "markdown", "text"),
  include_images: flag, include_image_descriptions: flag, include_favicon: flag,
  include_domains_mode: oneOf("prefer", "restrict"),
  language: string, filter_by_language: flag, auto_parameters: flag, exact_match: flag,
  include_usage: flag, safe_search: flag,
});

const validProviderOptions = fields({
  exa, tavily, baseUrl: string, cx: string, depth: oneOf("fast", "standard", "deep"),
  queryType: oneOf("Top", "Latest"), cursor: string,
});
const validContentOptions = fields({
  full_page: flag, snippet: flag, format: oneOf("text", "markdown", "html"),
  max_characters: integer(0, Number.MAX_SAFE_INTEGER),
});
const domainProviders = new Set(["exa", "tavily", "jina-reader", "perplexity", "linkup", "youcom"]);
const timeProviders = new Set(["exa", "tavily", "google-pse", "linkup", "searxng", "youcom"]);
const pagingProviders = new Set(["google-pse", "searchapi", "searxng", "youcom"]);
const countryProviders = new Set(["serper", "brave-search", "jina-reader", "exa", "tavily", "google-pse", "searchapi", "youcom", "ollama-search"]);
const languageProviders = new Set(["serper", "brave-search", "jina-reader", "tavily", "google-pse", "searchapi", "youcom", "ollama-search", "searxng", "xquik"]);

export function searchOptionError(provider, config, body) {
  if (body.stream !== undefined && body.stream !== false) return "Web search supports JSON responses only";
  if (body.max_results !== undefined && (!Number.isSafeInteger(body.max_results) || body.max_results < 1)) return "max_results must be a positive integer";
  if (body.search_type !== undefined && !(config?.searchTypes ?? ["web"]).includes(body.search_type)) return "Unsupported search_type for this search route";
  if (body.offset !== undefined && (!Number.isSafeInteger(body.offset) || body.offset < 0 || (body.offset && !pagingProviders.has(provider)))) return "Invalid or unsupported search offset";
  if (body.domain_filter !== undefined && (!Array.isArray(body.domain_filter) ||
      (body.domain_filter.length && (!config || !domainProviders.has(provider))) ||
      body.domain_filter.some(domain => !string(domain) || domain === "-" || /\s/.test(domain)))) return "Invalid or unsupported domain_filter";
  if (body.time_range !== undefined && body.time_range !== "any" &&
      (!timeProviders.has(provider) || !["day", "week", "month", "year"].includes(body.time_range))) return "Invalid or unsupported time_range";
  if (body.country !== undefined && (!string(body.country) || !countryProviders.has(provider) ||
      (provider === "exa" && !isoCountry(body.country)) ||
      (provider === "tavily" && body.search_type && body.search_type !== "web"))) return "Invalid or unsupported country";
  if (body.language !== undefined && (!string(body.language) || !languageProviders.has(provider))) return "Invalid or unsupported language";
  if (body.provider_options !== undefined && !validProviderOptions(body.provider_options)) return "Invalid or unsupported provider_options";
  if (body.provider_options?.baseUrl && !config) return "This search route does not accept a base URL";
  const options = body.provider_options?.[provider];
  if (provider === "tavily" && options) {
    if (options.safe_search && ["fast", "ultra-fast"].includes(options.search_depth)) return "safe_search is not supported at this search depth";
    if (options.chunks_per_source && options.search_depth === "ultra-fast") return "chunks_per_source is not supported at this search depth";
    if (options.filter_by_language && !(body.language || options.language)) return "filter_by_language requires a language";
    if (options.include_image_descriptions && !options.include_images) return "Image descriptions require include_images";
    if (options.include_domains_mode && !body.domain_filter?.some(domain => !domain.startsWith("-"))) return "Domain mode requires included domains";
  }
  if (provider === "exa" && options) {
    if (options.additionalQueries && !options.type?.startsWith("deep")) return "Additional queries require a deep search type";
    if (options.startPublishedDate && options.endPublishedDate && (!body.time_range || body.time_range === "any") &&
        Date.parse(options.startPublishedDate) > Date.parse(options.endPublishedDate)) return "Published date range is reversed";
  }
  const content = body.content_options;
  if (content !== undefined && (!validContentOptions(content) ||
      ((content.full_page || content.format) && !["exa", "tavily", "youcom"].includes(provider)) ||
      (content.format === "html" && provider !== "youcom") || (content.format === "text" && provider === "youcom") ||
      (content.format === "markdown" && provider === "exa"))) return "Invalid or unsupported content_options";
  return null;
}

// Preserve the UTC time of day and clamp end-of-month dates rather than
// letting Date roll March 31 minus one month forward into March again.
export function publishedSince(range) {
  const date = new Date();
  if (range === "day" || range === "week") date.setUTCDate(date.getUTCDate() - (range === "day" ? 1 : 7));
  else {
    const day = date.getUTCDate();
    date.setUTCMonth(date.getUTCMonth() - (range === "year" ? 12 : 1), 1);
    const end = new Date(date);
    end.setUTCMonth(end.getUTCMonth() + 1, 0);
    date.setUTCDate(Math.min(day, end.getUTCDate()));
  }
  return date.toISOString();
}
