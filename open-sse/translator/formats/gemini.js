// Gemini helper functions for translator

import { safeParseJSON } from "../concerns/json.js";
import { normalizeMediaPart, splitToolResultContent, isExplicitToolMediaPart, googleInlineTextBlob } from "../concerns/multimodal.js";
import { GEMINI_ROLE, OPENAI_BLOCK, TOOL_ERROR_PREFIX } from "../schema/index.js";
import { collapseTextParts } from "../concerns/message.js";
import { isGemini4Model } from "../../config/models.js";
import { FORMATS } from "../formats.js";
import { readOutputTokenCap } from "./maxTokens.js";
import { getThinkingContext, setThinkingContext } from "../concerns/thinking.js";
import { normalizeGeminiToolHistory } from "../concerns/geminiToolHistory.js";
import { googleExtensionSignature } from "../concerns/thoughtSignature.js";
import { forEachToolSubschema, localToolSchemaTarget } from "../../utils/toolSchemaTraversal.js";

// Representative unsupported constraints retained for public imports.
// Legacy requests are projected onto the closed Schema dialect below.
export const UNSUPPORTED_SCHEMA_CONSTRAINTS = [
  "exclusiveMinimum", "exclusiveMaximum", "format", "multipleOf",
  // Array keywords the Gemini schema proto has no field for. Agent tool
  // schemas set these routinely, and one occurrence rejects the whole request
  // with "Unknown name ...: Cannot find field".
  "uniqueItems", "contains",
  // 2020-12 keywords with no Gemini equivalent
  "unevaluatedProperties", "unevaluatedItems", "contentSchema", "prefixItems",
  // Claude rejects these in VALIDATED mode
  "default", "examples", "example",
  // JSON Schema meta keywords
  "$schema", "$defs", "definitions", "const", "$ref", "$comment", "$id",
  // Annotation keywords (rejected by Gemini/Antigravity - e.g. MCP tool schemas set these)
  "deprecated", "readOnly", "writeOnly",
  // Object validation keywords (not supported)
  "additionalProperties", "propertyNames", "patternProperties", "enumDescriptions", "strict",
  // Composition is lowered before dispatch.
  "anyOf", "oneOf", "allOf", "not",
  // Dependency keywords (not supported)
  "dependencies", "dependentSchemas", "dependentRequired",
  // Other unsupported keywords
  "title", "optional", "~optional", "if", "then", "else", "contentMediaType", "contentEncoding",
  // Vendor-specific extensions from OpenAI / Anthropic / MCP / Cursor
  "encrypted", "cache_control",
  // UI/Styling properties (from Cursor tools - NOT JSON Schema standard)
  "cornerRadius", "fillColor", "fontFamily", "fontSize", "fontWeight",
  "gap", "padding", "strokeColor", "strokeThickness", "textColor",
  // Non-standard annotation/error keywords used by some MCP tool schemas (#4283).
  // Gemini's schema proto has no field for these and rejects the whole request with
  // "Unknown name X: Cannot find field" if any nested schema node carries them.
  "errorMessage", "errorMessages", "x-errorMessage", "x-errorMessages",
  "markdownDescription", "x-intellij-html-description",
  "x-taplo-info", "x-taplo", "doNotSuggest", "suggestSortText",
  "minProperties", "maxProperties"
];

// Default safety settings
export const DEFAULT_SAFETY_SETTINGS = [
  { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "OFF" },
  { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "OFF" },
  { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "OFF" },
  { category: "HARM_CATEGORY_HARASSMENT", threshold: "OFF" },
  { category: "HARM_CATEGORY_CIVIC_INTEGRITY", threshold: "OFF" }
];

// Convert OpenAI content to Gemini parts
export function convertOpenAIContentToParts(content) {
  const parts = [];

  if (typeof content === "string") {
    if (content.trim() !== "") {
      parts.push({ text: content });
    }
  } else if (Array.isArray(content)) {
    for (const item of content) {
      if (!isSchemaObject(item)) throw invalidSchemaBound("Expected a typed content block.", "messages.content");
      const start = parts.length;
      const signature = googleExtensionSignature(item, "messages.content");
      const inlineText = googleInlineTextBlob(item);
      if (inlineText) {
        parts.push({ inlineData: inlineText });
      } else if (item.type === OPENAI_BLOCK.TEXT && typeof item.text === "string" && (signature !== undefined || item.text.trim() !== "")) {
        parts.push({ text: item.text });
      } else if (item.type === OPENAI_BLOCK.IMAGE_URL && item.image_url?.url?.startsWith("data:")) {
        const url = item.image_url.url;
        const commaIndex = url.indexOf(",");
        if (commaIndex !== -1) {
          const mimePart = url.substring(5, commaIndex); // skip "data:"
          const data = url.substring(commaIndex + 1);
          const mimeType = mimePart.split(";")[0];

          parts.push({
            inlineData: { mime_type: mimeType, data: data }
          });
        }
      } else if (item.type === OPENAI_BLOCK.IMAGE_URL && item.image_url?.url && (item.image_url.url.startsWith("http://") || item.image_url.url.startsWith("https://"))) {
        parts.push({
          fileData: { fileUri: item.image_url.url, mimeType: item.image_url.mime_type || item.image_url.mimeType || "image/*" }
        });
      } else if (item.type === OPENAI_BLOCK.INPUT_AUDIO && item.input_audio?.data) {
        const format = item.input_audio.format || "wav";
        const mimeType = format === "mp3" ? "audio/mpeg" : `audio/${format}`;
        parts.push({
          inlineData: { mime_type: mimeType, data: item.input_audio.data }
        });
      } else if (item.type === OPENAI_BLOCK.AUDIO_URL && item.audio_url?.url?.startsWith("data:")) {
        const url = item.audio_url.url;
        const commaIndex = url.indexOf(",");
        if (commaIndex !== -1) {
          const mimePart = url.substring(5, commaIndex);
          const data = url.substring(commaIndex + 1);
          const mimeType = mimePart.split(";")[0];
          parts.push({
            inlineData: { mime_type: mimeType, data: data }
          });
        }
      } else if (item.type === OPENAI_BLOCK.FILE && item.file?.file_data?.startsWith("data:")) {
        const url = item.file.file_data;
        const commaIndex = url.indexOf(",");
        if (commaIndex !== -1) {
          const mimeType = url.substring(5, commaIndex).split(";")[0];
          const data = url.substring(commaIndex + 1);
          parts.push({ inlineData: { mime_type: mimeType, data: data } });
        }
      } else if ((item.type === OPENAI_BLOCK.VIDEO_URL || item.type === "video_url") && item.video_url?.url) {
        const url = item.video_url.url;
        if (url.startsWith("data:")) {
          const commaIndex = url.indexOf(",");
          if (commaIndex !== -1) {
            const mimeType = url.substring(5, commaIndex).split(";")[0] || "video/mp4";
            const data = url.substring(commaIndex + 1);
            parts.push({ inlineData: { mime_type: mimeType, data: data } });
          }
        } else if (url.startsWith("http://") || url.startsWith("https://")) {
          parts.push({ fileData: { fileUri: url, mimeType: "video/mp4" } });
        }
      } else if ((item.type === OPENAI_BLOCK.INPUT_VIDEO || item.type === "input_video") && item.input_video?.data) {
        const format = item.input_video.format || "mp4";
        const mimeType = `video/${format}`;
        parts.push({ inlineData: { mime_type: mimeType, data: item.input_video.data } });
      }
      if (parts.length > start && signature !== undefined) parts.at(-1).thoughtSignature = signature;
    }
  }

  return parts;
}

