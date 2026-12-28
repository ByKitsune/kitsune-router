// Reviewed provider-scoped facts. No registry, filesystem or network imports:
// capabilities and pricing are consumed by both the server and dashboard.
import vendorModels from "./vendorModels.js";
import coreModels from "./coreModels.js";
import { gatewayQuote } from "./gatewayQuote.js";
import gatewayModels from "./gatewayModels.js";
import mediaModels from "./mediaModels.js";
import antigravityModels from "./antigravityModels.js";
import oauthModels from "./oauthModels.js";
import codebuddyModels from "./codebuddyModels.js";
import opencodeRefreshModels from "./opencodeRefreshModels.js";
import loginCatalogRefreshModels from "./loginCatalogRefreshModels.js";
import { applyOpenCodeCatalog } from "./opencodeCatalog.js";
import { applyHostedModelTariffs } from "./hostedModelTariffs.js";
import { applyGeminiDeveloperCatalog, applyVertexCatalog } from "./geminiDeveloperCatalog.js";
import { canonicalizeProviderId, getDeclaredUpstreamModelId } from "../identity.js";
import { applyExactCatalogCapabilities, getCapabilityVerification, getModelsDevCapabilityReference, getPublicCapabilityCatalogReference, hasPrimaryCapabilityAuthority } from "./modelsDevCapabilityResolution.js";
import { getOpenAIPublishedTokenPricing } from "../../config/processingSpeedPricing.js";
import { OPENAI_HEALTHCARE_MODELS } from "../../config/serviceTierConfig.js";
import { getVertexGemini4Pricing } from "../../config/vertexGemini4.js";
import { getGeminiApiCacheStorage, getGeminiApiPriceSchedule, getGeminiApiTokenPricing } from "../../config/geminiApiPricing.js";

export const REVIEWED_MODEL_METADATA = {};
for (const shard of [vendorModels, coreModels, gatewayModels, mediaModels, antigravityModels, oauthModels, codebuddyModels, opencodeRefreshModels, loginCatalogRefreshModels]) {
  for (const [provider, models] of Object.entries(shard)) {
    const target = REVIEWED_MODEL_METADATA[provider] ||= {};
    for (const [model, record] of Object.entries(models)) {
      if (Object.hasOwn(target, model)) throw new Error(`Conflicting reviewed metadata: ${provider}/${model}`);
      target[model] = record;
    }
  }
}

applyOpenCodeCatalog(REVIEWED_MODEL_METADATA);
applyHostedModelTariffs(REVIEWED_MODEL_METADATA);
applyGeminiDeveloperCatalog(REVIEWED_MODEL_METADATA);
applyVertexCatalog(REVIEWED_MODEL_METADATA);

// A later tariff review may add pricing URLs to `sources` without revisiting
// the capability facts. Refresh records explicitly tagged as catalog imports
// here as well as in the resolver: discovery reapplies reviewed metadata after
// merging registry declarations and must not resurrect an older catalog row.
for (const [provider, models] of Object.entries(REVIEWED_MODEL_METADATA)) {
  for (const [model, record] of Object.entries(models)) {
    if (record.limits?.scope !== "exact-route-modelsdev-catalog") continue;
    models[model] = {
      ...record,
      capabilities: applyExactCatalogCapabilities(record.capabilities || {}, provider, model, record),
    };
  }
}

function findReviewedRecord(provider, model) {
  if (!provider || typeof model !== "string" || !model) return null;
  const table = REVIEWED_MODEL_METADATA[canonicalizeProviderId(provider)];
  if (!table) return null;
  if (Object.hasOwn(table, model)) return table[model];
  const upstream = getDeclaredUpstreamModelId(provider, model);
  if (upstream !== model && Object.hasOwn(table, upstream)) return table[upstream];
  // Existing metadata accepts dot/dash version spellings. Keep full namespaces
  // and qualifiers, use only an unambiguous match, and never rewrite wire IDs.
  const spelling = value => value.toLowerCase().replace(/(\d)-(\d)/g, "$1.$2");
  const key = spelling(model);
  const matches = Object.keys(table).filter(id => spelling(id) === key);
  return matches.length === 1 ? table[matches[0]] : null;
}

export function getReviewedModelMetadata(provider, model) {
  let record = findReviewedRecord(provider, model);
  // A publisher can keep the same API ID while changing the underlying
  // model. Only transfer its capabilities, never its wire ID or tariff.
  const transition = record?.limits?.servingModelTransition;
  if (transition && Date.now() >= Date.parse(transition.effectiveAt)) {
    const next = REVIEWED_MODEL_METADATA[canonicalizeProviderId(provider)][transition.model];
    record = { ...record, capabilities: next.capabilities,
      limits: { ...next.limits, catalogModelId: model, servingModelTransition: transition } };
  }
  if (!record?.capabilities || !globalThis.__kitsuneRouterCatalogSource) return record;
  const reference = getModelsDevCapabilityReference(provider, model, true);
  if (!reference?.synced) return record;
  let updated;
  for (const [field, value] of Object.entries(record.capabilities)) {
    if (!Object.hasOwn(reference.capabilities, field) || reference.capabilities[field] === value
      || hasPrimaryCapabilityAuthority(record, field) || record.limits?.unverifiedCapabilityFields?.includes(field)) continue;
    updated ??= { ...record.capabilities };
    updated[field] = reference.capabilities[field];
  }
  return updated ? { ...record, capabilities: updated } : record;
}

