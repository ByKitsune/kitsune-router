import { FORMATS } from "../formats.js";
import { RESPONSES_ITEM, RESPONSES_TOOL } from "../schema/index.js";
import { countClaudeInlineTools } from "./claudeInlineTools.js";

const CLAUDE_TOOL_MODES = new Map([["auto", "auto"], ["required", "any"], ["any", "any"], ["none", "none"]]);

export function hasClaudeToolAllowlist(source, target, body) {
  return target === FORMATS.CLAUDE && (source === FORMATS.OPENAI || source === FORMATS.OPENAI_RESPONSES)
    && body?.tool_choice?.type === RESPONSES_TOOL.ALLOWED_TOOLS;
}

function unsupportedToolAllowlist(message) {
  return Object.assign(new Error(message), { code: "unsupported_parameter", param: "tool_choice" });
}

function toolIdentity(tool, responses, nativeBuiltins) {
  if (!tool || typeof tool !== "object" || Array.isArray(tool) || tool.namespace != null ||
      tool.function?.namespace != null || tool.custom != null) return null;
  const nestedName = tool.function?.name;
  if (tool.function != null && (typeof tool.function !== "object" || Array.isArray(tool.function) || typeof nestedName !== "string")) return null;
  const name = tool.name ?? nestedName;
  if (typeof name !== "string" || !name.trim() || (tool.name != null && nestedName != null && tool.name !== nestedName)) return null;
  const type = tool.type ?? (nestedName ? RESPONSES_TOOL.FUNCTION : null);
  if (type !== RESPONSES_TOOL.FUNCTION && !(responses && type === RESPONSES_TOOL.CUSTOM)
    && !(nativeBuiltins && type === "web_search_20250305")) return null;
  return { key: `${type}:${name}`, name, type };
}

// This runs before the Responses -> Chat pivot erases custom-tool identities.
// Prune today's declarations while retaining completed calls/results in history.
export function narrowClaudeToolAllowlist(body, source, provider) {
  const choice = body.tool_choice;
  const nested = choice.allowed_tools;
  const group = nested === undefined ? choice : nested;
  const mode = group?.mode === undefined ? "auto" : group.mode;
  const expectedMode = CLAUDE_TOOL_MODES.get(mode);
  if (!expectedMode || !Array.isArray(group?.tools) || body.function_call != null ||
      Object.keys(choice).some(key => key !== "type" && key !== "disable_parallel_tool_use" &&
        (nested === undefined ? key !== "mode" && key !== "tools" : key !== "allowed_tools")) ||
      (nested !== undefined && Object.keys(group).some(key => key !== "mode" && key !== "tools"))) {
    throw unsupportedToolAllowlist("This Claude route requires one allowed_tools list and a supported mode.");
  }
  const disable = choice.disable_parallel_tool_use;
  if (disable != null) {
    if (typeof disable !== "boolean" || (body.parallel_tool_calls != null && body.parallel_tool_calls !== !disable)) {
      throw unsupportedToolAllowlist("Supply consistent boolean parallel-tool controls.");
    }
    body.parallel_tool_calls = !disable;
  }
  const responses = source === FORMATS.OPENAI_RESPONSES;
  // Other Claude-format providers already strip server-side tools. The exact
  // versioned native Chat declaration is preserved only on the existing lane.
  const nativeBuiltins = !responses && (provider === "claude" || provider === "anthropic");
  const selected = new Set();
  for (const tool of group.tools) {
    const identity = toolIdentity(tool, responses, nativeBuiltins);
    if (!identity) throw unsupportedToolAllowlist("This Claude route cannot represent a tool in the allowed_tools list.");
    selected.add(identity.key);
  }

  const retained = new Set();
  const names = new Set();
  const filter = tools => tools.filter(tool => {
    if (tool?.type === RESPONSES_TOOL.NAMESPACE) {
      throw unsupportedToolAllowlist("This Claude route cannot preserve Responses tool namespaces.");
    }
    const identity = toolIdentity(tool, responses, nativeBuiltins);
    if (!identity || !selected.has(identity.key)) return false;
    if (identity.type === RESPONSES_TOOL.CUSTOM && tool.function != null) {
      throw unsupportedToolAllowlist("This Claude route requires a native Responses definition for each allowed custom tool.");
    }
    if (names.has(identity.name)) throw unsupportedToolAllowlist("This Claude route cannot distinguish allowed tools with the same name.");
    retained.add(identity.key);
    names.add(identity.name);
    return true;
  });
  if (Array.isArray(body.tools)) body.tools = filter(body.tools);
  if (responses && Array.isArray(body.input)) {
    body.input = body.input.map(item => item?.type === RESPONSES_ITEM.ADDITIONAL_TOOLS && Array.isArray(item.tools)
      ? { ...item, tools: filter(item.tools) } : item);
  }
  if (selected.size !== retained.size || (expectedMode === "any" && retained.size === 0)) {
    throw unsupportedToolAllowlist("This Claude route requires matching declared tools for the requested allowed_tools mode.");
  }
  if (!retained.size) {
    delete body.tool_choice;
    delete body.parallel_tool_calls;
    // Deferred declarations can be lowered after this pass. An empty set is
    // still a binding restriction, not the absence of a selection policy.
    return { mode: undefined, size: 0 };
  }
  body.tool_choice = { type: expectedMode };
  return { mode: expectedMode, size: retained.size };
}

export function assertClaudeAllowlist(result, expected) {
  if (expected && (result.tool_choice?.type !== expected.mode ||
      (result.tools?.length ?? 0) + countClaudeInlineTools(result) !== expected.size)) {
    throw unsupportedToolAllowlist("The selected Claude model cannot preserve the requested allowed_tools policy.");
  }
}
