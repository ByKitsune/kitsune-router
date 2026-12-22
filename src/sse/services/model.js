import { nativeProfileProvider } from "open-sse/services/nativeProfileGuard.js";
// Re-export from open-sse with localDb integration
import { getModelAliases, getComboByName, getProviderNodes } from "@/lib/localDb";
import { parseModel as parseModelCore, resolveModelAliasFromMap, getModelInfoCore } from "open-sse/services/model.js";
import REGISTRY from "open-sse/providers/registry/index.js";
import { getCapabilitiesForModel, withDeclaredCapabilities } from "open-sse/providers/capabilities.js";
import { getDeclaredModelCaps } from "open-sse/providers/declaredCaps.js";

// Local provider alias overrides (HMR-friendly, applied on top of open-sse map)
const LOCAL_PROVIDER_ALIASES = {
  xmtp: "xiaomi-tokenplan",
  "xiaomi-tokenplan": "xiaomi-tokenplan",
};

const RESERVED_PROVIDER_PREFIXES = new Set(Object.keys(LOCAL_PROVIDER_ALIASES));
for (const entry of REGISTRY) {
  RESERVED_PROVIDER_PREFIXES.add(entry.id);
  if (entry.alias) RESERVED_PROVIDER_PREFIXES.add(entry.alias);
  for (const alias of entry.aliases || []) RESERVED_PROVIDER_PREFIXES.add(alias);
}

export function parseModel(modelStr) {
  const parsed = parseModelCore(modelStr);
  if (parsed?.providerAlias && LOCAL_PROVIDER_ALIASES[parsed.providerAlias]) {
    return { ...parsed, provider: LOCAL_PROVIDER_ALIASES[parsed.providerAlias] };
  }
  return parsed;
}

/**
 * Resolve model alias from localDb
 */
export async function resolveModelAlias(alias) {
  const aliases = await getModelAliases();
  return resolveModelAliasFromMap(alias, aliases);
}

/**
 * Get full model info (parse or resolve)
 */
export async function getModelInfo(modelStr) {
  const parsed = parseModel(modelStr);

  if (!parsed.isAlias) {
    const configured = nativeProfileProvider(parsed.providerAlias);
    if (configured) return { provider: configured, model: parsed.model };
    // Provider-node prefixes are user-defined. They must not override built-in
    // provider ids/aliases such as `cf`, `cloudflare-ai`, `openai`, or `hf`.
    if (!RESERVED_PROVIDER_PREFIXES.has(parsed.providerAlias)) {
      const openaiNodes = await getProviderNodes({ type: "openai-compatible" });
      const matchedOpenAI = openaiNodes.find((node) => node.prefix === parsed.providerAlias);
      if (matchedOpenAI) {
        return { provider: matchedOpenAI.id, model: parsed.model };
      }

      const anthropicNodes = await getProviderNodes({ type: "anthropic-compatible" });
      const matchedAnthropic = anthropicNodes.find((node) => node.prefix === parsed.providerAlias);
      if (matchedAnthropic) {
        return { provider: matchedAnthropic.id, model: parsed.model };
      }

      const embeddingNodes = await getProviderNodes({ type: "custom-embedding" });
      const matchedEmbedding = embeddingNodes.find((node) => node.prefix === parsed.providerAlias);
      if (matchedEmbedding) {
        return { provider: matchedEmbedding.id, model: parsed.model };
      }
    }
    return {
      provider: parsed.provider,
      model: parsed.model
    };
  }

  // Check if this is a combo name before resolving as alias
  // This prevents combo names from being incorrectly routed to providers
  const combo = await getComboByName(parsed.model);
  if (combo) {
    // Return null provider to signal this should be handled as combo
    // The caller (handleChat) will detect this and handle it as combo
    return { provider: null, model: parsed.model };
  }

  return getModelInfoCore(modelStr, getModelAliases);
}

/**
 * Check if model is a combo and get models list
 * @returns {Promise<string[]|null>} Array of models or null if not a combo
 */
export async function getComboModels(modelStr) {
  // Only check if it's not in provider/model format
  if (typeof modelStr !== "string" || modelStr.includes("/")) return null;

  const combo = await getComboByName(modelStr);
  if (combo && combo.models && combo.models.length > 0) {
    return combo.models;
  }
  return null;
}

// No upstream discovery here: use the same static/synced/operator facts as chatCore.
export async function getEffectiveModelCapabilities(modelStr) {
  const { provider, model } = await getModelInfo(modelStr);
  return withDeclaredCapabilities(getCapabilitiesForModel(provider, model), await getDeclaredModelCaps(provider, model), provider, model);
}

// Match the native planner's best reachable leaf. A union of independent
// leaves could claim support for audio + images when no single model has both.
const MEDIA = new Set(["vision", "pdf", "audioInput", "videoInput"]);

export async function resolveModelCapabilities(modelStrs, required = new Set()) {
  const needs = [...required];
  const hard = needs.filter(cap => MEDIA.has(cap));
  function rank(caps) {
    if (!hard.every(cap => caps[cap] === true)) return 2;
    return needs.every(cap => caps[cap] === true) ? 0 : 1;
  }

  // Share reads only within this request. Memoizing recursive promises here
  // would deadlock on cycles in imported configuration.
  const nodes = new Map();
  const roots = [...new Set(modelStrs)];
  let frontier = roots;
  for (let depth = 0; frontier.length && depth < 24; depth++) {
    const pending = [...new Set(frontier)].filter(name =>
      typeof name === "string" && name && !nodes.has(name)).slice(0, 512 - nodes.size);
    if (!pending.length) break;
    const results = await Promise.all(pending.map(async name => {
      const children = await getComboModels(name);
      return Array.isArray(children) ? { children } : { caps: await getEffectiveModelCapabilities(name) };
    }));
    frontier = [];
    for (const [idx, node] of results.entries()) {
      nodes.set(pending[idx], node);
      if (node.children) {
        for (const child of node.children.slice(0, 512)) frontier.push(child);
      }
    }
  }
  // Each parent receives the best real capability record reachable in a
  // bounded number of hops. A cycle without a leaf grants no capabilities.
  for (let pass = 1; pass < 24; pass++) {
    const improvements = [];
    for (const node of nodes.values()) {
      if (!node.children) continue;
      let best = node.caps;
      for (const child of node.children.slice(0, 512)) {
        const caps = nodes.get(child)?.caps;
        if (caps && (!best || rank(caps) < rank(best))) best = caps;
        if (best && rank(best) === 0) break;
      }
      if (best !== node.caps) improvements.push([node, best]);
    }
    if (!improvements.length) break;
    for (const [node, best] of improvements) node.caps = best;
  }
  return new Map(roots.map(name => [name, nodes.get(name)?.caps || {}]));
}
