import { getModelKind, PROVIDER_MODELS } from "@/shared/constants/models";
import { isConnectionModelEnabled, routableAccount } from "@/shared/utils/enabledModels.js";
import { createDisabledModelMatcher, disabledModelIdsByProvider } from "@/shared/utils/disabledModels.js";
import { nativeProfileAllows } from "open-sse/services/nativeProfileGuard.js";

export const COUNT_TOKENS = "countTokens";
const EMBED = "embedContent";
const BATCH_EMBED = "batchEmbedContents";
export const GEMINI_JSON_METHODS = Object.freeze([COUNT_TOKENS, EMBED, BATCH_EMBED]);
const COUNT_KINDS = new Set(["llm", "image", "tts", "embedding"]);
const registeredKinds = new Map();
for (const row of PROVIDER_MODELS.gemini) {
  const kind = getModelKind(row, "llm");
  if (COUNT_KINDS.has(kind)) registeredKinds.set(row.id, kind);
}
const MAX_BATCH_REQUESTS = 100;
// Leave room for a full batch of native floating-point vectors, not unlimited
// provider output. Counts carry only totals and small modality breakdowns.
export const GEMINI_JSON_LIMITS = Object.freeze({
  [COUNT_TOKENS]: 256 * 1024,
  [EMBED]: 256 * 1024,
  [BATCH_EMBED]: 8 * 1024 * 1024,
});

