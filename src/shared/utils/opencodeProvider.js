import { normalizeProviderNodeBaseUrl } from "open-sse/utils/providerNodeUrl.js";

export function openCodeBaseUrl(value) {
  const base = normalizeProviderNodeBaseUrl(value);
  if (!base) return null;
  return base.endsWith("/v1") ? base : `${base}/v1`;
}

const legacy = { providers: "provider", settings: "options", agents: "agent", modalities: "modalities", adapter: { npm: "@ai-sdk/openai-compatible" } };
const native = { providers: "providers", settings: "settings", agents: "agents", modalities: "capabilities", adapter: { package: "@opencode/ai/providers/openai-compatible" } };

export function openCodeFields(config) {
  // V2 reads V1 files too. When both namespaces exist, its native provider takes precedence.
  if (config?.providers?.kitsunerouter) return native;
  if (config?.provider?.kitsunerouter) return legacy;
  return config?.providers || config?.agents ? native : legacy;
}

export function kitsuneModelId(ref) {
  if (typeof ref === "string" && ref.startsWith("kitsunerouter/")) return ref.slice("kitsunerouter/".length);
  return ref?.providerID === "kitsunerouter" && typeof ref.model === "string" ? ref.model : null;
}

export function openCodeModelSelection(models, activeModel, subagentModel) {
  const selected = models.filter((id) => typeof id === "string" && id.trim()).map((id) => id.trim());
  if (!selected.length) return null;
  const primary = typeof activeModel === "string" && activeModel.trim() ? activeModel.trim() : selected[0];
  const explorer = typeof subagentModel === "string" && subagentModel.trim() ? subagentModel.trim() : primary;
  // OpenCode resolves every reference (including subagents) against the provider's own model map.
  const ids = new Set([...selected, primary, explorer]);
  return {
    ids: [...ids],
    model: activeModel === "" ? "" : `kitsunerouter/${primary}`,
    explorerModel: `kitsunerouter/${explorer}`,
  };
}

export function applyOpenCodeSelection(config, selection, baseURL, apiKey, resolveModalities) {
  const fields = openCodeFields(config);
  const providers = config[fields.providers] ??= {};
  const provider = providers.kitsunerouter ??= { ...fields.adapter };
  provider[fields.settings] = { ...provider[fields.settings], baseURL, apiKey };
  const additions = selection.ids.filter((id) => !Object.hasOwn(provider.models || {}, id)).map((id) => {
    const modalities = resolveModalities?.(id);
    return [id, { name: id, ...(modalities && { [fields.modalities]: modalities }) }];
  });
  provider.models = { ...provider.models, ...Object.fromEntries(additions) };
  if (selection.model) config.model = selection.model;
  else delete config.model;
  const agents = config[fields.agents] ??= {};
  agents.explorer = { ...explorerDefaults, ...agents.explorer, model: selection.explorerModel };
}

export const explorerDefaults = {
  description: "Fast explorer subagent for codebase exploration",
  mode: "subagent",
};