// Native Google pivots must not join separately signed text Parts. Final Chat
// lowering still applies its ordinary string-safe content policy afterward.
export function collapseGeminiParts(parts) {
  return parts.some(part => googleInlineTextBlob(part) || typeof part.extra_content?.google?.thought_signature === "string") ? parts : collapseTextParts(parts);
}

// Proto JSON can encode int64 values as strings, including exponent notation.
// Check the decimal digits before converting to Number: rounding can otherwise
// turn a fractional or unsafe value into an apparently safe integer.
export function protobufSchemaBound(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? (value === 0 ? 0 : value) : null;
  if (typeof value !== "string") return null;
  const match = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(value);
  // `$` can also match before a final line terminator; whitespace is not part
  // of the protobuf JSON number, even when Number() would accept it.
  if (!match || match[0] !== value) return null;
  const fraction = match[3] || "";
  let digits = (match[2] + fraction).replace(/^0+/, "");
  if (!digits) return 0;
  if (match[1]) return null;
  const exponent = Number(match[4] || 0);
  if (!Number.isSafeInteger(exponent)) return null;
  const scale = exponent - fraction.length;
  if (scale < 0) {
    const places = -scale;
    if (places >= digits.length || /[^0]/.test(digits.slice(-places))) return null;
    digits = digits.slice(0, -places);
  } else {
    // No safe integer has more than 16 decimal digits; avoid huge allocations.
    if (digits.length + scale > 16) return null;
    digits += "0".repeat(scale);
  }
  const number = Number(digits);
  return Number.isSafeInteger(number) ? number : null;
}

function invalidSchemaBound(message, param) {
  return Object.assign(new Error(message), {
    code: "unsupported_parameter", type: "invalid_request_error", status: 400, param,
  });
}

// ProtoJSON accepts the proto field name too. Resolve aliases only at their
// protocol position, never in arbitrary properties, examples, args or results.
function protoFields(source, fields, param, preserveSpelling = false) {
  if (!isSchemaObject(source)) throw invalidSchemaBound("Expected a Google request object.", param);
  let result = source;
  for (const [key, alias] of fields) {
    const value = source[key];
    const other = source[alias];
    if (other === undefined && value !== null) continue;
    if (value != null && other != null) {
      throw invalidSchemaBound(`Supply only one of ${key} and ${alias}.`, param || key);
    }
    if (preserveSpelling && other != null && value === undefined) continue;
    if (result === source) result = { ...source };
    if (value === null) delete result[key];
    if (other == null || !preserveSpelling) delete result[alias];
    if (other != null && !preserveSpelling) result[key] = other;
  }
  return result;
}

const SCHEMA_ALIASES = [
  ["minItems", "min_items"], ["maxItems", "max_items"],
  ["minLength", "min_length"], ["maxLength", "max_length"],
  ["minProperties", "min_properties"], ["maxProperties", "max_properties"],
  ["propertyOrdering", "property_ordering"], ["anyOf", "any_of"],
  ["enumDescriptions", "enum_descriptions"], ["additionalProperties", "additional_properties"],
];
const PROTO_TYPES = [null, "string", "number", "integer", "boolean", "array", "object", "null"];

function protoType(type) {
  if (typeof type === "number" || (typeof type === "string" && /^[1-7]$/.test(type))) {
    return PROTO_TYPES[type] ?? type;
  }
  return typeof type === "string" ? type.toLowerCase() : type;
}

export function googleSchemaFields(schema, param) {
  // Explicit null bounds remain invalid, as distinct from an unset alias
  // alongside the actual value. Only process fields supplied by this node.
  let result = schema;
  for (const [key, alias] of SCHEMA_ALIASES) {
    if (schema[alias] === undefined) continue;
    if (schema[key] != null && schema[alias] != null) throw invalidSchemaBound(`Supply only one spelling of ${key}.`, param);
    if (result === schema) result = { ...schema };
    result[key] = schema[key] ?? schema[alias];
    delete result[alias];
  }
  const type = protoType(result.type);
  if (type !== result.type) result = { ...result, type };
  return result;
}

