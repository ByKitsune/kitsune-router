import { FORMATS } from "../formats.js";
import { readOutputTokenCap } from "../formats/maxTokens.js";
import { normalizeResponsesInput, normalizeToolParameters } from "../formats/responsesApi.js";
import { RESPONSES_ITEM, RESPONSES_TOOL } from "../schema/index.js";
import { translateOpenAIToolChoice } from "./openAIToolChoice.js";
import { normalizeFunctionArguments, responsesCallIdMapper } from "./responsesCallId.js";
import { isExplicitToolMediaPart, normalizeMediaPart } from "./multimodal.js";

const isRecord = value => value != null && typeof value === "object" && !Array.isArray(value);

function unsupported(param) {
  throw Object.assign(new Error("This Responses request has an invalid or ambiguous function declaration or call. Check the indicated parameter."),
    { code: "unsupported_parameter", param });
}

// A native Responses request can contain a Chat-style function declaration.
// Preserve hosted tools, selectors, strictness, and the caller's original objects.
function normalizeTool(tool, index) {
  if (tool?.type !== RESPONSES_TOOL.FUNCTION) return tool;
  const { function: nested, ...flat } = tool;
  if (nested != null) {
    if (!isRecord(nested) || Object.keys(nested).some(key => Object.hasOwn(flat, key) && flat[key] !== nested[key])) {
      unsupported(`tools.${index}.function`);
    }
  }
  const normalized = nested ? { strict: false, ...flat, ...nested } : flat;
  if (typeof normalized.name !== "string" || !normalized.name.trim()) unsupported(`tools.${index}.name`);
  normalized.parameters = normalizeToolParameters(normalized.parameters);
  return normalized;
}

// Only normalize values with a lossless representation. Keep signed history,
// reasoning items and typed tool media intact. Never invent a call or reply.
export function prepareOpenCodeResponses(body) {
  const cap = readOutputTokenCap(body, ["max_output_tokens", "max_completion_tokens", "max_tokens"]);
  if (cap !== undefined) body.max_output_tokens = cap;
  delete body.max_tokens;
  delete body.max_completion_tokens;
  if (typeof body.input === "string" && body.input.trim()) body.input = normalizeResponsesInput(body.input);
  if (Array.isArray(body.tools)) body.tools = body.tools.map(normalizeTool);
  if (body.tool_choice?.function || body.tool_choice?.allowed_tools) {
    body.tool_choice = translateOpenAIToolChoice(body.tool_choice, body.tools, FORMATS.OPENAI_RESPONSES);
  }
  if (!Array.isArray(body.input)) return;
  let mapId;
  body.input = body.input.map((item, index) => {
    const call = item?.type === RESPONSES_ITEM.FUNCTION_CALL;
    const custom = item?.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL;
    if (!call && !custom && item?.type !== RESPONSES_ITEM.FUNCTION_CALL_OUTPUT &&
        item?.type !== RESPONSES_ITEM.CUSTOM_TOOL_CALL_OUTPUT) return item;
    if (typeof item.call_id !== "string" || !item.call_id.trim()) unsupported(`input.${index}.call_id`);
    mapId ??= responsesCallIdMapper({ input: body.input });
    const call_id = mapId(item.call_id, `input.${index}.call_id`);
    const field = call ? "arguments" : custom ? "input" : "output";
    const value = call ? normalizeFunctionArguments(item.arguments, item.status) : item[field];
    if (typeof value === "string" || (!call && !custom && Array.isArray(value))) {
      return call_id === item.call_id && value === item[field] ? item : { ...item, call_id, [field]: value };
    }
    if (value === undefined || custom || (call && !isRecord(value))) unsupported(`input.${index}.${field}`);
    if (!call && [RESPONSES_ITEM.INPUT_IMAGE, RESPONSES_ITEM.INPUT_FILE, RESPONSES_ITEM.INPUT_TEXT].includes(value?.type)) {
      return { ...item, call_id, output: [value] };
    }
    if (!call && isExplicitToolMediaPart(value) && normalizeMediaPart(value)) unsupported(`input.${index}.output`);
    return { ...item, call_id, [field]: JSON.stringify(value) };
  });
}
