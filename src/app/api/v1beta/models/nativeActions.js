import { getModelKind, PROVIDER_MODELS } from "@/shared/constants/models";
import { isConnectionModelEnabled, routableAccount } from "@/shared/utils/enabledModels.js";
import { createDisabledModelMatcher, disabledModelIdsByProvider } from "@/shared/utils/disabledModels.js";
import { nativeProfileAllows } from "open-sse/services/nativeProfileGuard.js";
import { GEMINI_ROLE, ROLE } from "open-sse/translator/schema/roles.js";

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
for (const row of PROVIDER_MODELS["gemini-tts-models"] || []) registeredKinds.set(row.id, "tts");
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

export function geminiActionModelKind(modelId, action) {
  const kind = registeredKinds.get(modelId);
  if (action === EMBED || action === BATCH_EMBED) return kind === "embedding" ? kind : null;
  return kind;
}

export function geminiModelDisabled(disabled, modelId, prefix) {
  const ids = disabledModelIdsByProvider(disabled, "gemini", prefix);
  return createDisabledModelMatcher("gemini", ids)(modelId);
}

// The discovery union is not an authorization decision. Check the account
// that will actually receive the request, including its own enabledModels.
export function admitsGeminiRoute(account, modelId, kind, disabled) {
  const prefix = account.providerSpecificData?.prefix;
  return (!account.provider || account.provider === "gemini")
    && routableAccount(account)
    && nativeProfileAllows("gemini", account.id ?? account.connectionId, modelId, kind)
    && isConnectionModelEnabled(account, "gemini", modelId)
    && (!prefix || !geminiModelDisabled(disabled, modelId, prefix));
}

