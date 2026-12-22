// Claude helper functions for translator
import { ROLE, CLAUDE_BLOCK } from "../schema/index.js";
import { FORMATS } from "../formats.js";
import { adjustMaxTokens } from "./maxTokens.js";
import { isValidClaudeSignature } from "../../utils/claudeSignature.js";
import { PROVIDERS } from "../../providers/index.js";
import { getCapabilitiesForModel } from "../../providers/capabilities.js";
import { isDeepSeekModel } from "../../providers/models/helpers.js";
import { DEFAULT_MAX_TOKENS } from "../../config/runtimeConfig.js";
import { CLAUDE_SYSTEM_MESSAGE_BETAS, CLAUDE_STABLE_SYSTEM_MESSAGE_MODELS } from "../../config/claudeMessages.js";
import { applyAssistantPrefillPolicy } from "../concerns/assistantPrefillPolicy.js";
import { getThinkingContext, setThinkingContext, reconcileClaudeThinkingBudget, supportsClaudeManualInterleaving } from "../concerns/thinking.js";
import { claude56Family, validateClaude56Request } from "../concerns/claude56.js";
import { validateClaudeThinkingBinding } from "../concerns/thinkingUnified.js";

const CACHE_CONTROL_5M = { type: "ephemeral" };
const CACHE_CONTROL_1H = { type: "ephemeral", ttl: "1h" };

function preservesClaudeSystemMessages(rawHeaders, provider, model) {
  if (provider && claude56Family(provider, model)) return true;
  if (provider && provider !== "claude" && provider !== "anthropic") return false;
  if ((provider === "claude" || provider === "anthropic") && CLAUDE_STABLE_SYSTEM_MESSAGE_MODELS.has(model)) return true;
  const value = typeof rawHeaders?.get === "function" ? rawHeaders.get("anthropic-beta")
    : Object.entries(rawHeaders || {}).find(([key]) => key.toLowerCase() === "anthropic-beta")?.[1];
  return String(value || "").split(",").some(token => CLAUDE_SYSTEM_MESSAGE_BETAS.has(token.trim()));
}

/**
 * Deferred-tool detection — WHY this exists:
 * Anthropic rejects 400 when a tool carries BOTH `defer_loading: true` and
 * `cache_control` ("Tools defer_loading cannot use prompt caching", #3567).
 * MCP clients (Claude Code) put deferred tools at the TAIL of the array,
 * which is exactly where the 1h cache breakpoint lands. If we anchor on a
 * deferred tool the request 400s before combo fallback can try the next hop.
 *
 * Guard details (more robust than upstream):
 * - handle `null` / non-object entries (defensive, array may be mutated elsewhere)
 * - accept both snake_case `defer_loading` (Anthropic spec) and camelCase
 *   `deferLoading` (some SDKs / internal transforms) as truthy
 * - strict `=== true` check so `"false"` / `1` don't false-positive
 * - exported for unit tests and for reuse in prepareClaudeRequest
 */
export function isDeferredTool(tool) {
  if (!tool || typeof tool !== "object") return false;
  return tool.defer_loading === true || tool.deferLoading === true;
}

/**
 * Find the last tool index that CAN carry cache_control.
 * Returns -1 when tools is not an array, empty, or every entry is deferred.
 * Fixed-window anchor must use this, not `tools.length -1`, otherwise all-deferred
 * convoys silently anchor on a deferred tool and 400.
 */
export function lastCacheableToolIndex(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return -1;
  for (let i = tools.length - 1; i >= 0; i--) {
    if (!isDeferredTool(tools[i])) return i;
  }
  return -1; // every tool is deferred — caller must strip all cache_control
}

// Check if message has valid non-empty content
export function hasValidContent(msg) {
  if (typeof msg.content === "string" && msg.content.trim()) return true;
  if (msg.content && typeof msg.content === "object" && !Array.isArray(msg.content)) {
    const block = msg.content;
    return !!((block.type === CLAUDE_BLOCK.TEXT && block.text?.trim()) ||
      block.type === CLAUDE_BLOCK.TOOL_USE ||
      block.type === CLAUDE_BLOCK.TOOL_RESULT ||
      block.type === CLAUDE_BLOCK.IMAGE ||
      block.type === CLAUDE_BLOCK.DOCUMENT ||
      (block.type && block.type !== CLAUDE_BLOCK.TEXT));
  }
  if (Array.isArray(msg.content)) {
    return msg.content.some(block =>
      (block.type === CLAUDE_BLOCK.TEXT && block.text?.trim()) ||
      block.type === CLAUDE_BLOCK.TOOL_USE ||
      block.type === CLAUDE_BLOCK.TOOL_RESULT ||
      block.type === CLAUDE_BLOCK.IMAGE ||
      block.type === CLAUDE_BLOCK.DOCUMENT ||
      // Pass-through any block type not in the known list (e.g. container_upload, file).
      // Unknown blocks are non-empty content by definition; dropping the whole message
      // would send messages:[] to the provider with no indication to the caller.
      (block.type && block.type !== CLAUDE_BLOCK.TEXT)
    );
  }
  return false;
}
// Content may arrive as a single content block object (spec allows string | array;
// some clients send the bare object). Wrap it as a one-block array and strip any
// client-placed cache_control: a bare-object marker must never survive
// normalization, on any path, guard or no guard.
function normalizeMessageContent(msg) {
  const c = msg?.content;
  if (c && typeof c === "object" && !Array.isArray(c)) {
    delete c.cache_control;
    msg.content = [c];
  }
  return msg;
}

