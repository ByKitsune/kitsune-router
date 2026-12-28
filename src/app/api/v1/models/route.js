import { PROVIDER_MODELS, PROVIDER_ID_TO_ALIAS, getModelsByProviderId, isAdvertisedModel } from "@/shared/constants/models";
import {
  AI_PROVIDERS,
  getProviderAlias,
  isAnthropicCompatibleProvider,
  isOpenAICompatibleProvider,
  isCustomEmbeddingProvider,
} from "@/shared/constants/providers";
import { getProviderConnectionById, getProviderConnections, getCombos, getCustomModels, getModelAliases, getProviderNodes } from "@/lib/localDb";
import { selectCatalogAccount } from "@/sse/services/catalogAccount.js";
import { catalogAllowed, catalogDenial, rejectCatalogAccess } from "open-sse/services/catalogAccess.js";
import { requiresOfficialAgent } from "open-sse/services/antigravityAccess.js";
import { providerAccessDetails } from "open-sse/services/providerAccess.js";
import { getDisabledModels } from "@/lib/disabledModelsDb";
import { getDbImportGeneration } from "@/lib/db/helpers/importGeneration.js";
import { providerPrefixError } from "@/shared/utils/providerNodePrefix";
import { MODEL_LIMIT_FIELDS } from "@/shared/utils/providerCustomModels.js";
import { createDisabledModelMatcher, disabledModelIdsByProvider } from "@/shared/utils/disabledModels.js";
import { admissionModel, hasAccountModelAllowlist } from "@/shared/utils/enabledModels.js";
import { parseSuffix } from "open-sse/translator/concerns/thinkingUnified.js";
import { catalogSelector } from "@/shared/utils/catalogSelector.js";
import { stripModelContextMarker } from "open-sse/utils/modelMarkers.js";
import { readKimchiToken } from "open-sse/config/kimchiConfig.js";
import { COMMANDCODE_MAX_OUTPUT_TOKENS } from "open-sse/config/runtimeConfig.js";
import { resolveKiroModels } from "open-sse/services/kiroModels.js";
import { resolveKimchiModels } from "open-sse/services/kimchiModels.js";
import { resolveQoderModels } from "open-sse/services/qoderModels.js";
import { resolveCopilotModels } from "open-sse/services/copilotModels.js";
import { resolveClinepassModels } from "open-sse/services/clinepassModels.js";
import { resolveGrokCliModels } from "open-sse/services/grokCliModels.js";
import { resolveCursorModels } from "open-sse/services/cursorModels.js";
import { resolveCodexModels } from "open-sse/services/codexModels.js";
import { resolveGoogleOAuthModels } from "open-sse/services/googleOAuthModels.js";
import { resolveZedModels } from "open-sse/shared/zedAuth.js";
import { deriveModelsUrl, fetchProviderLiveModels } from "@/shared/utils/providerLiveModels";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { capabilitiesFromServiceKind, DEFAULT_CAPABILITIES, withDeclaredCapabilities } from "open-sse/providers/capabilities.js";
import { canonicalizeProviderId as resolveProviderAlias, PROVIDER_IDENTITIES } from "open-sse/providers/identity.js";
import { applyReviewedCapabilities, getReviewedModelMetadata } from "open-sse/providers/metadata/reviewed.js";
import { getPublicModelMetadata } from "@/lib/modelCatalog/publicMetadata.js";
import { inferModelKind } from "open-sse/providers/models/schema.js";
import { isModelRetired } from "open-sse/providers/modelLifecycle.js";
import { API_CORS_HEADERS } from "@/shared/utils/cors.js";
import { getComboTokenLimits, isComboFullyRetired, memberId, visitComboRoutes } from "./comboLimits.js";
import { declarationForKind, indexDeclaration, unlisted } from "./modelDeclarations.js";
import { activeProviderConnections, addEnabledModels, stripRoutingPrefix, validThinkingLevels } from "./providerScope.js";
import { chatReference, projectChatFacts } from "./chatFacts.js";
import { captureModelsRead, getCurrentModelsResponse, getModelsCacheControl } from "@/lib/modelsResponseCache.js";
import { waitForProbe } from "@/lib/network/probeResponse.js";
import { errorResponse } from "open-sse/utils/error.js";

