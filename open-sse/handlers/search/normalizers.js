/**
 * Search Response Normalizers
 *
 * Each normalizer maps a provider-specific response into the unified SearchResult shape.
 */

import { limitWebText, publicWebUrl } from "../fetch/webContent.js";

const stringOrNull = value => typeof value === "string" ? value : null;

// Only expose documented result fields. Private transport data, billing
// metadata, headers, and untrusted link schemes are not part of provider_raw.
function images(items) {
  if (!Array.isArray(items)) return undefined;
  const output = [];
  for (const item of items) {
    const url = publicWebUrl(typeof item === "string" ? item : item?.url);
    if (url) output.push(typeof item === "string" ? url : { url, description: stringOrNull(item.description) });
  }
  return output;
}

function exaDetails(item) {
  const raw = {};
  if (typeof item.id === "string") raw.id = item.id;
  if (typeof item.summary === "string") raw.summary = item.summary;
  if (Array.isArray(item.highlights)) raw.highlights = item.highlights.filter(value => typeof value === "string");
  if (Array.isArray(item.highlightScores)) raw.highlightScores = item.highlightScores.filter(Number.isFinite);
  if (Array.isArray(item.subpages)) {
    raw.subpages = item.subpages.filter(page => publicWebUrl(page?.url)).map(page => ({
      url: page.url, title: stringOrNull(page.title), publishedDate: stringOrNull(page.publishedDate),
    }));
  }
  for (const key of ["links", "imageLinks"]) {
    if (Array.isArray(item.extras?.[key])) {
      raw.extras ??= {};
      raw.extras[key] = item.extras[key].filter(publicWebUrl);
    }
  }
  return Object.keys(raw).length ? raw : null;
}

/** Build a unified SearchResult object. */
function makeResult(providerId, item, idx, now) {
  const url = publicWebUrl(item.url);
  if (!url) return null;
  return {
    title: stringOrNull(item.title) || "",
    url,
    display_url: url.replace(/^https?:\/\/(www\.)?/i, "").split("?")[0],
    snippet: stringOrNull(item.snippet) || "",
    position: idx + 1,
    score: typeof item.score === "number" ? Math.min(1, Math.max(0, item.score)) : null,
    published_at: stringOrNull(item.published_at),
    favicon_url: publicWebUrl(item.favicon_url),
    content: typeof item.full_text === "string"
      ? { format: item.text_format || "text", text: item.full_text, length: item.full_text.length }
      : null,
    metadata: {
      author: stringOrNull(item.author),
      language: null,
      source_type: stringOrNull(item.source_type),
      image_url: publicWebUrl(item.image_url),
    },
    citation: { provider: providerId, retrieved_at: now, rank: idx + 1 },
    provider_raw: item.provider_raw ?? null,
  };
}

// Stop projecting when the requested page is full. Invalid links and
// duplicate sources do not consume a slot or introduce holes in ranks.
function mapResults(items, params, project) {
  const results = [];
  const seen = new Set();
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const result = project(item, results.length);
    if (!result || seen.has(result.url)) continue;
    seen.add(result.url);
    if (params.contentOptions?.snippet === false) result.snippet = "";
    if (params.contentOptions?.full_page === false) result.content = null;
    if (result.content) {
      result.content.text = limitWebText(result.content.text, params.contentOptions?.max_characters);
      result.content.length = result.content.text.length;
    }
    results.push(result);
    if (results.length === params.maxResults) break;
  }
  return results;
}

function normalizeSerper(data, params, searchType) {
  const now = new Date().toISOString();
  const items = searchType === "news" ? data.news : data.organic;
  if (!Array.isArray(items)) return { results: [], totalResults: null };
  const results = mapResults(items, params, (item, idx) =>
    makeResult("serper", { title: item.title, url: item.link, snippet: item.snippet || item.description, published_at: item.date }, idx, now)
  );
  const total = data.searchParameters?.totalResults;
  return { results, totalResults: typeof total === "number" ? total : null };
}

function normalizeBrave(data, params, searchType) {
  const now = new Date().toISOString();
  const container = searchType === "news" ? data.news || data : data.web;
  const items = container?.results;
  if (!Array.isArray(items)) return { results: [], totalResults: null };
  const results = mapResults(items, params, (item, idx) =>
    makeResult("brave-search", {
      title: item.title,
      url: item.url,
      snippet: item.description,
      published_at: item.page_age || item.age,
      favicon_url: item.meta_url?.favicon || item.favicon,
    }, idx, now)
  );
  return { results, totalResults: container?.totalCount ?? null };
}

function normalizePerplexity(data, params) {
  const now = new Date().toISOString();
  const items = data.results;
  if (!Array.isArray(items)) return { results: [], totalResults: null };
  const results = mapResults(items, params, (item, idx) =>
    makeResult("perplexity", { title: item.title, url: item.url, snippet: item.snippet, published_at: item.date || item.last_updated }, idx, now)
  );
  return { results, totalResults: items.length };
}