// Total blocks carrying cache_control across system, tools, and messages — the
// upstream Messages API allows at most 4 markers per request.
function countCacheControlBlocks(body) {
  let n = 0;
  if (Array.isArray(body?.system)) for (const b of body.system) if (b?.cache_control) n++;
  if (Array.isArray(body?.tools)) for (const t of body.tools) if (t?.cache_control) n++;
  if (Array.isArray(body?.messages)) {
    for (const m of body.messages) {
      if (Array.isArray(m?.content)) {
        for (const b of m.content) if (b?.cache_control) n++;
      } else if (m?.content && typeof m.content === "object" && m.content.cache_control) n++;
    }
  }
  return n;
}

export function usesCallerClaudeCache(sourceFormat, targetFormat, provider, body) {
  return sourceFormat === FORMATS.CLAUDE && targetFormat === FORMATS.CLAUDE &&
    (provider === "anthropic" || provider === "claude") &&
    (!!body?.cache_control || countCacheControlBlocks(body) > 0);
}

function limitCallerCacheMarkers(body) {
  for (const tool of Array.isArray(body.tools) ? body.tools : []) {
    if (isDeferredTool(tool)) delete tool.cache_control;
  }
  const available = body.cache_control ? 3 : 4;
  if (countCacheControlBlocks(body) > available) capCacheControlBlocks(body, available);
}

// Trim every marker past the 4-marker budget. The head anchors (last system
// block, last cacheable tool) are held; the remaining slots go to the tail-most
// of the other markers in document order. A plain "keep the last 4 in document
// order" rule would drop the head anchors first — they lead document order, yet
// they are exactly what re-anchoring exists to pin.
function capCacheControlBlocks(body, available = 4) {
  const isHead = (b) => {
    const sys = Array.isArray(body?.system) ? body.system : [];
    if (sys.length && sys[sys.length - 1] === b) return true;
    const tools = Array.isArray(body?.tools) ? body.tools : [];
    const lastTool = lastCacheableToolIndex(tools);
    return lastTool >= 0 && tools[lastTool] === b;
  };
  const marked = [];
  if (Array.isArray(body?.system)) for (const b of body.system) if (b?.cache_control) marked.push(b);
  if (Array.isArray(body?.tools)) for (const t of body.tools) if (t?.cache_control) marked.push(t);
  if (Array.isArray(body?.messages)) {
    for (const m of body.messages) {
      if (Array.isArray(m?.content)) for (const b of m.content) if (b?.cache_control) marked.push(b);
    }
  }
  const head = marked.filter(isHead);
  const rest = marked.filter(b => !isHead(b));
  const keep = Math.max(0, available - head.length);
  for (const b of rest.slice(0, Math.max(0, rest.length - keep))) delete b.cache_control;
}

// Merge consecutive same-role messages and put user tool results first.
// Assistant blocks must retain their original order and content, including text
// after a tool call: rewriting signed history can invalidate preserved thinking.
export function fixToolUseOrdering(messages, { preserveSystemMessages = false } = {}) {
  if (messages.length <= 1) return messages;
  const merged = [];
  let toolResults;
  let otherContent;
  const appendContent = content => {
    for (const block of content) {
      if (block.type === CLAUDE_BLOCK.TOOL_RESULT) toolResults.push(block);
      else otherContent.push(block);
    }
  };
  const finishGroup = () => {
    if (toolResults) merged[merged.length - 1].content = toolResults.concat(otherContent);
    toolResults = otherContent = null;
  };

  for (const msg of messages) {
    const last = merged[merged.length - 1];

    if (last && last.role === msg.role && !(preserveSystemMessages && msg.role === ROLE.SYSTEM)) {
      // Merge content arrays
      const msgContent = Array.isArray(msg.content) ? msg.content : [{ type: CLAUDE_BLOCK.TEXT, text: msg.content }];
      if (!toolResults) {
        toolResults = [];
        otherContent = [];
        appendContent(last.content);
      }
      // Partition the run once, preserving result and non-result order. Repeated
      // filter/spread of the accumulated prefix was quadratic for parallel tools.
      appendContent(msgContent);
    } else {
      finishGroup();
      // Ensure content is array
      const content = Array.isArray(msg.content) ? msg.content : [{ type: CLAUDE_BLOCK.TEXT, text: msg.content }];
      merged.push({ ...msg, content: [...content] });
    }
  }
  finishGroup();

  return merged;
}