// Gemini's legacy Schema is an OpenAPI/protobuf dialect, not JSON Schema.
export function geminiSchemaToJSONSchema(schema, preservePropertyOrdering = false, param = "tools") {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return schema;
  const { nullable, enumDescriptions, propertyOrdering, ...result } = googleSchemaFields(schema, param);
  if (preservePropertyOrdering && propertyOrdering !== undefined) result.propertyOrdering = structuredClone(propertyOrdering);
  for (const key of ["minItems", "maxItems", "minLength", "maxLength", "minProperties", "maxProperties"]) {
    if (!Object.hasOwn(result, key)) continue;
    const bound = protobufSchemaBound(result[key]);
    if (bound === null) throw invalidSchemaBound(`Schema ${key} must be a safe nonnegative integer.`, param);
    result[key] = bound;
  }
  for (const [min, max] of [["minItems", "maxItems"], ["minLength", "maxLength"], ["minProperties", "maxProperties"]]) {
    if (result[min] > result[max]) throw invalidSchemaBound(`Schema ${min} must not exceed ${max}.`, param);
  }
  const convert = child => geminiSchemaToJSONSchema(child, preservePropertyOrdering, param);
  // Schema maps have arbitrary property names, which must never be interpreted
  // as keywords. Dependency arrays are property names, not subschemas.
  for (const key of ["properties", "$defs", "definitions", "patternProperties", "dependentSchemas", "dependencies"]) {
    if (result[key] && typeof result[key] === "object" && !Array.isArray(result[key])) {
      result[key] = Object.fromEntries(Object.entries(result[key]).map(([name, child]) => [name, convert(child)]));
    }
  }
  for (const key of ["items", "additionalItems", "additionalProperties", "unevaluatedProperties", "unevaluatedItems", "contains", "not", "if", "then", "else", "propertyNames", "contentSchema"]) {
    if (key === "items" && Array.isArray(result[key])) result[key] = result[key].map(convert);
    else if (result[key] && typeof result[key] === "object" && !Array.isArray(result[key])) result[key] = convert(result[key]);
  }
  for (const key of ["anyOf", "oneOf", "allOf", "prefixItems"]) {
    if (Array.isArray(result[key])) result[key] = result[key].map(convert);
  }
  if (nullable === true) {
    if (!result.type || result.enum || result.anyOf || result.oneOf || result.allOf) {
      return { anyOf: [result, { type: "null" }] };
    }
    result.type = [...new Set([...(Array.isArray(result.type) ? result.type : [result.type]), "null"])];
  }
  return result;
}

// Keep native search settings on Google-to-Google pivots only. They must not
// appear as undocumented function tools or client fields on a Chat request.
const searchByPivot = new WeakMap();
export function googleSearchTools(body) {
  return searchByPivot.get(body);
}

export function copyGeminiRequestControls(result, request) {
  const config = request.generationConfig || {};
  if (request.tools) {
    let search;
    for (const group of request.tools) {
      if (group.googleSearch) (search ??= []).push({ googleSearch: group.googleSearch });
      if (group.googleSearchRetrieval) (search ??= []).push({ googleSearchRetrieval: group.googleSearchRetrieval });
    }
    if (search) searchByPivot.set(result, search);
  }
  if (config.topK !== undefined) result.top_k = config.topK;
  if (config.seed !== undefined) result.seed = config.seed;
  if (Array.isArray(config.stopSequences)) result.stop = [...config.stopSequences];
  const hasSchema = config.responseJsonSchema != null || config.responseSchema != null;
  if (hasSchema && config.responseMimeType != null && config.responseMimeType !== "application/json") {
    throw invalidSchemaBound("Google structured output requires application/json.", "generationConfig.responseMimeType");
  }
  if (hasSchema || config.responseMimeType === "application/json") {
    const schema = config.responseJsonSchema ?? (config.responseSchema ? geminiSchemaToJSONSchema(config.responseSchema, true, "generationConfig.responseSchema") : undefined);
    result.response_format = schema === undefined ? { type: "json_object" }
      : { type: "json_schema", json_schema: { name: "response", schema } };
  }
  const choice = request.toolConfig?.functionCallingConfig;
  if (!choice) return;
  if (choice.mode === "NONE") result.tool_choice = "none";
  else if (choice.mode === "ANY" && choice.allowedFunctionNames?.length === 1) {
    result.tool_choice = { type: OPENAI_BLOCK.FUNCTION, function: { name: choice.allowedFunctionNames[0] } };
  } else if (["ANY", "AUTO", "VALIDATED"].includes(choice.mode)) {
    const mode = choice.mode === "ANY" ? "required" : "auto";
    result.tool_choice = choice.allowedFunctionNames?.length ? {
      type: "allowed_tools", allowed_tools: { mode, tools: choice.allowedFunctionNames.map(name => ({ type: OPENAI_BLOCK.FUNCTION, function: { name } })) },
    } : mode;
  }
}


// Only explicit content blocks in result/output arrays are attachments. A
// record with an inlineData property, nested examples and JSON strings are data.
function normalizeResultMedia(part) {
  const media = normalizeMediaPart(part);
  const signature = part?.thoughtSignature ?? part?.thought_signature;
  return media && typeof signature === "string"
    ? { ...media, extra_content: { google: { thought_signature: signature } } } : media;
}

function splitGeminiResponseMedia(response, convertMedia) {
  let cleaned = response;
  const media = [];
  for (const key of ["result", "output"]) {
    if (!Array.isArray(response?.[key])) continue;
    let remaining;
    const values = response[key];
    for (let index = 0; index < values.length; index++) {
      const item = values[index];
      const normalized = isExplicitToolMediaPart(item) ? normalizeResultMedia(item) : null;
      const converted = normalized && convertMedia(normalized);
      if (converted?.length) {
        remaining ??= values.slice(0, index);
        media.push(...converted);
      } else if (remaining) remaining.push(item);
    }
    if (!remaining) continue;
    if (cleaned === response) cleaned = { ...response };
    // Mixed JSON arrays retain their original values and text block metadata.
    // Only a purely textual remainder uses the legacy string representation.
    cleaned[key] = remaining.every(item => typeof item === "string" ||
      (item?.type === OPENAI_BLOCK.TEXT && typeof item.text === "string"))
      ? splitToolResultContent(remaining).text : remaining;
  }
  return { response: cleaned, media };
}

// Called on Core's private request clone, including native passthrough. Only
// recognized legacy media arrays are lowered; ordinary Structs stay untouched.
export function normalizeGeminiToolResultMedia(body) {
  const request = body?.request || body;
  let count = 0;
  for (const turn of request?.contents || []) {
    if (!Array.isArray(turn.parts)) continue;
    let expanded;
    for (let index = 0; index < turn.parts.length; index++) {
      const part = turn.parts[index];
      if (expanded) expanded.push(part);
      const response = part.functionResponse;
      if (!Array.isArray(response?.response?.result) && !Array.isArray(response?.response?.output)) continue;
      const { response: cleaned, media: parts } = splitGeminiResponseMedia(response.response, media => convertOpenAIContentToParts([media]));
      if (!parts.length) continue;
      response.response = cleaned;
      // Build a changed turn once, rather than shifting all remaining parallel
      // replies per image. Native FunctionResponse.parts stays model-specific.
      expanded ??= turn.parts.slice(0, index + 1);
      for (const media of parts) expanded.push(media);
      count += parts.length;
    }
    if (expanded) turn.parts = expanded;
  }
  return count;
}