// Only the public resource prefix and this router's Gemini namespace are
// removable. Never coerce other providers, arbitrary paths or action suffixes.
export function geminiNativeModelId(value) {
  if (typeof value !== "string") return null;
  const id = value.replace(/^models\//i, "").replace(/^gemini\//, "");
  return /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(id) ? id : null;
}

export function nativeJsonModelKind(modelId, action) {
  const kind = registeredKinds.get(modelId);
  return action === COUNT_TOKENS || kind === "embedding" ? kind : null;
}

export function geminiModelDisabled(disabled, modelId, prefix) {
  const ids = disabledModelIdsByProvider(disabled, "gemini", prefix);
  return createDisabledModelMatcher("gemini", ids)(modelId);
}

// The discovery union is not an authorization decision. Check the account
// that will actually receive the request, including its own enabledModels.
export function admitsNativeAction(account, modelId, kind, disabled) {
  const prefix = account.providerSpecificData?.prefix;
  return (!account.provider || account.provider === "gemini")
    && (account.authType == null || account.authType === "apikey")
    && typeof account.apiKey === "string" && /^[\x21-\x7e]+$/.test(account.apiKey)
    && routableAccount(account)
    && nativeProfileAllows("gemini", account.id ?? account.connectionId, modelId, kind)
    && isConnectionModelEnabled(account, "gemini", modelId)
    && (!prefix || !geminiModelDisabled(disabled, modelId, prefix));
}

const COUNT_FIELDS = new Set(["model", "contents", "generateContentRequest", "generate_content_request"]);
const GENERATE_FIELDS = new Set([
  "model", "contents", "tools", "toolConfig", "tool_config", "safetySettings", "safety_settings",
  "systemInstruction", "system_instruction", "generationConfig", "generation_config", "cachedContent", "cached_content",
  "serviceTier", "service_tier", "store",
]);
const EMBED_FIELDS = new Set([
  "model", "content", "taskType", "task_type", "title", "outputDimensionality", "output_dimensionality",
]);
const BATCH_FIELDS = new Set(["model", "requests"]);
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const hasOnly = (value, fields) => Object.keys(value).every(key => fields.has(key));
const sameModel = (value, modelId) => value === undefined || geminiNativeModelId(value) === modelId;
const hasBoth = (value, camel, snake) => Object.hasOwn(value, camel) && Object.hasOwn(value, snake);
const dimensions = item => item.outputDimensionality === undefined ? item.output_dimensionality : item.outputDimensionality;
const structuredParts = new Set([
  "inlineData", "inline_data", "fileData", "file_data", "functionCall", "function_call",
  "functionResponse", "function_response", "executableCode", "executable_code", "codeExecutionResult", "code_execution_result",
]);

function validPart(part) {
  if (!object(part)) return false;
  if (part.text !== undefined) return typeof part.text === "string";
  return Object.keys(part).some(key => structuredParts.has(key) && object(part[key]));
}

// Tokenization accepts isolated turns, including function responses without
// their original calls. Do not translate, repair history or inject prompts.
function validContent(content) {
  return object(content) && Array.isArray(content.parts) && content.parts.length > 0 && content.parts.every(validPart);
}

function validContents(contents) {
  return Array.isArray(contents) && contents.length > 0 && contents.every(validContent);
}

function validEmbedding(item, modelId) {
  if (!object(item) || !hasOnly(item, EMBED_FIELDS) || !sameModel(item.model, modelId) || !validContent(item.content)
    || hasBoth(item, "taskType", "task_type") || hasBoth(item, "outputDimensionality", "output_dimensionality")) return false;
  const size = dimensions(item);
  const task = item.taskType === undefined ? item.task_type : item.taskType;
  return (size === undefined || (Number.isSafeInteger(size) && size > 0 && size <= 0x7fffffff))
    && (task === undefined || (typeof task === "string" && task.trim()) || (Number.isSafeInteger(task) && task >= 0))
    && (item.title === undefined || typeof item.title === "string");
}

// The path is the only source of routing authority. In particular Google can
// select each batch item from its body model independently of the path model.
export function prepareGeminiJson(body, modelId, action) {
  if (!sameModel(body.model, modelId)) return null;
  const model = `models/${modelId}`;
  if (action === COUNT_TOKENS) {
    if (!hasOnly(body, COUNT_FIELDS) || hasBoth(body, "generateContentRequest", "generate_content_request")) return null;
    const field = Object.hasOwn(body, "generate_content_request") ? "generate_content_request" : "generateContentRequest";
    if (Object.hasOwn(body, "contents")) {
      return !Object.hasOwn(body, field) && validContents(body.contents) ? { contents: body.contents } : null;
    }
    const nested = body[field];
    if (!object(nested) || !hasOnly(nested, GENERATE_FIELDS) || !sameModel(nested.model, modelId)
        || !validContents(nested.contents)) return null;
    return { [field]: { ...nested, model } };
  }
  if (action === EMBED) return validEmbedding(body, modelId) ? { ...body, model } : null;
  const { requests } = body;
  if (action !== BATCH_EMBED || !hasOnly(body, BATCH_FIELDS) || !Array.isArray(requests) || !requests.length
      || requests.length > MAX_BATCH_REQUESTS || !requests.every(item => validEmbedding(item, modelId))) return null;
  return { requests: requests.map(item => ({ ...item, model })) };
}

function validVector(embedding, item) {
  const values = embedding?.values;
  const requested = dimensions(item);
  return embedding?.error == null && Array.isArray(values) && values.length > 0
    && (requested === undefined || requested === values.length) && values.every(Number.isFinite);
}

export function validGeminiJsonResponse(value, action, body) {
  if (!object(value) || value.error != null || value.response?.error != null) return false;
  if (action === COUNT_TOKENS) {
    const count = value.totalTokens === undefined ? value.total_tokens : value.totalTokens;
    const cached = value.cachedContentTokenCount === undefined ? value.cached_content_token_count : value.cachedContentTokenCount;
    return Number.isSafeInteger(count) && count >= 0 && (value.total_tokens === undefined || value.total_tokens === count)
      && (cached === undefined || (Number.isSafeInteger(cached) && cached >= 0 && cached <= count))
      && (value.cached_content_token_count === undefined || value.cached_content_token_count === cached);
  }
  if (action === EMBED) return validVector(value.embedding, body);
  if (!Array.isArray(value.embeddings) || value.embeddings.length !== body.requests.length) return false;
  let defaultSize;
  return value.embeddings.every((embedding, index) => {
    const item = body.requests[index];
    if (!validVector(embedding, item)) return false;
    if (dimensions(item) !== undefined) return true;
    defaultSize ??= embedding.values.length;
    return embedding.values.length === defaultSize;
  });
}
