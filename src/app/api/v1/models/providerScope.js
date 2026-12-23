import { AI_PROVIDERS } from "@/shared/constants/providers";
import { canonicalizeProviderId } from "open-sse/providers/identity.js";

const credentialFree = Object.keys(AI_PROVIDERS).filter(id => AI_PROVIDERS[id].noAuth);

// The stored list is in account priority order. A free tier is not the
// same as a provider that can route without a configured credential.
export function activeProviderConnections(connections) {
  const providers = new Map();
  for (const connection of connections) {
    if (connection.isActive === false) continue;
    const id = canonicalizeProviderId(connection.provider);
    if (!providers.has(id)) providers.set(id, connection);
  }
  for (const id of credentialFree) {
    if (!providers.has(id)) providers.set(id, null);
  }
  return providers;
}

export function stripRoutingPrefix(value, { outputAlias, staticAlias, providerId }) {
  if (value.startsWith(`${outputAlias}/`)) return value.slice(outputAlias.length + 1);
  if (value.startsWith(`${staticAlias}/`)) return value.slice(staticAlias.length + 1);
  if (value.startsWith(`${providerId}/`)) return value.slice(providerId.length + 1);
  return null;
}

// The native namespace takes precedence when it also looks like an alias.
export function addEnabledModels(ids, enabledModels, staticRows, provider) {
  for (const value of enabledModels) {
    if (typeof value !== "string") continue;
    const id = staticRows.has(value) ? value : stripRoutingPrefix(value, provider) ?? value;
    if (id.trim()) ids.add(id);
  }
}
