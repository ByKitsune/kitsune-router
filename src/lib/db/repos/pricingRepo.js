import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { makeKv } from "../helpers/kvStore.js";
import { getScopedCache, readScopeRevision } from "../helpers/scopedCache.js";
import { canonicalizeProviderId, getDeclaredUpstreamModelId, getProviderIdentityTokens } from "open-sse/providers/identity.js";
import { getCustomPricingProvider, PRICING_RATE_FIELDS } from "open-sse/config/pricingConfig.js";
import { getTimeOfUsePricing, parsePricingTimestamp } from "open-sse/config/timeOfUsePricing.js";
import { gatewayQuote } from "open-sse/providers/metadata/gatewayQuote.js";
import { hasModelsDevPricingEstimate, getModelsDevPricingStatus } from "open-sse/providers/metadata/modelsDevPricing.js";
const pricingKv = makeKv("pricing");
const CACHE_TTL_MS = 5000;
const USAGE_IDENTITY_DAY_BATCH_SIZE = 64;

let cache = { value: null, expiresAt: 0, revision: null };

export function invalidatePricingCache() {
  cache = { value: null, expiresAt: 0, revision: null };
}

export async function getSavedPricing() {
  const db = await getAdapter();
  return getScopedCache(db, "savedPricing", { ttlMs: CACHE_TTL_MS }).get(["pricing", "internal", "saved"], ["pricing"], () => pricingKv.getAll());
}

// Shared display/billing merge: choose one saved row, exact token first. Missing
// fields inherit static metadata, not a conflicting row saved under another alias.
function resolvePricing(userPricing, provider, model, resolveConst, defaultsModel = model, recordOverrideProvenance = false) {
  const defaults = resolveConst(provider, defaultsModel);
  for (const token of getProviderIdentityTokens(provider)) {
    if (!Object.hasOwn(userPricing, token)) continue;
    const models = userPricing[token];
    if (models && Object.hasOwn(models, model)) {
      return mergeQuote(defaults, models[model], recordOverrideProvenance);
    }
  }
  return defaults;
}

function mergeQuote(defaults, saved, recordOverrideProvenance = false) {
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
  } else if (recordOverrideProvenance && overriddenFields.length) {
    merged.provenance = { kind: "operator-override", overriddenFields };
    if (["codex-api-equivalent", "claude-api-equivalent"].includes(defaults?.provenance?.kind)) {
      // Preserve the source of inherited fields, including an implied speed
      // tier on historical Codex routes with no recorded delivered tier.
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
    if (saved && Object.hasOwn(saved, "output") && !Object.hasOwn(saved, "reasoning") && !Object.hasOwn(savedTier, "reasoning")
      && defaults?.reasoning === defaults?.output
      && (defaults?.tier?.reasoning == null || defaults.tier.reasoning === defaults.tier.output)) {
      tier.reasoning = tier.output;
    }
    merged.tier = tier;
  }
  if (saved?.service_tiers && typeof saved.service_tiers === "object") {
    const tiers = { ...defaults?.service_tiers };
    for (const [tier, quote] of Object.entries(saved.service_tiers)) {
      tiers[tier] = quote === null ? null : mergeQuote(defaults?.service_tiers?.[tier], quote);
    }
    merged.service_tiers = tiers;
  }
  return merged;
}

export async function getPricing() {
  const db = await getAdapter();
  const revision = readScopeRevision(db, ["pricing", "nodes"]);
  const now = Date.now();
  if (cache.value && cache.expiresAt > now && cache.revision === revision) return cache.value;

  const pendingCache = cache;
  const userPricing = await getSavedPricing();
  const { PROVIDER_PRICING, getPricingForModel: resolveConst } = await import("open-sse/providers/pricing.js");
  // An import or pricing write may have committed while this snapshot loaded.
  if (cache !== pendingCache || readScopeRevision(db, ["pricing", "nodes"]) !== revision) return getPricing();
  const providers = new Set([...Object.keys(PROVIDER_PRICING), ...Object.keys(userPricing)]);
  const entries = [];
  for (const provider of providers) {
    const models = new Set();
    for (const token of getProviderIdentityTokens(provider)) {
      for (const source of [PROVIDER_PRICING, userPricing]) {
        if (Object.hasOwn(source, token)) for (const model of Object.keys(source[token] || {})) models.add(model);
      }
    }
    entries.push([provider, Object.fromEntries([...models].map(model => [
      model, resolvePricing(userPricing, provider, model, resolveConst),
    ]))]);
  }
  const merged = Object.fromEntries(entries);
  cache = { value: merged, expiresAt: now + CACHE_TTL_MS, revision };
  return merged;
}

