import { OPENAI_BLOCK, RESPONSES_ITEM } from "../../translator/schema/index.js";
import { getReviewedModelMetadata } from "../../providers/metadata/reviewed.js";
import { getEmbeddingProfile } from "../../providers/metadata/mediaModels.js";

const text = value => typeof value === "string" && value.length > 0;
const list = (value, valid) => Array.isArray(value) && value.length > 0 && value.every(valid);
const token = value => Number.isSafeInteger(value) && value >= 0;
const tokens = value => list(value, token);
const invalid = (param, error) => ({ param, error });

function routerPart(part) {
  const type = part?.type;
  if (type === OPENAI_BLOCK.TEXT) return text(part.text);
  if (type === OPENAI_BLOCK.IMAGE_URL) return text(part.image_url?.url);
  if (type === OPENAI_BLOCK.INPUT_AUDIO || type === OPENAI_BLOCK.INPUT_VIDEO || type === RESPONSES_ITEM.INPUT_FILE) {
    return text(part[type]?.data) && (part[type].format === undefined || text(part[type].format));
  }
  return false;
}

function jinaPart(part) {
  if (text(part)) return true;
  if (!part || typeof part !== "object" || Array.isArray(part)) return false;
  const keys = Object.keys(part);
  return keys.length === 1 && ["text", "image", "video", "audio"].includes(keys[0]) && text(part[keys[0]]);
}

function mistralPart(part) {
  return text(part) || (part?.type === OPENAI_BLOCK.IMAGE_URL && text(part.image_url?.url ?? part.image_url)) ||
    (part?.type === OPENAI_BLOCK.INPUT_AUDIO && text(part.input_audio));
}

// Counts describe the requested *output rows*, not the number of tokens or
// media parts. Never flatten a batch or stringify an unsupported input kind.
function embeddingInputs(provider, input, inputType) {
  if (text(input)) return { input, expected: 1 };
  if (list(input, text)) return { input, expected: input.length };
  if (provider === "openai" || provider === "openrouter" || provider === "selfhosted-embedding" ||
      provider.startsWith("openai-compatible-") || provider.startsWith("custom-embedding-")) {
    if (tokens(input)) return { input, expected: 1 };
    if (list(input, tokens)) return { input, expected: input.length };
  }
  if (provider === "openrouter") {
    // https://openrouter.ai/docs/api_reference/embeddings — parts form one
    // joint vector; a list of content groups is a batch of joint vectors.
    if (list(input, routerPart)) return { input: [{ content: input }], expected: 1 };
    if (list(input, item => list(item?.content, routerPart))) return { input, expected: input.length };
    if (list(input, document => list(document, text))) {
      if (inputType !== "document") return invalid("input_type", "Document chunks require input_type: document");
      return { input, documents: input, expected: input.reduce((sum, document) => sum + document.length, 0) };
    }
  }
  if (provider === "jina-ai") {
    if (jinaPart(input) || text(input?.pdf)) return { input, expected: 1 };
    if (list(input, part => jinaPart(part) || list(part?.content, jinaPart))) return { input, expected: input.length };
  }
  if (provider === "mistral") {
    if (mistralPart(input)) return { input, expected: 1 };
    if (list(input, mistralPart)) return { input, expected: input.length };
  }
  return invalid("input", "input must be a string or array of nonempty inputs supported by this embedding provider");
}