// 9Router 0ad0a722: newer Haiku can require adaptive thinking. Use the
// destination's reviewed capabilities, not a blanket version/name inference:
// the public Anthropic contract does not verify an OAuth or reseller route.
function isAdaptiveThinkingUnsupported(model, provider) {
  if (!/haiku/i.test(model)) return false;
  return !provider || getCapabilitiesForModel(provider, model).thinkingFormat !== "claude-adaptive";
}

function handlesThinkingBlocks(provider) {
  return provider === "claude" || provider?.startsWith("anthropic-compatible") || provider === "deepseek";
}

// DeepSeek requires an unsigned thinking field on tool turns. This is its
// independent compatibility contract, not a substitute Anthropic signature.
function buildDeepSeekThinkingPlaceholder() {
  return { type: CLAUDE_BLOCK.THINKING, thinking: "." };
}

// Official Messages requires the original thinking sequence within an active
// tool-use turn. Structural checks cannot authenticate it, but they can prevent
// silently dropping part of that sequence or substituting a captured signature.
function validateClaudeThinkingContinuity(body) {
  const messages = body?.messages;
  if (!Array.isArray(messages)) return;
  const blocks = message => Array.isArray(message?.content) ? message.content
    : message?.content && typeof message.content === "object" ? [message.content] : [];
  const hasResults = message => message?.role === ROLE.USER &&
    blocks(message).some(block => block?.type === CLAUDE_BLOCK.TOOL_RESULT);
  // Native system updates may follow the user message returning tool results.
  // They don't end the assistant's ongoing tool turn or waive its signatures.
  let lastIndex = messages.length - 1;
  while (messages[lastIndex]?.role === ROLE.SYSTEM) lastIndex--;
  const last = messages[lastIndex];
  if (!hasResults(last)) return;
  const assistantIndex = messages.findLastIndex(message => message?.role === ROLE.ASSISTANT);
  if (!blocks(messages[assistantIndex]).some(block => block?.type === CLAUDE_BLOCK.TOOL_USE)) return;
  const fail = (messageIndex, index, field) => {
    const error = new Error("This Claude tool-result continuation requires the original, complete thinking blocks and signatures from its assistant response. Resend that response unchanged; the gateway cannot reconstruct signed thinking.");
    error.code = field ? "invalid_thought_signature" : "missing_thought_signature";
    error.param = `messages.${messageIndex}.content.${index}${field ? `.${field}` : ""}`;
    throw error;
  };
  // Multiple tool calls/results form one assistant turn. A later tool call in
  // manual mode need not start a new thinking sequence if the turn already did.
  let firstAssistantIndex = assistantIndex;
  for (let messageIndex = assistantIndex; messageIndex >= 0; messageIndex--) {
    const message = messages[messageIndex];
    if (message?.role === ROLE.USER && !hasResults(message)) break;
    if (message?.role !== ROLE.ASSISTANT) continue;
    firstAssistantIndex = messageIndex;
    const content = blocks(message);
    for (let index = 0; index < content.length; index++) {
      const block = content[index];
      if (block?.type === CLAUDE_BLOCK.THINKING && !isValidClaudeSignature(block.signature)) fail(messageIndex, index, "signature");
      if (block?.type === CLAUDE_BLOCK.REDACTED_THINKING &&
          (typeof block.data !== "string" || !block.data)) fail(messageIndex, index, "data");
    }
  }
  const first = blocks(messages[firstAssistantIndex])[0];
  if (body.thinking?.type === "enabled" &&
      first?.type !== CLAUDE_BLOCK.THINKING && first?.type !== CLAUDE_BLOCK.REDACTED_THINKING) fail(firstAssistantIndex, 0);
}

// Apply model wire restrictions on both translated and native passthrough
// bodies. Replacements are copy-on-write: account retries reuse nested fields.
function applyClaudeModelRestrictions(body, model, provider = null) {
  if (!provider || provider === "claude" || provider === "anthropic") validateClaudeThinkingBinding(body.thinking);
  const caps = getCapabilitiesForModel(provider, model);
  if (caps.thinkingOffType && body.thinking?.type === "disabled") {
    body.thinking = { ...body.thinking, type: caps.thinkingOffType };
  }
  // between_tools accepts effort only up to high. An already-native request
  // needs the same clamp as a request rewritten from disabled.
  if (caps.thinkingOffType && body.thinking?.type === caps.thinkingOffType &&
      (body.output_config?.effort === "xhigh" || body.output_config?.effort === "max")) {
    body.output_config = { ...body.output_config, effort: "high" };
  }
  if (caps.forcedToolChoice === false &&
      (body.tool_choice?.type === "any" || body.tool_choice?.type === "tool")) {
    const { disable_parallel_tool_use } = body.tool_choice;
    body.tool_choice = { type: "auto", ...(disable_parallel_tool_use !== undefined ? { disable_parallel_tool_use } : {}) };
  }
  return caps;
}

