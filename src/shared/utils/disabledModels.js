import { getModelQuotaFamily, getModelUpstreamId, PROVIDER_ID_TO_ALIAS } from "open-sse/config/providerModels.js";
import { canonicalizeProviderId, getProviderIdentityTokens, PROVIDER_IDENTITIES } from "open-sse/providers/identity.js";
import { CODEX_REVIEW_SUFFIX } from "open-sse/providers/models/helpers.js";
import { stripThinkingSuffix } from "open-sse/translator/concerns/thinkingUnified.js";
import { stripModelContextMarker } from "open-sse/utils/modelMarkers.js";

export function disabledModelProviderKeys(provider, ...additionalKeys) {
  const canonical = canonicalizeProviderId(provider);
  const keys = getProviderIdentityTokens(provider);
  for (const key of additionalKeys) {
    if (key && (!Object.hasOwn(PROVIDER_IDENTITIES, key) || canonicalizeProviderId(key) === canonical)) keys.push(key);
  }
  return [...new Set(keys)];
}

export function disabledModelIdsByProvider(table, provider, ...additionalKeys) {
  return disabledModelProviderKeys(provider, ...additionalKeys)
    .flatMap(key => Array.isArray(table?.[key]) ? table[key] : []);
}

export function createDisabledModelMatcher(provider, ids, { wildcard = true } = {}) {
  const canonical = canonicalizeProviderId(provider);
  const alias = PROVIDER_ID_TO_ALIAS[canonical] || canonical;
  const modelIdentity = id => {
    const route = stripModelContextMarker(stripThinkingSuffix(stripModelContextMarker(id.trim()).model)).model;
    const review = canonical === "codex" && (getModelQuotaFamily(alias, route) === "review" || route.endsWith(CODEX_REVIEW_SUFFIX));
    return { route, review, wire: stripThinkingSuffix(getModelUpstreamId(alias, route)) };
  };
  const routes = new Set();
  const wires = new Set();
  const reviewWires = new Set();
  for (const id of ids) {
    if (wildcard && typeof id === "string" && id.trim() === "*") return () => true;
    if (typeof id !== "string" || !id.trim()) continue;
    const { route, review, wire } = modelIdentity(id);
    routes.add(route);
    (review ? reviewWires : wires).add(wire);
  }
  return model => {
    if (!routes.size || typeof model !== "string" || !model.trim()) return false;
    const selected = modelIdentity(model);
    return routes.has(selected.route) || wires.has(selected.wire)
      || (selected.review && reviewWires.has(selected.wire));
  };
}
