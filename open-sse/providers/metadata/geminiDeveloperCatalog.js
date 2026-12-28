import { VERTEX_CACHE_WRITE_FROM, VERTEX_GEMINI_4, VERTEX_PRICING_SOURCE, getVertexGemini4Pricing } from "../../config/vertexGemini4.js";
import {
  GEMINI_API_DEPRECATIONS_URL, GEMINI_API_PRICED_MODELS, GEMINI_API_PRICING_URL,
  getGeminiApiBillingRedirect, getGeminiApiCacheStorage, getGeminiApiPriceSchedule,
} from "../../config/geminiApiPricing.js";

const docs = "https://aistudio.google.com/docs";

const gemini4 = {
  "gemini-helium": {
    description: "Multimodal reasoning with a shared input and output context window and implicit caching.",
    output: 65536, defaultEffort: "high", efforts: ["minimal", "low", "medium", "high", "xhigh"],
  },
  "gemini-4-neon": {
    description: "Gemini 4 reasoning model for complex software engineering, knowledge work, and multimodal workflows.",
    output: 65536, defaultEffort: "high", efforts: ["low", "medium", "high", "xhigh"],
  },
  "gemini-4-carbon": {
    description: "Gemini 4 reasoning model for long-horizon coding, science, and agentic work.",
    output: 32768, defaultEffort: "medium", efforts: ["low", "medium", "high"],
  },
  "gemini-4-hydrogen": {
    description: "Gemini 4 workhorse for everyday coding, multimodal reasoning, and agentic workflows.",
    output: 65536, defaultEffort: "high", efforts: ["low", "medium", "high", "xhigh"],
  },
};

export function applyGeminiDeveloperCatalog(metadata) {
  const gemini = metadata.gemini;
  for (const [id, model] of Object.entries(gemini4)) {
    gemini[id] = {
      description: model.description,
      capabilities: {
        contextWindow: 1048576, maxOutput: model.output,
        vision: true, pdf: true, audioInput: true, videoInput: true, imageOutput: false, audioOutput: false,
        reasoning: true, tools: true, search: true, structuredOutput: true,
        thinkingFormat: "gemini-level", thinkingCanDisable: false,
        thinkingEffortSupported: true, thinkingEfforts: model.efforts,
      },
      sources: [`${docs}/models/${id}`, `${docs}/thinking#thinking-levels`, `${docs}/long-decode?generate-content=true`],
      limits: {
        scope: "public-generate-content-rest-api", authenticatedRouteVerified: false,
        contextWindowStatus: "Shared input, thinking, and output window. No independent input allowance is published.",
        maxOutputScope: "Direct REST GenerateContent per request without continuation.",
        nonStreamMaxOutput: model.output, streamMaxOutput: 65536,
        longDecodeMaxOutput: 1048576, continuationImplemented: false,
        apiDefaultThinkingLevel: model.defaultEffort, explicitCachingSupported: false,
        unverifiedCapabilityFields: ["maxInput"],
      },
    };
  }

  for (const id of GEMINI_API_PRICED_MODELS) {
    const record = gemini[id];
    const schedule = getGeminiApiPriceSchedule(id);
    const { nextRates: _genericTransition, ...billing } = record.billing || {};
    const targetId = schedule.redirectTo || id;
    const sources = [...(record.sources || []), `${GEMINI_API_PRICING_URL}#${targetId}`];
    if (schedule.sameRatesAtRedirect) sources.push(`${docs}/changelog#12-01-2026`, `${GEMINI_API_PRICING_URL}#${id}`);
    if (schedule.redirectTo) sources.push(GEMINI_API_DEPRECATIONS_URL);
    if (schedule.paidWrites) sources.push(`${docs}/caching#gemini-4-caching-pricing-changes`);
    record.sources = [...new Set(sources)];
    record.pricing = schedule.initial || record.pricing;
    record.billing = {
      ...billing, kind: "api", currency: "USD", unit: "1M tokens", reviewedAt: id === "gemini-helium" ? "2026-12-22" : id === "gemini-4-neon" ? "2026-12-02" : "2026-11-17", invoiceVerified: false,
      ...(schedule.effectiveFrom && { effectiveFrom: schedule.effectiveFrom }),
      ...(schedule.through && { validThrough: schedule.through }),
      ...(schedule.next && { publishedNextRates: { from: schedule.nextOn, ...schedule.next } }),
      ...(schedule.storage && { cacheStorage: getGeminiApiCacheStorage(id, { timestamp: schedule.effectiveFrom }) }),
      ...(schedule.nextStorage && { nextCacheStorage: { from: schedule.nextOn, currency: "USD", unit: "1M token-hours", price: schedule.nextStorage.default, service_tiers: schedule.nextStorage } }),
      ...((id.startsWith("gemini-4-") || id === "gemini-helium") && { note: "Published paid Gemini Developer API rates. Context caching is implicit only. Output pricing includes thinking." }),
    };
    if (schedule.redirectTo) {
      record.limits = {
        ...record.limits,
        documentedBillingRedirect: getGeminiApiBillingRedirect(id),
      };
    }
  }
}

