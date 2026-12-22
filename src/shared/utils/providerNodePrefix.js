import { PROVIDER_IDENTITIES } from "open-sse/providers/identity.js";

// Routing splits on the first slash and resolves native identities before nodes.
// Keep these checks identical for edits and discovery of pre-existing nodes.
export function providerPrefixError(value) {
  const prefix = typeof value === "string" ? value.trim() : "";
  if (!prefix || /[\s/\\?#\p{Cc}]/u.test(prefix) || prefix === "." || prefix === ".." || Object.hasOwn(Object.prototype, prefix)) {
    return { status: 400, error: "Use a single provider prefix without spaces or path separators." };
  }
  if (Object.hasOwn(PROVIDER_IDENTITIES, prefix)) {
    return { status: 409, error: "This prefix belongs to a built-in provider. Choose another prefix." };
  }
  return null;
}
