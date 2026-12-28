import { normalizeProviderNodeBaseUrl } from "open-sse/utils/providerNodeUrl.js";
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

const modalityTypes = new Set(["text", "pdf", "image", "audio", "video"]);

function publicModalities(value) {
  const modalities = {};
  for (const direction of ["input", "output"]) {
    const types = value?.[direction];
    if (Array.isArray(types)) modalities[direction] = types.filter(type => modalityTypes.has(type));
  }
  return modalities;
}

// Preserve the config shape the manual editor uses without serializing credentials,
// request overlays, unrelated providers, or MCP environment variables to the browser.
export function openCodeStatus(config) {
  const fields = openCodeFields(config);
  const provider = config?.[fields.providers]?.kitsunerouter;
  const baseURL = normalizeProviderNodeBaseUrl(provider?.[fields.settings]?.baseURL);
  const models = Object.fromEntries(Object.entries(provider?.models || {}).map(([id, model]) => {
    const modalities = publicModalities(model?.[fields.modalities]);
    return [id, Object.keys(modalities).length ? { [fields.modalities]: modalities } : {}];
  }));
  const providers = {};
  if (provider) providers.kitsunerouter = { models };
  const legacyURL = normalizeProviderNodeBaseUrl(config?.provider?.["9router"]?.options?.baseURL);
  const visible = config ? { [fields.providers]: providers } : null;
  if (visible && legacyURL) (visible.provider ??= {})["9router"] = { options: { baseURL: legacyURL } };
  return {
    config: visible, hasKitsuneRouter: Boolean(provider),
    opencode: { models: Object.keys(models), baseURL,
      activeModel: kitsuneModelId(config?.model, fields),
      subagentModel: kitsuneModelId(config?.[fields.agents]?.explorer?.model, fields) },
  };
}

function rebindProvider(previous, fields) {
  const provider = { ...fields.adapter };
  // OpenCode 2.6 exports the slash form. Keep Responses intent on a rebind
  // even when the previous profile used the older hyphenated spelling.
  if (fields === native && ["@opencode/ai/providers/openai-compatible/responses", "@opencode/ai/providers/openai-compatible-responses"].includes(previous.package)) {
    provider.package = "@opencode/ai/providers/openai-compatible/responses";
  }
  if (typeof previous.name === "string") provider.name = previous.name;
  const timeout = previous[fields.settings]?.timeout;
  if (Number.isFinite(timeout)) provider[fields.settings] = { timeout };
  // Provider/model/variant headers, bodies and arbitrary SDK options can all
  // contain credentials. Carry only descriptive model fields to the new URL.
  provider.models = Object.fromEntries(Object.entries(previous.models || {}).map(([id, model]) => {
    const metadata = {};
    for (const field of ["id", "modelID", "name", "family", "releaseDate", "type", "disabled", "limit", "cost", fields.modalities]) {
      if (Object.hasOwn(model || {}, field)) metadata[field] = model[field];
    }
    if (Array.isArray(model?.variants)) {
      metadata.variants = model.variants.filter(variant => typeof variant?.id === "string").map(({ id }) => ({ id }));
    } else if (model?.variants && typeof model.variants === "object") {
      metadata.variants = Object.fromEntries(Object.keys(model.variants).map(name => [name, {}]));
    }
    return [id, metadata];
  }));
  return provider;
}

export function applyOpenCodeSelection(config, selection, baseURL, apiKey, resolveModalities) {
  const fields = openCodeFields(config);
  const providers = config[fields.providers] ??= {};
  const previous = providers.kitsunerouter;
  const sameDestination = Boolean(previous && normalizeProviderNodeBaseUrl(previous[fields.settings]?.baseURL) === baseURL);
  const provider = sameDestination ? previous : previous ? rebindProvider(previous, fields) : { ...fields.adapter };
  if (sameDestination && !provider.canonical) {
    if (fields === native) provider.package ??= fields.adapter.package;
    else provider.npm ??= fields.adapter.npm;
  }
  providers.kitsunerouter = provider;
  provider[fields.settings] = { ...provider[fields.settings], baseURL, ...(apiKey && { apiKey }) };
  const additions = selection.ids.filter((id) => !Object.hasOwn(provider.models || {}, id)).map((id) => {
    const modalities = resolveModalities?.(id);
    return [id, { name: id, ...(modalities && { [fields.modalities]: modalities }) }];
  });
  provider.models = { ...provider.models, ...Object.fromEntries(additions) };
  if (selection.model) config.model = retainSelectedVariant(config.model, selection.model, fields);
  else if (kitsuneModelId(config.model, fields)) delete config.model;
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
