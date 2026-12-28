// Claude helper functions for translator
import { ROLE, CLAUDE_BLOCK, OPENAI_BLOCK, RESPONSES_ITEM, RESPONSES_TOOL } from "../schema/index.js";
import { FORMATS } from "../formats.js";
import { cleanClaudeBlocks, continuesClaudeThread } from "../concerns/claudeContent.js";
import { claudeToolChoice, normalizeClaudeToolSchema } from "../concerns/claudeToolSchema.js";
import { countClaudeInlineTools, requestedClaudeBetas } from "../concerns/claudeInlineTools.js";
import { isValidClaudeSignature } from "../../utils/claudeSignature.js";
import { PROVIDERS } from "../../providers/index.js";
import { getCapabilitiesForModel } from "../../providers/capabilities.js";
import { isDeepSeekModel } from "../../providers/models/helpers.js";
import { CLAUDE_SYSTEM_MESSAGE_BETAS, CLAUDE_STABLE_SYSTEM_MESSAGE_MODELS } from "../../config/claudeMessages.js";
import { applyAssistantPrefillPolicy, wantsAssistantPrefill } from "../concerns/assistantPrefillPolicy.js";
import { getThinkingContext, setThinkingContext, reconcileClaudeThinkingBudget, supportsClaudeManualInterleaving } from "../concerns/thinking.js";
import { claude56Family, validateClaude56Request } from "../concerns/claude56.js";
import { parseSuffix, stripThinkingSuffix, validateClaudeThinkingBinding } from "../concerns/thinkingUnified.js";

const CACHE_CONTROL_5M = Object.freeze({ type: "ephemeral" });
const CACHE_CONTROL_1H = { type: "ephemeral", ttl: "1h" };