// Per-provider live model resolvers. Each receives a connection record and
// returns { models: [{ id, name? }, ...] } | null on failure.
// Adding a provider here makes /v1/models prefer the live catalog for it.
const LIVE_MODEL_RESOLVERS = {
  kimi: async (conn, proxyOptions, scope) => {
    const credential = conn.apiKey || conn.accessToken;
    if (!credential) return null;
    const models = await fetchProviderLiveModels("kimi", credential, { ...scope, connection: conn, proxyOptions, allowEmptyCatalog: true });
    return models ? { models, complete: true } : null;
  },
  codex: (conn, proxyOptions, scope) => resolveCodexModels(conn, { ...scope, proxyOptions }),
  "gemini-cli": (conn, proxyOptions, scope) => resolveGoogleOAuthModels("gemini-cli", conn, { ...scope, proxyOptions }),
  antigravity: (conn, proxyOptions, scope) => resolveGoogleOAuthModels("antigravity", conn, { ...scope, proxyOptions }),
  claude: async (conn, proxyOptions, scope) => {
    const proof = conn.apiKey || conn.accessToken;
    const models = await fetchProviderLiveModels("claude", proof, {
      ...scope, connection: conn,
      authProfile: conn.apiKey ? undefined : "oauth",
      proxyOptions,
    });
    return models?.length ? { models } : null;
  },
  // Public discovery can record a verified denial but cannot rotate a grant.
  kiro: (conn, proxyOptions, scope) => resolveKiroModels(conn, { ...scope, proxyOptions, allowRefresh: false }),
  qoder: async (conn, proxyOptions) => {
    const result = await resolveQoderModels({
      id: conn.id,
      apiKey: conn.apiKey,
      accessToken: conn.accessToken,
      refreshToken: conn.refreshToken,
      email: conn.email,
      displayName: conn.displayName,
      providerSpecificData: conn.providerSpecificData || {}
    }, { proxyOptions });
    if (!result?.models?.length) return null;
    // The resolver's convenience flags default missing values to false. Only
    // a real boolean on this exact key should override the capability table.
    for (const model of result.models) {
      const native = result.rawConfigs?.get(model.id);
      if (typeof native?.is_vl === "boolean") (model.capabilities ??= {}).vision = native.is_vl;
      if (typeof native?.is_reasoning === "boolean") (model.capabilities ??= {}).reasoning = native.is_reasoning;
    }
    return { models: result.models };
  },
  kimchi: async (conn, proxyOptions) => {
    const result = await resolveKimchiModels({
      accessToken: conn.accessToken,
      apiKey: conn.apiKey,
      providerSpecificData: conn.providerSpecificData || {}
    }, { log: console, proxyOptions });
    return result?.models?.length ? { models: result.models } : null;
  },
  github: (conn, proxyOptions) => resolveCopilotModels(conn, { proxyOptions, allowRefresh: false }),
  clinepass: async (conn, proxyOptions) => {
    const result = await resolveClinepassModels({
      accessToken: conn.accessToken,
      apiKey: conn.apiKey,
    }, { proxyOptions });
    return result?.models?.length ? { models: result.models } : null;
  },
  "grok-cli": async (conn, proxyOptions, scope) => {
    const result = await resolveGrokCliModels({
      ...conn,
      connectionId: conn.id,
    }, {
      ...scope, log: console,
      proxyOptions,
      allowRefresh: false,
    });
    return result?.models?.length || result?.complete === true ? result : null;
  },
  cursor: async (conn, proxyOptions) => {
    const result = await resolveCursorModels({
      id: conn.id,
      accessToken: conn.accessToken,
      providerSpecificData: conn.providerSpecificData || {},
    }, { log: console, proxyOptions });
    return result?.models?.length ? { models: result.models } : null;
  },
  zed: async (conn, proxyOptions) => {
    const result = await resolveZedModels({
      accessToken: conn.accessToken,
      providerSpecificData: conn.providerSpecificData || {},
    }, { proxyOptions });
    if (!result?.models?.length) return null;
    return {
      models: result.models
        .filter((m) => !m.isDisabled)
        .map((m) => ({
          ...m,
          capabilities: {
            ...(typeof m.supportsTools === "boolean" ? { tools: m.supportsTools } : {}),
            ...(typeof m.supportsImages === "boolean" ? { vision: m.supportsImages } : {}),
            ...(typeof m.supportsThinking === "boolean" ? { reasoning: m.supportsThinking } : {}),
            ...m.capabilities,
          },
        })),
    };
  },
};

// Choose once, before resolving any proxy or issuing any catalog request.
// A restricted credential cannot stand in for an unrestricted sibling.
function catalogConnection(providerId, group, resolver) {
  return group?.unrestricted?.find(connection => {
    if (!resolver) return connection.apiKey;
    switch (providerId) {
      case "github": return connection.providerSpecificData?.copilotToken || connection.accessToken;
      case "cursor": return connection.accessToken && connection.providerSpecificData?.machineId;
      case "kimchi": return readKimchiToken(connection);
      case "kimi": case "claude": case "qoder": case "clinepass": return connection.apiKey || connection.accessToken;
      default: return connection.accessToken;
    }
  });
}

// The public list, kind and single-model routes can run in different Next
// bundles. Bound their aggregate I/O, not just the fanout of one rebuild.
const CATALOG_CONCURRENCY = 4;
const MAX_LIVE_BUILDERS = 16;
const catalogPool = globalThis[Symbol.for("kitsunerouter.models.discovery")] ||= {
  active: 0, builders: 0, waiting: [],
};

// A stale registration or confirmed refusal is not an ordinary transport miss:
// neither aliases nor offline suggestions may republish the failed account.
const unavailable = Symbol("catalog unavailable");

