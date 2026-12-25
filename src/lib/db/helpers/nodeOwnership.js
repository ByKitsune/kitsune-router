import { isOpenAICompatibleProvider, isAnthropicCompatibleProvider, isCustomEmbeddingProvider } from "../../../shared/constants/providerNodeTypes.js";
import { PROVIDER_IDENTITIES } from "open-sse/providers/identity.js";
import { providerPrefixError } from "../../../shared/utils/providerNodePrefix.js";

export function isProviderNodeId(provider) {
  return isOpenAICompatibleProvider(provider) || isAnthropicCompatibleProvider(provider) || isCustomEmbeddingProvider(provider);
}

export function nodeModelOwners(node, otherNodes) {
  // A malformed import must not give a node authority over native accounts.
  if (Object.hasOwn(PROVIDER_IDENTITIES, node.id)) return new Set();
  const owners = new Set([node.id]);
  // Match discovery: all compatible transports can have declarations and
  // disabled-model rows saved under an older, unambiguous public prefix.
  if (!providerPrefixError(node.prefix) && node.prefix === node.prefix.trim()
    && !otherNodes.some(other => other.id === node.prefix || other.prefix === node.prefix)) {
    owners.add(node.prefix);
  }
  return owners;
}
