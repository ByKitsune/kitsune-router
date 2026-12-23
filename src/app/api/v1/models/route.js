import { PROVIDER_MODELS, PROVIDER_ID_TO_ALIAS, getModelKind, getModelsByProviderId, isAdvertisedModel } from "@/shared/constants/models";
import {
  AI_PROVIDERS,
  getProviderAlias,
  isAnthropicCompatibleProvider,
  isOpenAICompatibleProvider,
  isCustomEmbeddingProvider,
} from "@/shared/constants/providers";
import { getProviderConnections, getCombos, getCustomModels, getModelAliases, getProviderNodes } from "@/lib/localDb";
import { getDisabledModels } from "@/lib/disabledModelsDb";
import { getDbImportGeneration } from "@/lib/db/helpers/importGeneration.js";
import { providerPrefixError } from "@/shared/utils/providerNodePrefix";
import { createDisabledModelMatcher, disabledModelIdsByProvider } from "@/shared/utils/disabledModels.js";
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
import { fetchProviderLiveModels } from "@/shared/utils/providerLiveModels";
import { updateProviderCredentials } from "@/sse/services/tokenRefresh";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { capabilitiesFromServiceKind, getCapabilitiesForModel, withDeclaredCapabilities } from "open-sse/providers/capabilities.js";
import { canonicalizeProviderId as resolveProviderAlias, PROVIDER_IDENTITIES } from "open-sse/providers/identity.js";
import { applyReviewedCapabilities, getReviewedModelMetadata } from "open-sse/providers/metadata/reviewed.js";
import { getPublicModelMetadata } from "@/lib/modelCatalog/publicMetadata.js";
import { inferModelKind } from "open-sse/providers/models/schema.js";
import { getModelLifecycleRevision, isModelRetired } from "open-sse/providers/modelLifecycle.js";
import { API_CORS_HEADERS } from "@/shared/utils/cors.js";
import { getComboTokenLimits, isComboFullyRetired } from "./comboLimits.js";
import { getCachedModelsResponse, getModelsCacheControl } from "@/lib/modelsResponseCache.js";
import { errorResponse } from "open-sse/utils/error.js";