// Normalize a native Claude passthrough body to match Anthropic Messages API spec.
// Newer Cowork/Claude Code clients emit beta-only shapes that OAuth endpoints reject:
// 1. thinking.type "adaptive" → unsupported on legacy/unverified Haiku routes
// 2. output_config.effort → unsupported on those same Haiku routes
// 3. Legacy routes fold role "system" messages; documented stable canonical
//    models and explicit native opt-ins retain history and prefix continuity.
export function normalizeClaudePassthrough(body, model = "", rawHeaders = null, provider = null) {
  if (!body || typeof body !== "object") return body;
  validateClaude56Request(provider, model || body.model, body);
  const preserveSystemMessages = preservesClaudeSystemMessages(rawHeaders, provider, model || body.model);
  const adaptiveUnsupported = isAdaptiveThinkingUnsupported(model || body.model, provider);

  // 1. Downgrade adaptive thinking for models that don't support it
  if (body.thinking?.type === "adaptive" && adaptiveUnsupported) {
    body.thinking = { ...body.thinking, type: "enabled", budget_tokens: 10000 };
    setThinkingContext(body, { explicitBudget: false });
  }

  reconcileClaudeThinkingBudget(body, supportsClaudeManualInterleaving(body, model || body.model));
  // Continuity follows the effective wire mode: a legacy Haiku downgrade from
  // adaptive to manual must satisfy manual tool-turn requirements too.
  if (!provider || provider === "claude") validateClaudeThinkingContinuity(body);

  // 2. Strip effort param for models that don't support it (keep other output_config fields)
  if (adaptiveUnsupported && body.output_config?.effort != null) {
    delete body.output_config.effort;
    if (Object.keys(body.output_config).length === 0) delete body.output_config;
  }

  const originalLastRole = Array.isArray(body.messages) ? body.messages[body.messages.length - 1]?.role : undefined;

  // 3. Wrap bare content-block objects as one-element arrays before folding.
  // Some clients send content: {block} instead of content: [{block}]; the
  // mid-conversation-system fold below assumes the array shape, so it must
  // run first — a bare-object neighbor would otherwise be zeroed to [].
  if (Array.isArray(body.messages)) {
    for (const msg of body.messages) normalizeMessageContent(msg);
  }

  // 4. Fold mid-conversation system messages into the neighbouring turn.
  // Hoisting them into body.system would insert volatile content (token counters,
  // reminders) ahead of the whole conversation and invalidate the prefix cache on
  // every request. Folding in place keeps the cached prefix stable.
  if (!preserveSystemMessages && Array.isArray(body.messages)) {
    const messages = [];
    for (const msg of body.messages) {
      if (msg.role !== ROLE.SYSTEM) {
        messages.push(msg);
        continue;
      }
      const text = typeof msg.content === "string"
        ? msg.content
        : Array.isArray(msg.content)
          ? msg.content.map(b => (typeof b === "string" ? b : b?.text || "")).join("\n")
          : "";
      if (!text.trim()) continue;

      // Copy-on-write: the caller's body is reused across account-fallback
      // attempts, so folding must never mutate the original message.
      const block = { type: CLAUDE_BLOCK.TEXT, text };
      const prev = messages[messages.length - 1];
      if (prev?.role === ROLE.USER) {
        const content = typeof prev.content === "string"
          ? [{ type: CLAUDE_BLOCK.TEXT, text: prev.content }]
          : Array.isArray(prev.content) ? [...prev.content] : [];
        messages[messages.length - 1] = { ...prev, content: [...content, block] };
        continue;
      }
      messages.push({ role: ROLE.USER, content: [block] });
    }
    body.messages = messages;
  }

  // Only the native Claude route owns the Anthropic thinking contract. Vendors
  // sharing the Messages wire format can use unrelated opaque signatures or
  // unsigned reasoning (DeepSeek); preserve their original blocks unchanged.
  if ((!provider || provider === "claude") && Array.isArray(body.messages)) {
    for (const msg of body.messages) {
      if (msg.role !== ROLE.ASSISTANT || !Array.isArray(msg.content)) continue;
      const kept = [];
      for (const block of msg.content) {
        if (block.type === CLAUDE_BLOCK.THINKING || block.type === CLAUDE_BLOCK.REDACTED_THINKING) {
          const valid = block.type === CLAUDE_BLOCK.REDACTED_THINKING
            ? typeof block.data === "string" && block.data.length > 0
            : isValidClaudeSignature(block.signature);
          if (valid) {
            kept.push(block);
          }
          continue;
        }
        kept.push(block);
      }
      msg.content = kept;
    }
  }

  // 3.5 Drop foreign server_tool_use blocks carrying a foreign (non-srvtoolu_) id,
  // and drop paired tool_result / web_search_tool_result so no orphan reference remains (#3685, #3692).
  const CLAUDE_SERVER_TOOL_USE_ID = /^srvtoolu_[a-zA-Z0-9_]+$/;
  const droppedServerToolUseIds = new Set();
  if (Array.isArray(body.messages)) {
    for (const msg of body.messages) {
      if (!Array.isArray(msg.content)) continue;
      const kept = [];
      for (const block of msg.content) {
        const isServerToolUse = block?.type === "server_tool_use" || block?.type === CLAUDE_BLOCK.SERVER_TOOL_USE;
        if (isServerToolUse && !CLAUDE_SERVER_TOOL_USE_ID.test(String(block?.id ?? ""))) {
          if (block?.id != null) droppedServerToolUseIds.add(String(block.id));
          continue;
        }
        kept.push(block);
      }
      msg.content = kept;
    }
    if (droppedServerToolUseIds.size > 0) {
      for (const msg of body.messages) {
        if (!Array.isArray(msg.content)) continue;
        const kept = msg.content.filter(block => !(
          (block?.type === CLAUDE_BLOCK.TOOL_RESULT || block?.type === CLAUDE_BLOCK.WEB_SEARCH_TOOL_RESULT || block?.type === "web_search_tool_result")
          && droppedServerToolUseIds.has(String(block.tool_use_id ?? ""))
        ));
        if (kept.length !== msg.content.length) {
          msg.content = kept;
        }
      }
    }

    // 3.6 Drop empty text blocks and any message left with no content at all.
    // Anthropic rejects `messages.N.content` blocks with empty text (400
    // "text content blocks must be non-empty"); a message whose blocks were all
    // stripped above must be dropped, not padded with an empty placeholder.
    body.messages = body.messages.filter(msg => {
      if (preserveSystemMessages && msg.role === ROLE.SYSTEM) return true;
      if (typeof msg.content === "string") return msg.content.trim().length > 0;
      if (!Array.isArray(msg.content)) return true;
      msg.content = msg.content.filter(block =>
        !(block?.type === CLAUDE_BLOCK.TEXT && !String(block.text ?? "").trim()));
      return msg.content.length > 0;
    });
    body.messages = ensureTrailingUserTurn(body.messages, originalLastRole);
  }

  applyAssistantPrefillPolicy(body, rawHeaders);
  applyClaudeModelRestrictions(body, model || body.model, provider);
  return body;
}

