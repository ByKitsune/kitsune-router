import { CLAUDE_BLOCK, CLAUDE_TOOL_DEFINITION, OPENAI_BLOCK, RESPONSES_TOOL, ROLE } from "../schema/index.js";
import { continuesClaudeThread, mergeClaudeCacheMarkers } from "./claudeContent.js";
import { forEachToolSubschema } from "../../utils/toolSchemaTraversal.js";

const COUNTS = new Set(["minItems", "maxItems", "minLength", "maxLength", "minProperties", "maxProperties", "minContains", "maxContains"]);
const NUMBERS = new Set(["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"]);

function unsupported(param, message) {
  throw Object.assign(new Error(message), { code: "unsupported_parameter", param });
}

// Compare decimal digits rather than rounded doubles. E.g. "1.0000000000000001"
// parses as 1; silently accepting it would change a bound or a multiple.
function decimalKey(value) {
  const [mantissa, power = "0"] = value.split(/[eE]/);
  const point = mantissa.indexOf(".");
  const digits = mantissa.replace(".", "").replace(/^-?0*/, "");
  if (!digits) return "0";
  let end = digits.length;
  while (digits[end - 1] === "0") end--;
  const exponent = Number(power) - (point < 0 ? 0 : mantissa.length - point - 1) + digits.length - end;
  return `${digits.slice(0, end)}e${exponent}`;
}

function numericConstraint(key, value, param) {
  const n = Number(value);
  const integer = COUNTS.has(key);
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value) || !Number.isFinite(n) ||
      ((integer || Number.isInteger(n)) && !Number.isSafeInteger(n)) || (integer && n < 0) ||
      (key === "multipleOf" && n <= 0) || (String(n) !== value && decimalKey(value) !== decimalKey(String(n)))) {
    unsupported(param, `Claude tool schema ${key} must be a representable ${integer ? "nonnegative integer" : "number"}.`);
  }
  return n;
}

// Walk only schema positions. A property named `required` and keywords
// embedded in a default, enum value or example are caller-owned data.
function normalizeSchemaKeywords(node, param, depth) {
  if (depth > 128) unsupported(param, "The Claude tool schema is too deeply nested.");
  let result = node;
  for (const key of Object.keys(node)) {
    const value = node[key];
    if (key === "required") {
      if (value == null) {
        if (result === node) result = { ...node };
        delete result.required;
      } else if (!Array.isArray(value) || value.some(name => typeof name !== "string") ||
          (value.length > 1 && new Set(value).size !== value.length)) {
        unsupported(param, "Claude tool schema required must be an array of unique property names.");
      }
    } else if (typeof value === "string" && (COUNTS.has(key) || NUMBERS.has(key))) {
      if (result === node) result = { ...node };
      result[key] = numericConstraint(key, value, param);
    }
  }
  forEachToolSubschema(node, (child, key, member) => {
    const normalized = normalizeSchemaKeywords(child, param, depth + 1);
    if (normalized === child) return;
    if (result === node) result = { ...node };
    if (member === undefined) result[key] = normalized;
    else {
      if (result[key] === node[key]) result[key] = Array.isArray(node[key]) ? node[key].slice() : { ...node[key] };
      result[key][member] = normalized;
    }
  });
  return result;
}

export function normalizeClaudeParameters(raw, param) {
  if (raw == null) return { type: "object", properties: {} };
  if (typeof raw !== "object" || Array.isArray(raw) || (raw.type != null && raw.type !== "object")) {
    unsupported(param, "Claude tool parameters must describe an object.");
  }
  const schema = normalizeSchemaKeywords(raw, param, 0);
  return schema.type == null ? { ...schema, type: "object" } : schema;
}

export function claudeToolStrict(tool, param) {
  const strict = tool.function?.strict ?? tool.strict;
  if (strict == null) return undefined;
  if (typeof strict !== "boolean" || (tool.strict != null && strict !== tool.strict)) {
    unsupported(`${param}.${tool.function?.strict != null ? "function." : ""}strict`, "Supply one boolean strict tool setting.");
  }
  return strict;
}