async function readLiveCatalog({ providerId, connection, resolver, providerModels, account, attempt }, generation) {
  if (catalogPool.active < CATALOG_CONCURRENCY) catalogPool.active++;
  else await new Promise(resolve => catalogPool.waiting.push(resolve));

  try {
    // A queued account must never be combined with a replacement database's
    // proxy policy. A failed proxy lookup must not retry via direct transport.
    if (generation !== getDbImportGeneration() || !await account.isCurrent()) return unavailable;
    const proxyOptions = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
    if (generation !== getDbImportGeneration() || !await account.isCurrent()) return unavailable;

    if (resolver) {
      const live = await resolver(connection, proxyOptions, account.options);
      if (!await account.isCurrent()) return unavailable;
      if (live?.accountPolicyDenied) rejectCatalogAccess(providerAccessDetails(live.policyReason, providerId));
      // Only an explicitly complete empty catalog hides every static candidate.
      if (!Array.isArray(live?.models) || (!live.models.length && live.complete !== true)) return null;
      return { models: live.models, replace: true, incomplete: live.complete === false };
    }

    // A complete API-key catalog supersedes offline additions, but not curated
    // seeds for service kinds the provider does not enumerate.
    const dropFallback = providerModels.some(model => model.catalogFallback);
    const models = await fetchProviderLiveModels(providerId, connection.apiKey, {
      ...account.options, connection, proxyOptions, allowEmptyCatalog: true,
    });
    if (!await account.isCurrent()) return unavailable;
    return Array.isArray(models) ? { models, dropFallback } : null;
  } catch (error) {
    const decision = catalogDenial(error);
    if (decision) {
      if (attempt) (attempt.deniedProviders ??= new Set()).add(providerId);
      await account.record(decision);
      return unavailable;
    }
    console.log(`Live model fetch failed for ${providerId}`);
    return await account.isCurrent() ? null : unavailable;
  } finally {
    const next = catalogPool.waiting.shift();
    if (next) next();
    else catalogPool.active--;
  }
}

// Read ahead by at most two waves, even when the first provider stalls. Only
// the ordered consumer projects rows, so completion order cannot win a prefix
// collision, reorder aliases or overwrite combo metadata.
async function visitCatalogs(providers, generation, visit) {
  const ahead = providers.values();
  const pending = [];
  let admitted = false;
  const prefetch = () => {
    while (pending.length < 2 * CATALOG_CONCURRENCY) {
      const { value, done } = ahead.next();
      if (done) break;
      if (!value.connection) continue;
      if (!admitted) {
        // Bound waiters across concurrent uncached lookups. Do not publish a
        // partial, static-only catalog as if a saturated rebuild succeeded.
        if (catalogPool.builders >= MAX_LIVE_BUILDERS) throw new Error("Model discovery capacity exceeded");
        catalogPool.builders++;
        admitted = true;
      }
      pending.push(readLiveCatalog(value, generation));
    }
  };

  try {
    prefetch();
    for (const provider of providers.values()) {
      const live = provider.connection ? await pending.shift() : null;
      if (generation !== getDbImportGeneration()) throw new Error("Database imported during model discovery");
      if (provider.connection) prefetch();
      visit(provider, live);
    }
  } finally {
    if (pending.length) await Promise.allSettled(pending);
    if (admitted) catalogPool.builders--;
  }
}

// LLM kind sentinel — combos/models with no explicit kind default to LLM
const LLM_KIND = "llm";

// Map per-model `type` field (in PROVIDER_MODELS) to service kind.
// Models without `type` are treated as LLM.
// For dynamic/unknown model IDs (compatible providers, alias map, custom models)
// fall back to provider-level kind matching when per-model type is unavailable.
function inferKindFromUnknownModelId(modelId) {
  return inferModelKind({ id: modelId }) || LLM_KIND;
}

// Provider matches kindFilter when its serviceKinds intersect the requested kinds.
// LLM is the default kind for providers missing serviceKinds.
function providerMatchesKinds(providerId, kindFilter) {
  if (isCustomEmbeddingProvider(providerId)) return kindFilter.includes("embedding");
  if (isOpenAICompatibleProvider(providerId) && kindFilter.includes("embedding")) return true;
  const provider = AI_PROVIDERS[providerId];
  const kinds = Array.isArray(provider?.serviceKinds) && provider.serviceKinds.length > 0
    ? provider.serviceKinds
    : [LLM_KIND];
  return kindFilter.some((k) => kinds.includes(k));
}

// Combo matches kindFilter when its `kind` field is in the list.
// Combos with no kind are treated as LLM.
function comboMatchesKinds(combo, kindFilter) {
  const kind = combo?.kind || LLM_KIND;
  return kindFilter.includes(kind);
}