// Newer Claude models reject a body that ends on an assistant turn ("does not
// support assistant message prefill"). Cleanup passes delete messages left empty,
// so a trailing user turn that was empty (or held only dropped blocks) silently
// turns the previous assistant turn into the last one. Restore a user turn only
// when the client did not itself end on assistant (real prefill is its choice).
const TRAILING_USER_PLACEHOLDER = "Continue.";

export function ensureTrailingUserTurn(messages, originalLastRole) {
  if (!Array.isArray(messages) || originalLastRole === ROLE.ASSISTANT) return messages;
  if (messages[messages.length - 1]?.role !== ROLE.ASSISTANT) return messages;
  return [...messages, { role: ROLE.USER, content: [{ type: CLAUDE_BLOCK.TEXT, text: TRAILING_USER_PLACEHOLDER }] }];
}

// Put a 5m breakpoint on the last cache-eligible block of a message.
// thinking/redacted_thinking blocks do not accept cache_control.
function markLastCacheableBlock(msg) {
  // A turn-scoped system message cannot carry a breakpoint, even while active.
  if (msg?.role === ROLE.SYSTEM && msg.clear_at === "next_user_message") return false;
  if (!Array.isArray(msg?.content)) return false;
  for (let i = msg.content.length - 1; i >= 0; i--) {
    const block = msg.content[i];
    if (typeof block !== "object" || block === null) continue;
    if (block.type === CLAUDE_BLOCK.THINKING || block.type === CLAUDE_BLOCK.REDACTED_THINKING) continue;
    block.cache_control = { ...CACHE_CONTROL_5M };
    return true;
  }
  return false;
}

// In an agent's tool loop, a request ends with the results of the last
// assistant turn's tool calls -- after that turn's breakpoint. They go at the
// full input price, and the next request (which appends to them) writes them
// into the cache. When the 4-marker budget has room, a 5m breakpoint on that
// final user turn caches them now, and the next request reads them.
function markFinalToolResults(body) {
  const messages = body?.messages;
  const last = Array.isArray(messages) ? messages[messages.length - 1] : null;
  if (last?.role !== ROLE.USER || !Array.isArray(last.content)) return false;
  if (!last.content.some((block) => block?.type === CLAUDE_BLOCK.TOOL_RESULT)) return false;
  if (last.content.some((block) => block?.cache_control)) return false;
  if (countCacheControlBlocks(body) >= 4) return false;
  return markLastCacheableBlock(last);
}