// Tool JSON remains a Struct; recognized content blocks put media beside it.
export function convertToolResultToGemini(content, isError = false) {
  let value = content ?? "";
  let media = [];
  if (Array.isArray(value) && value.some(part => part != null && typeof part === "object" &&
      part.type !== OPENAI_BLOCK.TEXT && !isExplicitToolMediaPart(part))) {
    // Preserve data records alongside typed images, including records which
    // happen to carry text or inlineData fields of their own.
    const split = splitGeminiResponseMedia({ result: value }, part => [part]);
    value = split.response;
    media = split.media;
  } else if (Array.isArray(value) || (isExplicitToolMediaPart(value) && normalizeMediaPart(value))) {
    const split = splitToolResultContent(value);
    if (split.media.length || (Array.isArray(value) && value.some(part => part?.type === OPENAI_BLOCK.TEXT))) {
      value = split.text;
      media = split.media;
    }
  }
  const markedError = isError && typeof value === "string" && value.startsWith(TOOL_ERROR_PREFIX);
  // A replayed error wrapper must remain a Struct rather than accumulating
  // another JSON string at every Claude/Gemini hop. Plain traces keep their marker.
  const errorValue = markedError ? tryParseJSON(value.slice(TOOL_ERROR_PREFIX.length)) : null;
  let response = errorValue && typeof errorValue === "object" && Object.hasOwn(errorValue, "error") ? errorValue : tryParseJSON(value);

  if (response === null || typeof response !== "object") response = { result: value };
  else if (Array.isArray(response)) response = { result: response };
  if (isError && !Object.hasOwn(response, "error")) response = { ...response, error: true };
  return { response, parts: convertOpenAIContentToParts(media) };
}

// Keep the complete response wrapper so JSON-looking strings, falsy results and
// sibling metadata survive another OpenAI -> Gemini hop without quote growth.
export function convertGeminiFunctionResponseContent(functionResponse) {
  const { response, media } = splitGeminiResponseMedia(functionResponse.response ?? {}, part => [part]);
  for (const part of functionResponse.parts || []) {
    const normalized = normalizeResultMedia(part);
    if (normalized) media.push(normalized);
  }
  const text = JSON.stringify(response);
  return media.length ? [{ type: OPENAI_BLOCK.TEXT, text }, ...media] : text;
}

// Extract text content from OpenAI content
export function extractTextContent(content, separator = "") {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.filter(c => c.type === OPENAI_BLOCK.TEXT).map(c => c.text).join(separator);
  }
  return "";
}

// Try parse JSON safely (null fallback on parse error; re-export keeps legacy API)
export function tryParseJSON(str) {
  return safeParseJSON(str, null);
}

// Generate request ID
export function generateRequestId() {
  return `agent-${crypto.randomUUID()}`;
}

// Generate session ID (binary-compatible format: UUID + timestamp)
export function generateSessionId() {
  return crypto.randomUUID() + Date.now().toString();
}

// Cloud Code accepts a Schema, not arbitrary JSON Schema. The public Gemini
// and Vertex JSON Schema routes bypass this projection. Bound the expanded
// document, not just the small input graph: a repeated local $ref can fan out.
const MAX_TOOL_SCHEMA_DEPTH = 64;
const MAX_TOOL_SCHEMA_NODES = 16384;
const MAX_TOOL_SCHEMA_BYTES = 2 * 1024 * 1024;
const LEGACY_SCHEMA_TYPES = new Set(["string", "integer", "number", "boolean", "array", "object"]);
const BOUNDS = [["minimum", "maximum"], ["minLength", "maxLength"], ["minItems", "maxItems"]];

function unsupportedToolSchema(message) {
  throw invalidSchemaBound(message, "tools");
}

function schemaLimit() {
  unsupportedToolSchema("Tool schema is too large or deeply nested for this endpoint.");
}

// Compare the original tuple members and explicit tails before projection can
// erase differences in constraints, references, annotations or literal values.
function sameSchema(left, right, depth = 0) {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (depth > MAX_TOOL_SCHEMA_DEPTH) schemaLimit();
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left) && left.length !== right.length) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length &&
    keys.every(key => Object.hasOwn(right, key) && sameSchema(left[key], right[key], depth + 1));
}

const expandType = value => typeof value === "string" ? { type: value } : value;

function validateTupleItems(node, depth, state) {
  if (depth > MAX_TOOL_SCHEMA_DEPTH || ++state.visited > MAX_TOOL_SCHEMA_NODES) schemaLimit();
  for (const keyword of ["prefixItems", "items"]) {
    const tuple = node[keyword];
    if (!Array.isArray(tuple) || (keyword === "prefixItems" && !tuple.length)) continue;
    const first = expandType(tuple[0]);
    const tail = keyword === "items" ? "additionalItems" : "items";
    if ((Object.hasOwn(node, tail) && !sameSchema(first, expandType(node[tail]))) ||
        (tuple.length && (!isSchemaObject(first) || !tuple.every(item => sameSchema(first, expandType(item)))))) {
      unsupportedToolSchema("Tool schema contains heterogeneous tuple items or incompatible tuple tails; use a uniform array schema.");
    }
  }
  forEachToolSubschema(node, child => validateTupleItems(child, depth + 1, state), true);
}

function enumType(values) {
  if (values.every(value => typeof value === "boolean")) return "boolean";
  if (values.every(Number.isFinite)) return values.every(Number.isSafeInteger) ? "integer" : "number";
  return "string";
}

function legacyType(node) {
  if (Array.isArray(node.type)) {
    if (node.properties && node.type.includes("object")) return "object";
    if (node.items && node.type.includes("array") && legacyType(node.items)) return "array";
    if (node.enum?.length) {
      const type = enumType(node.enum);
      if (node.type.includes(type)) return type;
      if (type === "integer" && node.type.includes("number")) return "number";
    }
    return ["string", "number", "integer", "boolean", "array", "object"].find(type => node.type.includes(type));
  }
  if (node.type) return node.type;
  if (node.properties || node.required?.length) return "object";
  if (node.items || node.minItems != null || node.maxItems != null) return "array";
  if (node.enum?.length) return enumType(node.enum);
  if (node.minimum != null || node.maximum != null) return "number";
}