// Known typed catalog fields only; absent values must not erase capability floors.
function modelMetadata(row, live = false) {
  if (!row) return null;
  const caps = {};
  const inputs = row.architecture?.input_modalities ?? row.input_modalities;
  if (Array.isArray(inputs) && inputs.length && inputs.every(value => typeof value === "string")) {
    if (inputs.includes("image")) caps.vision = true;
    else if (inputs.includes("text")) caps.vision = false;
    if (inputs.includes("audio")) caps.audioInput = true;
    if (inputs.includes("video")) caps.videoInput = true;
    if (inputs.includes("pdf")) caps.pdf = true;
  }
  const contextWindow = row.contextWindow ?? row.context_window
    ?? (row.contextLengthEstimated === true ? undefined : row.contextLength ?? row.context_length);
  const maxInput = row.maxInput ?? row.maxInputTokens ?? row.max_input_tokens;
  const maxOutput = row.maxOutput ?? row.maxOutputTokens ?? row.max_completion_tokens ?? row.max_output_tokens;
  if (Number.isSafeInteger(contextWindow) && contextWindow > 0) caps.contextWindow = contextWindow;
  if (Number.isSafeInteger(maxInput) && maxInput > 0) caps.maxInput = maxInput;
  if (Number.isSafeInteger(maxOutput) && maxOutput > 0) caps.maxOutput = maxOutput;
  if (!live) return { ...caps, ...row.capabilities, ...row.caps };
  // Provider capability bags can also contain account or transport details.
  // Only public typed facts may enter the shared catalog and passive lookups.
  for (const fields of [row.capabilities, row.caps]) {
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) continue;
    for (const { key, aliases } of MODEL_LIMIT_FIELDS) {
      if (Object.hasOwn(fields, key)) continue;
      for (const alias of aliases) {
        if (row.contextLengthEstimated === true && (alias === "contextLength" || alias === "context_length")) continue;
        const value = fields[alias];
        if (value === null || (Number.isSafeInteger(value) && value > 0)) {
          caps[key] = value;
          break;
        }
      }
    }
    for (const [key, value] of Object.entries(fields)) {
      if (typeof value === "boolean" && (typeof DEFAULT_CAPABILITIES[key] === "boolean"
        || key === "structuredOutput" || key === "temperature" || key === "forcedToolChoice"
        || key === "thinking" || key === "agentic")) caps[key] = value;
      else if ((key === "contextWindow" || key === "maxInput" || key === "maxOutput")
        && (value === null || (Number.isSafeInteger(value) && value > 0))) caps[key] = value;
      else if (key === "thinkingEfforts" && validThinkingLevels(value)) caps.thinkingEfforts = value;
      else if (key === "fixedThinkingEffort" && validThinkingLevels([value])) caps.fixedThinkingEffort = value;
      else if (key === "thinkingRange" && Number.isSafeInteger(value?.min) && value.min >= 0
        && Number.isSafeInteger(value.max) && value.max >= value.min) caps.thinkingRange = { min: value.min, max: value.max };
    }
  }
  return caps;
}

function indexModelRow(index, row, staticRows) {
  if (!row?.id) return;
  let kinds = index.get(row.id);
  if (!kinds) index.set(row.id, kinds = new Map());
  const knownKinds = staticRows?.get(row.id);
  const kind = row.kind || row.type || inferModelKind(row)
    || (knownKinds?.size === 1 ? knownKinds.keys().next().value : LLM_KIND);
  kinds.set(kind, row);
}

function indexModelRows(rows, staticRows) {
  const index = new Map();
  for (const row of rows) indexModelRow(index, row, staticRows);
  return index;
}

function addWebRoutes(addModel, kindFilter, provider, alias, isDisabled) {
  if (kindFilter.includes("webSearch") && (provider?.searchConfig || provider?.searchViaChat) && !isDisabled("search")) {
    addModel({ id: `${alias}/search`, object: "model", kind: "webSearch", owned_by: alias });
  }
  if (kindFilter.includes("webFetch") && provider?.fetchConfig && !isDisabled("fetch")) {
    addModel({ id: `${alias}/fetch`, object: "model", kind: "webFetch", owned_by: alias });
  }
}

// Dispatch declarations and alias targets once in configuration order. A
// canonical ID and an advertised prefix can both refer to the same provider.
function indexOverlays(providers, customModels, modelAliases) {
  const targets = Object.values(modelAliases || {});
  if (!customModels.length && !targets.length) return;
  const byPrefix = new Map();
  for (const provider of providers.values()) {
    const { providerId, staticAlias, outputAlias } = provider;
    const prefixes = new Set([providerId, staticAlias, outputAlias]);
    // Existing connection labels can contain a namespace. Look up alias
    // targets by their first segment, then check the exact full prefix.
    const slash = outputAlias.indexOf("/");
    if (slash >= 0) prefixes.add(outputAlias.slice(0, slash));
    for (const prefix of prefixes) {
      let matches = byPrefix.get(prefix);
      if (!matches) byPrefix.set(prefix, matches = []);
      matches.push(provider);
    }
  }
  for (const row of customModels) {
    if (typeof row?.id !== "string" || !row.id.trim()) continue;
    const canonical = providers.get(resolveProviderAlias(row.providerAlias));
    if (canonical) indexDeclaration(canonical.customRows, row, canonical);
    if (Object.hasOwn(PROVIDER_IDENTITIES, row.providerAlias)) continue;
    for (const provider of byPrefix.get(row.providerAlias) || []) {
      if (provider !== canonical && provider.outputAlias === row.providerAlias) indexDeclaration(provider.customRows, row, provider);
    }
  }
  for (const value of targets) {
    const target = memberId(value);
    const slash = target.indexOf("/");
    if (slash < 1 || slash === target.length - 1) continue;
    const prefix = target.slice(0, slash);
    const canonical = providers.get(resolveProviderAlias(prefix));
    if (canonical) canonical.aliasModelIds.push(target.slice(slash + 1));
    for (const provider of byPrefix.get(prefix) || []) {
      if (provider === canonical || Object.hasOwn(PROVIDER_IDENTITIES, prefix)) continue;
      const id = stripRoutingPrefix(target, provider);
      if (id?.trim()) provider.aliasModelIds.push(id);
    }
  }
}

/**
 * Build OpenAI-format models list filtered by service kinds.
 * @param {string[]} kindFilter - List of service kinds to include (e.g. ["llm"], ["webSearch","webFetch"]).
 */
