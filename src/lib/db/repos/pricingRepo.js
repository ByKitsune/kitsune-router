import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { makeKv } from "../helpers/kvStore.js";
import { getScopedCache, readScopeRevision } from "../helpers/scopedCache.js";
import { canonicalizeProviderId, getDeclaredUpstreamModelId, getProviderIdentityTokens } from "open-sse/providers/identity.js";
import { getCustomPricingProvider, pricingTierAlias, PRICING_RATE_FIELDS } from "open-sse/config/pricingConfig.js";
import { getCodexContextBase } from "open-sse/config/codexRateCard.js";
import { stripModelContextMarker } from "open-sse/utils/modelMarkers.js";
import { getTimeOfUsePricing, parsePricingTimestamp } from "open-sse/config/timeOfUsePricing.js";
import { gatewayQuote } from "open-sse/providers/metadata/gatewayQuote.js";
import { hasModelsDevPricingEstimate, getModelsDevPricingStatus } from "open-sse/providers/metadata/modelsDevPricing.js";
const pricingKv = makeKv("pricing");
const CACHE_TTL_MS = 5000;
const USAGE_IDENTITY_DAY_BATCH_SIZE = 64;

let pricingGeneration = 0;

export function invalidatePricingCache() {
  pricingGeneration++;
}

export async function getSavedPricing() {
  const db = await getAdapter();
  return getScopedCache(db, "savedPricing", { ttlMs: CACHE_TTL_MS }).get(["pricing", "internal", "saved"], ["pricing"], () => pricingKv.getAll());
}