function acceptsNull(node) {
  return node.nullable ?? (!node.type && !node.enum);
}

// Defer the legacy single-type choice until after intersecting all declared
// types. For example, ["integer", "string"] AND number is integer, not string.
function intersectTypes(a, b) {
  if (!a || !b || a === b) return a || b;
  const types = new Set();
  for (const left of Array.isArray(a) ? a : [a]) {
    for (const right of Array.isArray(b) ? b : [b]) {
      if (left === right) types.add(left);
      else if ((left === "number" && right === "integer") ||
          (left === "integer" && right === "number")) types.add("integer");
    }
  }
  if (!types.size) unsupportedToolSchema("Tool schema has incompatible type constraints.");
  return types.size === 1 ? types.values().next().value : [...types];
}

// allOf, local reference siblings, and an unwrapped alternative are
// conjunctions. Merge colliding child schemas too; a later property declaration
// must not silently replace the parent's requirements or relax its bounds.
function intersectSchemas(parent, child) {
  const nullable = acceptsNull(parent) && acceptsNull(child);
  if (child.type) parent.type = intersectTypes(parent.type, child.type);
  if (parent.nullable !== undefined || child.nullable !== undefined) {
    if (nullable) parent.nullable = true;
    else if (parent.nullable === false || child.nullable === false) parent.nullable = false;
    else delete parent.nullable;
  }
  if (child.description !== undefined) parent.description ??= child.description;
  if (child.pattern !== undefined) {
    if (parent.pattern !== undefined && child.pattern !== parent.pattern) {
      unsupportedToolSchema("This endpoint cannot combine distinct tool schema patterns.");
    }
    parent.pattern = child.pattern;
  }
  for (const [min, max] of BOUNDS) {
    if (child[min] !== undefined) parent[min] = Math.max(child[min], parent[min] ?? child[min]);
    if (child[max] !== undefined) parent[max] = Math.min(child[max], parent[max] ?? child[max]);
  }
  if (child.enum && parent.enum) {
    const allowed = new Set(child.enum);
    parent.enum = parent.enum.filter(value => allowed.has(value));
    if (!parent.enum.length) unsupportedToolSchema("Tool schema has disjoint enum or const constraints.");
  } else if (child.enum) parent.enum = child.enum;
  if (child.properties) {
    const fields = parent.properties ??= Object.create(null);
    for (const name of Object.keys(child.properties)) {
      if (Object.hasOwn(fields, name)) intersectSchemas(fields[name], child.properties[name]);
      else fields[name] = child.properties[name];
    }
  }
  for (const key of ["required", "propertyOrdering"]) {
    if (!child[key]) continue;
    const values = parent[key] ??= [];
    for (const name of child[key]) values.push(name);
  }
  if (child.items) {
    if (parent.items) intersectSchemas(parent.items, child.items);
    else parent.items = child.items;
  }
  return parent;
}

// This dialect can advertise a single object shape. Shared discriminators take
// the union of choices, never the first branch. Only common requirements are
// unconditional. An explicitly open parent field must not acquire a branch enum.
function mergeAlternatives(branches, parentFields) {
  if (branches.length === 1) return branches[0];
  if (branches.every(branch => legacyType(branch) === "object")) {
    const fields = new Map();
    const required = branches.map(branch => new Set(branch.required));
    for (const branch of branches) {
      for (const [name, schema] of Object.entries(branch.properties || {})) {
        if (parentFields && Object.hasOwn(parentFields, name)) continue;
        const variants = fields.get(name);
        if (variants) variants.push(schema);
        else fields.set(name, [schema]);
      }
    }
    const properties = Object.create(null);
    for (const [name, variants] of fields) {
      const field = mergeAlternatives(variants);
      if (variants.some(variant => variant.nullable)) field.nullable = true;
      properties[name] = field;
    }
    return {
      type: "object", properties,
      required: [...required[0]].filter(name => required.every(names => names.has(name))),
    };
  }

  const variants = branches.map(branch => {
    const { enum: values, description, ...base } = branch;
    delete base.nullable;
    base.type = legacyType(branch);
    return { values, description, base };
  });
  const { description, base } = variants[0];
  if (!variants.every(variant => sameSchema(base, variant.base))) {
    unsupportedToolSchema("Tool object union has incompatible property schemas for this endpoint.");
  }
  if (description && variants.every(variant => variant.description === description)) base.description = description;
  if (variants.every(variant => variant.values)) {
    const choices = new Set();
    for (const variant of variants) for (const value of variant.values) choices.add(value);
    base.enum = [...choices];
  }
  return base;
}