// One burst of requests can arrive while the same immutable pricing inputs
// are being loaded. Share only the in-flight read, never the final quote:
// the tariff, timestamp, node identity and provenance are per request.
const pendingPricingInputs = new WeakMap();

async function loadPricingInputs(db) {
  const revision = readScopeRevision(db, ["pricing", "nodes"]);
  const [userPricing, { getPricingForModel: resolveConst, PROVIDER_PRICING }, { getReviewedModelMetadata }, { stripThinkingSuffix }] = await Promise.all([
    getSavedPricing(), import("open-sse/providers/pricing.js"), import("open-sse/providers/metadata/reviewed.js"), import("open-sse/translator/concerns/thinkingUnified.js"),
  ]);
  return { revision, userPricing, resolveConst, PROVIDER_PRICING, getReviewedModelMetadata, stripThinkingSuffix };
}

function pricingInputs(db) {
  const pending = pendingPricingInputs.get(db);
  if (pending) return pending;
  const read = loadPricingInputs(db).finally(() => pendingPricingInputs.delete(db));
  pendingPricingInputs.set(db, read);
  return read;
}

export async function getPricingForModel(provider, model, options = {}) {
  if (!model) return null;
  const db = await getAdapter();
  const subscription = options?.recordProvenance && isSubscriptionProvider(provider);
  for (;;) {
    const settingsRevision = subscription && readScopeRevision(db, ["settings"]);
    const { revision, userPricing, resolveConst, PROVIDER_PRICING, getReviewedModelMetadata, stripThinkingSuffix } = await pricingInputs(db);
    let node;
    if (/^(?:openai|anthropic)-compatible-/.test(provider || "")) {
      const { getProviderNodeById } = await import("./nodesRepo.js");
      node = await getProviderNodeById(provider);
    }
    let reference;
    if (subscription) {
      const { getSettings } = await import("./settingsRepo.js");
      const enabled = (await getSettings()).subscriptionApiEstimates === true;
      const references = await subscriptionReferences(enabled);
      if (readScopeRevision(db, ["settings"]) !== settingsRevision) continue;
      // A historical Claude Code catalog entry may carry the public API price.
      // An absent preference must never opt an account into those USD estimates.
      reference = apiReferenceResolver(references, provider, model, options.timestamp);
    }
    if (readScopeRevision(db, ["pricing", "nodes"]) !== revision) continue;
    const quote = resolveModelPricing(userPricing, provider, model,
      reference ?? defaultResolver(resolveConst, node, options, getReviewedModelMetadata), stripThinkingSuffix,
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
    const reviewed = getReviewedModelMetadata?.(product, id);
    const next = reviewed?.billing?.nextRates || reviewed?.billing?.promotion?.nextRates;
    if (!base || !next?.from || options?.timestamp === undefined) return base;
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

function resolveModelPricing(userPricing, provider, model, resolveDefaults, stripThinkingSuffix, hasLiteral, recordOverrideProvenance = false) {
  const base = stripThinkingSuffix(model);
  // A user override on the exact (effort-annotated) id always wins.
  if (hasUserOverride(userPricing, provider, model)) {
    return resolvePricing(userPricing, provider, model, resolveDefaults, hasLiteral(provider, model) ? model : base, recordOverrideProvenance);
  }
  // Usage rows keep the effort-annotated id ("gpt-6.1-sol(xhigh)"); resolving
  // it as-is missed the base model's exact entry and fell through to a broader
  // glob or to null ($0). Price the variant at its base model's rate — which
  // also honors a user override saved on the base id (9router #4635).
  // An independently quoted literal annotated ID is a different product, not
  // a synthetic thinking suffix. Preserve it before considering the base ID.
  if (base === model || hasLiteral(provider, model)) {
    return resolvePricing(userPricing, provider, model, resolveDefaults, model, recordOverrideProvenance);
  }
  return resolvePricing(userPricing, provider, base, resolveDefaults, base, recordOverrideProvenance);
}

// Effective editor rows include configured and consumed custom/native IDs, but public
// references are never persisted as operator overrides. Resolve node identity
// freshly so changing/importing a URL cannot retain another host's quote.
export async function getConfiguredPricing(options = {}) {
  const [{ getProviderNodes }, { getCustomModels }, { getProviderConnections }, { default: registry }] = await Promise.all([
    import("./nodesRepo.js"), import("./aliasRepo.js"), import("./connectionsRepo.js"), import("open-sse/providers/registry/index.js"),
  ]);
  const [defaults, nodes, custom, connections] = await Promise.all([
    getPricing(), getProviderNodes(), getCustomModels(), getProviderConnections(),
  ]);
  const [userPricing, { getPricingForModel: resolveConst, PROVIDER_PRICING }, { stripThinkingSuffix }, { getReviewedModelMetadata }] = await Promise.all([
    getSavedPricing(), import("open-sse/providers/pricing.js"), import("open-sse/translator/concerns/thinkingUnified.js"), import("open-sse/providers/metadata/reviewed.js"),
  ]);
  const output = { ...defaults };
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
  };
  for (const provider of registry) for (const model of provider.models || []) add(provider.id, model.id);
  // Saved-only native models also need the same timestamped resolution as
  // runtime, rather than the untimed getPricing() compatibility snapshot.
  for (const [provider, models] of Object.entries(defaults)) {
    for (const model of Object.keys(models || {})) add(provider, model);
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
  const copiedProviders = new Set();
  for (const [provider, model] of rows.values()) {
    const quote = resolveModelPricing(userPricing, provider, model,
      defaultResolver(resolveConst, nodeById.get(provider), { timestamp }, getReviewedModelMetadata), stripThinkingSuffix,
      (product, id) => hasLiteralQuote(PROVIDER_PRICING, product, id, nodeById.get(product), { timestamp }));
    if (!copiedProviders.has(provider)) { output[provider] = Object.assign(Object.create(null), output[provider]); copiedProviders.add(provider); }
    // The established pricing API exposes writable rate fields. Provenance is
    // retained in the runtime/usage quote, not inserted into the PATCH schema.
    const { provenance: _provenance, ...rates } = quote || {};
    output[provider][model] = rates;
    if (options.diagnostics) {
      const diagnostic = describeConfiguredQuote({ provider, model, quote, userPricing, stripThinkingSuffix,
        hasLiteral: (product, id) => hasLiteralQuote(PROVIDER_PRICING, product, id, nodeById.get(product), { timestamp }),
        timestamp, getReviewedModelMetadata, referenceProvider: getCustomPricingProvider(nodeById.get(provider)?.baseUrl) || provider });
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
    }
  }
  return options.diagnostics ? { generatedAt: timestamp, summary, providers: diagnostics } : output;
}

function describeConfiguredQuote({ provider, model, quote, userPricing, stripThinkingSuffix, hasLiteral, timestamp, getReviewedModelMetadata, referenceProvider }) {
  const fields = PRICING_RATE_FIELDS;
  const knownFields = fields.filter(field => Number.isFinite(quote?.[field]) && quote[field] >= 0);
  const base = stripThinkingSuffix(model);
  const savedModel = hasUserOverride(userPricing, provider, model) || hasLiteral(provider, model) ? model : base;
  let saved;
  for (const token of getProviderIdentityTokens(provider)) {
    if (Object.hasOwn(userPricing[token] || {}, savedModel)) { saved = userPricing[token][savedModel]; break; }
  }
  const overriddenFields = [...fields, "tier", "service_tiers"].filter(field => Object.hasOwn(saved || {}, field));
  const status = knownFields.includes("input") && knownFields.includes("output") ? "priced" : knownFields.length ? "partial" : "unknown";
  let catalogStatus = typeof getModelsDevPricingStatus === "function" ? getModelsDevPricingStatus(referenceProvider, model, { timestamp }) : null;
  if (catalogStatus?.status === "unmapped" && model !== base && !hasLiteral(provider, model)) {
    catalogStatus = getModelsDevPricingStatus(referenceProvider, base, { timestamp });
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

function hasUserOverride(userPricing, provider, model) {
  for (const token of getProviderIdentityTokens(provider)) {
    if (!Object.hasOwn(userPricing, token)) continue;
    const models = userPricing[token];
    if (models && Object.hasOwn(models, model)) return true;
  }
  return false;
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