export function applyVertexCatalog(metadata) {
  for (const [id, { nonStreamMaxOutput, tariff }] of Object.entries(VERTEX_GEMINI_4)) {
    const card = `https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/${id.slice("gemini-".length)}`;
    metadata.vertex[id] = {
      sources: [card, VERTEX_PRICING_SOURCE, "https://models.dev/api.json"],
      capabilities: { contextWindow: 1048576, maxOutput: nonStreamMaxOutput },
      pricing: getVertexGemini4Pricing(id, { timestamp: tariff.from }),
      limits: { scope: "vertex-generate-content-rest-api", authenticatedRouteVerified: false, fieldSources: { maxOutput: card },
        unverifiedCapabilityFields: ["maxInput"], contextWindowStatus: "Input, reasoning and output share one context window.",
        nonStreamMaxOutput, streamMaxOutput: 65536, longDecodeMaxOutput: 1048576, continuationImplemented: false },
      billing: { kind: "global-endpoint-reference", currency: "USD", unit: "1M tokens", effectiveFrom: tariff.from, reviewedAt: "2026-12-03",
        note: "Global Google Cloud token rates. Regional pricing, credits and invoice totals depend on the project and location.",
        ...(tariff.standard.length === 4 && { cacheWriteEffectiveFrom: VERTEX_CACHE_WRITE_FROM }) },
    };
  }

  // Google explicitly prices the Custom Tools endpoint identically to the
  // Vertex 3.1 Pro Preview model. The wire ID and media limits remain distinct.
  metadata.vertex["gemini-3.1-pro-preview-customtools"] = {
    sources: ["https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/3-1-pro", VERTEX_PRICING_SOURCE, "https://models.dev/api.json"],
    capabilities: { contextWindow: 1048576, maxOutput: 65536 },
    pricing: metadata.vertex["gemini-3.1-pro-preview"].pricing,
    billing: { kind: "global-endpoint-reference", currency: "USD", unit: "1M tokens", effectiveFrom: "2026-12-03T15:49:24Z",
      note: "Google Cloud specifies the same Vertex rates as Gemini 3.1 Pro Preview. Provisioned Throughput is unavailable on this endpoint." },
    limits: { authenticatedRouteVerified: false, unverifiedCapabilityFields: ["maxInput"], scope: "vertex-generate-content-rest-api",
      maxImageBytes: 30 * 1024 ** 2, maxHttpImageUrls: 10, maxPdfBytes: 50 * 1024 ** 2, maxPdfPages: 1000, maxTextFileBytes: 7 * 1024 ** 2,
      maxHttpAudioOrVideoUrls: 1 },
  };
}
