import { OPENAI_COMPATIBLE_PREFIX, ANTHROPIC_COMPATIBLE_PREFIX, CUSTOM_EMBEDDING_PREFIX } from "@/shared/constants/providerNodeTypes.js";
import { resolveOpenAICompatibleApiType } from "open-sse/services/provider.js";
import { generateId } from "@/shared/utils";
import { providerPrefixError } from "@/shared/utils/providerNodePrefix";
import { normalizeProviderNodeBaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";

const NODE_TYPES = {
  "openai-compatible": { idPrefix: OPENAI_COMPATIBLE_PREFIX },
  "anthropic-compatible": { idPrefix: ANTHROPIC_COMPATIBLE_PREFIX, suffix: "/messages" },
  "custom-embedding": { idPrefix: CUSTOM_EMBEDDING_PREFIX, suffix: "/embeddings" },
};

export function nodeEndpoint(type, apiType) {
  if (typeof type !== "string" || !Object.hasOwn(NODE_TYPES, type)) return null;
  if (type !== "openai-compatible") return apiType === undefined ? NODE_TYPES[type].suffix : null;
  if (apiType === "chat") return "/chat/completions";
  if (apiType === "responses") return "/responses";
  return null;
}

function storedApiType(node) {
  if (node?.type === "openai-compatible") return resolveOpenAICompatibleApiType(node.id, { providerSpecificData: node });
}

// Imported node data can contain credentials or legacy headers. The node
// editor needs only the routing fields, not the underlying storage object.
export function publicNode(node) {
  const { id, name, prefix, type, createdAt, updatedAt } = node;
  const apiType = storedApiType(node);
  const endpoint = nodeEndpoint(type, apiType);
  const baseUrl = endpoint && normalizeProviderNodeBaseUrl(node.baseUrl, endpoint);
  return {
    id, name, prefix, type, createdAt, updatedAt, baseUrl: baseUrl || "",
    ...(apiType && { apiType, forceStream: node.forceStream === true }),
  };
}

export async function readNodeBody(request) {
  let body;
  try { body = await request.json(); } catch { return { error: "Invalid JSON body" }; }
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "JSON body must be an object" };
  return { body };
}

const NODE_FIELDS = new Set(["type", "name", "prefix", "apiType", "baseUrl", "forceStream"]);

// Return only supplied fields on PATCH. Never merge a cached node back over a
// concurrent edit: the repository applies this patch to its transactional read.
export async function readNodeInput(request, node = null, partial = false) {
  const input = await readNodeBody(request);
  if (input.error) return input;
  const { body } = input;
  if (Object.keys(body).some(key => !NODE_FIELDS.has(key) && !(node && ["id", "createdAt", "updatedAt"].includes(key)))) {
    return { error: "Unsupported provider node field" };
  }
  const { type = node ? node.type : "openai-compatible" } = body;
  if (node && (type !== node.type || (Object.hasOwn(body, "id") && body.id !== node.id)
    || (Object.hasOwn(body, "createdAt") && body.createdAt !== node.createdAt))) {
    return { error: "Provider node identity cannot be changed" };
  }
  if (Object.hasOwn(body, "updatedAt") && (typeof body.updatedAt !== "string" || !body.updatedAt.trim())) {
    return { error: "Invalid provider node version" };
  }
  const openAI = type === "openai-compatible";
  const currentApiType = storedApiType(node);
  const apiType = partial && !Object.hasOwn(body, "apiType") ? currentApiType : body.apiType;
  const endpoint = nodeEndpoint(type, apiType);
  if (!endpoint) return { error: "Invalid provider node type or API type" };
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
    fields.apiType = apiType;
  }
  if (Object.hasOwn(body, "forceStream")) {
    if (!openAI) return { error: "forceStream is only available for OpenAI-compatible nodes" };
    if (typeof body.forceStream !== "boolean") return { error: "forceStream must be a boolean" };
    fields.forceStream = body.forceStream;
  }
  if (partial && !Object.keys(fields).length && !Object.hasOwn(body, "baseUrl")) {
    return { error: "No provider node changes requested" };
  }
  // Store the effective legacy protocol along with its normalized root. Do
  // not leave an account's older API type in charge after a sparse edit.
  if (openAI && partial && apiType !== node.apiType) fields.apiType = apiType;
  if (!partial || Object.hasOwn(body, "baseUrl")) {
    fields.baseUrl = normalizeProviderNodeBaseUrl(body.baseUrl, endpoint);
    if (!fields.baseUrl) return { error: PROVIDER_NODE_URL_ERROR };
  } else {
    // Never propagate a malformed legacy destination to the account pool
    // during an unrelated edit. Normalize a full URL under its original API.
    const base = normalizeProviderNodeBaseUrl(node.baseUrl, nodeEndpoint(type, currentApiType));
    if (!base) return { error: PROVIDER_NODE_URL_ERROR };
    if (base !== node.baseUrl) fields.baseUrl = base;
  }
  if (!node) {
    fields.id = defaults.idPrefix + (openAI ? `${fields.apiType}-` : "") + generateId();
    fields.type = type;
  }
  return { fields, updatedAt: body.updatedAt };
}