// Shared display/billing merge: choose one saved row, exact token first. Missing
// fields inherit static metadata, not a conflicting row saved under another alias.
function savedQuote(userPricing, provider, model, defaultsModel) {
  // Match the whole decorated ID under every provider spelling before trying
  // the effort-free route, then the known Codex text product without [1m].
  const plain = defaultsModel.endsWith("]") && canonicalizeProviderId(provider) === "codex"
    ? getCodexContextBase(defaultsModel) : null;
  const route = plain && defaultsModel.replace(/^(?:cx|codex)\//, "");
  let base, context, unmarked;
  for (const token of getProviderIdentityTokens(provider)) {
    if (!Object.hasOwn(userPricing, token)) continue;
    const models = userPricing[token];
    if (!models) continue;
    if (Object.hasOwn(models, model)) return models[model];
    // A literal effort override under any alias beats a base-model fallback.
    if (model !== defaultsModel && base === undefined && Object.hasOwn(models, defaultsModel)) base = models[defaultsModel];
    if (route && route !== defaultsModel && context === undefined && Object.hasOwn(models, route)) context = models[route];
    if (plain && unmarked === undefined && Object.hasOwn(models, plain)) unmarked = models[plain];
  }
  if (base !== undefined) return base;
  return context === undefined ? unmarked : context;
}

function resolvePricing(userPricing, provider, model, resolveConst, defaultsModel = model, recordOverrideProvenance = false) {
  const defaults = resolveConst(provider, defaultsModel);
  const saved = savedQuote(userPricing, provider, model, defaultsModel);
  return mergeQuote(defaults, saved, recordOverrideProvenance);
}

function mergeQuote(defaults, saved, recordOverrideProvenance = false) {
  if (saved === undefined) return defaults;
  const merged = { ...defaults, ...saved };
  // Imported legacy overrides are not a trusted source of catalog provenance.
  if (saved && Object.hasOwn(saved, "provenance")) delete merged.provenance;
  const overriddenFields = saved ? [...PRICING_RATE_FIELDS, "tier", "service_tiers"].filter(field => Object.hasOwn(saved, field)) : [];
  if (defaults?.provenance?.kind === "models-dev-catalog-estimate" && saved) {
    // The snapshot remains auditable, but operator-owned fields must never be
    // attributed to the catalog merely because they share its base quote.
    merged.provenance = { ...defaults.provenance,
      inheritedFields: defaults.provenance.inheritedFields.filter(field => !Object.hasOwn(saved, field)),
      overriddenFields };
  } else if ((recordOverrideProvenance || defaults?.provenance?.meters) && overriddenFields.length) {
    merged.provenance = { kind: "operator-override", overriddenFields };
    if (defaults?.provenance?.meters || ["codex-api-equivalent", "claude-api-equivalent"].includes(defaults?.provenance?.kind)) {
      // Keep independent modality meters and implied subscription speed on
      // the inherited components only. An explicit null or zero still wins.
      merged.provenance.reference = defaults.provenance;
    }
  }
  // Explicit null means unknown, not an omitted override.
  if (saved && Object.hasOwn(saved, "output") && !Object.hasOwn(saved, "reasoning")
    && defaults && Object.hasOwn(defaults, "reasoning") && defaults.reasoning === defaults.output) {
    merged.reasoning = saved.output;
  }
  if (saved?.tier || (defaults?.tier && saved?.tier !== null)) {
    const savedTier = saved?.tier || {};
    const tier = { ...defaults?.tier, ...savedTier };
    for (const field of PRICING_RATE_FIELDS) {
      if (saved && Object.hasOwn(saved, field) && !Object.hasOwn(savedTier, field)) tier[field] = saved[field];
    }
    // A saved output price also owns output-billed reasoning, including a
    // separately saved tier output. Distinct reasoning tariffs stay intact.
    if (saved && (Object.hasOwn(saved, "output") || Object.hasOwn(savedTier, "output"))
      && !Object.hasOwn(saved, "reasoning") && !Object.hasOwn(savedTier, "reasoning")
      && defaults?.reasoning === defaults?.output
      && (defaults?.tier?.reasoning === undefined || defaults.tier.reasoning === defaults.tier.output)) {
      tier.reasoning = tier.output;
    }
    merged.tier = tier;
  }
  if (saved?.service_tiers && typeof saved.service_tiers === "object") {
    const tiers = { ...defaults?.service_tiers };
    for (const [tier, quote] of Object.entries(saved.service_tiers)) {
      const alias = pricingTierAlias(tier);
      const useAlias = alias && defaults?.service_tiers && !Object.hasOwn(defaults.service_tiers, tier)
        && Object.hasOwn(defaults.service_tiers, alias);
      const published = defaults?.service_tiers?.[useAlias ? alias : tier];
      tiers[tier] = quote === null ? null : mergeQuote(published, quote);
      if (useAlias && !Object.hasOwn(saved.service_tiers, alias)) tiers[alias] = tiers[tier];
    }
    merged.service_tiers = tiers;
  }
  return merged;
}

function* pricingModelGroups(providerPricing, userPricing) {
  const providers = new Set([...Object.keys(providerPricing), ...Object.keys(userPricing)]);
  for (const provider of providers) {
    const models = new Set();
    for (const token of getProviderIdentityTokens(provider)) {
      for (const source of [providerPricing, userPricing]) {
        if (Object.hasOwn(source, token)) for (const model of Object.keys(source[token] || {})) models.add(model);
      }
    }
    yield [provider, models];
  }
}

export async function getPricing() {
  const db = await getAdapter();
  return getScopedCache(db, "mergedPricing", { ttlMs: CACHE_TTL_MS }).get(
    ["pricing", "merged", pricingGeneration], ["pricing", "nodes"], async () => {
      const [userPricing, { PROVIDER_PRICING, getPricingForModel: resolveConst }] = await Promise.all([
        getSavedPricing(), import("open-sse/providers/pricing.js"),
      ]);
      const merged = Object.create(null);
      for (const [provider, models] of pricingModelGroups(PROVIDER_PRICING, userPricing)) {
        const prices = merged[provider] = Object.create(null);
        for (const model of models) prices[model] = resolvePricing(userPricing, provider, model, resolveConst);
      }
      return merged;
    });
}

// One burst of requests can arrive while the same immutable pricing inputs
// are being loaded. Share only the in-flight read, never the final quote:
// the tariff, timestamp, node identity and provenance are per request.
const pendingPricingInputs = new WeakMap();
const pendingSubscriptionInputs = new WeakMap();

async function enabledSubscriptionReferences() {
  const { getSettings } = await import("./settingsRepo.js");
  return subscriptionReferences((await getSettings()).subscriptionApiEstimates === true);
}

async function loadPricingInputs(db, subscription) {
  const scopes = subscription ? ["pricing", "nodes", "settings"] : ["pricing", "nodes"];
  const revision = readScopeRevision(db, scopes);
  const [
    userPricing, { getPricingForModel: resolveConst, PROVIDER_PRICING },
    { getReviewedModelMetadata }, { stripThinkingSuffix }, references,
  ] = await Promise.all([
    getSavedPricing(), import("open-sse/providers/pricing.js"),
    import("open-sse/providers/metadata/reviewed.js"), import("open-sse/translator/concerns/thinkingUnified.js"),
    subscription ? enabledSubscriptionReferences() : null,
  ]);
  return { scopes, revision, userPricing, resolveConst, PROVIDER_PRICING, getReviewedModelMetadata, stripThinkingSuffix, references };
}

function pricingInputs(db, subscription) {
  const loads = subscription ? pendingSubscriptionInputs : pendingPricingInputs;
  const pending = loads.get(db);
  if (pending) return pending;
  const read = loadPricingInputs(db, subscription).finally(() => loads.delete(db));
  loads.set(db, read);
  return read;
}

export async function getPricingForModel(provider, model, options = {}) {
  if (!model) return null;
  const db = await getAdapter();
  const subscription = options?.recordProvenance && isSubscriptionProvider(provider);
  for (;;) {
    const {
      scopes, revision, userPricing, resolveConst, PROVIDER_PRICING, getReviewedModelMetadata, stripThinkingSuffix, references,
    } = await pricingInputs(db, subscription);
    let node;
    if (/^(?:openai|anthropic)-compatible-/.test(provider || "")) {
      const { getProviderNodeById } = await import("./nodesRepo.js");
      node = await getProviderNodeById(provider);
    }
    if (readScopeRevision(db, scopes) !== revision) continue;
    // Some legacy plan rows carry API rates. With comparisons off, resolve
    // overrides against null, never against the native discovery catalog.
    const defaults = subscription ? apiReferenceResolver(references, provider, model, options.timestamp)
      : defaultResolver(resolveConst, node, options, getReviewedModelMetadata);
    const quote = resolveModelPricing(userPricing, provider, model, defaults, stripThinkingSuffix,
      (product, id) => hasLiteralQuote(PROVIDER_PRICING, product, id, node, options), options?.recordProvenance);
    // Distinguish today's built-in unknowns from pre-provenance snapshots
    // whose explicit null rates may reflect an operator choice.
    return options?.recordProvenance && quote && !quote.provenance
      ? { ...quote, provenance: { kind: "built-in-estimate" } }
      : quote;
  }
}

// A USD token equivalent is an opt-in comparison for a subscription route.
// Keep its provenance separate from provider invoices and credit balances.
function isSubscriptionProvider(provider) {
  const canonical = canonicalizeProviderId(provider);
  return canonical === "codex" || canonical === "claude";
}

let referencesPromise;
function subscriptionReferences(include) {
  if (!include) return null;
  return referencesPromise ??= Promise.all([
    import("open-sse/config/codexPricing.js"), import("open-sse/config/claudePricing.js"),
  ]).then(([codex, claude]) => new Map([
    ["codex", codex.getCodexReferencePricing], ["claude", claude.getClaudeReferencePricing],
  ]));
}

function apiReferenceResolver(references, provider, model, timestamp) {
  const id = canonicalizeProviderId(provider);
  // The reference helpers validate decorations against the exact route.
  // Preserve the full model even when the override lookup tries its base id.
  return () => references?.get(id)(id, model, { timestamp }) ?? null;
}

export async function createHistoricalPricingResolver({ includeApiReferences = false } = {}) {
  const references = await subscriptionReferences(includeApiReferences);
  const [{ getPricingForModel: resolveConst, PROVIDER_PRICING }, { getReviewedModelMetadata }, { stripThinkingSuffix }] = await Promise.all([
    import("open-sse/providers/pricing.js"), import("open-sse/providers/metadata/reviewed.js"), import("open-sse/translator/concerns/thinkingUnified.js"),
  ]);
  return (provider, model, instant) => {
    const timestamp = parsePricingTimestamp(instant);
    if (!timestamp || !provider || !model) return null;
    const options = { timestamp };
    const resolveDefaults = defaultResolver(resolveConst, null, options, getReviewedModelMetadata);
    // Today's saved override or custom-node URL cannot establish a historical
    // price. Only a dated source for the exact route can fill missing costs.
    return resolveModelPricing({}, provider, model, (product, id) => {
      if (isSubscriptionProvider(product)) {
        return apiReferenceResolver(references, product, model, timestamp.toISOString())();
      }
      const quote = resolveDefaults(product, id);
      if (!quote) return null;
      if (["models-dev-catalog-estimate", "published-provider-tariff"].includes(quote.provenance?.kind)) return quote;
      const record = getReviewedModelMetadata(product, id);
      const billing = record?.billing;
      if (billing?.currency !== "USD" || !record.sources?.length) return null;
      let effectiveFrom = billing.effectiveFrom || record?.limits?.documentedBillingRedirect?.effectiveFrom
        || record?.provenance?.catalog?.verifiedAtUtc;
      let effectiveUntil = billing.effectiveUntil;
      const start = parsePricingTimestamp(effectiveFrom);
      const end = effectiveUntil && parsePricingTimestamp(effectiveUntil);
      if (!start || timestamp < start || (effectiveUntil && (!end || timestamp >= end))) {
        // resolveConst can return an earlier tariff outside the current
        // billing window. Require dated evidence for that exact quote too.
        const prior = record.provenance?.tariffHistory?.find(period => {
          const from = parsePricingTimestamp(period.from);
          const until = parsePricingTimestamp(period.until);
          return from && until && timestamp >= from && timestamp < until && period.pricing
            && PRICING_RATE_FIELDS.every(field => !Object.hasOwn(period.pricing, field) || period.pricing[field] === quote[field]);
        });
        if (!prior) return null;
        effectiveFrom = prior.from;
        effectiveUntil = prior.until;
      }
      return {
        ...quote,
        provenance: { kind: "published-provider-tariff", provider: canonicalizeProviderId(product), model: id,
          effectiveFrom, ...(effectiveUntil ? { effectiveUntil } : {}), sources: record.sources },
      };
    }, stripThinkingSuffix, (product, id) => hasLiteralQuote(PROVIDER_PRICING, product, id, null, options));
  };
}

// A current-rate comparison holds the same operator overrides throughout a
// scan. Historical compatible node IDs cannot prove a current publisher URL.
export async function createCurrentUsagePricingResolver(timestamp, { includeApiReferences = false, recordProvenance = false } = {}) {
  const references = await subscriptionReferences(includeApiReferences);
  const [userPricing, { getPricingForModel: resolveConst, PROVIDER_PRICING }, { getReviewedModelMetadata }, { stripThinkingSuffix }] = await Promise.all([
    getSavedPricing(), import("open-sse/providers/pricing.js"), import("open-sse/providers/metadata/reviewed.js"),
    import("open-sse/translator/concerns/thinkingUnified.js"),
  ]);
  const options = { timestamp };
  const resolveDefaults = defaultResolver(resolveConst, null, options, getReviewedModelMetadata);
  function comparableQuote(provider, model) {
    if (/^(?:openai|anthropic)-compatible-/.test(provider)) return null;
    const quote = resolveDefaults(provider, model);
    if (["models-dev-catalog-estimate", "published-provider-tariff"].includes(quote?.provenance?.kind)) return quote;
    const billing = getReviewedModelMetadata(provider, model)?.billing;
    if (billing && (billing.kind === "catalog-metadata-only" || (billing.currency && billing.currency !== "USD")
      || /subscription|reference-only|^api-reference$|credit|^plan$/.test(billing.kind || "")
      || /credit|subscription|image|second|minute|character|request/i.test(billing.unit || ""))) return null;
    return quote;
  }

  return (provider, model) => {
    const defaults = isSubscriptionProvider(provider)
      ? apiReferenceResolver(references, provider, model, timestamp)
      : comparableQuote;
    const quote = resolveModelPricing(userPricing, provider, model, defaults, stripThinkingSuffix,
      (product, id) => hasLiteralQuote(PROVIDER_PRICING, product, id, null, options), recordProvenance);
    return recordProvenance && quote && !quote.provenance
      ? { ...quote, provenance: { kind: "built-in-estimate" } }
      : quote;
  };
}

function hasLiteralQuote(providerPrices, provider, model, node, options = {}) {
  const reference = getCustomPricingProvider(node?.baseUrl) || provider;
  return getProviderIdentityTokens(reference).some(token => Object.hasOwn(providerPrices[token] || {}, model))
    || !!gatewayQuote(canonicalizeProviderId(reference), model, options.timestamp)
    || hasModelsDevPricingEstimate(reference, model, options);
}

function defaultResolver(resolveConst, node, options = {}, getReviewedModelMetadata) {
  let resolveDefaults = (provider, id) => resolveConst(provider, id, options);
  const reference = getCustomPricingProvider(node?.baseUrl);
  if (reference) resolveDefaults = (_provider, id) => resolveConst(reference, id, options);
  const resolveReference = resolveDefaults;
  return (product, id) => {
    const timed = getTimeOfUsePricing(canonicalizeProviderId(product), getDeclaredUpstreamModelId(product, id), options?.timestamp);
    if (timed) return timed;
    const base = resolveReference(product, id);
    // An exact, dated USD tariff has its own window. Do not mix it with
    // promotions or subscription annotations from an older model record.
    const source = base?.provenance;
    if (source?.kind === "published-provider-tariff") {
      if ((source.currency != null && source.currency !== "USD") || (base.currency != null && base.currency !== "USD")) return null;
      if (options?.timestamp !== undefined) {
        const at = parsePricingTimestamp(options.timestamp);
        const start = parsePricingTimestamp(source.effectiveFrom);
        const end = source.effectiveUntil && parsePricingTimestamp(source.effectiveUntil);
        if (!at || !start || at < start || (source.effectiveUntil && (!end || at >= end))) return null;
      }
      return base;
    }
    if (!base || options?.timestamp === undefined) return base;
    const reviewed = getReviewedModelMetadata?.(product, id);
    const next = reviewed?.billing?.nextRates || reviewed?.billing?.promotion?.nextRates;
    if (!next?.from) return base;
    const at = options.timestamp;
    const timestamp = parsePricingTimestamp(at)?.getTime();
    const boundary = /^\d{4}-\d{2}-\d{2}$/.test(next.from) ? `${next.from}T00:00:00Z` : next.from;
    const startsAt = parsePricingTimestamp(boundary)?.getTime();
    if (!Number.isFinite(timestamp) || !Number.isFinite(startsAt)) return Object.fromEntries(PRICING_RATE_FIELDS.map(field => [field, null]));
    if (timestamp < startsAt) return base;
    // Only native token rates cross into the token calculator. A storage/hour
    // charge, billing annotation or guaranteed-minimum offer is not a rate.
    const rates = Object.fromEntries(PRICING_RATE_FIELDS.filter(field => Object.hasOwn(next, field)).map(field => [field, next[field]]));
    if (Object.hasOwn(rates, "output") && !Object.hasOwn(rates, "reasoning")
      && (base.reasoning === undefined || base.reasoning === base.output)) rates.reasoning = rates.output;
    return { ...base, ...rates };
  };
}

function pricingModelId(provider, model, stripThinkingSuffix, hasLiteral) {
  let base = stripThinkingSuffix(model);
  if (model.endsWith("]") && canonicalizeProviderId(provider) === "codex") {
    const { model: inner, contextMarker } = stripModelContextMarker(model);
    if (contextMarker) {
      const text = stripThinkingSuffix(inner);
      if (text !== inner) base = `${text}[${contextMarker}]`;
    }
  }
  // Only synthetic effort suffixes inherit the base quote (#4635). Plain
  // model IDs need no additional catalog lookup to establish this.
  return base === model || hasLiteral(provider, model) ? model : base;
}

function resolveModelPricing(userPricing, provider, model, resolveDefaults, stripThinkingSuffix, hasLiteral, recordOverrideProvenance = false) {
  const defaultsModel = pricingModelId(provider, model, stripThinkingSuffix, hasLiteral);
  return resolvePricing(userPricing, provider, model, resolveDefaults, defaultsModel, recordOverrideProvenance);
}

// Effective editor rows include configured and consumed custom/native IDs, but public
// references are never persisted as operator overrides. Resolve node identity
// freshly so changing/importing a URL cannot retain another host's quote.
export async function getConfiguredPricing(options = {}) {
  const [{ getProviderNodes }, { getCustomModels }, { getProviderConnections }, { default: registry }] = await Promise.all([
    import("./nodesRepo.js"), import("./aliasRepo.js"), import("./connectionsRepo.js"), import("open-sse/providers/registry/index.js"),
  ]);
  const [
    nodes, custom, connections, userPricing,
    { getPricingForModel: resolveConst, PROVIDER_PRICING }, { stripThinkingSuffix }, { getReviewedModelMetadata },
  ] = await Promise.all([
    getProviderNodes(), getCustomModels(), getProviderConnections(), getSavedPricing(),
    import("open-sse/providers/pricing.js"), import("open-sse/translator/concerns/thinkingUnified.js"), import("open-sse/providers/metadata/reviewed.js"),
  ]);
  const output = Object.create(null);
  const diagnostics = Object.create(null);
  const summary = { models: 0, priced: 0, partial: 0, unknown: 0, operatorOverrides: 0, catalogEstimates: 0, referenceOnly: 0, expiredCatalog: 0 };
  const identities = new Map(nodes.flatMap(node => [[node.id, node.id], ...(node.prefix ? [[node.prefix, node.id]] : [])]));
  const nativeTokens = new Set(registry.flatMap(provider => [provider.id, provider.alias, provider.uiAlias, ...(provider.aliases || [])].filter(Boolean)));
  const nodeById = new Map(nodes.map(node => [node.id, node]));
  const rows = new Map();
  const add = (provider, model) => {
    if (typeof provider !== "string" || !provider || typeof model !== "string" || !model) return;
    const id = nativeTokens.has(provider) ? provider : identities.get(provider) || provider;
    rows.set(JSON.stringify([id, model]), [id, model]);
    return id;
  };
  for (const provider of registry) for (const model of provider.models || []) add(provider.id, model.id);
  // Enumerate keys, not untimed prices that would all be recomputed below.
  for (const [provider, models] of pricingModelGroups(PROVIDER_PRICING, userPricing)) {
    if (!options.diagnostics) output[provider] = Object.create(null);
    for (const model of models) {
      const id = add(provider, model);
      // Keep a saved prefix row editable independently of the resolved node.
      if (!options.diagnostics && id !== provider) output[provider][model] = resolvePricing(userPricing, provider, model, resolveConst);
    }
  }
  for (const row of custom) add(row.providerAlias, row.id);
  for (const connection of connections) {
    add(connection.provider, connection.defaultModel);
    for (const model of connection.providerSpecificData?.customModels || []) {
      add(connection.provider, typeof model === "string" ? model : model?.id);
    }
  }
  // Dynamic discovery need not create a static/custom-model declaration. Keep
  // routes already present in consumption visible in the editor so an operator
  // can supply their exact missing tariff. This read is outside request billing
  // and does not infer rates or rewrite the immutable quote on accepted usage.
  const db = await getAdapter();
  for (const row of db.all("SELECT DISTINCT provider, model FROM usageHistory WHERE provider <> '' AND model <> ''")) {
    add(row.provider, row.model);
  }
  // Raw history can be pruned while daily consumption remains. Read bounded
  // batches of retained summaries; only their model identities enter the view.
  let afterDate = "";
  for (;;) {
    const days = db.all("SELECT dateKey, data FROM usageDaily WHERE dateKey > ? ORDER BY dateKey LIMIT ?",
      [afterDate, USAGE_IDENTITY_DAY_BATCH_SIZE]);
    for (const day of days) {
      const models = parseJson(day.data, {})?.byModel;
      for (const [key, value] of Object.entries(models || {})) {
        const separator = key.lastIndexOf("|");
        add(value?.provider || (separator >= 0 ? key.slice(separator + 1) : ""),
          value?.rawModel || (separator >= 0 ? key.slice(0, separator) : key));
      }
    }
    if (days.length < USAGE_IDENTITY_DAY_BATCH_SIZE) break;
    afterDate = days[days.length - 1].dateKey;
  }
  const timestamp = new Date().toISOString();
  // Subscription comparisons are diagnostic-only. Keep them outside the
  // writable quote, override resolution and effective coverage counts.
  const [references, codex] = options.diagnostics ? await Promise.all([
    subscriptionReferences(true), import("open-sse/config/codexPricing.js"),
  ]) : [];
  const at = { timestamp };
  const hasLiteral = (provider, model) => hasLiteralQuote(PROVIDER_PRICING, provider, model, nodeById.get(provider), at);
  const nativeDefaults = defaultResolver(resolveConst, null, at, getReviewedModelMetadata);
  for (const [provider, model] of rows.values()) {
    const node = nodeById.get(provider);
    const defaultsModel = pricingModelId(provider, model, stripThinkingSuffix, hasLiteral);
    const saved = savedQuote(userPricing, provider, model, defaultsModel);
    const resolveDefaults = node ? defaultResolver(resolveConst, node, at, getReviewedModelMetadata) : nativeDefaults;
    const quote = mergeQuote(resolveDefaults(provider, defaultsModel), saved);
    if (options.diagnostics) {
      const diagnostic = describeConfiguredQuote({ provider, model, quote, saved, defaultsModel, timestamp,
        getReviewedModelMetadata, referenceProvider: getCustomPricingProvider(node?.baseUrl) || provider });
      if (!nodeById.has(provider) && isSubscriptionProvider(provider)) {
        const api = apiReferenceResolver(references, provider, model, timestamp)();
        if (api) diagnostic.apiEquivalent = api;
        if (canonicalizeProviderId(provider) === "codex") {
          const credits = codex.getCodexCreditPricing(provider, model, { timestamp });
          const speed = credits?.provenance.impliedServiceTier;
          if (credits && (!speed || credits.service_tiers[speed])) diagnostic.purchasedCredits = credits;
        }
      }
      if (!diagnostics[provider]) diagnostics[provider] = Object.create(null);
      diagnostics[provider][model] = diagnostic;
      summary.models++;
      summary[diagnostic.status]++;
      if (diagnostic.overriddenFields.length) summary.operatorOverrides++;
      if (diagnostic.source === "catalog-estimate") summary.catalogEstimates++;
      if (diagnostic.catalog?.status === "reference-only") summary.referenceOnly++;
      if (diagnostic.catalog?.status === "expired") summary.expiredCatalog++;
    } else {
      // Provenance belongs to the runtime quote, not the writable PATCH schema.
      const { provenance: _provenance, ...rates } = quote || {};
      (output[provider] ??= Object.create(null))[model] = rates;
    }
  }
  return options.diagnostics ? { generatedAt: timestamp, summary, providers: diagnostics } : output;
}

function describeConfiguredQuote({ provider, model, quote, saved, defaultsModel, timestamp, getReviewedModelMetadata, referenceProvider }) {
  const fields = PRICING_RATE_FIELDS;
  const knownFields = fields.filter(field => Number.isFinite(quote?.[field]) && quote[field] >= 0);
  const overriddenFields = [...fields, "tier", "service_tiers"].filter(field => Object.hasOwn(saved || {}, field));
  const status = knownFields.includes("input") && knownFields.includes("output") ? "priced" : knownFields.length ? "partial" : "unknown";
  let catalogStatus = typeof getModelsDevPricingStatus === "function" ? getModelsDevPricingStatus(referenceProvider, model, { timestamp }) : null;
  if (catalogStatus?.status === "unmapped" && model !== defaultsModel) {
    catalogStatus = getModelsDevPricingStatus(referenceProvider, defaultsModel, { timestamp });
  }
  const published = quote?.provenance?.kind === "published-provider-tariff" ? quote.provenance : null;
  const billing = published ? { kind: "metered", unit: published.unit, currency: published.currency }
    : getReviewedModelMetadata(provider, model)?.billing;
  return {
    status,
    source: overriddenFields.length ? "operator-override" : published ? "provider-tariff" : quote?.provenance?.kind === "models-dev-catalog-estimate" ? "catalog-estimate" : knownFields.length ? "built-in-estimate" : "unpriced",
    knownFields,
    missingFields: fields.filter(field => !knownFields.includes(field)),
    overriddenFields,
    // Diagnostic metadata is read-only and is never accepted by PATCH.
    ...(quote?.provenance ? { provenance: quote.provenance } : {}),
    ...(catalogStatus ? { catalog: { status: catalogStatus.status, eligible: catalogStatus.eligible,
      observedAtUtc: catalogStatus.observedAtUtc, expiresAtUtc: catalogStatus.expiresAtUtc,
      reference: catalogStatus.reference } } : {}),
    ...(billing ? { billing: { kind: billing.kind, unit: billing.unit, currency: billing.currency } } : {}),
  };
}

// Atomic merge inside transaction (per-provider read-modify-write)
export async function updatePricing(pricingData) {
  const db = await getAdapter();
  db.transaction(() => {
    for (const [provider, models] of Object.entries(pricingData)) {
      const row = db.get(`SELECT value FROM kv WHERE scope = 'pricing' AND key = ?`, [provider]);
      const current = row ? (parseJson(row.value, {}) || {}) : {};
      const merged = Object.assign(Object.create(null), current);
      for (const [model, pricing] of Object.entries(models)) {
        merged[model] = pricing;
      }
      db.run(
        `INSERT INTO kv(scope, key, value) VALUES('pricing', ?, ?) ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value`,
        [provider, stringifyJson(merged)]
      );
    }
  });
  invalidatePricingCache();
  return await getSavedPricing();
}

export async function resetPricing(provider, model) {
  if (!provider) return await getSavedPricing();
  const db = await getAdapter();
  db.transaction(() => {
    if (!model) {
      db.run(`DELETE FROM kv WHERE scope = 'pricing' AND key = ?`, [provider]);
      return;
    }
    const row = db.get(`SELECT value FROM kv WHERE scope = 'pricing' AND key = ?`, [provider]);
    const current = row ? (parseJson(row.value, {}) || {}) : {};
    delete current[model];
    if (Object.keys(current).length === 0) {
      db.run(`DELETE FROM kv WHERE scope = 'pricing' AND key = ?`, [provider]);
    } else {
      db.run(
        `INSERT INTO kv(scope, key, value) VALUES('pricing', ?, ?) ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value`,
        [provider, stringifyJson(current)]
      );
    }
  });
  invalidatePricingCache();
  return await getSavedPricing();
}

export async function resetAllPricing() {
  await pricingKv.clear();
  invalidatePricingCache();
  return {};
}