// Per-provider live model resolvers. Each receives a connection record and
// returns { models: [{ id, name? }, ...] } | null on failure.
// Adding a provider here makes /v1/models prefer the live catalog for it.
const LIVE_MODEL_RESOLVERS = {
  kimi: async (conn, proxyOptions) => {
    const credential = conn.apiKey || conn.accessToken;
    if (!credential) return null;
    const models = await fetchProviderLiveModels("kimi", credential, { proxyOptions, allowEmptyCatalog: true });
    return models ? { models, complete: true } : null;
  },
  codex: (conn, proxyOptions) => resolveCodexModels(conn, { proxyOptions }),
  "gemini-cli": (conn, proxyOptions) => resolveGoogleOAuthModels("gemini-cli", conn, { proxyOptions }),
  antigravity: (conn, proxyOptions) => resolveGoogleOAuthModels("antigravity", conn, { proxyOptions }),
  claude: async (conn, proxyOptions) => {
    const proof = conn.apiKey || conn.accessToken;
    const models = await fetchProviderLiveModels("claude", proof, {
      authProfile: conn.apiKey ? undefined : "oauth",
      proxyOptions,
    });
    return models?.length ? { models } : null;
  },
  kiro: async (conn, proxyOptions) => {
    const result = await resolveKiroModels({
      accessToken: conn.accessToken,
      refreshToken: conn.refreshToken,
      providerSpecificData: conn.providerSpecificData || {}
    }, { log: console, proxyOptions });
    return result?.models?.length ? { models: result.models } : null;
  },
  qoder: async (conn, proxyOptions) => {
    const result = await resolveQoderModels({
      apiKey: conn.apiKey,
      accessToken: conn.accessToken,
      refreshToken: conn.refreshToken,
      email: conn.email,
      displayName: conn.displayName,
      providerSpecificData: conn.providerSpecificData || {}
    }, { proxyOptions });
    if (!result?.models?.length) return null;
    return {
      models: result.models,
    };
  },
  kimchi: async (conn, proxyOptions) => {
    const result = await resolveKimchiModels({
      accessToken: conn.accessToken,
      apiKey: conn.apiKey,
      providerSpecificData: conn.providerSpecificData || {}
    }, { log: console, proxyOptions });
    return result?.models?.length ? { models: result.models } : null;
  },
  github: async (conn, proxyOptions) => {
    const result = await resolveCopilotModels({
      accessToken: conn.accessToken,
      refreshToken: conn.refreshToken,
      providerSpecificData: conn.providerSpecificData || {}
    }, {
      log: console,
      proxyOptions,
      onCredentialsRefreshed: async (refreshed) => {
        await updateProviderCredentials(conn.id, {
          copilotToken: refreshed.copilotToken,
          copilotTokenExpiresAt: refreshed.copilotTokenExpiresAt,
          existingProviderSpecificData: conn.providerSpecificData || {},
        }, { expected: conn._writeFence });
      },
    });
    return result?.models?.length ? { models: result.models } : null;
  },
  clinepass: async (conn, proxyOptions) => {
    const result = await resolveClinepassModels({
      accessToken: conn.accessToken,
      apiKey: conn.apiKey,
    }, { proxyOptions });
    return result?.models?.length ? { models: result.models } : null;
  },
  "grok-cli": async (conn, proxyOptions) => {
    const result = await resolveGrokCliModels({
      ...conn,
      connectionId: conn.id,
    }, {
      log: console,
      proxyOptions,
      allowRefresh: false,
    });
    return result?.models?.length || result?.complete === true ? result : null;
  },
  cursor: async (conn, proxyOptions) => {
    const result = await resolveCursorModels({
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

// The public list, kind and single-model routes can run in different Next
// bundles. Bound their aggregate I/O, not just the fanout of one rebuild.
const CATALOG_CONCURRENCY = 4;
const MAX_LIVE_BUILDERS = 16;
const catalogPool = globalThis[Symbol.for("kitsunerouter.models.discovery")] ||= {
  active: 0, builders: 0, waiting: [],
};

async function readLiveCatalog({ providerId, connection, resolver, providerModels }, generation) {
  if (catalogPool.active < CATALOG_CONCURRENCY) catalogPool.active++;
  else await new Promise(resolve => catalogPool.waiting.push(resolve));

  try {
    // A queued account must never be combined with a replacement database's
    // proxy policy. A failed proxy lookup must not retry via direct transport.
    if (generation !== getDbImportGeneration()) return null;
    const proxyOptions = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
    if (generation !== getDbImportGeneration()) return null;

    if (resolver) {
      const live = await resolver(connection, proxyOptions);
      // Only an explicitly complete empty catalog hides every static candidate.
      if (!Array.isArray(live?.models) || (!live.models.length && live.complete !== true)) return null;
      return { models: live.models, replace: true };
    }

    // A complete API-key catalog supersedes offline additions, but not curated
    // seeds for service kinds the provider does not enumerate.
    const dropFallback = providerModels.some(model => model.catalogFallback);
    const models = await fetchProviderLiveModels(providerId, connection.apiKey, {
      proxyOptions, ...(dropFallback && { allowEmptyCatalog: true }),
    });
    return Array.isArray(models) ? { models, dropFallback } : null;
  } catch (err) {
    console.log(`${resolver ? "Live" : "Generic live"} model fetch failed for ${providerId}: ${err?.message || err}`);
    return null;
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
function modelMetadata(row) {
  if (!row) return null;
  const caps = {};
  const inputs = row.architecture?.input_modalities || row.input_modalities;
  if (Array.isArray(inputs)) {
    caps.vision = inputs.includes("image");
    if (inputs.includes("audio")) caps.audioInput = true;
  }
  const contextWindow = row.contextWindow ?? row.contextLength ?? row.context_length ?? row.context_window;
  const maxInput = row.maxInput ?? row.maxInputTokens ?? row.max_input_tokens;
  const maxOutput = row.maxOutput ?? row.maxOutputTokens ?? row.max_completion_tokens ?? row.max_output_tokens;
  if (Number.isFinite(contextWindow) && contextWindow > 0) caps.contextWindow = contextWindow;
  if (Number.isFinite(maxInput) && maxInput > 0) caps.maxInput = maxInput;
  if (Number.isFinite(maxOutput) && maxOutput > 0) caps.maxOutput = maxOutput;
  return { ...caps, ...row.capabilities, ...row.caps };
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

function stripRoutingPrefix(value, { outputAlias, staticAlias, providerId }) {
  if (value.startsWith(`${outputAlias}/`)) return value.slice(outputAlias.length + 1);
  if (value.startsWith(`${staticAlias}/`)) return value.slice(staticAlias.length + 1);
  if (value.startsWith(`${providerId}/`)) return value.slice(providerId.length + 1);
  return null;
}

// Dispatch declarations and alias targets once in configuration order. A
// canonical ID and an advertised prefix can both refer to the same provider.
function indexOverlays(providers, customModels, modelAliases, resolveComboProvider, declaredModels) {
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
    if (!row?.id) continue;
    const kind = getModelKind(row) || LLM_KIND;
    const id = String(row.id).trim();
    const declaration = { ...row, kind, id };
    const canonical = providers.get(resolveProviderAlias(row.providerAlias));
    if (canonical) indexModelRow(canonical.customRows, declaration);
    for (const provider of byPrefix.get(row.providerAlias) || []) {
      if (provider !== canonical && provider.outputAlias === row.providerAlias) indexModelRow(provider.customRows, declaration);
    }
    if (declaredModels && row.providerAlias && typeof row.id === "string" && (kind === LLM_KIND || kind === "imageToText")) {
      const key = `${resolveComboProvider(row.providerAlias)}/${id}`;
      if (kind === LLM_KIND || !declaredModels.has(key)) declaredModels.set(key, row);
    }
  }
  for (const target of targets) {
    if (typeof target !== "string") continue;
    const slash = target.indexOf("/");
    if (slash < 0) continue;
    for (const provider of byPrefix.get(target.slice(0, slash)) || []) {
      const id = stripRoutingPrefix(target, provider);
      if (id?.trim()) provider.aliasModelIds.push(id);
    }
  }
}

/**
 * Build OpenAI-format models list filtered by service kinds.
 * @param {string[]} kindFilter - List of service kinds to include (e.g. ["llm"], ["webSearch","webFetch"]).
 */
export async function buildModelsList(kindFilter, now = Date.now()) {
  const generation = getDbImportGeneration();
  let connections = [];
  let hasConfiguredConnections = false;
  try {
    connections = await getProviderConnections();
    hasConfiguredConnections = connections.length > 0;
    connections = connections.filter(c => c.isActive !== false);
  } catch (e) {
    console.log("Could not fetch providers, returning all models");
  }

  let combos = [];
  try {
    combos = await getCombos();
  } catch (e) {
    console.log("Could not fetch combos");
  }

  let customModels = [];
  try {
    customModels = await getCustomModels();
  } catch (e) {
    console.log("Could not fetch custom models");
  }

  let modelAliases = {};
  try {
    modelAliases = await getModelAliases();
  } catch (e) {
    console.log("Could not fetch model aliases");
  }

  let disabledByAlias = {};
  try {
    disabledByAlias = await getDisabledModels();
  } catch (e) {
    console.log("Could not fetch disabled models");
  }

  return listModelsFromState(kindFilter, {
    connections, hasConfiguredConnections, combos, customModels, modelAliases, disabledByAlias, now, generation,
  });
}

// The inventory uses the same discovery rules against an explicitly empty
// configuration. It never loads persisted credentials, aliases or operator data.
export function buildStaticModelsList(kindFilter) {
  return listModelsFromState(kindFilter, {
    connections: [], hasConfiguredConnections: false, combos: [], customModels: [], modelAliases: {}, disabledByAlias: {},
  });
}

async function listModelsFromState(kindFilter, {
  connections, hasConfiguredConnections, combos, customModels, modelAliases, disabledByAlias,
  now = Date.now(), generation = getDbImportGeneration(),
}) {
  const activeConnectionByProvider = new Map();
  for (const conn of connections) {
    const providerId = resolveProviderAlias(conn.provider);
    if (!activeConnectionByProvider.has(providerId)) activeConnectionByProvider.set(providerId, conn);
  }

  let providerNodes = [];
  if (connections.some((conn) => isOpenAICompatibleProvider(conn.provider) || isAnthropicCompatibleProvider(conn.provider) || isCustomEmbeddingProvider(conn.provider))) {
    try {
      providerNodes = await getProviderNodes();
    } catch {
      console.log("Could not fetch provider prefixes, using connection metadata");
    }
  }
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
  for (const [id, conn] of activeConnectionByProvider) {
    if (!nodesByProvider.has(id)) reserve(id, conn?.providerSpecificData?.prefix);
  }
  const providerByPrefix = new Map();
  const advertisedPrefix = new Map();
  for (const [id, conn] of activeConnectionByProvider) {
    const prefix = nodesByProvider.get(id)?.prefix || conn?.providerSpecificData?.prefix;
    if (typeof prefix !== "string" || !prefix) continue;
    // The built-in always wins routing. Advertise the stable node ID instead
    // of sending a user of an old, conflicting prefix to the wrong provider.
    const compatible = isOpenAICompatibleProvider(id) || isAnthropicCompatibleProvider(id) || isCustomEmbeddingProvider(id);
    const label = compatible && (ambiguous.has(prefix) || prefix !== prefix.trim() || providerPrefixError(prefix)) ? id : prefix;
    advertisedPrefix.set(id, label);
    if (!Object.hasOwn(PROVIDER_IDENTITIES, label)) providerByPrefix.set(label, id);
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

  // Combos first (filtered by kind). Web combos expose `kind` so AI knows search vs fetch.
  for (const combo of combos) {
    if (!comboMatchesKinds(combo, kindFilter) || isComboFullyRetired(combo, retirementContext)) continue;
    const entry = {
      id: combo.name,
      object: "model",
      owned_by: "combo",
    };
    if (combo.kind === "webSearch" || combo.kind === "webFetch") {
      entry.kind = combo.kind;
    }
    if (!combo.kind || combo.kind === LLM_KIND) llmCombos.push({ combo, entry });
    addModel(entry);
  }

  // Static fallback and credential-free providers share the same overlays and filters.
  if (!hasConfiguredConnections) {
    for (const alias of Object.keys(PROVIDER_MODELS)) {
      const providerId = resolveProviderAlias(alias);
      activeConnectionByProvider.set(providerId, null);
    }
    for (const row of customModels) {
      if (row?.providerAlias) activeConnectionByProvider.set(resolveProviderAlias(row.providerAlias), null);
    }
  }
  for (const [providerId, provider] of Object.entries(AI_PROVIDERS)) {
    // Search-only providers have no model rows to seed the static fallback.
    // Once a connection exists, retain the normal account visibility rules.
    const staticWeb = !hasConfiguredConnections &&
      ((kindFilter.includes("webSearch") && (provider.searchConfig || provider.searchViaChat)) ||
       (kindFilter.includes("webFetch") && provider.fetchConfig));
    if ((provider.noAuth || staticWeb) && !activeConnectionByProvider.has(providerId)) activeConnectionByProvider.set(providerId, null);
  }
  const providers = new Map();
  for (const [providerId, conn] of activeConnectionByProvider.entries()) {
    if (!providerMatchesKinds(providerId, kindFilter) && !(kindFilter.includes("imageToText") && providerMatchesKinds(providerId, [LLM_KIND]))) continue;

    const staticAlias = PROVIDER_ID_TO_ALIAS[providerId] || providerId;
    const outputAlias = (
      advertisedPrefix.get(providerId)
      || (!hasConfiguredConnections ? staticAlias : getProviderAlias(providerId))
      || staticAlias
    ).trim();
    const isDisabled = createDisabledModelMatcher(providerId, disabledModelIdsByProvider(disabledByAlias, providerId, staticAlias, outputAlias));
    // A disabled provider must not trigger a catalog probe or token refresh.
    if (isDisabled("*")) continue;
    const selected = conn?.providerSpecificData?.enabledModels;
    const enabledModels = Array.isArray(selected) && selected.length ? selected : null;
    const compatible = isOpenAICompatibleProvider(providerId) || isAnthropicCompatibleProvider(providerId);
    const resolver = LIVE_MODEL_RESOLVERS[providerId];
    const connection = !enabledModels && (resolver || (!compatible && conn?.apiKey)) ? conn : null;
    providers.set(providerId, {
      providerId, outputAlias, staticAlias, isDisabled, enabledModels, compatible, resolver, connection,
      providerModels: getModelsByProviderId(providerId), customRows: new Map(), aliasModelIds: [],
    });
  }

  const catalogModels = llmCombos.length ? new Map() : null;
  const declaredModels = llmCombos.length ? new Map() : null;
  indexOverlays(providers, customModels, modelAliases, resolveComboProvider, declaredModels);
  await visitCatalogs(providers, generation, (provider, live) => {
    const { providerId, outputAlias, isDisabled, enabledModels, compatible, providerModels, customRows, aliasModelIds } = provider;
    const staticRows = indexModelRows(providerModels);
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
      for (const id of liveRows.keys()) if (typeof id === "string" && id.trim()) mergedModelIds.add(id);
    }
    if (!compatible && !live?.replace) {
      if (enabledModels) {
        for (const value of enabledModels) {
          if (typeof value !== "string") continue;
          // Only configured values can carry a router prefix. Exact native
          // names win, even if their namespace looks like a provider alias.
          const id = staticRows.has(value) ? value : stripRoutingPrefix(value, provider) ?? value;
          if (id.trim()) mergedModelIds.add(id);
        }
      } else if (live?.dropFallback) {
        for (const row of providerModels) if (!row.catalogFallback) mergedModelIds.add(row.id);
      } else {
        for (const id of staticRows.keys()) mergedModelIds.add(id);
      }
    }
    for (const id of customRows.keys()) mergedModelIds.add(id);
    for (const id of aliasModelIds) mergedModelIds.add(id);

    for (const modelId of mergedModelIds) {
      const registered = staticRows.get(modelId);
      const discovered = liveRows?.get(modelId);
      const custom = customRows.get(modelId);
      const kinds = new Set(registered?.keys());
      if (discovered) for (const kind of discovered.keys()) kinds.add(kind);
      if (custom) for (const kind of custom.keys()) kinds.add(kind);
      if (!kinds.size) kinds.add(isCustomEmbeddingProvider(providerId) ? "embedding" : inferKindFromUnknownModelId(modelId));
      let kind;
      for (const candidate of kinds) {
        if (!kindFilter.includes(candidate)
          && !(candidate === "imageToText" && kindFilter.includes(LLM_KIND))
          && !(candidate === LLM_KIND && kindFilter.includes("imageToText"))) continue;
        // With one kind, isAdvertisedModel already checks retirement. For a
        // multi-kind ID, a retired candidate must not mask the next kind.
        if (kinds.size > 1 && isModelRetired(providerId, modelId, now, candidate)) continue;
        kind = candidate;
        break;
      }
      if (!kind || isDisabled(modelId)) continue;
      const allowAsLlm = kind === "imageToText" && kindFilter.includes(LLM_KIND);

      // Do not advertise a model its own registry entry marks deprecated.
      // Without this the flag was UI-only and the id still reached clients (e.g.
      // deepseek/deepseek-v4-flash, a compatibility alias). A custom declaration
      // may expose a deprecated model up to its verified shutdown.
      const customRow = custom?.get(kind) || (kind === LLM_KIND ? custom?.get("imageToText") : null);
      const staticRow = registered?.get(kind);
      const liveRow = discovered?.get(kind);
      if (customRow) {
        if (kinds.size === 1 && isModelRetired(providerId, modelId, now, kind)) continue;
      } else if (!isAdvertisedModel(providerId, liveRow || staticRow || { id: modelId }, now, kind)) continue;

      // Unlisted models and prefix collisions can still supply a combo's
      // token limits, but need no public capability/price projection.
      const id = `${outputAlias}/${modelId}`;
      const visible = customRow?.caps?.unlisted !== true && customRow?.unlisted !== true && !seenModelIds.has(id);
      const comboMember = catalogModels && (kind === LLM_KIND || allowAsLlm);
      if (!visible && !comboMember) continue;
      const model = { id, object: "model", owned_by: outputAlias };
      // Live-catalog resolvers (kiro/qoder/github/clinepass) mostly only return
      // { id, name } — no per-model capability data. Fall back to the same
      // pattern-matched capabilities the dashboard uses (useModelCaps.js) so
      // dynamically-discovered LLM models still surface vision/reasoning/search/tools.
      const staticCaps = kind === LLM_KIND || kind === "imageToText" ? getCapabilitiesForModel(providerId, modelId) : null;
      const baseCaps = {
        ...applyReviewedCapabilities({
          ...(staticCaps
            // Explicit unknowns also block chat defaults in the declaration overlay.
            // Static, reviewed, live and operator numeric limits still take precedence.
            ?? { tools: false, reasoning: false, search: false, contextWindow: null, maxInput: null, maxOutput: null }),
          ...modelMetadata(staticRow),
          ...capabilitiesFromServiceKind(kind),
        }, providerId, modelId),
        ...modelMetadata(liveRow),
      };
      // The Codex catalog's context_window is the CLI default. Keep the
      // model-specification reference in discovery before applying operator declarations.
      const reviewed = liveRow && getReviewedModelMetadata(providerId, modelId);
      if (reviewed?.limits?.tokenLimitsReference) {
        const { contextWindow, maxInput, maxOutput } = reviewed.capabilities;
        Object.assign(baseCaps, { contextWindow, maxInput, maxOutput });
      }
      const declared = customRow && {
        ...(customRow.kind === "imageToText" ? capabilitiesFromServiceKind("imageToText") : {}),
        ...modelMetadata(customRow),
      };
      const caps = withDeclaredCapabilities(baseCaps, declared, providerId, modelId);
      if (Number.isFinite(declared?.maxInput) && declared.maxInput > 0) caps.maxInput = declared.maxInput;
      if (kindFilter.includes("imageToText") && !kindFilter.includes(LLM_KIND)
        && (kind === LLM_KIND || kind === "imageToText") && !caps?.vision) continue;
      if (visible) {
        const metadata = getPublicModelMetadata(providerId, modelId, caps, declared);
        if (metadata) model.metadata = metadata;
        if (caps) model.capabilities = caps;
      }
      // Token limits under the snake_case names the OpenAI/OpenRouter
      // convention uses. `capabilities.contextWindow` is camelCase and nested,
      // so clients matching context_length find nothing, fall back to guessing
      // the window from the model name, and guess high — a 372k model read as
      // 1.05M never reaches its compaction threshold and hard-fails upstream.
      // Emitted at top level because not every client recurses into nested
      // objects; the camelCase `capabilities` block stays for compatibility.
      if (kind === LLM_KIND || allowAsLlm) {
        let contextWindow = caps?.contextWindow;
        let maxOutput = caps?.maxOutput;
        // Live-catalog and service-kind capabilities are usually partial
        // (often just { tools: true }), so fill the gaps from the static
        // table rather than emitting null and leaving clients to guess.
        if (!Number.isFinite(contextWindow) || !Number.isFinite(maxOutput)) {
          const kimiLiveModel = providerId === "kimi" && discovered;
          if (!Number.isFinite(contextWindow) && !(kimiLiveModel && contextWindow === null)) contextWindow = staticCaps.contextWindow;
          if (!Number.isFinite(maxOutput) && !(kimiLiveModel && maxOutput === null)) maxOutput = staticCaps.maxOutput;
        }
        if (Number.isFinite(contextWindow)) model.context_length = contextWindow;
        if (Number.isFinite(caps?.maxInput) && caps.maxInput > 0) model.max_input_tokens = caps.maxInput;
        if (Number.isFinite(maxOutput)) model.max_completion_tokens = maxOutput;
      }
      if (comboMember) catalogModels.set(`${providerId}/${modelId}`, model);
      if (visible) addModel(model);
    }

    // Web search/fetch — provider IS the model, expose as {alias}/search and/or {alias}/fetch with explicit kind
    if (kindFilter.includes("webSearch") && (providerInfo?.searchConfig || providerInfo?.searchViaChat) && !isDisabled("search")) {
      addModel({
        id: `${outputAlias}/search`,
        object: "model",
        kind: "webSearch",
        owned_by: outputAlias,
      });
    }
    if (kindFilter.includes("webFetch") && providerInfo?.fetchConfig && !isDisabled("fetch")) {
      addModel({
        id: `${outputAlias}/fetch`,
        object: "model",
        kind: "webFetch",
        owned_by: outputAlias,
      });
    }
  });

  const comboContext = {
    combosByName,
    modelAliases,
    resolveModel(memberId) {
      const slash = memberId.indexOf("/");
      const providerId = resolveComboProvider(memberId.slice(0, slash));
      const modelId = memberId.slice(slash + 1);
      if (!modelId || isModelRetired(providerId, modelId, now, LLM_KIND)
        || (hasConfiguredConnections && !activeConnectionByProvider.has(providerId) && !AI_PROVIDERS[providerId]?.noAuth)) return null;
      const key = `${providerId}/${modelId}`;
      const listed = catalogModels.get(key);
      if (listed) return {
        contextWindow: listed.context_length,
        maxInput: listed.max_input_tokens,
        maxOutput: listed.max_completion_tokens,
      };
      return withDeclaredCapabilities(
        getCapabilitiesForModel(providerId, modelId),
        modelMetadata(declaredModels.get(key)),
        providerId, modelId,
      );
    },
  };
  for (const { combo, entry } of llmCombos) {
    const limits = getComboTokenLimits(combo, comboContext);
    if (Number.isFinite(limits.contextWindow)) entry.context_length = limits.contextWindow;
    if (Number.isFinite(limits.maxInput)) entry.max_input_tokens = limits.maxInput;
    if (Number.isFinite(limits.maxOutput)) entry.max_completion_tokens = limits.maxOutput;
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

/**
 * GET /v1/models - OpenAI compatible models list (LLM/chat models only by default).
 * For other capabilities use /v1/models/{kind} (image, tts, stt, embedding, image-to-text, web).
 */
export async function GET() {
  try {
    const now = Date.now();
    let data = await getCachedModelsResponse(() => buildModelsList([LLM_KIND], now), { now });
    const completedAt = Date.now();
    if (getModelLifecycleRevision(completedAt) !== getModelLifecycleRevision(now)) {
      data = await getCachedModelsResponse(() => buildModelsList([LLM_KIND], completedAt), { now: completedAt });
    }
    return Response.json({ object: "list", data }, {
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": getModelsCacheControl(Date.now()),
      },
    });
  } catch (error) {
    console.log("Error fetching models:", error);
    return errorResponse(500, "Model discovery is temporarily unavailable. Try again shortly.", { code: "model_discovery_unavailable" });
  }
}
