export { normalizeV1BaseUrl as openCodeBaseUrl } from "open-sse/utils/providerNodeUrl.js";

const legacy = { providers: "provider", settings: "options", agents: "agent", modalities: "modalities", adapter: { npm: "@ai-sdk/openai-compatible" } };
const native = { providers: "providers", settings: "settings", agents: "agents", modalities: "capabilities", adapter: { package: "@opencode/ai/providers/openai-compatible" } };

export function openCodeFields(config) {
  // V2 reads V1 files too. When both namespaces exist, its native provider takes precedence.
  if (config?.providers?.kitsunerouter) return native;
  if (config?.provider?.kitsunerouter) return legacy;
  return config?.providers || config?.agents ? native : legacy;
}

export function kitsuneModelId(ref, fields) {
  if (typeof ref === "string" && ref.startsWith("kitsunerouter/")) {
    const id = ref.slice("kitsunerouter/".length);
    return fields === native ? id.split("#", 1)[0] : id;
  }
  return ref?.providerID === "kitsunerouter" && typeof ref.model === "string" ? ref.model : null;
}

function retainSelectedVariant(previous, selected, fields) {
  // The dashboard selects a model. A native file can additionally select its variant.
  const previousId = kitsuneModelId(previous, fields);
  if (fields === native && previousId && selected === `kitsunerouter/${previousId}`) {
    return previous;
  }
  return selected;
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
  if (selection.model) config.model = retainSelectedVariant(config.model, selection.model, fields);
  else delete config.model;
  const agents = config[fields.agents] ??= {};
  agents.explorer = {
    ...explorerDefaults, ...agents.explorer,
    model: retainSelectedVariant(agents.explorer?.model, selection.explorerModel, fields),
  };
}

export const explorerDefaults = {
  description: "Fast explorer subagent for codebase exploration",
  mode: "subagent",
};
