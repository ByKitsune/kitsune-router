import { PROVIDER_IDENTITIES } from "open-sse/providers/identity.js";
import { isOpenAICompatibleProvider, isAnthropicCompatibleProvider, isCustomEmbeddingProvider } from "../constants/providerNodeTypes.js";

// Routing splits on the first slash and resolves native identities before nodes.
// Keep these checks identical for edits and discovery of pre-existing nodes.
export function providerPrefixError(value) {
  const prefix = typeof value === "string" ? value.trim() : "";
  if (!prefix || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value) || /[\s/\\?#%|]/.test(prefix) || prefix === "." || prefix === ".."
    || prefix === "prototype" || Object.hasOwn(Object.prototype, prefix)) {
    return { status: 400, error: "Use a single provider prefix without spaces or path separators." };
  }
  if (Object.hasOwn(PROVIDER_IDENTITIES, prefix)) {
    return { status: 409, error: "This prefix belongs to a built-in provider. Choose another prefix." };
  }
  // Orphaned declarations in this namespace are retained for restoration by
  // stable ID. A display name must never adopt one, even before that restore.
  if (isOpenAICompatibleProvider(prefix) || isAnthropicCompatibleProvider(prefix) || isCustomEmbeddingProvider(prefix)) {
    return { status: 409, error: "This prefix is reserved for provider IDs. Choose another prefix." };
  }
  return null;
}