// Re-anchor cache breakpoints on a Claude passthrough body (same policy as
// prepareClaudeRequest): last tool + last system block at 1h, last assistant at 5m.
// The client's own markers point at pre-normalization offsets, so they are dropped.
// Must run LAST, after every step that can reshape system/tools/messages
// (normalize, tool dedupe, token savers) — otherwise the anchor drifts off the tail.
export function anchorClaudeCache(body, preserveCallerCache = false) {
  if (!body || typeof body !== "object") return body;
  if (Array.isArray(body.messages)) {
    for (const msg of body.messages) normalizeMessageContent(msg);
  }
  // On native Messages, explicit markers select both a billable duration
  // and the exact cached prefix. This includes the top-level automatic marker.
  if (preserveCallerCache) {
    limitCallerCacheMarkers(body);
    return body;
  }
  // Invalid markers first, whatever the budget: Anthropic rejects a tool that
  // carries BOTH defer_loading and cache_control (#3567). The re-anchor path
  // below strips them anyway; the over-budget early return used to forward
  // them untouched.
  if (Array.isArray(body.tools)) {
    for (const t of body.tools) {
      if (t?.defer_loading === true) delete t.cache_control;
    }
  }

  // Head anchors first, before any budget guard: the 1h TTL on system/tools is
  // the point of re-anchoring, and skipping it because the client spent its
  // budget would silently downgrade a cache hit to the 5m default.
  if (Array.isArray(body.system)) {
    const last = body.system.length - 1;
    body.system.forEach((block, i) => {
      if (typeof block !== "object" || block === null) return;
      if (i === last) block.cache_control = { ...CACHE_CONTROL_1H };
      else delete block.cache_control;
    });
  }

  if (Array.isArray(body.tools)) {
    if (body.tools.length === 0) {
      // Empty array — nothing to anchor; fall through to no-cache state.
      // Explicitly ensure no stale cache_control leaks from caller reuse.
    } else {
      const last = lastCacheableToolIndex(body.tools);
      if (last === -1) {
        // Edge: every tool is deferred → anchoring is impossible. Strip any
        // client-supplied cache_control on deferred tools so we never 400.
        // Keep prompt caching on system/messages only.
        if (process.env.DEBUG_CACHE === "1") {
          console.debug("[claude] anchorClaudeCache: all tools deferred, skipping tool cache breakpoint");
        }
        body.tools.forEach((tool) => {
          if (tool && typeof tool === "object") delete tool.cache_control;
        });
      } else {
        body.tools.forEach((tool, i) => {
          if (!tool || typeof tool !== "object") return;
          if (i === last) tool.cache_control = { ...CACHE_CONTROL_1H };
          else delete tool.cache_control;
        });
      }
    }
  }

  // Budget guard AFTER the head anchors: with the last system block and last
  // tool pinned, at most 2 slots remain. At >= 4 markers the client has spent
  // the rest of the budget and every remaining marker is itself a valid
  // breakpoint — re-anchoring the tail could only exceed 4, so trim instead.
  if (countCacheControlBlocks(body) >= 4) {
    capCacheControlBlocks(body);
    return body;
  }

  if (Array.isArray(body.messages)) {
    let anchored = null;
    for (let i = body.messages.length - 1; i >= 0; i--) {
      const msg = body.messages[i];
      if (!Array.isArray(msg.content)) continue;
      for (const block of msg.content) delete block.cache_control;

      // Prefer the last assistant turn: it ends a completed exchange, so the
      // prefix up to it stays byte-stable across the following requests.
      if (anchored || msg.role !== ROLE.ASSISTANT) continue;
      anchored = markLastCacheableBlock(msg);
    }

    // First turn of a conversation has no assistant yet — anchor the final
    // message instead, so the opening prompt is cached rather than paid twice.
    if (!anchored) {
      for (let i = body.messages.length - 1; i >= 0 && !anchored; i--) {
        anchored = markLastCacheableBlock(body.messages[i]);
      }
    }

    // ...and a tool loop's final tool results, so the next step reads them.
    markFinalToolResults(body);
  }

  return body;
}

export function hoistToolResultImages(body) {
  if (!Array.isArray(body?.messages)) return body;
  let touched = false;
  const messages = body.messages.map((msg) => {
    if (msg?.role !== ROLE.USER || !Array.isArray(msg.content)) return msg;
    const hoisted = [];
    const content = msg.content.map((block) => {
      if (block?.type !== CLAUDE_BLOCK.TOOL_RESULT || !Array.isArray(block.content)) return block;
      const images = block.content.filter((c) => c?.type === CLAUDE_BLOCK.IMAGE);
      if (!images.length) return block;
      const rest = block.content.filter((c) => c?.type !== CLAUDE_BLOCK.IMAGE);
      hoisted.push({ type: CLAUDE_BLOCK.TEXT, text: `[Image from tool result ${block.tool_use_id}]` }, ...images);
      return { ...block, content: rest.length ? rest : [{ type: CLAUDE_BLOCK.TEXT, text: "(image attached below)" }] };
    });
    if (!hoisted.length) return msg;
    touched = true;
    // tool_result blocks must lead a user message; the hoisted image follows them.
    return { ...msg, content: [...content, ...hoisted] };
  });
  return touched ? { ...body, messages } : body;
}

export function clampClaudeOutputTokens(body, ceiling) {
  if (Number.isSafeInteger(ceiling) && ceiling > 0 && body.max_tokens > ceiling) body.max_tokens = ceiling;
}

const CLAUDE_ENV_PREAMBLE = /here is some useful information about the environment/i;