// Ordinary discovery is not an audit export. Full records remain available to
// the authenticated dashboard; omit capture/build internals even inside nested
// reference quotes and source URLs containing a pinned content hash.
const AUDIT_METADATA_KEY = /provenance|evidence|bundle|capture|hash|sha256|commit|revision|observation/i;
const PRIVATE_METADATA_VALUE = /(?:\/(?:tmp|root|home|opt|var)\/|\b[a-f0-9]{32,64}\b)/i;

function publicMetadataValue(value) {
  if (typeof value === "string") return PRIVATE_METADATA_VALUE.test(value) ? undefined : value;
  if (Array.isArray(value)) return value.map(publicMetadataValue).filter(item => item !== undefined);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !AUDIT_METADATA_KEY.test(key))
    .map(([key, item]) => [key, publicMetadataValue(item)])
    .filter(([, item]) => item !== undefined));
}

function openAIProcessingTiers(provider, model, record) {
  if (canonicalizeProviderId(provider) !== "openai" || !record?.capabilities) return null;
  const published = getOpenAIPublishedTokenPricing(model, { timestamp: new Date().toISOString() });
  if (!Number.isFinite(published?.input) || !Number.isFinite(published?.output)) return null;

  // OpenAI publishes these as model limits. A billing boundary or a fallback
  // to Standard does not reduce the input the model can accept.
  const { contextWindow = null, maxInput = null, maxOutput = null } = record.capabilities;
  const limits = { contextWindow, maxInput, maxOutput };
  const { service_tiers: rates, ...standard } = published;
  const tiers = { default: { ...limits, pricing: standard } };
  for (const tier of ["fast", "ultrafast"]) {
    if (rates?.[tier]) tiers[tier] = { ...limits, pricing: rates[tier] };
  }
  if (tiers.fast && record.limits?.apiFastLongContextFallback) {
    tiers.fast.longContextFallback = record.limits.apiFastLongContextFallback;
  }
  return tiers;
}

export function getPublicModelMetadata(provider, model, capabilities, declaredCapabilities, pricingCatalog) {
  const record = getReviewedModelMetadata(provider, model);
  const capabilityCatalog = getPublicCapabilityCatalogReference(provider, model);
  const published = gatewayQuote(canonicalizeProviderId(provider), model);
  if (!record && !capabilityCatalog && !capabilities && !pricingCatalog && !published) return null;
  const result = publicMetadataValue(record || {});
  if (published) {
    const { url, currency, unit, effectiveFrom } = published.provenance;
    result.pricing = publicMetadataValue(published);
    result.billing = { kind: "metered", currency, unit, effectiveFrom, reviewedAt: effectiveFrom.slice(0, 10),
      invoiceVerified: false, ...(result.billing?.cacheWriteReference && { cacheWriteReference: result.billing.cacheWriteReference }) };
    result.sources = [...new Set([url, ...(result.sources || [])])];
  }
  if (canonicalizeProviderId(provider) === "openai" && OPENAI_HEALTHCARE_MODELS.includes(model)) {
    result.pricing = publicMetadataValue(getOpenAIPublishedTokenPricing(model));
  }
  if (canonicalizeProviderId(provider) === "vertex") {
    const quote = getVertexGemini4Pricing(model);
    if (quote) result.pricing = publicMetadataValue(quote);
  }
  if (pricingCatalog) result.pricingCatalog = publicMetadataValue(pricingCatalog);
  if (canonicalizeProviderId(provider) === "gemini" && getGeminiApiPriceSchedule(model)) {
    const timestamp = Date.now();
    const quote = getGeminiApiTokenPricing(model, { timestamp });
    if (quote) {
      result.pricing = publicMetadataValue(quote);
      result.billing.cacheStorage = getGeminiApiCacheStorage(model, { timestamp });
    }
  }
  const processingTiers = openAIProcessingTiers(provider, model, record);
  if (processingTiers) result.processingTiers = publicMetadataValue(processingTiers);
  if (capabilityCatalog) result.capabilityCatalog = capabilityCatalog;
  if (capabilities) result.capabilities = publicMetadataValue(capabilities);
  if (capabilities) result.capabilityVerification = getCapabilityVerification(provider, model, capabilities, record, declaredCapabilities);
  if (!Number.isFinite((capabilities || record?.capabilities)?.maxInput)) {
    result.limits = {
      ...result.limits,
      maxInputStatus: result.limits?.maxInputStatus || result.limits?.contextWindowStatus
        || "Independent maximum input is unknown or not separately verified; contextWindow is not an input allowance and must not be reduced by a guessed output budget.",
    };
  }
  return result;
}

// Missing facts leave legacy fallback behavior intact; callers can display
// billing/limits/source provenance separately instead of claiming verification.
export function applyReviewedCapabilities(base, provider, model, record = getReviewedModelMetadata(provider, model)) {
  if (!record) return base;
  const mediaKind = record.limits?.kind;
  const mediaFloor = ["image", "tts", "stt", "embedding"].includes(mediaKind)
    ? { reasoning: false, tools: false, search: false } : {};
  const result = { ...base, ...mediaFloor, ...record.capabilities };
  for (const key of record.limits?.unverifiedCapabilityFields || []) {
    if (["contextWindow", "maxInput", "maxOutput"].includes(key)) result[key] = null;
  }
  return result;
}

export function getReviewedPricing(provider, model) {
  const pricing = getReviewedModelMetadata(provider, model)?.pricing;
  if (!pricing || !Object.keys(pricing).length) return null;
  // A documented output-token rate applies to reasoning tokens unless a
  // separate reasoning rate is explicitly supplied. Do not inherit guessed
  // legacy cache-write multipliers or unrelated long-context tiers.
  return { reasoning: pricing.output, ...pricing };
}