// Validate before selecting or refreshing an account. Share this plan with
// direct engine callers, and reuse it across quota fallback and token renewal.
export function prepareEmbeddingRequest(body, provider, model) {
  if (body.input == null || body.input === "") return invalid("input", "Missing required field: input");
  const plan = embeddingInputs(provider, body.input, body.input_type);
  if (plan.error) return plan;
  const voyage = provider === "voyage-ai";
  const jina = provider === "jina-ai";
  const nativeDimension = voyage || provider === "mistral";
  if (body.output_dimension != null && (!nativeDimension || (body.dimensions != null && body.dimensions !== body.output_dimension))) {
    return invalid("output_dimension", "Use one supported embedding dimension");
  }
  const dimensions = body.dimensions ?? body.output_dimension;
  if (dimensions != null && (!Number.isSafeInteger(dimensions) || dimensions < 1)) {
    return invalid("dimensions", "dimensions must be a positive integer");
  }
  const profile = provider === "cloudflare-ai" || provider === "nvidia" ? getEmbeddingProfile(provider, model) : null;
  if (provider === "cloudflare-ai") {
    if (!profile) return invalid("model", "Select a supported Workers AI embedding model");
    for (const field of ["truncate", "truncation", "modality", "pooling", "truncate_inputs"]) {
      if (body[field] != null) return invalid(field, "Unsupported Workers AI embedding parameter");
    }
  }
  const width = profile?.dimensions;
  if (width && dimensions != null && (width.fixed ? dimensions !== width.default : dimensions > width.max)) {
    return invalid("dimensions", "Unsupported output dimension for this embedding model");
  }
  if (voyage && dimensions != null) {
    const limits = getReviewedModelMetadata(provider, model)?.limits?.dimensions;
    if (limits && dimensions !== limits.default && !limits.choices?.includes(dimensions)) {
      return invalid("dimensions", "Unsupported output dimension for this embedding model");
    }
  }
  if (body.output_dtype != null && body.output_dtype !== "float") return invalid("output_dtype", "Only float embeddings are supported");
  if (body.embedding_type != null && (jina ? body.encoding_format != null && body.encoding_format !== body.embedding_type : body.embedding_type !== "float")) {
    return invalid("embedding_type", "Unsupported or conflicting embedding type");
  }
  const encoding = body.encoding_format ?? (jina ? body.embedding_type : null) ?? "float";
  if (encoding !== "float" && encoding !== "base64") return invalid("encoding_format", "encoding_format must be float or base64");
  const params = { input: plan.input, dimensions, encoding_format: encoding };
  const type = body.input_type;
  if (profile?.inputTypeRequired && type == null) return invalid("input_type", "Specify input_type: query for searching or passage for indexing");
  if (type != null) {
    const allowed = provider === "nvidia" ? ["query", "passage"] : voyage ? ["query", "document"] : null;
    if (allowed ? !allowed.includes(type) : provider !== "openrouter" || !text(type) || !type.trim()) {
      return invalid("input_type", allowed ? `input_type must be ${allowed.join(" or ")}` : "Unsupported input_type for this embedding provider");
    }
    params.input_type = type;
  }
  if (provider === "nvidia") {
    // NIM's query and passage modes are not interchangeable. Never guess a
    // retrieval role or silently turn an explicit image into literal text.
    const modes = body.modality;
    if (modes != null) {
      const valid = value => ["text", "image", "text_image"].includes(value);
      if (!valid(modes) && !(list(modes, valid) && (modes.length === 1 || modes.length === plan.expected))) {
        return invalid("modality", "Specify one supported modality or one for each input");
      }
      if (profile?.inputTypeRequired && type === "query" && (Array.isArray(modes) ? modes.some(mode => mode !== "text") : modes !== "text")) {
        return invalid("modality", "NVIDIA image embeddings require input_type: passage");
      }
      params.modality = modes;
    }
    if (body.truncate != null) {
      if (!(profile?.truncationModes ?? ["START", "END", "NONE"]).includes(body.truncate)) return invalid("truncate", "Invalid embedding truncation mode");
      params.truncate = body.truncate;
    }
  } else if (voyage && body.truncation != null) {
    if (typeof body.truncation !== "boolean") return invalid("truncation", "truncation must be a boolean");
    params.truncation = body.truncation;
  } else if (jina) {
    if (body.task != null) {
      if (!text(body.task)) return invalid("task", "Invalid embedding task");
      params.task = body.task;
    }
    for (const field of ["normalized", "truncate"]) {
      if (body[field] == null) continue;
      if (typeof body[field] !== "boolean") return invalid(field, `${field} must be a boolean`);
      params[field] = body[field];
    }
  }
  return { params, expected: plan.expected, documents: plan.documents, defaultWidth: width?.default };
}
