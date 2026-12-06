// An explicit unsupported surface must not fall back to the LLM name heuristic.
// Undefined means the older catalog supplied no provider-specific discriminator.
const vercelKinds = new Map([["language", "llm"], ["embedding", "embedding"], ["image", "image"]]);
const veniceKinds = new Map([["text", "llm"], ["embedding", "embedding"], ["image", "image"]]);

export function publisherModelKind(provider, model) {
  if (provider === "openrouter" && Array.isArray(model.endpoints)) {
    if (!model.endpoints.includes("/api/v1/chat/completions")) return null;
  }
  if (provider === "vercel-ai-gateway" && model.type && model.type !== "model") {
    return vercelKinds.get(model.type) || null;
  }
  if (provider === "venice" && model.type && model.type !== "model") {
    return veniceKinds.get(model.type) || null;
  }
  return undefined;
}

export function publisherRetirementDate(provider, model) {
  const date = provider === "venice" ? model.model_spec?.deprecation?.removesAt
    : ["openrouter", "kilo-gateway"].includes(provider) ? model.expiration_date || model.retires_on : null;
  return typeof date === "string" && /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(date)
    && Number.isFinite(Date.parse(date)) ? date : null;
}
