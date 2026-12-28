import { RESPONSES_ITEM as ITEM, RESPONSES_TOOL as TOOL } from "../schema/index.js";

const MAX_TOOLS = 200;
const WEB_SEARCH = TOOL.WEB_SEARCH;
const TOOL_ALIAS = "clientfn_web_search";

export function unsupportedGrokInput(param, message = "This destination cannot preserve the supplied input or tool selection.") {
  throw Object.assign(new Error(message), { code: "unsupported_parameter", param });
}

// xAI validates each root union branch separately. Under an object root,
// spelling out that type on constraint-only branches is logically equivalent.
// Non-object branches cannot represent a function's arguments. Never loosen
// the root properties, required keys, nested unions or strictness instead.
export function grokCliParameters(schema, param) {
  let normalized = schema;
  for (const key of ["oneOf", "anyOf"]) {
    const branches = schema[key];
    if (!Array.isArray(branches) || !branches.length) continue;
    if (schema.type != null && schema.type !== "object") unsupportedGrokInput(param);
    let changed = false;
    const objects = [];
    for (const branch of branches) {
      if (!branch || typeof branch !== "object" || Array.isArray(branch)) unsupportedGrokInput(param);
      if (branch.type === "object") objects.push(branch);
      else if (branch.type == null && schema.type === "object") {
        changed = true;
        objects.push({ ...branch, type: "object" });
      } else if (branch.type === "null") changed = true;
      else unsupportedGrokInput(param);
    }
    if (!objects.length) unsupportedGrokInput(param);
    if (changed) {
      if (objects.length === 1 && Object.keys(schema).length === 1) return objects[0];
      normalized = { ...normalized, type: "object", [key]: objects };
    }
  }
  return normalized;
}

export function grokCliHostedTool(tool, index) {
  if (tool.type !== WEB_SEARCH || (tool.search_context_size === undefined && tool.external_web_access === undefined)) return tool;
  // This subscription has no verified offline-only search. Silently dropping
  // a network prohibition could send the user's query outside its boundary.
  const { search_context_size: _contextSize, external_web_access, ...native } = tool;
  if (external_web_access !== undefined && external_web_access !== true) {
    unsupportedGrokInput(`tools.${index}.external_web_access`, "Offline-only hosted web search is not supported on this route.");
  }
  return native;
}

// Both the declarations and function history are private normalized copies.
// Only a declaration can introduce an alias; historical or model-generated
// spellings alone cannot rewrite a response into a client function call.
export function finalizeGrokCliTools(body) {
  const choice = body.tool_choice;
  if (choice?.type === WEB_SEARCH || choice?.type === "image_generation") {
    const selected = body.tools.filter(tool => tool.type === choice.type);
    if (selected.length !== 1 || Object.keys(choice).length !== 1) unsupportedGrokInput("tool_choice");
    body.tools = selected;
    body.tool_choice = "required";
  }
  if (body.tools.length > MAX_TOOLS) {
    // A named selection is already narrower than the tool list. A generic
    // choice is not permission to silently disable part of a plugin set.
    if (choice?.type === TOOL.FUNCTION) body.tools = body.tools.filter(tool => tool.type === TOOL.FUNCTION && tool.name === choice.name);
    else if (choice === "none") {
      delete body.tools;
      delete body.tool_choice;
      delete body.parallel_tool_calls;
      return;
    } else unsupportedGrokInput("tools", `This route accepts at most ${MAX_TOOLS} tools. Select a smaller tool set.`);
  }
  body.parallel_tool_calls ??= false;
  if (typeof body.parallel_tool_calls !== "boolean") unsupportedGrokInput("parallel_tool_calls");
  const local = body.tools.find(tool => tool.type === TOOL.FUNCTION && tool.name === WEB_SEARCH);
  if (!local) return;
  const occupied = new Set(body.tools.map(tool => tool.name));
  for (const item of body.input) if (item?.type === ITEM.FUNCTION_CALL) occupied.add(item.name);
  let alias = TOOL_ALIAS;
  for (let suffix = 2; occupied.has(alias); suffix++) alias = `${TOOL_ALIAS}_${suffix}`;
  local.name = alias;
  if (choice?.type === TOOL.FUNCTION && choice.name === WEB_SEARCH) choice.name = alias;
  for (const item of body.input) if (item?.type === ITEM.FUNCTION_CALL && item.name === WEB_SEARCH) item.name = alias;
  return new Map([[alias, WEB_SEARCH]]);
}
