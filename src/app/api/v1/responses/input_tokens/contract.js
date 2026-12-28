import { OPENAI_PROMPT_CACHE_TTLS } from "open-sse/config/models.js";
import { RESPONSES_ITEM, RESPONSES_TOOL, ROLE } from "open-sse/translator/schema/index.js";

// https://developers.openai.com/api/reference/resources/responses/subresources/input_tokens/methods/count
// Deliberately inline-only: no stored conversations, resource IDs, remote
// media, hosted tools, or generation parameters under a shared credential.
const REQUEST = new Set(["model", "input", "instructions", "tools", "tool_choice", "parallel_tool_calls"]);
const MESSAGE = new Set(["type", "role", "content", "phase"]);
const ROLES = new Set([ROLE.USER, ROLE.ASSISTANT, ROLE.SYSTEM, ROLE.DEVELOPER]);
const TEXT = new Set(["type", "text", "prompt_cache_breakpoint"]);
const BREAKPOINT = new Set(["mode", "ttl"]);
const FUNCTION = new Set(["type", "name", "description", "parameters", "strict"]);
const CHOICE = new Set(["type", "name"]);
const RESULT = new Set(["object", "input_tokens"]);
const record = value => !!value && typeof value === "object" && !Array.isArray(value);

function only(value, allowed) {
  if (!record(value)) return false;
  for (const key in value) if (Object.hasOwn(value, key) && !allowed.has(key)) return false;
  return true;
}

function validText(part) {
  if (!only(part, TEXT) || part.type !== RESPONSES_ITEM.INPUT_TEXT || typeof part.text !== "string") return false;
  const mark = part.prompt_cache_breakpoint;
  return mark === undefined || (only(mark, BREAKPOINT) && mark.mode === "explicit"
    && (mark.ttl === undefined || OPENAI_PROMPT_CACHE_TTLS.includes(mark.ttl)));
}

function validMessage(item) {
  if (!only(item, MESSAGE) || !ROLES.has(item.role) || (item.type !== undefined && item.type !== RESPONSES_ITEM.MESSAGE)) return false;
  if (item.phase != null && (item.role !== ROLE.ASSISTANT || !["commentary", "final_answer"].includes(item.phase))) return false;
  return typeof item.content === "string" || (Array.isArray(item.content) && item.content.length > 0 && item.content.every(validText));
}

// Only document-local schema references are admissible. Do not dereference
// them or interpret nested schema properties as protocol fields.
function inlineSchema(value, depth = 0) {
  if (depth > 128) return false;
  if (typeof value === "number") return Number.isFinite(value);
  if (!value || typeof value !== "object") return true;
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    const item = value[key];
    if ((key === "$ref" || key === "$dynamicRef" || key === "$recursiveRef")
        && (typeof item !== "string" || !item.startsWith("#"))) return false;
    if (!inlineSchema(item, depth + 1)) return false;
  }
  return true;
}

function validTool(tool) {
  return only(tool, FUNCTION) && tool.type === RESPONSES_TOOL.FUNCTION
    && typeof tool.name === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(tool.name)
    && (tool.description == null || typeof tool.description === "string")
    && (tool.strict == null || typeof tool.strict === "boolean")
    && (tool.parameters == null || (record(tool.parameters) && inlineSchema(tool.parameters)));
}

export function invalidCountParameter(body) {
  if (!only(body, REQUEST)) return "body";
  if (typeof body.model !== "string" || !body.model || body.model.trim() !== body.model) return "model";
  if (typeof body.input === "string" ? body.input.length > 10485760
    : !Array.isArray(body.input) || !body.input.length || body.input.length > 131072 || !body.input.every(validMessage)) return "input";
  if (body.instructions != null && typeof body.instructions !== "string") return "instructions";
  if (body.parallel_tool_calls != null && typeof body.parallel_tool_calls !== "boolean") return "parallel_tool_calls";
  if (body.tools != null && (!Array.isArray(body.tools) || !body.tools.every(validTool))) return "tools";
  const choice = body.tool_choice;
  if (choice != null && !["auto", "none", "required"].includes(choice)
    && !(only(choice, CHOICE) && choice.type === RESPONSES_TOOL.FUNCTION && body.tools?.some(tool => tool.name === choice.name))) return "tool_choice";
  return null;
}

export function validInputCount(result) {
  return only(result, RESULT) && result.object === "response.input_tokens"
    && Number.isSafeInteger(result.input_tokens) && result.input_tokens >= 0;
}
