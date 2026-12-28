/**
 * Tool normalization before dispatch:
 * - MCP-equivalent built-in tool dedup (Claude clients only, reduces token bloat).
 * - Exact same-name tool dedup for DeepSeek models — the DeepSeek upstream rejects
 *   duplicate tool names with 400 "Tool names must be unique" on every endpoint
 *   (verified live 2026-08-15 against api.deepseek.com, opencode.go and a LiteLLM
 *   gateway; GLM/MiniMax/Kimi upstreams accept duplicates). First definition wins,
 *   tool_choice and message-history references are by name/id so nothing breaks.
 * MCP equivalents remain declared when replayed history or explicit tool choice
 * depends on them. Never rewrite signed history just to deduplicate declarations.
 */
import { isDeepSeekModel } from "../providers/models/helpers.js";
import { CLAUDE_BLOCK, OPENAI_BLOCK, RESPONSES_ITEM, RESPONSES_TOOL } from "../translator/schema/blocks.js";
import { ROLE } from "../translator/schema/roles.js";
import { getClaudeToolReferenceNames } from "./claudeToolReferences.js";

const DEDUP_RULES = [
  {
    // Exa MCP present → drop built-in web tools (Exa is preferred).
    triggers: ["mcp__exa__web_search_exa", "mcp__exa__web_fetch_exa"],
    strip: ["WebSearch", "WebFetch", "mcp__workspace__web_fetch"],
  },
  {
    // Tavily MCP present → drop built-in web tools.
    triggers: ["mcp__tavily__tavily_search", "mcp__tavily__tavily_extract"],
    strip: ["WebSearch", "WebFetch", "mcp__workspace__web_fetch"],
  },
  {
    // Browser MCP present → drop Cowork's duplicate Claude_in_Chrome connector.
    triggers: [/^mcp__browsermcp__/],
    strip: [/^mcp__Claude_in_Chrome__/],
  },
];

// A namespace, hosted service or malformed wrapper is not a client function.
// Dropping one by its display name can hide the real validation error.
function getToolName(tool) {
  if (!tool || tool.namespace != null || (tool.type != null && tool.type !== OPENAI_BLOCK.FUNCTION &&
      tool.type !== RESPONSES_TOOL.CUSTOM) || (tool.custom != null && (tool.function != null || tool.type === OPENAI_BLOCK.FUNCTION)) ||
      (tool.type === RESPONSES_TOOL.CUSTOM && tool.function != null)) return;
  const fn = tool.function ?? tool.custom ?? tool;
  if (typeof fn.name !== "string" || !fn.name.trim() || (tool.name != null && tool.name !== fn.name)) return;
  return fn.name;
}

function matches(name, pattern) {
  if (typeof pattern === "string") return name === pattern;
  return pattern instanceof RegExp ? pattern.test(name) : false;
}

function replayToolNames({ messages, input, toolChoice }) {
  const needed = new Set();
  const include = selector => {
    if (selector?.type === ROLE.TOOL) needed.add(selector.name);
    else if (selector?.type === OPENAI_BLOCK.FUNCTION || selector?.type === RESPONSES_TOOL.CUSTOM) {
      needed.add(getToolName(selector));
    }
  };
  if (toolChoice?.type === RESPONSES_TOOL.ALLOWED_TOOLS) {
    const group = toolChoice.allowed_tools ?? toolChoice;
    if (Array.isArray(group.tools)) for (const selector of group.tools) include(selector);
  } else include(toolChoice);
  for (const message of Array.isArray(messages) ? messages : []) {
    if (message?.role === ROLE.TOOL) {
      needed.add(message.name ?? message.tool_name);
      continue; // Tool output is application data, not another protocol envelope.
    }
    if (message?.role === ROLE.ASSISTANT && Array.isArray(message.tool_calls)) {
      for (const call of message.tool_calls) needed.add(getToolName(call));
    }
    const content = message?.content;
    if (!content || typeof content !== "object") continue;
    for (const block of Array.isArray(content) ? content : [content]) {
      for (const name of getClaudeToolReferenceNames(block)) needed.add(name);
      if (message.role === ROLE.ASSISTANT && block?.type === CLAUDE_BLOCK.TOOL_USE) needed.add(block.name);
      if (message.role === ROLE.SYSTEM && (block?.type === CLAUDE_BLOCK.TOOL_ADDITION ||
          block?.type === CLAUDE_BLOCK.TOOL_REMOVAL) && block.tool?.type === CLAUDE_BLOCK.TOOL_REFERENCE) {
        needed.add(block.tool.name);
      }
    }
  }
  for (const item of Array.isArray(input) ? input : []) {
    if (item?.namespace != null) continue;
    if (item?.type === RESPONSES_ITEM.FUNCTION_CALL || item?.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL) {
      needed.add(item.name);
    } else if (item?.type === RESPONSES_ITEM.TOOL_SEARCH_OUTPUT && Array.isArray(item.tools)) {
      for (const tool of item.tools) needed.add(getToolName(tool));
    }
  }
  return needed;
}

/**
 * @param {Array} tools - translated tools array
 * @param {Object} [opts]
 * @param {string|null} [opts.clientTool] - detected client ("claude" | "codex" | ...)
 * @param {string|null} [opts.model] - model id, may carry a (level) thinking suffix
 * @param {Array|null} [opts.messages] - final translated history, read-only
 * @param {Array|null} [opts.input] - final Responses history, read-only
 * @param {Object|null} [opts.toolChoice] - final explicit tool selection
 * @returns {{ tools: Array, stripped: Array<string> }}
 */
function dedupeTools(tools, opts = {}) {
  if (!Array.isArray(tools) || tools.length === 0) return { tools, stripped: [] };
  const names = tools.map(getToolName);
  const toStrip = new Set();
  const toDrop = new Set(); // indices of duplicate same-name tools

  // MCP-based built-in dedup: Claude clients only (existing behavior).
  if (opts.clientTool === "claude") {
    let needed;
    for (const rule of DEDUP_RULES) {
      const hasTrigger = names.some((n) => rule.triggers.some((p) => matches(n, p)));
      if (!hasTrigger) continue;
      const candidates = names.filter((n) => rule.strip.some((p) => matches(n, p)));
      if (!candidates.length) continue;
      needed ??= replayToolNames(opts);
      for (const n of candidates) {
        if (!needed.has(n)) toStrip.add(n);
      }
    }
  }

  // Exact-name dedup: DeepSeek upstream rejects duplicate tool names. Applies to
  // every client × provider that serves a deepseek-* model (official API, Console Go,
  // LiteLLM gateways); non-DeepSeek models are untouched.
  if (isDeepSeekModel(opts.model)) {
    const functions = new Set();
    let freeform;
    for (let i = 0; i < tools.length; i++) {
      const n = names[i];
      if (!n) continue;
      // A freeform tool and a JSON function of the same name aren't retries
      // of one declaration. Leave their conflicting contracts visible.
      const seen = tools[i].type === RESPONSES_TOOL.CUSTOM && tools[i].input_schema == null
        ? (freeform ??= new Set()) : functions;
      if (seen.has(n)) toDrop.add(i);
      else seen.add(n);
    }
  }

  if (toStrip.size === 0 && toDrop.size === 0) return { tools, stripped: [] };
  const out = tools.filter((_, i) => !toDrop.has(i) && !toStrip.has(names[i]));
  const stripped = Array.from(toDrop, i => names[i]).concat(Array.from(toStrip));
  return { tools: out, stripped };
}

export { dedupeTools };
