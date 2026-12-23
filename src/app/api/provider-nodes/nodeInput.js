import { OPENAI_COMPATIBLE_PREFIX, ANTHROPIC_COMPATIBLE_PREFIX, CUSTOM_EMBEDDING_PREFIX } from "@/shared/constants/providers";
import { generateId } from "@/shared/utils";
import { providerPrefixError } from "@/shared/utils/providerNodePrefix";
import { normalizeProviderNodeBaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";

const NODE_TYPES = {
  "openai-compatible": { idPrefix: OPENAI_COMPATIBLE_PREFIX, base: "https://api.openai.com/v1" },
  "anthropic-compatible": { idPrefix: ANTHROPIC_COMPATIBLE_PREFIX, base: "https://api.anthropic.com/v1", suffix: "/messages" },
  "custom-embedding": { idPrefix: CUSTOM_EMBEDDING_PREFIX, base: "https://api.openai.com/v1", suffix: "/embeddings" },
};

// Return only supplied fields on PATCH. Never merge a cached node back over a
// concurrent edit: the repository applies this patch to its transactional read.
export async function readNodeInput(request, node = null, partial = false) {
  let body;
  try { body = await request.json(); } catch { return { error: "Invalid JSON body" }; }
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "JSON body must be an object" };

  const type = node ? node.type : body.type || "openai-compatible";
  if (typeof type !== "string" || !Object.hasOwn(NODE_TYPES, type)) return { error: "Invalid provider node type" };
  const openAI = type === "openai-compatible";
  const defaults = NODE_TYPES[type];
  const fields = {};
  if (!partial || Object.hasOwn(body, "name")) {
    if (typeof body.name !== "string" || !body.name.trim()) return { error: "Name is required" };
    fields.name = body.name.trim();
  }
  if (!partial || Object.hasOwn(body, "prefix")) {
    const issue = providerPrefixError(body.prefix);
    if (issue) return issue;
    fields.prefix = body.prefix.trim();
  }
  if (openAI && (!partial || Object.hasOwn(body, "apiType"))) {
    if (!["chat", "responses"].includes(body.apiType)) return { error: "Invalid OpenAI compatible API type" };
    fields.apiType = body.apiType;
  }
  if (Object.hasOwn(body, "forceStream")) {
    if (!openAI) return { error: "forceStream is only available for OpenAI-compatible nodes" };
    if (typeof body.forceStream !== "boolean") return { error: "forceStream must be a boolean" };
    fields.forceStream = body.forceStream;
  }
  if (!partial || Object.hasOwn(body, "baseUrl")) {
    const base = !node && (body.baseUrl == null || body.baseUrl === "") ? defaults.base : body.baseUrl;
    fields.baseUrl = normalizeProviderNodeBaseUrl(base, defaults.suffix);
    if (!fields.baseUrl) return { error: PROVIDER_NODE_URL_ERROR };
  }
  if (!node) {
    fields.id = defaults.idPrefix + (openAI ? `${fields.apiType}-` : "") + generateId();
    fields.type = type;
  }
  if (partial && !Object.keys(fields).length) return { error: "No provider node changes requested" };
  return { fields };
}