export function preservesClaudeSystemMessages(rawHeaders, provider, model) {
  if (provider && claude56Family(provider, model)) return true;
  if (provider && provider !== "claude" && provider !== "anthropic") return false;
  if (officialMessages(provider) && CLAUDE_STABLE_SYSTEM_MESSAGE_MODELS.has(stripThinkingSuffix(model))) return true;
  return requestedClaudeBetas(rawHeaders).some(token => CLAUDE_SYSTEM_MESSAGE_BETAS.has(token));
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

function meaningfulBlock(block) {
  if (block?.type === CLAUDE_BLOCK.TEXT) return typeof block.text === "string" && !!block.text.trim();
  // Unknown extensions such as container_upload are real content too.
  return !!block?.type;
}

export function hasValidContent(msg) {
  const content = msg?.content;
  if (typeof content === "string") return !!content.trim();
  return Array.isArray(content) ? content.some(meaningfulBlock) : meaningfulBlock(content);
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

// A server-managed thread owns one of the four breakpoint slots. A caller's
// automatic marker also consumes a slot, even beside an explicit tail marker.
function cacheLimit(body) {
  return body.thread != null ? 3 : 4;
}

function countCacheControlBlocks(body) {
  let n = body.cache_control ? 1 : 0;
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

export function openAICacheMarker(part) {
  return part?.cache_control ?? (part?.prompt_cache_breakpoint?.mode === "explicit" ? CACHE_CONTROL_5M : null);
}

const toolHasCache = tool => tool?.cache_control != null || tool?.function?.cache_control != null;
const nativeHasCache = part => part?.cache_control != null;
const contentHasCache = part => openAICacheMarker(part) != null;

// Inspect only protocol-owned fields. In particular, neither returned tool
// data nor an agent handoff can select cache scope or paid write duration.
export function usesCallerClaudeCache(sourceFormat, targetFormat, provider, body) {
  if (targetFormat !== FORMATS.CLAUDE || !officialMessages(provider)) return false;
  const responses = sourceFormat === FORMATS.OPENAI_RESPONSES;
  const native = sourceFormat === FORMATS.CLAUDE;
  if (!responses && !native && sourceFormat !== FORMATS.OPENAI) return false;
  if (body?.cache_control != null || (!native && body?.prompt_cache_options?.mode === "explicit")) return true;
  if (native && Array.isArray(body?.system) && body.system.some(nativeHasCache)) return true;
  if (Array.isArray(body?.tools) && body.tools.some(toolHasCache)) return true;
  if (sourceFormat === FORMATS.OPENAI && Array.isArray(body?.functions) && body.functions.some(toolHasCache)) return true;
  const hasMarker = native ? nativeHasCache : contentHasCache;
  const entries = responses ? body?.input : body?.messages;
  if (!Array.isArray(entries)) return false;
  for (const item of entries) {
    if (!item) continue;
    if (responses && item.type && item.type !== RESPONSES_ITEM.MESSAGE) {
      if ((item.type === RESPONSES_ITEM.FUNCTION_CALL_OUTPUT || item.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL_OUTPUT) &&
          item.cache_control != null) return true;
      if (item.type === RESPONSES_ITEM.ADDITIONAL_TOOLS && Array.isArray(item.tools) && item.tools.some(toolHasCache)) return true;
      continue;
    }
    if (item.cache_control != null) return true;
    if (item.role === ROLE.TOOL) continue;
    if (!native && Array.isArray(item.tool_calls) && item.tool_calls.some(toolHasCache)) return true;
    if (Array.isArray(item.content) ? item.content.some(hasMarker) : hasMarker(item.content)) return true;
  }
  return false;
}

// Automatic caching walks back over ineligible blocks, including a
// turn-scoped system update. Check the TTL on the actual target, not merely
// the last element of the last message.
function automaticCacheTarget(body) {
  if (Array.isArray(body.messages)) {
    for (let i = body.messages.length - 1; i >= 0; i--) {
      const message = body.messages[i];
      if (message.role === ROLE.SYSTEM && message.clear_at === "next_user_message") continue;
      if (typeof message.content === "string" && message.content.trim()) return null;
      if (!Array.isArray(message.content)) continue;
      const block = message.content.findLast(cacheableBlock);
      if (block) return block.cache_control;
    }
  }
  if (typeof body.system === "string" && body.system.trim()) return null;
  const system = Array.isArray(body.system) && body.system.findLast(cacheableBlock);
  return system ? system.cache_control : body.tools?.[lastCacheableToolIndex(body.tools)]?.cache_control;
}

function limitCallerCacheMarkers(body, validate = false) {
  let count = 0;
  let short = false;
  let local = false;
  const check = (block, prefix, index) => {
    const marker = block?.cache_control;
    if (marker == null) return;
    count++;
    if (!validate) return;
    // Messages caches in tools → system → messages order, not JSON key order.
    // Refuse conflicts instead of upgrading a short prefix to the paid rate.
    const reject = (field, message) => {
      const param = `${prefix}${index == null ? "" : `${index}.`}cache_control.${field}`;
      throw Object.assign(new Error(message), { code: "unsupported_parameter", param });
    };
    if (marker.type !== "ephemeral") reject("type", "Claude cache markers must use the ephemeral type.");
    if (marker.ttl !== undefined && marker.ttl !== "5m" && marker.ttl !== "1h") reject("ttl", "Use a Claude cache duration of 5m or 1h.");
    if (short && marker.ttl === "1h") reject("ttl", "One-hour Claude cache breakpoints must precede five-minute breakpoints.");
    if (local && marker.scope === "global") reject("scope", "Global Claude cache breakpoints must precede local breakpoints.");
    if (marker.ttl !== "1h") short = true;
    if (marker.scope !== "global") local = true;
  };
  if (Array.isArray(body.tools)) for (const [index, tool] of body.tools.entries()) {
    if (isDeferredTool(tool)) delete tool.cache_control;
    else if (tool?.cache_control != null) check(tool, "tools.", index);
  }
  if (Array.isArray(body.system)) for (const [index, block] of body.system.entries()) {
    if (block?.cache_control == null) continue;
    if (!cacheableBlock(block)) delete block.cache_control;
    else check(block, "system.", index);
  }
  if (Array.isArray(body.messages)) for (const [i, message] of body.messages.entries()) {
    if (!Array.isArray(message?.content)) continue;
    for (const [index, block] of message.content.entries()) {
      if (block?.cache_control == null) continue;
      if (!cacheableBlock(block) || (message.role === ROLE.SYSTEM && message.clear_at === "next_user_message")) {
        delete block.cache_control;
      } else check(block, `messages.${i}.content.`, index);
    }
  }
  if (body.cache_control != null) {
    check(body, "", null);
    const explicit = validate && count > 1 && automaticCacheTarget(body);
    if (explicit && (explicit.ttl ?? "5m") !== (body.cache_control.ttl ?? "5m")) {
      throw Object.assign(new Error("The automatic and explicit Claude cache durations on the final block must match."), {
        code: "unsupported_parameter", param: "cache_control.ttl",
      });
    }
  }
  if (count > cacheLimit(body)) capCacheControlBlocks(body);
}

// Trim every marker past the 4-marker budget. The head anchors (last system
// block, last cacheable tool) are held; the remaining slots go to the tail-most
// of the other markers in document order. A plain "keep the last 4 in document
// order" rule would drop the head anchors first — they lead document order, yet
// they are exactly what re-anchoring exists to pin.
function capCacheControlBlocks(body) {
  let available = cacheLimit(body) - (body.cache_control ? 1 : 0);
  const systemHead = Array.isArray(body.system) ? body.system.findLast(cacheableBlock) : null;
  const toolHead = body.tools?.[lastCacheableToolIndex(body.tools)];
  if (systemHead?.cache_control) available--;
  if (toolHead?.cache_control) available--;
  // Reverse cache order: keep only the remaining newest markers. No list of
  // all marked blocks or repeated scans of a deferred-tools suffix.
  const trim = blocks => {
    if (!Array.isArray(blocks)) return;
    for (let i = blocks.length - 1; i >= 0; i--) {
      const block = blocks[i];
      if (!block?.cache_control || block === systemHead || block === toolHead) continue;
      if (available > 0) available--;
      else delete block.cache_control;
    }
  };
  if (Array.isArray(body.messages)) {
    for (let i = body.messages.length - 1; i >= 0; i--) trim(body.messages[i]?.content);
  }
  trim(body.system);
  trim(body.tools);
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

function officialMessages(provider) {
  return provider === "claude" || provider === "anthropic";
}

function validClaudeBlock(block) {
  if (block.type === CLAUDE_BLOCK.REDACTED_THINKING) return typeof block.data === "string" && !!block.data;
  return block.type !== CLAUDE_BLOCK.THINKING || isValidClaudeSignature(block.signature);
}

function overridesClaudeEffort(body, provider, requestedModel) {
  const { cleanModel, override } = parseSuffix(requestedModel);
  // For 5.6, automatic effort is represented by omission. Re-merging the
  // previous output_config must not restore a paid explicit effort.
  if (override?.mode === "auto" && body.output_config?.effort != null && claude56Family(provider, cleanModel)) {
    const { effort, ...other } = body.output_config;
    if (Object.keys(other).length) body.output_config = other;
    else delete body.output_config;
  }
  return !!override;
}

// Normalize both native and translated content before merging or anchoring.
// Preserve native effort-only updates and signed thinking with omitted text.
function normalizeClaudeHistory(body, preserveSystemMessages, checkThinking, overrideEffort) {
  if (Array.isArray(body.system)) {
    const system = cleanClaudeBlocks(body.system, "system");
    if (system.length) body.system = system;
    else delete body.system;
  } else if (body.system === "") delete body.system;
  if (!Array.isArray(body.messages)) return;
  const messages = [];
  let folded;
  for (const [index, original] of body.messages.entries()) {
    let msg = original;
    if (!msg || typeof msg !== "object") {
      throw Object.assign(new Error("Claude messages must be objects."), { code: "unsupported_parameter", param: `messages.${index}` });
    }
    normalizeMessageContent(msg);
    if (Array.isArray(msg.content)) {
      msg.content = cleanClaudeBlocks(msg.content, `messages.${index}.content`, msg.role);
      if (checkThinking && msg.role === ROLE.ASSISTANT && !msg.content.every(validClaudeBlock)) {
        msg.content = msg.content.filter(validClaudeBlock);
      }
    }
    // A model suffix supersedes per-turn effort, not unrelated directives
    // or the caller's system text. Normal content cleanup below drops only
    // empty messages that no longer carry any output configuration.
    if (overrideEffort && msg.role === ROLE.SYSTEM && msg.output_config && Object.hasOwn(msg.output_config, "effort")) {
      const { effort, ...remaining } = msg.output_config;
      const { output_config, ...rest } = msg;
      msg = Object.keys(remaining).length ? { ...rest, output_config: remaining } : rest;
    }
    if (msg.role === ROLE.SYSTEM && !preserveSystemMessages) {
      // Unsupported system turns stay at their point in history. Copy the
      // neighbouring user turn once, even for a long run of updates.
      const content = typeof msg.content === "string" ? [msg.content] : msg.content;
      if (!Array.isArray(content)) continue;
      for (const part of content) {
        if (part?.type === CLAUDE_BLOCK.TOOL_ADDITION) {
          throw Object.assign(new Error("This Claude route cannot preserve mid-conversation tool changes."), {
            code: "unsupported_parameter", param: `messages.${index}.content`,
          });
        }
        const block = typeof part === "string" ? { type: CLAUDE_BLOCK.TEXT, text: part } : part;
        if (block?.type !== CLAUDE_BLOCK.TEXT || !meaningfulBlock(block)) continue;
        if (!folded) {
          const previous = messages.at(-1);
          if (previous?.role === ROLE.USER) {
            folded = Array.isArray(previous.content) ? previous.content.slice() : [{ type: CLAUDE_BLOCK.TEXT, text: previous.content }];
            messages[messages.length - 1] = { ...previous, content: folded };
          } else {
            folded = [];
            messages.push({ role: ROLE.USER, content: folded });
          }
        }
        folded.push(block);
      }
      continue;
    }
    if (!hasValidContent(msg) && !(msg.role === ROLE.SYSTEM && msg.output_config != null)) continue;
    folded = null;
    messages.push(msg);
  }
  // Stripping an invalid leading history block can expose an effort-only
  // update as messages[0]. At that point it applies from the start; it is
  // not an initial system prompt. Never hoist instructions or scoped updates.
  let start = 0;
  if (preserveSystemMessages && checkThinking) {
    while (start < messages.length - 1) {
      const message = messages[start];
      const config = message.output_config;
      if (message.role !== ROLE.SYSTEM || hasValidContent(message) || message.clear_at != null ||
          typeof config?.effort !== "string" || Object.keys(config).length !== 1) break;
      start++;
    }
    if (start) body.output_config = { ...body.output_config, effort: messages[start - 1].output_config.effort };
  }
  body.messages = start ? messages.slice(start) : messages;
}

// DeepSeek requires an unsigned thinking field on tool turns. This is its
// independent compatibility contract, not a substitute Anthropic signature.
function buildDeepSeekThinkingPlaceholder() {
  return { type: CLAUDE_BLOCK.THINKING, thinking: "." };
}

// Official Messages requires the original thinking sequence within an active
// tool-use turn. Structural checks cannot authenticate it, but they can prevent
// silently dropping part of that sequence or substituting a captured signature.
function validateClaudeThinkingContinuity(body, rawHeaders) {
  const messages = body?.messages;
  if (!Array.isArray(messages)) return;
  const blocks = message => Array.isArray(message?.content) ? message.content
    : message?.content && typeof message.content === "object" ? [message.content] : [];
  const hasResults = message => message?.role === ROLE.USER &&
    blocks(message).some(block => block?.type === CLAUDE_BLOCK.TOOL_RESULT);
  // Consecutive user turns are merged for dispatch. A text-only follow-up,
  // system update or empty turn after a result cannot waive its signatures.
  let assistantIndex = messages.length - 1;
  let returnedTools = false;
  let hasTail = false;
  for (; assistantIndex >= 0; assistantIndex--) {
    const message = messages[assistantIndex];
    if (!hasValidContent(message)) continue;
    if (message.role === ROLE.ASSISTANT) break;
    hasTail = true;
    if (hasResults(message)) returnedTools = true;
  }
  // An interrupted final call is completed below with an error result, so it
  // needs the same integrity check before invalid history could be discarded.
  if (!returnedTools && !hasTail && wantsAssistantPrefill(rawHeaders)) return;
  let hasCalls = false;
  for (let i = assistantIndex; i >= 0; i--) {
    const message = messages[i];
    if (message?.role !== ROLE.ASSISTANT && hasValidContent(message)) break;
    if (blocks(message).some(block => block?.type === CLAUDE_BLOCK.TOOL_USE)) { hasCalls = true; break; }
  }
  if (!hasCalls) return;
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
    if (!hasValidContent(message)) continue;
    if (message.role === ROLE.USER && !hasResults(message)) break;
    if (message.role !== ROLE.ASSISTANT) continue;
    firstAssistantIndex = messageIndex;
    const content = blocks(message);
    for (let index = 0; index < content.length; index++) {
      const block = content[index];
      if (block?.type === CLAUDE_BLOCK.THINKING && !isValidClaudeSignature(block.signature)) fail(messageIndex, index, "signature");
      if (block?.type === CLAUDE_BLOCK.REDACTED_THINKING &&
          (typeof block.data !== "string" || !block.data)) fail(messageIndex, index, "data");
    }
  }
  const first = blocks(messages[firstAssistantIndex]).find(block => block && (block.type !== CLAUDE_BLOCK.TEXT || block.text));
  if (body.thinking?.type === "enabled" &&
      first?.type !== CLAUDE_BLOCK.THINKING && first?.type !== CLAUDE_BLOCK.REDACTED_THINKING) fail(firstAssistantIndex, 0);
}

// Apply model wire restrictions on both translated and native passthrough
// bodies. Replacements are copy-on-write: account retries reuse nested fields.
function applyClaudeModelRestrictions(body, model, provider = null) {
  if (!provider || officialMessages(provider)) validateClaudeThinkingBinding(body.thinking);
  // OpenCode Go rejects first-party request telemetry on its Messages wire.
  if (provider === "opencode-go") delete body.diagnostics;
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
  return caps;
}

// Normalize a native Claude passthrough body to match Anthropic Messages API spec.
// Newer Cowork/Claude Code clients emit beta-only shapes that OAuth endpoints reject:
// 1. thinking.type "adaptive" → unsupported on legacy/unverified Haiku routes
// 2. output_config.effort → unsupported on those same Haiku routes
// 3. Legacy routes fold role "system" messages; documented stable canonical
//    models and explicit native opt-ins retain history and prefix continuity.
export function normalizeClaudePassthrough(body, model = "", rawHeaders = null, provider = null, requestedModel = model || body?.model) {
  if (!body || typeof body !== "object") return body;
  validateClaude56Request(provider, requestedModel, body, rawHeaders);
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
  if (!provider || officialMessages(provider)) validateClaudeThinkingContinuity(body, rawHeaders);

  // 2. Strip effort param for models that don't support it (keep other output_config fields)
  if (adaptiveUnsupported && body.output_config?.effort != null) {
    delete body.output_config.effort;
    if (Object.keys(body.output_config).length === 0) delete body.output_config;
  }

  const originalLastRole = Array.isArray(body.messages) ? body.messages[body.messages.length - 1]?.role : undefined;

  normalizeClaudeHistory(body, preserveSystemMessages, !provider || officialMessages(provider), overridesClaudeEffort(body, provider, requestedModel));
  if (Array.isArray(body.tools)) {
    for (let index = 0; index < body.tools.length; index++) body.tools[index] = normalizeClaudeToolSchema(body.tools[index], index);
  }

  // Foreign server calls can reuse a client call's ID in a different turn.
  // Suppress only their subsequent paired result, never a past or re-opened
  // client result with the same spelling (#3685, #3692).
  const CLAUDE_SERVER_TOOL_USE_ID = /^srvtoolu_[a-zA-Z0-9_]+$/;
  let droppedServerToolUseIds;
  if (Array.isArray(body.messages)) {
    for (const msg of body.messages) {
      if (!Array.isArray(msg.content)) continue;
      let kept;
      for (let i = 0; i < msg.content.length; i++) {
        const block = msg.content[i];
        if (block.type === CLAUDE_BLOCK.SERVER_TOOL_USE && !CLAUDE_SERVER_TOOL_USE_ID.test(String(block.id ?? ""))) {
          kept ??= msg.content.slice(0, i);
          droppedServerToolUseIds ??= new Set();
          if (block.id != null) droppedServerToolUseIds.add(block.id);
          continue;
        }
        if (droppedServerToolUseIds?.size) {
          if (block.type === CLAUDE_BLOCK.TOOL_USE) droppedServerToolUseIds.delete(block.id);
          else if ((block.type === CLAUDE_BLOCK.TOOL_RESULT || block.type === CLAUDE_BLOCK.WEB_SEARCH_TOOL_RESULT)
            && droppedServerToolUseIds.delete(block.tool_use_id)) {
            kept ??= msg.content.slice(0, i);
            continue;
          }
        }
        if (kept) kept.push(block);
      }
      if (kept) msg.content = kept;
    }

    if (droppedServerToolUseIds) {
      body.messages = body.messages.filter(msg => hasValidContent(msg) || (msg.role === ROLE.SYSTEM && msg.output_config != null));
    }
    body.messages = ensureTrailingUserTurn(body.messages, originalLastRole);
  }

  applyAssistantPrefillPolicy(body, rawHeaders);
  normalizeToolPolicy(body, applyClaudeModelRestrictions(body, stripThinkingSuffix(model || body.model), provider));
  if (officialMessages(provider)) limitCallerCacheMarkers(body, true);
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
  const last = messages.at(-1);
  if (last?.role !== ROLE.ASSISTANT) return messages;
  if (Array.isArray(last.content) && last.content.some(block => block?.type === CLAUDE_BLOCK.TOOL_USE && block.id)) {
    return applyAssistantPrefillPolicy({ messages: messages.slice() }).messages;
  }
  return [...messages, { role: ROLE.USER, content: [{ type: CLAUDE_BLOCK.TEXT, text: TRAILING_USER_PLACEHOLDER }] }];
}

function cacheableBlock(block) {
  return meaningfulBlock(block) && block.type !== CLAUDE_BLOCK.THINKING && block.type !== CLAUDE_BLOCK.REDACTED_THINKING;
}

// Put a 5m breakpoint on the last cache-eligible block of a message.
// thinking/redacted_thinking blocks do not accept cache_control.
function markLastCacheableBlock(msg) {
  // A turn-scoped system message cannot carry a breakpoint, even while active.
  if (msg?.role === ROLE.SYSTEM && msg.clear_at === "next_user_message") return false;
  if (!Array.isArray(msg?.content)) return false;
  for (let i = msg.content.length - 1; i >= 0; i--) {
    const block = msg.content[i];
    if (!cacheableBlock(block)) continue;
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
  if (countCacheControlBlocks(body) >= cacheLimit(body)) return false;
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
  if (preserveCallerCache || body.cache_control != null) {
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
    const last = body.system.findLastIndex(cacheableBlock);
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

  // Keep head anchors and the newest tail breakpoints within the budget.
  if (countCacheControlBlocks(body) >= cacheLimit(body)) {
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

// Resolve against the declarations actually going to the endpoint. Filtering
// a selected built-in must not silently turn a forced call into a text reply.
function normalizeToolPolicy(body, caps) {
  if (body.tools != null && !Array.isArray(body.tools)) {
    throw Object.assign(new Error("Supply an array of tool declarations."), { code: "unsupported_parameter", param: "tools" });
  }
  if (body.tool_choice == null && body.parallel_tool_calls == null && body.function_call == null) return;
  const choice = claudeToolChoice(body.tool_choice, body.parallel_tool_calls, body, body.function_call);
  if (caps.forcedToolChoice === false && (choice.type === "any" || choice.type === "tool")) {
    throw Object.assign(new Error("This model does not support forced tool use. Choose auto, none, or another model."), {
      code: "unsupported_parameter", param: "tool_choice",
    });
  }
  if (body.tools?.length || countClaudeInlineTools(body) || continuesClaudeThread(body)) body.tool_choice = choice;
  else delete body.tool_choice;
  delete body.parallel_tool_calls;
  delete body.function_call;
}

// Prepare request for Claude format endpoints
// - Cleanup cache_control
// - Filter empty messages
// - Preserve native signed thinking; never synthesize signatures
// - Fix tool_use/tool_result ordering
export function prepareClaudeRequest(body, provider = null, rawHeaders = null, preserveCallerCache, resolvedModel = body.model) {
  validateClaude56Request(provider, resolvedModel, body, rawHeaders);
  preserveCallerCache ??= usesCallerClaudeCache(FORMATS.CLAUDE, FORMATS.CLAUDE, provider, body);
  if (officialMessages(provider)) validateClaudeThinkingContinuity(body, rawHeaders);
  const preserveSystemMessages = preservesClaudeSystemMessages(rawHeaders, provider, resolvedModel);
  const filtersOutputConfig = PROVIDERS[provider]?.quirks?.dropOutputConfig;
  // Same-format input can still carry the client's provider-prefixed model ID.
  const modelCaps = applyClaudeModelRestrictions(body, stripThinkingSuffix(resolvedModel), provider);
  // MiniMax's newer models accept only the effort member on the Messages wire.
  if (filtersOutputConfig) {
    const effort = body.output_config?.effort;
    if (modelCaps.thinkingEffortSupported && modelCaps.thinkingEfforts?.includes(effort)) body.output_config = { effort };
    else delete body.output_config;
  }

  // An omitted-cap default is not an output ceiling on an unlisted model.
  clampClaudeOutputTokens(body, modelCaps.maxOutput);
  if (provider === "claude" || modelCaps.thinkingFormat === "claude-budget" || modelCaps.thinkingFormat === "claude-adaptive") {
    reconcileClaudeThinkingBudget(body, supportsClaudeManualInterleaving(body, body.model));
  }
  const thinkingContext = getThinkingContext(body);

  const originalLastRole = Array.isArray(body.messages) ? body.messages.at(-1)?.role : undefined;
  normalizeClaudeHistory(body, preserveSystemMessages, officialMessages(provider), overridesClaudeEffort(body, provider, resolvedModel));

  // 1. System: remove all cache_control, add only to last block with ttl 1h
  if (!preserveCallerCache && Array.isArray(body.system)) {
    const last = body.system.findLastIndex(cacheableBlock);
    body.system = body.system.map((block, i) => {
      const { cache_control, ...rest } = block;
      if (i === last) {
        return { ...rest, cache_control: { type: "ephemeral", ttl: "1h" } };
      }
      return rest;
    });
  }

  // 2. Messages: process in optimized passes
  if (body.messages && Array.isArray(body.messages)) {
    if (!preserveCallerCache) {
      for (const msg of body.messages) {
        if (Array.isArray(msg.content)) for (const block of msg.content) delete block.cache_control;
      }
    }
    let filtered = fixToolUseOrdering(body.messages, { preserveSystemMessages });
    filtered = ensureTrailingUserTurn(filtered, originalLastRole);

    body.messages = filtered;
    applyAssistantPrefillPolicy(body, rawHeaders);
    filtered = body.messages;

    // Check if thinking is enabled AND last message is from user
    const lastMessage = filtered[filtered.length - 1];
    const lastMessageIsUser = lastMessage?.role === ROLE.USER;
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

      if (msg.role !== ROLE.ASSISTANT || !Array.isArray(msg.content)) continue;
      if (!preserveCallerCache && !lastAssistantProcessed) lastAssistantProcessed = markLastCacheableBlock(msg);
      if (deepSeekServed && thinkingEnabled && msg.content.some(block => block.type === CLAUDE_BLOCK.TOOL_USE) &&
          !msg.content.some(block => block.type === CLAUDE_BLOCK.THINKING || block.type === CLAUDE_BLOCK.REDACTED_THINKING)) {
        msg.content.unshift(buildDeepSeekThinkingPlaceholder());
      }
    }
  }

  // 3. Tools: filter built-in tools for non-Anthropic providers, then handle cache_control
  if (body.tools && Array.isArray(body.tools)) {
    // Strip built-in tools (e.g. web_search_20250305) and normalize to Anthropic-native shape
    // (drop `type` field, fold `function.{name,description,parameters}`) for non-Anthropic providers
    for (let index = 0; index < body.tools.length; index++) body.tools[index] = normalizeClaudeToolSchema(body.tools[index], index);
    if (!officialMessages(provider)) {
      body.tools = body.tools
        .filter(tool => !tool.type || tool.type === OPENAI_BLOCK.FUNCTION || tool.type === RESPONSES_TOOL.CUSTOM)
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

    if (body.tools.length === 0 && !continuesClaudeThread(body)) delete body.tools;
  }
  normalizeToolPolicy(body, modelCaps);

  // Anthropic itself reads images inside tool_result; other Anthropic-compatible
  // endpoints (OpenCode Go, Kimi, DeepSeek, GLM, MiniMax) accept image blocks
  // only as user content and silently drop them inside a tool result. Move a
  // tool's screenshot out of the result and into the same user turn.
  if (!officialMessages(provider) && !provider?.startsWith("anthropic-compatible")) {
    body = hoistToolResultImages(body);
  }

  // A tool loop's final tool results: cached now, so the next step reads them.
  if (preserveCallerCache) limitCallerCacheMarkers(body, true);
  else markFinalToolResults(body);
  if (thinkingContext) setThinkingContext(body, thinkingContext);
  return body;
}