// Read only schema fields that participate in projection. Never clone a whole
// referenced subtree before charging it, and do not visit unused definitions,
// defaults, examples or extension data while expanding references.
function projectToolSchema(document) {
  let nodes = 0;
  let remaining = MAX_TOOL_SCHEMA_BYTES;
  const active = new Set();
  const normalized = new WeakMap();
  const charge = value => {
    remaining -= typeof value === "string" ? Buffer.byteLength(value, "utf8") + 4 : 16;
    if (remaining < 0) schemaLimit();
  };

  function project(source, depth, root, alternative = false) {
    if (depth > MAX_TOOL_SCHEMA_DEPTH || ++nodes > MAX_TOOL_SCHEMA_NODES) schemaLimit();
    if (source === false) {
      if (alternative) return false;
      unsupportedToolSchema("This endpoint cannot represent a false tool schema.");
    }
    if (source === true) return {};
    if (Array.isArray(source)) source = { type: source };
    else source = expandType(source);
    if (!isSchemaObject(source)) return { type: "string" };
    if (active.has(source)) unsupportedToolSchema("Recursive tool schema references are not supported by this endpoint.");
    active.add(source);
    if (typeof source.$id === "string" && source.$id) root = source;
    const child = value => project(value, depth + 1, root);
    if (typeof source.type === "string") charge(source.type);
    const node = normalized.get(source) ?? googleSchemaFields(source, "tools");
    if (node !== source) normalized.set(source, node);
    const result = {};
    if (node.$dynamicRef !== undefined || node.$recursiveRef !== undefined) {
      unsupportedToolSchema("This endpoint cannot resolve dynamic tool schema references.");
    }
    if (typeof node.description === "string") {
      charge(node.description);
      result.description = node.description;
    }
    if (typeof node.pattern === "string") {
      charge(node.pattern);
      result.pattern = node.pattern;
    }
    if (typeof node.nullable === "boolean") result.nullable = node.nullable;
    if (Array.isArray(node.type)) {
      const types = new Set();
      for (const value of node.type) {
        charge(value);
        const type = protoType(value);
        if (type === "null" || LEGACY_SCHEMA_TYPES.has(type)) types.add(type);
      }
      if (types.delete("null")) {
        if (!types.size) result.type = "null";
        else if (node.const === undefined && (!node.enum || (Array.isArray(node.enum) && node.enum.includes(null)))) {
          result.nullable ??= true;
        }
      }
      if (types.size) result.type = types.size === 1 ? types.values().next().value : [...types];
    } else if (node.type === "null" || LEGACY_SCHEMA_TYPES.has(node.type)) result.type = node.type;

    // Both Google Schema protos declare array and string bounds as int64.
    for (const bounds of BOUNDS) {
      for (const key of bounds) {
        if (node[key] == null) continue;
        if (bounds[0] === "minimum") {
          if (Number.isFinite(node[key])) result[key] = node[key];
        } else {
          charge(node[key]);
          const bound = protobufSchemaBound(node[key]);
          if (bound === null) unsupportedToolSchema("Tool schema lengths and counts must be safe nonnegative integers.");
          result[key] = bound;
        }
      }
    }

    if (Array.isArray(node.enum) || node.const !== undefined) {
      const values = new Set();
      const options = Array.isArray(node.enum) ? node.enum : [node.const];
      for (const value of options) {
        charge(value);
        if ((typeof value === "string" && value.trim()) || typeof value === "boolean" || Number.isFinite(value)) values.add(value);
      }
      if (typeof node.const === "boolean" || Number.isFinite(node.const) ||
          (typeof node.const === "string" && node.const.trim())) {
        if (options.length && !values.has(node.const)) unsupportedToolSchema("Tool schema has disjoint enum or const constraints.");
        result.enum = [node.const];
      } else if (values.size) {
        result.enum = [...values];
        if (!node.type && options.includes(null)) result.nullable ??= true;
      } else if (!node.type && (node.const === null || (options.length && options.every(value => value === null)))) {
        result.type = "null";
      }
    }
    if (isSchemaObject(node.properties)) {
      const properties = result.properties = Object.create(null);
      for (const name of Object.keys(node.properties)) {
        charge(name);
        properties[name] = child(node.properties[name]);
      }
    }
    for (const key of ["required", "propertyOrdering"]) {
      if (!Array.isArray(node[key])) continue;
      const names = result[key] = [];
      for (const name of node[key]) {
        charge(name);
        if (typeof name === "string") names.push(name);
      }
    }
    // Tuple validation already compared every original member and tail.
    const items = Array.isArray(node.prefixItems) && node.prefixItems.length ? node.prefixItems[0]
      : Array.isArray(node.items) ? node.items[0] : node.items;
    if (items != null) result.items = child(items);

    let merged = result;
    if (node.$ref !== undefined || node.ref !== undefined) {
      if (node.$ref !== undefined && node.ref !== undefined) unsupportedToolSchema("Supply only one tool schema reference.");
      const ref = node.$ref ?? node.ref;
      charge(ref);
      const resolved = localToolSchemaTarget(root, ref, MAX_TOOL_SCHEMA_DEPTH);
      if (!resolved) unsupportedToolSchema("Tool schema references must resolve to local schema nodes.");
      const base = project(resolved.target, depth + 1, resolved.root, alternative);
      if (base === false) {
        active.delete(source);
        return false;
      }
      if (result.description !== undefined) base.description = result.description;
      merged = intersectSchemas(base, result);
    }
    if (Array.isArray(node.allOf)) {
      for (const entry of node.allOf) intersectSchemas(merged, child(entry));
    }
    for (const key of ["anyOf", "oneOf"]) {
      if (!Array.isArray(node[key])) continue;
      const branches = [];
      let nullChoices = 0;
      for (const entry of node[key]) {
        const branch = project(entry, depth + 1, root, true);
        if (branch === false) continue;
        if (branch.type === "null" || branch.nullable) nullChoices++;
        if (branch.type !== "null") branches.push(branch);
      }
      if (!branches.length) unsupportedToolSchema("This endpoint requires a non-null tool schema alternative.");
      const union = mergeAlternatives(branches, merged.properties);
      if (nullChoices) union.nullable = key === "anyOf" || nullChoices === 1;
      intersectSchemas(merged, union);
    }
    active.delete(source);
    return merged;
  }
  return project(document, 0, document);
}

const isSchemaObject = value => value && typeof value === "object" && !Array.isArray(value);

const REQUEST_FIELDS = [
  ["generationConfig", "generation_config"], ["systemInstruction", "system_instruction"],
  ["toolConfig", "tool_config"], ["safetySettings", "safety_settings"],
];
const GENERATION_FIELDS = [
  ["topP", "top_p"], ["topK", "top_k"], ["stopSequences", "stop_sequences"],
  ["maxOutputTokens", "max_output_tokens"], ["responseMimeType", "response_mime_type"],
  ["responseSchema", "response_schema"], ["responseJsonSchema", "response_json_schema"],
];
const TOOL_FIELDS = [
  ["functionDeclarations", "function_declarations"], ["googleSearch", "google_search"],
  ["googleSearchRetrieval", "google_search_retrieval"],
];
const DECLARATION_FIELDS = [["parametersJsonSchema", "parameters_json_schema"], ["responseJsonSchema", "response_json_schema"]];
const CALL_CONFIG_FIELDS = [["functionCallingConfig", "function_calling_config"]];
const CALL_SELECTION_FIELDS = [["allowedFunctionNames", "allowed_function_names"]];
const CALL_MODES = ["MODE_UNSPECIFIED", "AUTO", "ANY", "NONE", "VALIDATED"];

