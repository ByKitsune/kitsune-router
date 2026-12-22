import registry from "../../open-sse/providers/registry/index.js";
import { PROVIDERS, PROVIDER_MODELS } from "../../open-sse/providers/index.js";
import { PROVIDER_IDENTITIES } from "../../open-sse/providers/identity.js";

function summary(p) {
  const alias = p.alias || p.id;
  let auth = p.authType ?? p.authModes?.[0] ?? (p.oauth || p.category === "oauth" ? "oauth" : "apikey");
  if (p.noAuth || p.transport?.noAuth) auth = "none";
  else if (p.id === "ollama-local") auth = "optional";
  else if (["vertex", "vertex-partner"].includes(p.id)) auth = "service_account";
  else if (p.category === "webCookie") auth = "cookie";
  return {
    id: p.id, name: p.display?.name ?? p.id, alias, auth,
    hidden: !!p.hidden, services: p.serviceKinds ?? ["llm"], models: PROVIDER_MODELS[alias]?.length ?? 0,
  };
}

export function providers(id) {
  if (id === undefined) return registry.map(summary);
  const p = registry.find(row => row.id === id || row.id === PROVIDER_IDENTITIES[id] || row.alias === id);
  if (!p) throw new Error("Unknown provider");
  const meta = summary(p);
  // Display public metadata only. Registry objects may include local endpoint
  // overrides and credentials, so never serialize a whole entry.
  return {
    ...meta, auth_modes: p.authModes ?? [meta.auth], category: p.category,
    aliases: Object.keys(PROVIDER_IDENTITIES).filter(key => PROVIDER_IDENTITIES[key] === p.id && key !== p.id),
    format: PROVIDERS[p.id]?.format,
    models: (PROVIDER_MODELS[meta.alias] ?? []).map(({ id, name, kind }) => ({ id, name, kind })),
  };
}

export async function matrix() {
  const { getExecutor } = await import("../../open-sse/executors/index.js");
  return registry.map(p => {
    const { id, alias, services } = summary(p);
    const format = PROVIDERS[id]?.format;
    if (!PROVIDERS[id]) return { id, services, status: "service-specific" };
    const credentials = { apiKey: "offline", accessToken: "offline", providerSpecificData: {} };
    const model = PROVIDER_MODELS[alias]?.[0]?.id || "sample";
    try {
      const executor = getExecutor(id);
      const url = executor.buildUrl(model, true, 0, credentials);
      if (!/^https?:$/.test(new URL(url).protocol)) throw new Error();
      const headers = executor.buildHeaders(credentials, true, url, model, { model, messages: [], stream: true });
      if (!headers || typeof headers !== "object") throw new Error();
      return { id, services, format, status: "constructed" };
    } catch {
      return { id, services, format, status: "requires-configuration" };
    }
  });
}