function normalizeExa(data, params) {
  const now = new Date().toISOString();
  const items = data.results;
  if (!Array.isArray(items)) return { results: [], totalResults: null };
  const results = mapResults(items, params, (item, idx) =>
    makeResult("exa", {
      title: item.title,
      url: item.url,
      snippet: item.highlights?.[0] || stringOrNull(item.text)?.slice(0, 300) || "",
      provider_raw: exaDetails(item),
      score: item.score,
      published_at: item.publishedDate,
      favicon_url: item.favicon,
      author: item.author,
      image_url: item.image,
      full_text: item.text,
      text_format: "text",
    }, idx, now)
  );
  return { results, totalResults: items.length };
}

function normalizeTavily(data, params) {
  const now = new Date().toISOString();
  const rawFormat = params.contentOptions?.format ?? params.providerOptions?.tavily?.include_raw_content;
  const results = mapResults(data.results, params, (item, idx) => {
    const favicon = publicWebUrl(item.favicon);
    const sources = images(item.images);
    return makeResult("tavily", {
      title: item.title,
      url: item.url,
      snippet: item.content,
      score: item.score,
      published_at: item.published_date,
      full_text: item.raw_content,
      text_format: rawFormat === "text" ? "text" : "markdown",
      favicon_url: favicon,
      provider_raw: favicon || sources ? { ...(favicon && { favicon }), ...(sources && { images: sources }) } : null,
    }, idx, now);
  });
  return {
    results, totalResults: data.results.length, images: images(data.images),
    answer: typeof data.answer === "string" && data.answer ? { source: "tavily", text: data.answer } : null,
  };
}

function normalizeGooglePse(data, params) {
  const now = new Date().toISOString();
  const items = Array.isArray(data.items) ? data.items : [];
  const results = mapResults(items, params, (item, idx) =>
    makeResult("google-pse", {
      title: item.title,
      url: item.link,
      snippet: item.snippet,
      image_url: item.pagemap?.cse_image?.[0]?.src || item.pagemap?.cse_thumbnail?.[0]?.src || item.pagemap?.metatags?.[0]?.["og:image"],
    }, idx, now)
  );
  const raw = data.searchInformation?.totalResults ?? data.queries?.request?.[0]?.totalResults ?? null;
  const total = typeof raw === "string" ? Number(raw) : raw;
  return { results, totalResults: Number.isFinite(total) ? total : null };
}

function normalizeLinkup(data, params) {
  const now = new Date().toISOString();
  const items = Array.isArray(data.results) ? data.results : [];
  const results = mapResults(items, params, (item, idx) =>
    makeResult("linkup", {
      title: item.name || item.title,
      url: item.url,
      snippet: item.content || item.snippet || "",
      source_type: item.type || "web",
      image_url: item.image_url || item.imageUrl || null,
      full_text: item.content,
      text_format: "text",
    }, idx, now)
  );
  return { results, totalResults: items.length };
}

function normalizeSearchApi(data, params) {
  const now = new Date().toISOString();
  const items = Array.isArray(data.organic_results) ? data.organic_results : Array.isArray(data.top_stories) ? data.top_stories : [];
  const results = mapResults(items, params, (item, idx) =>
    makeResult("searchapi", {
      title: item.title,
      url: item.link,
      snippet: item.snippet || item.description || "",
      published_at: item.date || item.published_at,
      favicon_url: item.favicon,
      author: item.source || null,
      image_url: item.thumbnail || null,
    }, idx, now)
  );
  const raw = data.search_information?.total_results;
  const total = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : null;
  return { results, totalResults: Number.isFinite(total) ? total : items.length };
}

function normalizeYouCom(data, params, searchType) {
  const now = new Date().toISOString();
  const container = data?.results && typeof data.results === "object" ? data.results : undefined;
  const section = searchType === "news" ? container?.news || [] : container?.web || [];
  const items = Array.isArray(section) ? section : [];
  const results = mapResults(items, params, (item, idx) => {
    const firstSnippet = Array.isArray(item.snippets) ? item.snippets.find((v) => typeof v === "string") : null;
    const livecrawlText = typeof item.markdown === "string" ? item.markdown : typeof item.html === "string" ? item.html : undefined;
    const livecrawlFormat = typeof item.markdown === "string" ? "markdown" : "html";
    return makeResult("youcom", {
      title: item.title,
      url: item.url,
      snippet: typeof firstSnippet === "string" ? firstSnippet : typeof item.description === "string" ? item.description : "",
      published_at: item.page_age,
      favicon_url: item.favicon_url,
      image_url: item.thumbnail_url,
      source_type: searchType,
      full_text: livecrawlText,
      text_format: livecrawlText ? livecrawlFormat : undefined,
    }, idx, now);
  });
  return { results, totalResults: items.length };
}

function normalizeSearxng(data, params) {
  const now = new Date().toISOString();
  const items = Array.isArray(data.results) ? data.results : [];
  const results = mapResults(items, params, (item, idx) =>
    makeResult("searxng", {
      title: item.title,
      url: item.url,
      snippet: item.content || item.snippet || "",
      published_at: item.publishedDate || item.published_date || null,
      source_type: Array.isArray(item.engines) ? item.engines.join(", ") : item.engine || item.category || null,
      image_url: item.thumbnail || item.img_src || null,
    }, idx, now)
  );
  const total = data.number_of_results;
  return { results, totalResults: Number.isSafeInteger(total) && total >= items.length ? total : items.length };
}