function normalizeGoogleTools(tools, preserveSpelling) {
  if (!Array.isArray(tools)) throw invalidSchemaBound("Google tools must be an array.", "tools");
  let result = tools;
  for (let i = 0; i < tools.length; i++) {
    let group = protoFields(tools[i], TOOL_FIELDS, "tools", preserveSpelling);
    for (const key of ["googleSearch", "google_search", "googleSearchRetrieval", "google_search_retrieval"]) {
      if (group[key] != null && !isSchemaObject(group[key])) throw invalidSchemaBound("Google search settings must be objects.", "tools");
    }
    const field = group.function_declarations != null ? "function_declarations" : "functionDeclarations";
    const declarations = group[field];
    if (declarations != null && !Array.isArray(declarations)) throw invalidSchemaBound("Google function declarations must be an array.", "tools");
    let normalized = declarations;
    for (let j = 0; j < (declarations?.length || 0); j++) {
      let fn = protoFields(declarations[j], DECLARATION_FIELDS, "tools", preserveSpelling);
      if (typeof fn.name !== "string" || !fn.name.trim()) throw invalidSchemaBound("Function name is required.", "tools");
      const schema = fn.parametersJsonSchema ?? fn.parameters_json_schema ?? fn.parameters;
      if (schema != null && !isSchemaObject(schema)) {
        throw invalidSchemaBound("Supply an object schema for the function parameters.", "tools");
      }
      if (fn.parameters === null) {
        fn = { ...fn };
        delete fn.parameters;
      }
      if (fn === declarations[j]) continue;
      if (normalized === declarations) normalized = declarations.slice();
      normalized[j] = fn;
    }
    if (normalized !== declarations) group = { ...group, [field]: normalized };
    if (group === tools[i]) continue;
    if (result === tools) result = tools.slice();
    result[i] = group;
  }
  return result;
}

// VALIDATED needs real input properties. Never manufacture a required tool
// argument or replace an explicit caller mode to satisfy this default.
export function cloudCodeToolConfig(tools, explicit) {
  if (explicit) return explicit;
  if (tools?.some(group => group.functionDeclarations?.some(fn => {
    const properties = fn.parameters?.properties;
    return properties && Object.keys(properties).length;
  }))) return { functionCallingConfig: { mode: "VALIDATED" } };
  return undefined;
}

function normalizeGoogleToolConfig(config, param) {
  const result = protoFields(config, CALL_CONFIG_FIELDS, param);
  const original = result.functionCallingConfig;
  if (!original) {
    if (original != null) throw invalidSchemaBound("Invalid Google function calling configuration.", param);
    return result;
  }
  let choice = protoFields(original, CALL_SELECTION_FIELDS, param);
  const names = choice.allowedFunctionNames;
  if (names != null && (!Array.isArray(names) || names.some(name => typeof name !== "string" || !name.trim()) ||
      new Set(names).size !== names.length)) throw invalidSchemaBound("Supply a list of distinct Google function names.", param);
  const value = choice.mode;
  if (value != null) {
    const token = typeof value === "string" ? value.trim().toUpperCase() : value;
    const mode = (typeof token === "number" || typeof token === "string") && /^[0-4]$/.test(token) ? CALL_MODES[token] : token;
    if (!CALL_MODES.includes(mode)) throw invalidSchemaBound("Invalid Google function calling mode.", param);
    if (mode !== value) choice = { ...choice, mode };
  }
  if (names?.length && !["AUTO", "ANY", "VALIDATED"].includes(choice.mode)) {
    throw invalidSchemaBound("The function name selection needs an explicit compatible mode.", param);
  }
  return choice === original ? result : { ...result, functionCallingConfig: choice };
}

// Called before media admission and tool-name compression, including native
// bypass. Work copy-on-write so direct codec and executor callers can retry.
export function normalizeGoogleRequestAliases(body, targetFormat) {
  if (!isSchemaObject(body)) throw invalidSchemaBound("Expected a Google request object.", "request");
  const wrapped = body.request != null;
  const source = wrapped ? body.request : body;
  let request = protoFields(source, REQUEST_FIELDS, "");
  const prefix = wrapped ? "request." : "";
  const outerHistory = wrapped && body.contents != null;
  if (outerHistory && request.contents != null) {
    throw invalidSchemaBound("Supply contents in only one request location.", "contents");
  }
  let result = body;
  if (wrapped && (body.toolConfig !== undefined || body.tool_config !== undefined)) {
    const outer = protoFields(body, [["toolConfig", "tool_config"]], "toolConfig");
    if (outer.toolConfig != null && request.toolConfig != null) {
      throw invalidSchemaBound("Supply toolConfig in only one request location.", "toolConfig");
    }
    if (outer.toolConfig != null) request = { ...request, toolConfig: outer.toolConfig };
    result = { ...outer };
    delete result.toolConfig;
  }
  if (request.generationConfig != null) {
    const param = `${prefix}generationConfig`;
    const original = request.generationConfig;
    const config = protoFields(original, GENERATION_FIELDS, param);
    // A live alias can replace an unset carrier, but a lone null Google
    // output cap is invalid, unlike a nullable Chat completion cap.
    if (config.maxOutputTokens === undefined && (original.maxOutputTokens === null || original.max_output_tokens === null)) {
      readOutputTokenCap(original, ["maxOutputTokens", "max_output_tokens"], { sourceFormat: FORMATS.GEMINI });
    }
    const schema = config.responseJsonSchema ?? config.responseSchema;
    if (schema != null && !isSchemaObject(schema)) throw invalidSchemaBound("Supply an object for structured output.", param);
    if (config !== request.generationConfig) request = { ...request, generationConfig: config };
  }
  if (request.toolConfig != null) {
    const toolConfig = normalizeGoogleToolConfig(request.toolConfig, `${prefix}toolConfig`);
    if (toolConfig !== request.toolConfig) request = { ...request, toolConfig };
  }
  if (request.tools != null) {
    const tools = normalizeGoogleTools(request.tools, targetFormat === FORMATS.GEMINI);
    const names = request.toolConfig?.functionCallingConfig?.allowedFunctionNames;
    if (names?.length) {
      const declared = new Set();
      for (const tool of tools) {
        for (const fn of tool.functionDeclarations ?? tool.function_declarations ?? []) declared.add(fn.name);
      }
      if (names.some(name => !declared.has(name))) throw invalidSchemaBound("Select declared Google functions only.", `${prefix}toolConfig`);
    }
    if (tools !== request.tools) request = { ...request, tools };
  }
  if (outerHistory || request.contents != null) {
    const contents = outerHistory
      ? normalizeGeminiToolHistory(body.contents, "contents")
      : normalizeGeminiToolHistory(request.contents, `${prefix}contents`);
    if (contents !== request.contents) request = { ...request, contents };
  }
  if (request.contents === null || body.request === null) {
    if (request === source) request = { ...source };
    if (request.contents === null) delete request.contents;
    if (body.request === null) delete request.request;
  }
  if (wrapped && body.contents !== undefined) {
    if (result === body) result = { ...body };
    delete result.contents;
  }
  if (request !== source) result = wrapped ? { ...result, request } : request;
  if (result !== body && getThinkingContext(body)) setThinkingContext(result, getThinkingContext(body));
  return result;
}