// Anthropic's third-party classifier deterministically rejects Claude OAuth
// (sk-ant-oat) requests whose Claude Code environment preamble co-occurs
// with opencode's "Workspace root folder:" system line ("Third-party apps
// now draw from your extra usage"); removing just that line returns 200.
// Scrub only that line, only on the OAuth path, and only when the env
// preamble is actually present. API-key requests are untouched.
export function scrubClaudeOAuthWorkspaceLine(body) {
  const scrub = (text) =>
    typeof text === "string" && CLAUDE_ENV_PREAMBLE.test(text)
      ? text.replace(/^[ \t]*Workspace root folder:[^\r\n]*(?:\r?\n|$)/gim, "")
      : text;
  if (typeof body.system === "string") body.system = scrub(body.system);
  else if (Array.isArray(body.system)) {
    body.system = body.system.map((block) =>
      typeof block?.text === "string" ? { ...block, text: scrub(block.text) } : block
    );
  }
  return body;
}

// Prepare request for Claude format endpoints
// - Cleanup cache_control
// - Filter empty messages
// - Preserve native signed thinking; never synthesize signatures
// - Fix tool_use/tool_result ordering
export function prepareClaudeRequest(body, provider = null, apiKey = null, connectionId = null, rawHeaders = null, preserveCallerCache = false, resolvedModel = body.model) {
  validateClaude56Request(provider, resolvedModel, body);
  if (provider === "claude") validateClaudeThinkingContinuity(body);
  const preserveSystemMessages = preservesClaudeSystemMessages(rawHeaders, provider,
    claude56Family(provider, resolvedModel) ? resolvedModel : body.model);
  const filtersOutputConfig = PROVIDERS[provider]?.quirks?.dropOutputConfig;
  // Same-format input can still carry the client's provider-prefixed model ID.
  const modelCaps = applyClaudeModelRestrictions(body, filtersOutputConfig ? resolvedModel : body.model, provider);
  // MiniMax's newer models accept only the effort member on the Messages wire.
  if (filtersOutputConfig) {
    const effort = body.output_config?.effort;
    if (modelCaps.thinkingEffortSupported && modelCaps.thinkingEfforts?.includes(effort)) body.output_config = { effort };
    else delete body.output_config;
  }

  // Clamp max_tokens to the model's real output ceiling. Models whose caps
  // declare a higher maxOutput (e.g. Opus 4.8 / Sonnet 4.6 = 128000) are allowed
  // up to it, so max-effort thinking gets full budget; others fall back to the
  // conservative 64000 default.
  clampClaudeOutputTokens(body, modelCaps.maxOutput || DEFAULT_MAX_TOKENS);
  if (provider === "claude" || modelCaps.thinkingFormat === "claude-budget" || modelCaps.thinkingFormat === "claude-adaptive") {
    reconcileClaudeThinkingBudget(body, supportsClaudeManualInterleaving(body, body.model));
  }
  const thinkingContext = getThinkingContext(body);

  if (provider === "claude" && apiKey?.includes("sk-ant-oat")) scrubClaudeOAuthWorkspaceLine(body);

  // 1. System: remove all cache_control, add only to last block with ttl 1h
  if (!preserveCallerCache && Array.isArray(body.system)) {
    body.system = body.system.map((block, i) => {
      const { cache_control, ...rest } = block;
      if (i === body.system.length - 1) {
        return { ...rest, cache_control: { type: "ephemeral", ttl: "1h" } };
      }
      return rest;
    });
  }

  // 2. Messages: process in optimized passes
  if (body.messages && Array.isArray(body.messages)) {
    const len = body.messages.length;
    const originalLastRole = body.messages[len - 1]?.role;
    let filtered = [];

    // Pass 1: remove cache_control + filter empty messages
    for (let i = 0; i < len; i++) {
      const msg = body.messages[i];

      // Remove cache_control from content blocks
      if (!preserveCallerCache && Array.isArray(msg.content)) {
        for (const block of msg.content) {
          delete block.cache_control;
        }
      }

      // Keep final assistant even if empty, otherwise check valid content
      const isFinalAssistant = i === len - 1 && msg.role === "assistant";
      if (isFinalAssistant || (preserveSystemMessages && msg.role === ROLE.SYSTEM) || hasValidContent(msg)) {
        filtered.push(msg);
      }
    }

    // Pass 1.5: Fix tool_use/tool_result ordering
    // Each tool_use must have tool_result in the NEXT message (not same message with other content)
    filtered = fixToolUseOrdering(filtered, { preserveSystemMessages });
    filtered = ensureTrailingUserTurn(filtered, originalLastRole);

    body.messages = filtered;
    applyAssistantPrefillPolicy(body, rawHeaders);
    filtered = body.messages;

    // Check if thinking is enabled AND last message is from user
    const lastMessage = filtered[filtered.length - 1];
    const lastMessageIsUser = lastMessage?.role === "user";
    const thinkingEnabled = body.thinking?.type === "enabled" && lastMessageIsUser;

    // DeepSeek models also arrive behind OpenCode Go's /messages transport.
    // They carry the same thinking pass-back constraint as the official
    // DeepSeek provider (verified live 2026-08-15, PR #3332 discussion), so
    // they get the identical keep/placeholder handling below.
    const deepSeekServed =
      provider === "deepseek" ||
      (provider === "opencode-go" && isDeepSeekModel(body?.model));

    // Pass 2 (reverse): add cache_control to last assistant + handle thinking for Anthropic
    let lastAssistantProcessed = false;
    for (let i = filtered.length - 1; i >= 0; i--) {
      const msg = filtered[i];

      if (msg.role === "assistant" && Array.isArray(msg.content)) {
        // Add cache_control to last non-thinking block of first (from end) assistant with content
        // thinking/redacted_thinking blocks do not support cache_control
        if (!preserveCallerCache && !lastAssistantProcessed && msg.content.length > 0) {
          for (let j = msg.content.length - 1; j >= 0; j--) {
            const block = msg.content[j];
            if (block.type !== CLAUDE_BLOCK.THINKING && block.type !== CLAUDE_BLOCK.REDACTED_THINKING) {
              block.cache_control = { type: "ephemeral" };
              break;
            }
          }
          lastAssistantProcessed = true;
        }

        // Handle thinking blocks for Anthropic-compatible endpoints.
        if (handlesThinkingBlocks(provider) || deepSeekServed) {
          let hasToolUse = false;
          let hasKeptThinking = false;

          // Claude native: preserve signed thinking and opaque redacted data, drop invalid blocks.
          // Compatible vendors own their opaque signatures; never overwrite them.
          // DeepSeek (official + opencode-go models): keep existing thinking as-is;
          // add an unsigned placeholder only if missing.
          const isClaudeNative = provider === "claude";
          const kept = [];
          for (const block of msg.content) {
            const isThinking = block.type === CLAUDE_BLOCK.THINKING || block.type === CLAUDE_BLOCK.REDACTED_THINKING;
            if (isThinking) {
              if (isClaudeNative) {
                const valid = block.type === CLAUDE_BLOCK.REDACTED_THINKING
                  ? typeof block.data === "string" && block.data.length > 0
                  : isValidClaudeSignature(block.signature);
                if (valid) {
                  hasKeptThinking = true;
                  kept.push(block);
                }
              } else if (deepSeekServed) {
                hasKeptThinking = true;
                kept.push(block);
              } else {
                hasKeptThinking = true;
                kept.push(block);
              }
              continue;
            }
            if (block.type === CLAUDE_BLOCK.TOOL_USE) hasToolUse = true;
            kept.push(block);
          }
          msg.content = kept;

          // Add thinking block if thinking enabled + has tool_use but no thinking
          if (deepSeekServed && thinkingEnabled && !hasKeptThinking && hasToolUse) {
            msg.content.unshift(buildDeepSeekThinkingPlaceholder());
          }
        }
      }
    }
  }

  // 3. Tools: filter built-in tools for non-Anthropic providers, then handle cache_control
  if (body.tools && Array.isArray(body.tools)) {
    // Strip built-in tools (e.g. web_search_20250305) and normalize to Anthropic-native shape
    // (drop `type` field, fold `function.{name,description,parameters}`) for non-Anthropic providers
    if (provider !== "claude") {
      body.tools = body.tools
        .filter(tool => !tool.type || tool.type === "function")
        .map(tool => {
          if (tool.function) {
            return {
              name: tool.function.name,
              description: tool.function.description,
              input_schema: tool.function.parameters,
            };
          }
          const { type, ...rest } = tool;
          return rest;
        });
    }

    // Anchor cache on last CACHEABLE tool, not naive tail. Handles:
    // - empty tools (after built-in filtering) → no anchor, already stripped
    // - mixed deferred/non-deferred → anchor on last non-deferred
    // - all-deferred → strip all, never emit cache_control on defer_loading:true
    // - both snake_case and camelCase deferred flags via isDeferredTool()
    if (!preserveCallerCache) {
      const lastCacheable = lastCacheableToolIndex(body.tools);
      if (lastCacheable === -1 && body.tools.length > 0 && process.env.DEBUG_CACHE === "1") {
        console.debug("[claude] prepareClaudeRequest: all tools deferred, stripping tool cache_control");
      }
      body.tools = body.tools.map((tool, i) => {
        const { cache_control, ...rest } = tool;
        if (i === lastCacheable) return { ...rest, cache_control: { ...CACHE_CONTROL_1H } };
        return rest;
      });
    }

    // Remove tools array and tool_choice if empty after filtering
    if (body.tools.length === 0) {
      delete body.tools;
      delete body.tool_choice;
    }
  }

  // Anthropic itself reads images inside tool_result; other Anthropic-compatible
  // endpoints (OpenCode Go, Kimi, DeepSeek, GLM, MiniMax) accept image blocks
  // only as user content and silently drop them inside a tool result. Move a
  // tool's screenshot out of the result and into the same user turn.
  if (provider !== "claude" && !provider?.startsWith("anthropic-compatible")) {
    body = hoistToolResultImages(body);
  }

  // A tool loop's final tool results: cached now, so the next step reads them.
  if (preserveCallerCache) limitCallerCacheMarkers(body);
  else markFinalToolResults(body);
  if (thinkingContext) setThinkingContext(body, thinkingContext);
  return body;
}