// Versioned server tools have their own wire schemas. Only normalize custom
// declarations and Chat-style functions (including the legacy bare wrapper).
export function normalizeClaudeToolSchema(tool, index) {
  const path = `tools.${index}`;
  if (!tool || typeof tool !== "object" || Array.isArray(tool)) {
    unsupported(path, "Claude tool declarations must be objects.");
  }
  if (tool.type && tool.type !== RESPONSES_TOOL.CUSTOM && tool.type !== OPENAI_BLOCK.FUNCTION) return tool;
  const fn = tool.function ?? tool;
  if (typeof fn.name !== "string" || !fn.name.trim() || (tool.name != null && tool.name !== fn.name)) {
    unsupported(`${path}.${tool.function ? "function." : ""}name`, "A Claude tool declaration requires one unambiguous name.");
  }
  const strict = claudeToolStrict(tool, path);
  const input_schema = normalizeClaudeParameters(fn.input_schema ?? fn.parameters, `${path}.input_schema`);
  if (fn === tool && tool.type !== OPENAI_BLOCK.FUNCTION && input_schema === tool.input_schema &&
      strict === tool.strict && !Object.hasOwn(tool, "parameters")) return tool;
  const { parameters, function: wrapper, type, strict: originalStrict, ...rest } = tool;
  if (wrapper?.defer_loading === true || wrapper?.deferLoading === true) rest.defer_loading = true;
  if (wrapper?.cache_control != null) {
    rest.cache_control = mergeClaudeCacheMarkers(rest.cache_control, wrapper.cache_control, path);
  }
  return {
    ...rest, ...(type === RESPONSES_TOOL.CUSTOM ? { type } : {}),
    name: fn.name, ...(wrapper?.description != null ? { description: wrapper.description } : {}),
    input_schema, ...(strict !== undefined ? { strict } : {}),
  };
}

// Accept both the nested Chat and flat Responses selector, but never let an
// invalid restriction silently become auto. Allowlist narrowing and namespace
// resolution belong to the registry, before this point.
export function claudeToolChoice(choice, parallel, body, legacy = null) {
  const invalid = () => unsupported("tool_choice", "Select auto, none, required or one unambiguous declared tool.");
  if (legacy != null) {
    if (choice != null) unsupported("function_call", "Use either function_call or tool_choice, not both.");
    if (legacy === "auto" || legacy === "none") choice = legacy;
    else if (typeof legacy.name === "string" && Object.keys(legacy).length === 1) choice = { type: "tool", name: legacy.name };
    else unsupported("function_call", "Select auto, none or a declared function by name.");
  }
  if (parallel != null && typeof parallel !== "boolean") unsupported("parallel_tool_calls", "parallel_tool_calls must be a boolean.");
  const object = choice != null && typeof choice === "object";
  let type = choice == null ? "auto" : object ? choice.type : choice;
  if (type === "required") type = "any";
  if (type === OPENAI_BLOCK.FUNCTION || (type == null && choice?.function != null)) type = "tool";
  if (type !== "auto" && type !== "none" && type !== "any" && type !== "tool") invalid();
  if (object && Object.keys(choice).some(key => key !== "type" && key !== "disable_parallel_tool_use" &&
      !(type === "tool" && (key === "name" || key === "function")))) invalid();
  const disable = choice?.disable_parallel_tool_use;
  if (disable != null && (typeof disable !== "boolean" || (parallel != null && disable === parallel))) invalid();
  const result = { type };
  if (type === "tool" || type === "any") {
    const name = choice?.function?.name ?? choice?.name;
    if (type === "tool") {
      if (typeof name !== "string" || !name.trim() || (choice.name != null && choice.name !== name) ||
          (choice.function != null && (choice.function.name !== name || Object.keys(choice.function).length !== 1))) invalid();
      result.name = name;
    }
    let matches = 0;
    for (const tool of body.tools ?? []) if (type === "any" || (tool.function?.name ?? tool.name) === name) matches++;
    if (!matches || type === "tool") for (const message of body.messages ?? []) {
      if (message.role !== ROLE.SYSTEM || !Array.isArray(message.content)) continue;
      for (const block of message.content) {
        if (block.type === CLAUDE_BLOCK.TOOL_ADDITION && block.tool?.type === CLAUDE_TOOL_DEFINITION &&
            block.tool.definition?.name && (type === "any" || block.tool.definition.name === name)) matches++;
      }
    }
    if ((!matches && !(body.tools == null && continuesClaudeThread(body))) || (type === "tool" && matches > 1)) invalid();
  }
  if (type !== "none" && (parallel != null || disable != null)) result.disable_parallel_tool_use = disable ?? !parallel;
  return result;
}