function finalizeLegacySchema(schema, root = false, item = false) {
  const type = legacyType(schema) || (root || (item && !Object.keys(schema).length) ? "object" : "string");
  if (type === "null") unsupportedToolSchema("This destination cannot represent a null-only tool input.");
  schema.type = type;
  for (const [min, max] of BOUNDS) {
    const applies = min === "minimum" ? type === "integer" || type === "number"
      : min === "minLength" ? type === "string" : type === "array";
    if (!applies) {
      delete schema[min];
      delete schema[max];
    } else if (schema[min] > schema[max]) unsupportedToolSchema("Tool schema has incompatible bounds.");
  }
  if (type !== "string") delete schema.pattern;
  // Legacy Schema.enum carries nonblank strings only. Keep explicit numeric
  // types; a single valid numeric choice is expressible as equal bounds.
  if (schema.enum && type === "string") {
    schema.enum = [...new Set(schema.enum.map(String))];
  } else if (schema.enum) {
    if (type === "integer" || type === "number") {
      const choices = new Set();
      let low = Infinity;
      let high = -Infinity;
      for (const value of schema.enum) {
        const n = typeof value === "string" ? Number(value) : value;
        if (!Number.isFinite(n) || (type === "integer" && !Number.isSafeInteger(n)) ||
            n < schema.minimum || n > schema.maximum) continue;
        choices.add(n);
        low = Math.min(low, n);
        high = Math.max(high, n);
      }
      if (!choices.size) unsupportedToolSchema("Tool choices are incompatible with the numeric type or bounds.");
      // A contiguous set of integers is another exact interval.
      if (choices.size === 1 || (type === "integer" && high - low + 1 === choices.size)) {
        schema.minimum = low;
        schema.maximum = high;
      }
    }
    delete schema.enum;
  }

  if (type === "array") {
    if (schema.items) finalizeLegacySchema(schema.items, false, true);
    else schema.items = { type: "string" };
  } else delete schema.items;

  if (type !== "object") {
    delete schema.properties;
    delete schema.required;
    delete schema.propertyOrdering;
    return;
  }

  const fields = schema.properties;
  if (!fields || !Object.keys(fields).length) {
    // A nested free-form object needs a nonempty map for legacy Cloud Code.
    // That compatibility field is not an argument the caller must provide.
    schema.properties = root ? {} : { reason: { type: "string" } };
    delete schema.required;
    delete schema.propertyOrdering;
    return;
  }
  for (const child of Object.values(fields)) finalizeLegacySchema(child);
  for (const key of ["required", "propertyOrdering"]) {
    if (!schema[key]) continue;
    const valid = new Set();
    for (const name of schema[key]) if (Object.hasOwn(fields, name)) valid.add(name);
    if (!valid.size) delete schema[key];
    else if (valid.size !== schema[key].length) schema[key] = [...valid];
  }
}

// Production callers supply a private working copy. Keep the direct sanitizer's
// in-place contract, but do not modify the document while resolving pointers.
export function cleanJSONSchemaForAntigravity(schema) {
  if (!isSchemaObject(schema)) return schema;
  validateTupleItems(schema, 0, { visited: 0 });
  const projected = projectToolSchema(schema);
  finalizeLegacySchema(projected, true);
  for (const key of Object.keys(schema)) delete schema[key];
  return Object.assign(schema, projected);
}

// Keep opaque/media Parts and parallel responses in their original relative
// order; Gemini 4 requires every functionResponse to follow the other Parts.
export function orderFunctionResponsesLast(parts) {
  let responseSeen = false;
  let needsOrdering = false;
  for (const part of parts) {
    if (part.functionResponse) responseSeen = true;
    else if (responseSeen) {
      needsOrdering = true;
      break;
    }
  }
  if (!needsOrdering) return parts;
  const ordered = parts.filter(part => !part.functionResponse);
  for (const part of parts) {
    if (part.functionResponse) ordered.push(part);
  }
  return ordered;
}

// Merge adjacent same-role messages, strip empty parts, ensure initial and terminal user turns
export function normalizeGeminiContents(contents, model = null, { ensureUserTurns = true } = {}) {
  const out = [];
  for (const c of contents || []) {
    if (!c?.role || !Array.isArray(c.parts)) continue;
    const parts = c.parts.filter(p => p && Object.keys(p).length > 0);
    if (parts.length === 0) continue;
    const last = out.at(-1);
    if (last?.role === c.role) last.parts.push(...parts);
    else out.push({ ...c, parts: [...parts] });
  }
  if (isGemini4Model(model)) {
    for (const turn of out) {
      if (turn.role === GEMINI_ROLE.USER) turn.parts = orderFunctionResponsesLast(turn.parts);
    }
  }
  // Native callers own their terminal handoff; only translated histories use
  // the existing synthetic initial/terminal user-turn compatibility guards.
  if (!ensureUserTurns) return out;
  if (out.length > 0 && out[0].role !== "user") {
    out.unshift({ role: "user", parts: [{ text: "..." }] });
  }
  if (out.length > 0 && out.at(-1).role === "model") {
    const fnCalls = (out.at(-1).parts || []).filter(p => p && p.functionCall);
    if (fnCalls.length > 0) {
      if (isGemini4Model(model)) return out;
      const responses = fnCalls.map(p => {
        const call = p.functionCall || {};
        const fr = {
          name: call.name || "tool",
          response: { result: "Continue." }
        };
        if (call.id) fr.id = call.id;
        return { functionResponse: fr };
      });
      out.push({ role: "user", parts: responses });
    } else {
      out.push({ role: "user", parts: [{ text: "Continue." }] });
    }
  }
  return out;
}
