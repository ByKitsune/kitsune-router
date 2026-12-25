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
  const codex = target === FORMATS.CODEX;
  if (["auto", "none", "required"].includes(choice?.type)) {
    if (Object.keys(choice).length !== 1) unsupportedChoice();
    return choice.type;
  }
  const named = choice?.type === TOOL.CUSTOM || choice?.type === TOOL.FUNCTION;
  if (!named && choice?.type !== TOOL.ALLOWED_TOOLS) return choice;

  if (!Array.isArray(declarations)) unsupportedChoice();
  const declared = new Map();
  const toolName = tool => !chat && tool?.type === TOOL.CUSTOM
    ? tool.custom?.name ?? tool.name : tool?.function?.name ?? tool?.name;
  const key = (name, namespace) => codex ? JSON.stringify([namespace ?? null, name]) : name;
  const declare = (tool, namespace) => {
    const id = key(toolName(tool), namespace);
    // Native Codex replays incremental updates at their original position.
    // Repeated declarations of the same kind do not create a new identity.
    if (declared.has(id) && (!codex || declared.get(id) !== tool?.type)) declared.set(id, null);
    else declared.set(id, tool?.type);
  };
  for (const tool of declarations) {
    if (codex && tool?.type === TOOL.NAMESPACE) {
      if (typeof tool.name === "string" && tool.name.trim() && Array.isArray(tool.tools)) {
        for (const child of tool.tools) declare(child, tool.name);
      }
    } else declare(tool);
  }
  const selector = tool => {
    // Hosted selectors are native, not local function names.
    if (codex && typeof tool?.type === "string" && tool.type !== TOOL.FUNCTION && tool.type !== TOOL.CUSTOM) return tool;
    const name = toolName(tool);
    const namespace = tool?.namespace;
    if (typeof name !== "string" || !name.trim() ||
        (namespace != null && (!codex || typeof namespace !== "string" || !namespace.trim())) ||
        (tool.name != null && tool.name !== name) || declared.get(key(name, namespace)) !== tool.type ||
        (tool.type !== TOOL.FUNCTION && tool.type !== TOOL.CUSTOM) ||
        (tool.type === TOOL.FUNCTION && (tool.custom != null || tool.function?.namespace != null ||
         (tool.function != null && tool.function.name !== name))) ||
        (tool.type === TOOL.CUSTOM && (tool.function != null || tool.custom?.namespace != null ||
         (tool.custom != null && tool.custom.name !== name)))) unsupportedChoice();
    return chat ? { type: TOOL.FUNCTION, function: { name } }
      : { type: tool.type, name, ...(namespace != null ? { namespace } : {}) };
  };
  if (named) return selector(choice);
  const nested = choice.allowed_tools !== undefined;
  const group = nested ? choice.allowed_tools : choice;
  if (choice.namespace != null || group?.namespace != null ||
      (nested && (choice.mode !== undefined || choice.tools !== undefined)) ||
      !["auto", "required"].includes(group?.mode) || !Array.isArray(group.tools)) unsupportedChoice();
  if (!group.tools.length) {
    if (group.mode === "required") unsupportedChoice();
    // Empty allowedFunctionNames can mean all functions at the Google pivot.
    return "none";
  }
  const subset = { mode: group.mode, tools: group.tools.map(selector) };
  return chat ? { type: TOOL.ALLOWED_TOOLS, allowed_tools: subset } : { type: TOOL.ALLOWED_TOOLS, ...subset };
}