function normalizeXquik(data, params) {
  const now = new Date().toISOString();
  const items = data.tweets;
  if (!Array.isArray(items)) throw new Error("Invalid post search results");
  const results = mapResults(items, params, (item, idx) => {
    const username = typeof item?.author?.username === "string" ? item.author.username : "";
    const authorName = typeof item?.author?.name === "string" ? item.author.name : "";
    const tweetId = typeof item?.id === "string" ? item.id : String(item?.id || "");
    const url = username && tweetId
      ? `https://x.com/${encodeURIComponent(username)}/status/${encodeURIComponent(tweetId)}`
      : tweetId
        ? `https://x.com/i/web/status/${encodeURIComponent(tweetId)}`
        : "";
    const author = username ? `@${username}` : authorName || null;
    const title = author ? `${author} on X` : "X post";
    const imageUrl = Array.isArray(item?.media)
      ? item.media.find((media) => typeof media?.mediaUrl === "string")?.mediaUrl
      : null;

    return makeResult("xquik", {
      title,
      url,
      snippet: typeof item?.text === "string" ? item.text : "",
      published_at: typeof item?.createdAt === "string" ? item.createdAt : null,
      author,
      image_url: imageUrl || null,
      source_type: "x_post",
      full_text: typeof item?.text === "string" ? item.text : undefined,
      text_format: "text",
    }, idx, now);
  });
  const nextCursor = typeof data.next_cursor === "string" && data.next_cursor ? data.next_cursor : null;
  return {
    results,
    totalResults: null,
    pagination: {
      has_more: data.has_next_page === true,
      next_cursor: nextCursor,
    },
  };
}

function normalizeOllamaSearch(data, params) {
  const now = new Date().toISOString();
  const items = Array.isArray(data?.results) ? data.results : (Array.isArray(data) ? data : []);
  const results = mapResults(items, params, (item, idx) =>
    makeResult("ollama-search", {
      title: item.title,
      url: item.url,
      snippet: item.content || item.snippet || "",
      full_text: item.content,
      text_format: "text",
      published_at: item.published_at || null,
      source_type: item.source || null,
    }, idx, now)
  );
  return { results, totalResults: items.length };
}

function normalizeGlmSearch(data, params) {
  const now = new Date().toISOString();
  // MCP envelope: { result: { content: [{ type: "text", text: "<json>" }] } }
  let payload = data;
  const textContent = data?.result?.content?.[0]?.text;
  if (typeof textContent === "string") {
    payload = JSON.parse(textContent);
  }
  const items = payload?.results ?? payload?.news ?? payload;
  if (payload?.error || !Array.isArray(items)) throw new Error("Invalid search tool result");
  const results = mapResults(items, params, (item, idx) =>
    makeResult("glm", {
      title: item.title,
      url: item.link || item.url,
      snippet: item.content || "",
      published_at: item.publish_date || item.published_at || null,
      favicon_url: item.icon || null,
      source_type: item.media || null,
    }, idx, now)
  );
  return { results, totalResults: items.length };
}

function normalizeJina(data, params) {
  const now = new Date().toISOString();
  const items = data?.data;
  if (!Array.isArray(items)) return { results: [], totalResults: null };
  const results = mapResults(items, params, (item, idx) =>
    makeResult("jina-reader", { title: item.title, url: item.url, snippet: item.description, published_at: item.date }, idx, now)
  );
  return { results, totalResults: items.length };
}

const NORMALIZERS = {
  "jina-reader": normalizeJina,
  "serper": normalizeSerper,
  "brave-search": normalizeBrave,
  "perplexity": normalizePerplexity,
  "exa": normalizeExa,
  "tavily": normalizeTavily,
  "google-pse": normalizeGooglePse,
  "linkup": normalizeLinkup,
  "searchapi": normalizeSearchApi,
  "youcom": normalizeYouCom,
  "searxng": normalizeSearxng,
  "xquik": normalizeXquik,
  "ollama-search": normalizeOllamaSearch,
  "glm": normalizeGlmSearch,
};

/**
 * Dispatch to the appropriate normalizer based on providerId.
 * @returns {{results: Array, totalResults: number|null, pagination?: object}}
 */
export function normalizeSearchResponse(providerId, data, _query, searchType, params = {}) {
  if (!Object.hasOwn(NORMALIZERS, providerId) || !data || typeof data !== "object" ||
      data.error != null || data.success === false || data.result?.isError === true ||
      (["searxng", "exa", "tavily", "linkup", "perplexity"].includes(providerId) && !Array.isArray(data.results)) ||
      (providerId === "jina-reader" && !Array.isArray(data.data)) ||
      (providerId === "ollama-search" && !Array.isArray(data.results) && !Array.isArray(data))) {
    throw new Error("Invalid search results");
  }
  return NORMALIZERS[providerId](data, params, searchType);
}