export function admitsNativeAction(account, modelId, kind, disabled) {
  return (account.authType == null || account.authType === "apikey")
    && typeof account.apiKey === "string" && /^[\x21-\x7e]+$/.test(account.apiKey)
    && admitsGeminiRoute(account, modelId, kind, disabled);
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
const nonempty = value => typeof value === "string" && value.trim().length > 0;
const PART_FIELDS = [
  "text", "inlineData", "inline_data", "fileData", "file_data", "functionCall", "function_call",
  "functionResponse", "function_response", "executableCode", "executable_code", "codeExecutionResult", "code_execution_result",
  "toolCall", "tool_call", "toolResponse", "tool_response",
];

function validPart(part, mediaOnly = false) {
  if (!object(part)) return false;
  // Part.data is a protobuf oneof. Null is unset, not a second payload or
  // a reason to hide a populated proto-name field. Arguments remain opaque.
  let field;
  for (const key of PART_FIELDS) {
    if (part[key] == null) continue;
    if (field) return false;
    field = key;
  }
  if (!field) return false;
  const value = part[field];
  if (field === "text") return !mediaOnly && typeof value === "string";
  if (!object(value)) return false;
  if (field === "inlineData" || field === "inline_data") {
    return nonempty(value.mimeType ?? value.mime_type) && nonempty(value.data);
  }
  if (field === "fileData" || field === "file_data") {
    const mime = value.mimeType ?? value.mime_type;
    return (mime == null || nonempty(mime)) && nonempty(value.fileUri ?? value.file_uri);
  }
  if (mediaOnly) return false;
  if (field === "functionCall" || field === "function_call") {
    return nonempty(value.name) && (value.args == null || object(value.args));
  }
  if (field === "functionResponse" || field === "function_response") {
    return nonempty(value.name) && object(value.response)
      && (value.parts == null || (Array.isArray(value.parts) && value.parts.every(item => validPart(item, true))));
  }
  if (field === "executableCode" || field === "executable_code") return nonempty(value.code);
  if (field === "codeExecutionResult" || field === "code_execution_result") {
    return value.outcome != null && (value.output == null || typeof value.output === "string");
  }
  // Built-in tools carry their own opaque signatures. They are not user
  // function calls and must not be rewritten as another tool's history.
  const type = value.toolType ?? value.tool_type;
  if (!nonempty(type) && !(Number.isSafeInteger(type) && type >= 0)) return false;
  return field === "toolCall" || field === "tool_call" ? value.args == null || object(value.args) : object(value.response);
}

// Tokenization accepts isolated turns, including function responses without
// their original calls. Do not translate, repair history or inject prompts.
function validContent(content, system = false) {
  return object(content) && (content.role == null || content.role === GEMINI_ROLE.USER || content.role === GEMINI_ROLE.MODEL
      || (system && content.role === ROLE.SYSTEM))
    && Array.isArray(content.parts) && content.parts.length > 0 && content.parts.every(part => validPart(part));
}

function validContents(contents) {
  return Array.isArray(contents) && contents.length > 0 && contents.every(item => validContent(item));
}

function validTool(tool) {
  if (!object(tool) || hasBoth(tool, "functionDeclarations", "function_declarations")) return false;
  const declarations = tool.functionDeclarations ?? tool.function_declarations;
  return declarations == null || (Array.isArray(declarations) && declarations.every(item => object(item) && nonempty(item.name)));
}

function populatedPart(part) {
  if (!object(part)) return false;
  for (const key in part) if (Object.hasOwn(part, key) && part[key] != null) return true;
  return false;
}

// The chat translator owns role aliases, signed history and provider-specific
// parts. Check the native container shape before handing a request to it.
export function validGeminiPrompt(request, translated = true) {
  if (request.systemInstruction != null && request.system_instruction != null) return false;
  const system = request.systemInstruction ?? request.system_instruction;
  if (system != null && !validContent(system, true)) return false;
  if (!translated) return validContents(request.contents);
  return Array.isArray(request.contents) && request.contents.length > 0 && request.contents.every(turn =>
    object(turn) && Array.isArray(turn.parts) && turn.parts.length > 0
    && turn.parts.every(populatedPart));
}

function validGeneration(request) {
  if (!object(request) || !hasOnly(request, GENERATE_FIELDS) || !validGeminiPrompt(request, false)
      || hasBoth(request, "generationConfig", "generation_config") || hasBoth(request, "safetySettings", "safety_settings")
      || hasBoth(request, "toolConfig", "tool_config") || hasBoth(request, "cachedContent", "cached_content")
      || hasBoth(request, "serviceTier", "service_tier")) return false;
  const config = request.generationConfig ?? request.generation_config;
  const tools = request.toolConfig ?? request.tool_config;
  const safety = request.safetySettings ?? request.safety_settings;
  const cached = request.cachedContent ?? request.cached_content;
  const tier = request.serviceTier ?? request.service_tier;
  return (config == null || object(config))
    && (request.store == null || typeof request.store === "boolean")
    && (tier == null || nonempty(tier) || (Number.isSafeInteger(tier) && tier >= 0))
    && (tools == null || object(tools)) && (cached == null || nonempty(cached))
    && (safety == null || (Array.isArray(safety) && safety.every(object)))
    && (request.tools == null || (Array.isArray(request.tools) && request.tools.every(validTool)));
}

function validEmbedding(item, modelId) {
  if (!object(item) || !hasOnly(item, EMBED_FIELDS) || !sameModel(item.model, modelId) || !validContent(item.content)
    || hasBoth(item, "taskType", "task_type") || hasBoth(item, "outputDimensionality", "output_dimensionality")) return false;
  const size = dimensions(item);
  const task = item.taskType === undefined ? item.task_type : item.taskType;
  return (size === undefined || (Number.isSafeInteger(size) && size > 0 && size <= 0x7fffffff))
    && (task === undefined || nonempty(task) || (Number.isSafeInteger(task) && task >= 0 && task <= 0x7fffffff))
    && (item.title === undefined || (typeof item.title === "string" && (task === "RETRIEVAL_DOCUMENT" || task === 2)));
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
    if (!validGeneration(nested) || !sameModel(nested.model, modelId)) return null;
    return { [field]: { ...nested, model } };
  }
  if (action === "generateContent" || action === "streamGenerateContent") {
    if (!validGeneration(body)) return null;
    return body.model === undefined ? body : { ...body, model };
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

// Modality details may be partial. No reported component (or their sum)
// can exceed its owning total. Reject ambiguous field spellings.
export function validGeminiTokenDetails(details, limit) {
  if (details === undefined) return true;
  if (!Array.isArray(details)) return false;
  let sum = 0;
  const seen = new Set();
  for (const row of details) {
    if (!object(row) || !nonempty(row.modality) || seen.has(row.modality) || hasBoth(row, "tokenCount", "token_count")) return false;
    const count = row.tokenCount ?? row.token_count;
    if (!Number.isSafeInteger(count) || count < 0) return false;
    sum += count;
    if (!Number.isSafeInteger(sum) || sum > limit) return false;
    seen.add(row.modality);
  }
  return true;
}

export function validGeminiJsonResponse(value, action, body) {
  if (!object(value) || value.error != null || value.response?.error != null) return false;
  if (action === COUNT_TOKENS) {
    const count = value.totalTokens === undefined ? value.total_tokens : value.totalTokens;
    const cached = value.cachedContentTokenCount === undefined ? value.cached_content_token_count : value.cachedContentTokenCount;
    return Number.isSafeInteger(count) && count >= 0 && (value.total_tokens === undefined || value.total_tokens === count)
      && (cached === undefined || (Number.isSafeInteger(cached) && cached >= 0 && cached <= count))
      && (value.cached_content_token_count === undefined || value.cached_content_token_count === cached)
      && !hasBoth(value, "promptTokensDetails", "prompt_tokens_details") && !hasBoth(value, "cacheTokensDetails", "cache_tokens_details")
      && validGeminiTokenDetails(value.promptTokensDetails ?? value.prompt_tokens_details, count)
      && validGeminiTokenDetails(value.cacheTokensDetails ?? value.cache_tokens_details, cached ?? count);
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
