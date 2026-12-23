import { FORMATS } from "../formats.js";
import { RESPONSES_TOOL as TOOL } from "../schema/index.js";

function unsupportedChoice() {
  throw Object.assign(new Error("This route cannot preserve the selected tools. Choose unambiguous declared tools or a native route."), {
    code: "unsupported_parameter", param: "tool_choice",
  });
}

// Chat nests both the subset and the function names. Responses uses flat
// selectors. A freeform Responses tool becomes a function taking { input }
// at the Chat pivot, so check the original type before rewriting it.
export function translateOpenAIToolChoice(choice, declarations, target) {
  const chat = target === FORMATS.OPENAI;
  if (choice?.type === TOOL.FUNCTION) {
    if (chat && choice.name) return { type: TOOL.FUNCTION, function: { name: choice.name } };
    if (!chat && choice.function?.name) return { type: TOOL.FUNCTION, name: choice.function.name };
    return choice;
  }
  const custom = choice?.type === TOOL.CUSTOM;
  if (!custom && choice?.type !== TOOL.ALLOWED_TOOLS) return choice;

  if (!Array.isArray(declarations)) unsupportedChoice();
  const declared = new Map();
  const toolName = tool => !chat && tool?.type === TOOL.CUSTOM
    ? tool.custom?.name ?? tool.name : tool?.function?.name ?? tool?.name;
  for (const tool of declarations) {
    const name = toolName(tool);
    // Two distinct declarations would be indistinguishable once lowered.
    declared.set(name, declared.has(name) ? null : tool?.type);
  }
  const selector = tool => {
    const name = toolName(tool);
    if (typeof name !== "string" || !name.trim() || tool.namespace != null ||
        (tool.name != null && tool.name !== name) || declared.get(name) !== tool.type ||
        (tool.type !== TOOL.FUNCTION && tool.type !== TOOL.CUSTOM) ||
        (tool.type === TOOL.CUSTOM && (tool.function != null || tool.custom?.namespace != null))) unsupportedChoice();
    return chat ? { type: TOOL.FUNCTION, function: { name } } : { type: tool.type, name };
  };
  if (custom) return selector(choice);
  const nested = choice.allowed_tools !== undefined;
  const group = nested ? choice.allowed_tools : choice;
  if ((nested && (choice.mode !== undefined || choice.tools !== undefined)) ||
      !["auto", "required"].includes(group?.mode) || !Array.isArray(group.tools)) unsupportedChoice();
  if (!group.tools.length) {
    if (group.mode === "required") unsupportedChoice();
    // Empty allowedFunctionNames can mean all functions at the Google pivot.
    return "none";
  }
  const subset = { mode: group.mode, tools: group.tools.map(selector) };
  return chat ? { type: TOOL.ALLOWED_TOOLS, allowed_tools: subset } : { type: TOOL.ALLOWED_TOOLS, ...subset };
}