export async function buildModelsList(kindFilter, now = Date.now(), requestedId = null, attempt) {
  // A failed configuration read must not publish or cache an unfiltered list.
  // Only upstream metadata is optional, after a provider has been selected.
  const selection = {};
  const generation = getDbImportGeneration();
  const connections = await getProviderConnections({}, selection);
  const uncached = requestedId || !kindFilter.includes(LLM_KIND);
  const current = uncached && selection.isCurrent && await captureModelsRead(selection, now);
  const rows = await listModelsFromState(kindFilter, {
    generation, now, requestedId, selection, attempt, connections,
    combos: await getCombos(),
    customModels: await getCustomModels(),
    modelAliases: await getModelAliases(),
    disabledByAlias: await getDisabledModels(),
  });
  if (current && !current()) throw Object.assign(new Error("Model selection changed"), { code: "MODEL_DISCOVERY_CHANGED" });
  return rows;
}

// Only the explicit inventory export projects all providers. It never loads
// persisted credentials, aliases or operator data.
export function buildStaticModelsList(kindFilter) {
  return listModelsFromState(kindFilter, {
    inventory: true, connections: [], combos: [], customModels: [], modelAliases: {}, disabledByAlias: {},
  });
}

async function listModelsFromState(kindFilter, {
  connections, inventory = false, combos, customModels, modelAliases, disabledByAlias, selection, attempt,
  now = Date.now(), generation = getDbImportGeneration(), requestedId = null,
}) {
  const activeConnectionByProvider = activeProviderConnections(connections, now);
  const hasNodes = connections.some(conn => conn.isActive !== false &&
    (isOpenAICompatibleProvider(conn.provider) || isAnthropicCompatibleProvider(conn.provider) || isCustomEmbeddingProvider(conn.provider)));
  const providerNodes = hasNodes ? await getProviderNodes() : [];
  const nodesByProvider = new Map(providerNodes.map((node) => [node.id, node]));
  const ambiguous = new Set();
  const prefixOwner = new Map();
  const reserve = (id, prefix) => {
    if (!prefix) return;
    if (prefixOwner.has(prefix) && prefixOwner.get(prefix) !== id) ambiguous.add(prefix);
    else prefixOwner.set(prefix, id);
  };
  for (const node of providerNodes) {
    reserve(node.id, node.id);
    reserve(node.id, node.prefix);
  }
  for (const [id, group] of activeConnectionByProvider) {
    if (!nodesByProvider.has(id)) reserve(id, group?.primary.providerSpecificData?.prefix);
  }
  const providerByPrefix = new Map();
  const advertisedPrefix = new Map();
  for (const [id, group] of activeConnectionByProvider) {
    const prefix = nodesByProvider.get(id)?.prefix || group?.primary.providerSpecificData?.prefix;
    if (typeof prefix !== "string" || !prefix) continue;
    // The built-in always wins routing. Advertise the stable node ID instead
    // of sending a user of an old, conflicting prefix to the wrong provider.
    const compatible = isOpenAICompatibleProvider(id) || isAnthropicCompatibleProvider(id) || isCustomEmbeddingProvider(id);
    const label = compatible && (ambiguous.has(prefix) || prefix !== prefix.trim() || providerPrefixError(prefix)) ? id : prefix;
    advertisedPrefix.set(id, label);
    if (!Object.hasOwn(PROVIDER_IDENTITIES, label) && !providerByPrefix.has(label)) providerByPrefix.set(label, id);
  }
  const resolveComboProvider = (prefix) => Object.hasOwn(PROVIDER_IDENTITIES, prefix)
    ? resolveProviderAlias(prefix) : providerByPrefix.get(prefix) || resolveProviderAlias(prefix);
  const combosByName = new Map(combos.map((combo) => [combo.name, combo]));
  const retirementContext = {
    combosByName, modelAliases,
    isRetired(member, kind) {
      const slash = member.indexOf("/");
      return isModelRetired(resolveComboProvider(member.slice(0, slash)), member.slice(slash + 1), now, kind);
    },
  };

  const models = [];
  const seenModelIds = new Set();
  const addModel = model => {
    if (!model.id || seenModelIds.has(model.id)) return;
    seenModelIds.add(model.id);
    models.push(model);
  };
  const llmCombos = [];
  const retirementLevels = [];
  const directLookup = requestedId?.includes("/");
  const comboProviders = requestedId && !directLookup ? new Map() : null;

  // Combos first (filtered by kind). Web combos expose `kind` so AI knows search vs fetch.
  for (const combo of combos) {
    if ((requestedId && combo.name !== requestedId) || !comboMatchesKinds(combo, kindFilter)
      || isComboFullyRetired(combo, retirementContext, retirementLevels)) continue;
    const entry = {
      id: combo.name,
      object: "model",
      owned_by: "combo",
    };
    if (combo.kind === "webSearch" || combo.kind === "webFetch") {
      entry.kind = combo.kind;
    }
    if (!combo.kind || combo.kind === LLM_KIND) {
      llmCombos.push({ combo, entry });
      if (comboProviders) visitComboRoutes(combo, retirementContext, route => {
        const slash = route.indexOf("/");
        const provider = resolveComboProvider(route.slice(0, slash));
        let seats = comboProviders.get(provider);
        if (!seats) comboProviders.set(provider, seats = []);
        seats.push(route.slice(slash + 1));
      });
    }
    addModel(entry);
  }

  if (inventory) {
    for (const alias of Object.keys(PROVIDER_MODELS)) activeConnectionByProvider.set(resolveProviderAlias(alias), null);
  }
  const providers = new Map();
  for (const [providerId, group] of activeConnectionByProvider) {
    if (attempt?.deniedProviders?.has(providerId) || (comboProviders && !comboProviders.has(providerId))) continue;
    if (!providerMatchesKinds(providerId, kindFilter) && !(kindFilter.includes("imageToText") && providerMatchesKinds(providerId, [LLM_KIND]))) continue;

    const staticAlias = PROVIDER_ID_TO_ALIAS[providerId] || providerId;
    const outputAlias = (
      advertisedPrefix.get(providerId)
      || (inventory ? staticAlias : getProviderAlias(providerId))
      || staticAlias
    ).trim();
    const requestedModel = directLookup && stripRoutingPrefix(requestedId, { providerId, outputAlias });
    if (directLookup && !requestedModel) continue;
    const isDisabled = createDisabledModelMatcher(providerId, disabledModelIdsByProvider(disabledByAlias, providerId, staticAlias, outputAlias));
    // A disabled provider or selector must not trigger a probe or refresh.
    if (isDisabled("*") || (requestedModel && isDisabled(requestedModel))) continue;
    if (comboProviders && !comboProviders.get(providerId).some(id =>
      id && !isDisabled(id) && !isDisabled(admissionModel(providerId, id)) && !isModelRetired(providerId, id, now, LLM_KIND))) continue;
    const compatible = isOpenAICompatibleProvider(providerId) || isAnthropicCompatibleProvider(providerId);
    const resolver = LIVE_MODEL_RESOLVERS[providerId];
    const connection = !attempt?.passive && !compatible && catalogConnection(providerId, group, resolver);
    const account = connection && selectCatalogAccount(connection, { selection, read: id => getProviderConnectionById(id) });
    providers.set(providerId, {
      providerId, outputAlias, staticAlias, isDisabled, group, requestedModel, compatible, resolver, connection, account, attempt,
      apiType: nodesByProvider.get(providerId)?.apiType ?? group?.primary.providerSpecificData?.apiType,
      providerModels: getModelsByProviderId(providerId), customRows: new Map(), aliasModelIds: [],
    });
  }

  const catalogModels = llmCombos.length ? new Map() : null;
  indexOverlays(providers, customModels, modelAliases);
  await visitCatalogs(providers, generation, (provider, live) => {
    const { providerId, outputAlias, isDisabled, group, requestedModel, compatible, providerModels, customRows, aliasModelIds } = provider;
    if (live === unavailable || (group && !catalogAllowed(group.primary, providerId))) {
      providers.delete(providerId);
      return;
    }
    // An unavailable live source cannot establish a definitive negative for
    // a dynamic ID. Known fallback models remain usable during an outage.
    const staticRows = indexModelRows(providerModels);
    if (attempt && requestedModel && provider.connection && (!live || live.incomplete)
      && !staticRows.has(requestedModel) && !customRows.has(requestedModel)
      && (provider.resolver || deriveModelsUrl(providerId))) attempt.incomplete = true;
    const providerInfo = AI_PROVIDERS[providerId];
    // Ollama and no-auth speech candidates are not always in the general
    // table. Use the same index to keep their kind and deduplicate by ID.
    if (providerInfo?.noAuth || providerId === "ollama-local") {
      for (const row of providerInfo?.ttsConfig?.models || []) {
        if (!staticRows.has(row.id)) indexModelRow(staticRows, { ...row, kind: "tts" });
      }
    }
    const liveRows = live ? indexModelRows(live.models, staticRows) : null;
    const mergedModelIds = new Set();
    if (liveRows) {
      // Cloud Code's object keys have no display priority. Keep slots stable
      // across refreshes without reordering provider-ranked model arrays.
      const ids = providerId === "antigravity" || providerId === "gemini-cli"
        ? [...liveRows.keys()].sort() : liveRows.keys();
      for (const id of ids) if (typeof id === "string" && id.trim()) mergedModelIds.add(id);
    }
    const unrestricted = !group || !!group.unrestricted;
    if (unrestricted && !compatible && !live?.replace) {
      if (live?.dropFallback) {
        for (const row of providerModels) if (!row.catalogFallback) mergedModelIds.add(row.id);
      } else {
        for (const id of staticRows.keys()) mergedModelIds.add(id);
      }
    }
    // An authoritative live result (even empty) covers only its own account.
    const strict = hasAccountModelAllowlist(providerId);
    if (group?.selections) addEnabledModels(mergedModelIds, group.selections,
      id => staticRows.has(id) || (!strict && (liveRows?.has(id) || customRows.has(id))), provider);
    if (!unrestricted && strict) {
      provider.allowed = mergedModelIds;
    } else {
      for (const id of customRows.keys()) mergedModelIds.add(id);
      for (const id of aliasModelIds) {
        const target = admissionModel(providerId, id);
        const modelId = catalogSelector(target, value => mergedModelIds.has(value) || staticRows.has(value));
        if (modelId) mergedModelIds.add(modelId);
      }
    }

    for (const modelId of mergedModelIds) {
      if (requestedModel && modelId !== requestedModel) continue;
      const registered = staticRows.get(modelId);
      const discovered = liveRows?.get(modelId);
      const custom = customRows.get(modelId);
      const kinds = new Set(registered?.keys());
      if (discovered) for (const kind of discovered.keys()) kinds.add(kind);
      if (custom) for (const kind of custom.keys()) kinds.add(kind);
      if (!kinds.size) kinds.add(isCustomEmbeddingProvider(providerId) ? "embedding" : inferKindFromUnknownModelId(modelId));
      let kind;
      for (const candidate of kinds) {
        // A cold lookup requests all services to identify a bare combo. Its
        // chat seats must still use chat facts, not a same-ID media sibling.
        if (comboProviders && candidate !== LLM_KIND && candidate !== "imageToText") continue;
        if (!kindFilter.includes(candidate)
          && !(candidate === "imageToText" && kindFilter.includes(LLM_KIND))
          && !(candidate === LLM_KIND && kindFilter.includes("imageToText"))) continue;
        // With one kind, isAdvertisedModel already checks retirement. For a
        // multi-kind ID, a retired candidate must not mask the next kind.
        if (kinds.size > 1 && isModelRetired(providerId, modelId, now, candidate)) continue;
        // A cold all-kind lookup must agree with the warm Chat response,
        // even if a same-ID embedding declaration was stored first.
        if (!kind || candidate === LLM_KIND || candidate === "imageToText") kind = candidate;
        if (!requestedModel || kind === LLM_KIND || kind === "imageToText") break;
      }
      if (!kind && catalogModels && !kinds.has(LLM_KIND) && !kinds.has("imageToText")) {
        catalogModels.set(`${providerId}/${modelId}`, null);
      }
      if (!kind || isDisabled(modelId)) continue;
      const allowAsLlm = kind === "imageToText" && kindFilter.includes(LLM_KIND);

      // Do not advertise a model its own registry entry marks deprecated.
      // Without this the flag was UI-only and the id still reached clients (e.g.
      // deepseek/deepseek-v4-flash, a compatibility alias). A custom declaration
      // may expose a deprecated model up to its verified shutdown.
      const customRow = declarationForKind(custom, kind);
      const staticRow = registered?.get(kind);
      const liveRow = discovered?.get(kind);
      if (customRow) {
        if (kinds.size === 1 && isModelRetired(providerId, modelId, now, kind)) continue;
      } else if (!isAdvertisedModel(providerId, liveRow || staticRow || { id: modelId }, now, kind)) continue;

      // Unlisted models and prefix collisions can still supply a combo's
      // token limits, but need no public capability/price projection.
      const id = `${outputAlias}/${modelId}`;
      const visible = !comboProviders && !unlisted(customRow) && !seenModelIds.has(id);
      const comboMember = catalogModels && (kind === LLM_KIND || allowAsLlm);
      if (!visible && !comboMember) continue;
      const model = { id, object: "model", owned_by: outputAlias };
      const staticCaps = kind === LLM_KIND || kind === "imageToText" ? chatReference(providerId, modelId, staticRow) : null;
      const baseCaps = {
        ...applyReviewedCapabilities({
          ...(staticCaps
            // Explicit unknowns also block chat defaults in the declaration overlay.
            // Static, reviewed, live and operator numeric limits still take precedence.
            ?? { tools: false, reasoning: false, search: false, contextWindow: null, maxInput: null, maxOutput: null }),
          ...modelMetadata(staticRow),
          ...capabilitiesFromServiceKind(kind),
        }, providerId, modelId),
        ...modelMetadata(liveRow, true),
      };
      // The Codex catalog's context_window is the CLI default. Keep the
      // model-specification reference in discovery before applying operator declarations.
      const reviewed = liveRow && getReviewedModelMetadata(providerId, modelId);
      if (reviewed?.limits?.tokenLimitsReference) {
        const { contextWindow, maxInput, maxOutput } = reviewed.capabilities;
        Object.assign(baseCaps, { contextWindow, maxInput, maxOutput });
      }
      const declared = modelMetadata(customRow);
      const caps = withDeclaredCapabilities(baseCaps, declared, providerId, modelId);
      if (kindFilter.includes("imageToText") && !kindFilter.includes(LLM_KIND)
        && (kind === LLM_KIND || kind === "imageToText") && !caps?.vision) continue;
      if (comboMember) catalogModels.set(`${providerId}/${modelId}`, caps);
      if (visible) {
        const metadata = getPublicModelMetadata(providerId, modelId, caps, declared);
        if (metadata) model.metadata = metadata;
        if (caps) model.capabilities = caps;
        if (kind === LLM_KIND || allowAsLlm) projectChatFacts(model, caps);
        addModel(model);
        // An unambiguous stable node ID is routable even when clients are
        // shown its display prefix. Do not infer ownership from the suffix.
        if (attempt && requestedModel === modelId) attempt.matched ??= model;
      }
    }

    addWebRoutes(addModel, kindFilter, providerInfo, outputAlias, isDisabled);
  });

  // Before setup, show the virtual web services only. Never admit their
  // providers to chat/media discovery, including a cross-kind model lookup.
  if (!connections.length && (kindFilter.includes("webSearch") || kindFilter.includes("webFetch"))) {
    for (const [providerId, provider] of Object.entries(AI_PROVIDERS)) {
      if (requiresOfficialAgent(providerId) || activeConnectionByProvider.has(providerId) || !providerMatchesKinds(providerId, kindFilter)
        || !(provider.searchConfig || provider.searchViaChat || provider.fetchConfig)) continue;
      const alias = PROVIDER_ID_TO_ALIAS[providerId] || providerId;
      const isDisabled = createDisabledModelMatcher(providerId, disabledModelIdsByProvider(disabledByAlias, providerId, alias));
      addWebRoutes(addModel, kindFilter, provider, alias, isDisabled);
    }
  }

  const comboContext = {
    combosByName,
    modelAliases,
    resolveModel(memberId) {
      const slash = memberId.indexOf("/");
      const providerId = resolveComboProvider(memberId.slice(0, slash));
      const raw = memberId.slice(slash + 1);
      const provider = providers.get(providerId);
      if (!provider || !raw || provider.isDisabled(raw)) return null;
      const target = admissionModel(providerId, raw);
      if ((provider.allowed && !provider.allowed.has(target)) || (target !== raw && provider.isDisabled(target))) return null;
      const modelId = catalogSelector(target, value => catalogModels.has(`${providerId}/${value}`));
      if (!modelId || isModelRetired(providerId, modelId, now, LLM_KIND)) return null;
      const key = `${providerId}/${modelId}`;
      let limits = catalogModels.get(key);
      if (limits === null) return null; // An explicitly different service, not a Chat seat.
      if (!limits) {
        // Saved passthroughs can constrain the envelope even if not listed,
        // but an absent catalog row is not a model-family specification.
        const reviewed = getReviewedModelMetadata(providerId, modelId);
        if (reviewed?.limits?.routeAvailable === false) return null;
        const { contextWindow, maxInput, maxOutput } = withDeclaredCapabilities(
          applyReviewedCapabilities(chatReference(providerId, modelId), providerId, modelId, reviewed),
          null, providerId, modelId,
        );
        limits = { contextWindow, maxInput, maxOutput };
      }
      if (modelId !== target && limits.reasoning) {
        const unmarked = stripModelContextMarker(target).model;
        const override = modelId !== unmarked && parseSuffix(unmarked).override;
        if (override) {
          const level = override.mode === "level" ? override.level : override.mode === "none" ? "none" : null;
          const efforts = level && limits.thinkingEfforts?.includes(level) ? [level] : null;
          limits = { ...limits, thinkingEfforts: efforts, thinkingRange: null, thinkingCanDisable: level === "none" };
        }
      }
      // An adapter's hard ceiling constrains a combo override. It is not
      // proof that the account or model supports that many output tokens.
      if (!limits.maxOutput) {
        const gatewayMaxOutput = getReviewedModelMetadata(providerId, modelId)?.limits?.gatewayMaxOutput
          ?? (providerId === "commandcode" ? COMMANDCODE_MAX_OUTPUT_TOKENS : null);
        if (gatewayMaxOutput) return { ...limits, gatewayMaxOutput };
      }
      return limits;
    },
  };
  const limitLevels = [];
  for (const { combo, entry } of llmCombos) {
    const limits = getComboTokenLimits(combo, comboContext, limitLevels);
    projectChatFacts(entry, limits);
    if (Object.keys(limits).length) entry.capabilities = limits;
  }

  return models;
}

/**
 * Handle CORS preflight
 */
export async function OPTIONS() {
  return new Response(null, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": API_CORS_HEADERS["Access-Control-Allow-Headers"],
    },
  });
}

// A published snapshot is deeply frozen by the revisioned cache. All readers
// can share its immutable UTF-8 bytes but must own separate bodies and headers.
// No TTL here: discovery still revalidates before every read. Avoid retaining
// a second representation of unusually large catalogs.
const publicLists = new WeakMap();
const MAX_CACHED_LIST_BYTES = 2 * 1024 * 1024;

/**
 * GET /v1/models - OpenAI compatible models list (LLM/chat models only by default).
 * For other capabilities use /v1/models/{kind} (image, tts, stt, embedding, image-to-text, web).
 */
export async function GET(request) {
  try {
    const load = () => getCurrentModelsResponse("v1-models", (now, attempt) => buildModelsList([LLM_KIND], now, null, attempt));
    const data = request?.signal ? await waitForProbe(load, request.signal) : await load();
    const headers = { "Access-Control-Allow-Origin": "*", "Cache-Control": getModelsCacheControl(Date.now()) };
    if (!Object.isFrozen(data)) return Response.json({ object: "list", data }, { headers });
    let body = publicLists.get(data);
    if (!body) {
      body = new Blob([JSON.stringify({ object: "list", data })], { type: "application/json;charset=utf-8" });
      if (body.size <= MAX_CACHED_LIST_BYTES) publicLists.set(data, body);
    }
    return new Response(body, { headers });
  } catch {
    if (request?.signal?.aborted) return new Response(null, { status: 499 });
    return errorResponse(500, "Model discovery is temporarily unavailable. Try again shortly.", { code: "model_discovery_unavailable" });
  }
}
