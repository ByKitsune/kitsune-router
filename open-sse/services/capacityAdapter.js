/**
 * Capacity Adapter — global fallback pools of models per input-modality capability
 * (vision / pdf / audioInput / videoInput).
 *
 * The pool models are appended as extra fallback candidates behind whatever models
 * were already going to be tried (a combo's members, or a single target model).
 * combo.js's existing reorderByCapabilities then floats a capable pool model to the
 * front only when none of the original models can handle the request — so this
 * never overrides a combo that already has a member covering the capability.
 */
import { getCapabilitiesForModel } from "../providers/capabilities.js";

import { estimateInputTokens } from "../utils/usageTracking.js";
import { ROLE, GEMINI_ROLE, CLAUDE_BLOCK, RESPONSES_ITEM } from "../translator/schema/index.js";

const CAPABILITY_KEYS = ["vision", "pdf", "audioInput", "videoInput"];
const HARD_CAPS = new Set(CAPABILITY_KEYS);
const DEFAULT_FALLBACK_MODEL = "oc/mimo-v2.5-free";

// Normalize a capability entry to { enabled, roundRobin, models }. Backward-compat:
// accept the legacy array form [{model, enabled}] (treated as enabled, fallback).
function normalizeCapEntry(entry) {
  if (!entry || typeof entry !== "object") return { enabled: false, roundRobin: false, models: [] };
  const rows = Array.isArray(entry) ? entry : entry.models;
  const models = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const model = typeof row === "string" ? row : row?.model;
    if (row?.enabled !== false && typeof model === "string" && model.trim()) models.push(model.trim());
  }
  // An explicitly populated but disabled pool is NOT a request to route to
  // the default model. Keep the historical default for an empty toggle only.
  const enabled = entry.enabled !== false && (models.length > 0 ||
    (Array.isArray(rows) ? rows.length === 0 : rows === undefined && entry.enabled === true));
  return { enabled, roundRobin: !!entry.roundRobin, models };
}

// Resolve one capability's full config. Enabled pools with no models fall back
// to DEFAULT_FALLBACK_MODEL so the toggle is never a no-op.
export function getCapacityAdapterConfig(cap, settings) {
  const entry = normalizeCapEntry(settings?.capacityAdapter?.[cap]);
  if (entry.enabled && entry.models.length === 0) {
    return { ...entry, models: [DEFAULT_FALLBACK_MODEL] };
  }
  return entry;
}

// Flatten enabled models across capability pools, in priority order, deduped.
// When `requiredCapabilities` is given, only the pools for the capabilities the
// request actually needs are consulted. Without that scoping a pool enabled for
// a different capability can leak its models into the request — an enabled pool
// with no models resolves to DEFAULT_FALLBACK_MODEL, which may well satisfy the
// *other* capability (e.g. an audio pool injecting a vision-capable model).
export function getCapacityAdapterModels(settings, requiredCapabilities = null) {
  const hard = requiredCapabilities ? new Set([...requiredCapabilities].filter((c) => HARD_CAPS.has(c))) : null;
  const seen = new Set();
  const models = [];
  for (const cap of CAPABILITY_KEYS) {
    if (hard && !hard.has(cap)) continue;
    const { enabled, models: pool } = getCapacityAdapterConfig(cap, settings);
    if (!enabled) continue;
    for (const m of pool) {
      if (!seen.has(m)) {
        seen.add(m);
        models.push(m);
      }
    }
  }
  return models;
}

// Strategy for a capability: "round-robin" when enabled+roundRobin, else "fallback".
export function getCapacityAdapterStrategy(cap, settings) {
  const { enabled, roundRobin } = getCapacityAdapterConfig(cap, settings);
  return enabled && roundRobin ? "round-robin" : "fallback";
}

// Strategy from the request's required capabilities: picks the first capability
// whose adapter pool is enabled and can satisfy a hard requirement.
export function getActiveAdapterStrategy(requiredCapabilities, settings) {
  const required = new Set(requiredCapabilities);
  // The same priority as getCapacityAdapterModels, independent of media
  // order in the conversation or which tool result arrived first.
  for (const cap of CAPABILITY_KEYS) {
    if (!required.has(cap)) continue;
    const { enabled, models, roundRobin } = getCapacityAdapterConfig(cap, settings);
    if (enabled && models.length) return roundRobin ? "round-robin" : "fallback";
  }
  return "fallback";
}

function modelSatisfies(modelStr, requiredHard, modelCapabilities) {
  const slash = modelStr.indexOf("/");
  const provider = slash > 0 ? modelStr.slice(0, slash) : "";
  const model = slash > 0 ? modelStr.slice(slash + 1) : modelStr;
  const caps = modelCapabilities?.get(modelStr) || getCapabilitiesForModel(provider, model);
  return requiredHard.every((c) => caps[c] === true);
}

// Prepend capacity-adapter models as priority candidates when NONE of the
// original models (combo members, or the single target model) can satisfy the
// request's required capabilities. Adapter models go FIRST (priority); the
// original models follow as fallback. Leaves `models` untouched when the
// original list already covers it (combo.js's reorderByCapabilities handles
// that case via autoSwitch).
export function augmentModelsWithCapacityAdapter(models, requiredCapabilities, settings, modelCapabilities = null) {
  const hard = [...(requiredCapabilities || [])].filter((c) => HARD_CAPS.has(c));
  if (hard.length === 0 || !Array.isArray(models) || models.length === 0) return models;
  if (models.some((m) => modelSatisfies(m, hard, modelCapabilities))) return models;

  const pool = getCapacityAdapterModels(settings, hard).filter((m) => !models.includes(m) && modelSatisfies(m, hard, modelCapabilities));
  if (pool.length === 0) return models;
  return [...pool, ...models];
}


const HEAD_KEEP = 6;      // messages after system kept verbatim before dropping the middle

// Keep paired calls and results in the same removable interval, including
// parallel calls, interleaved replies and the reasoning preceding a call.
function exchanges(items) {
  const spans = new Array(items.length).fill(0);
  const calls = new Map();
  let lastCall = -1;
  let geminiBatchStart = -1;
  const link = (start, end) => {
    if (start >= 0) spans[start] = Math.max(spans[start], end);
  };
  for (const [index, item] of items.entries()) {
    const call = id => {
      lastCall = index;
      if (id) calls.set(id, index);
    };
    const reply = id => link(id ? calls.get(id) : lastCall, index);
    if (index && items[index - 1]?.type === RESPONSES_ITEM.REASONING) link(index - 1, index);
    if (item?.type === RESPONSES_ITEM.FUNCTION_CALL || item?.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL) call(item.call_id);
    if (item?.type === RESPONSES_ITEM.FUNCTION_CALL_OUTPUT || item?.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL_OUTPUT) reply(item.call_id);
    if (item?.type === CLAUDE_BLOCK.TOOL_USE) call(item.id);
    if (item?.type === CLAUDE_BLOCK.TOOL_RESULT) reply(item.tool_use_id);
    if (item?.role === ROLE.TOOL) reply(item.tool_call_id);
    if (item?.role === ROLE.ASSISTANT && item.function_call) call();
    if (item?.role === "function") reply();
    for (const tc of Array.isArray(item?.tool_calls) ? item.tool_calls : []) call(tc?.id);
    for (const block of Array.isArray(item?.content) ? item.content : []) {
      if (block?.type === CLAUDE_BLOCK.TOOL_USE) call(block.id);
      if (block?.type === CLAUDE_BLOCK.TOOL_RESULT) reply(block.tool_use_id);
    }
    if (item?.role === GEMINI_ROLE.MODEL && items[index - 1]?.role !== GEMINI_ROLE.MODEL) geminiBatchStart = -1;
    for (const part of Array.isArray(item?.parts) ? item.parts : []) {
      const invocation = part?.functionCall || part?.function_call;
      const result = part?.functionResponse || part?.function_response;
      // Native Gemini may omit IDs, even for parallel calls. Group an
      // outstanding batch by its first invocation rather than the last one.
      if (invocation) {
        if (geminiBatchStart < 0) geminiBatchStart = index;
        call(invocation.id);
      }
      if (result) {
        if (result.id) reply(result.id);
        else link(geminiBatchStart, index);
      }
    }
  }
  const ranges = [];
  for (let start = 0; start < items.length;) {
    let end = start;
    for (let i = start; i <= end; i++) end = Math.max(end, spans[i]);
    ranges.push({ start, end });
    start = end + 1;
  }
  return ranges;
}

// Apply the existing 80% input budget only to capacity-adapter attempts.
// Keep instructions in their original positions, not moved ahead of history.
export function stripHistoryForContext(body, contextWindow) {
  const source = Array.isArray(body.request?.contents) ? body.request : body;
  const key = ["messages", "input", "contents"].find(field => Array.isArray(source[field]));
  if (!key || !source[key].length || !Number.isFinite(contextWindow) || contextWindow <= 0) return body;
  const budget = contextWindow * 0.8;
  if (estimateInputTokens(body) <= budget) return body;

  const replace = items => source === body ? { ...body, [key]: items } : { ...body, request: { ...source, [key]: items } };
  const items = source[key];
  let tail = items.length - 1;
  while (tail > 0) {
    const previous = items[tail - 1];
    if (previous?.role === ROLE.ASSISTANT || previous?.role === GEMINI_ROLE.MODEL ||
        previous?.type === RESPONSES_ITEM.FUNCTION_CALL || previous?.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL) break;
    tail--;
  }
  const retained = new Set();
  const candidates = [];
  let remaining = budget - estimateInputTokens(replace([]));
  for (const { start, end } of exchanges(items)) {
    const group = items.slice(start, end + 1);
    if (end >= tail || group.some(item => item?.role === ROLE.SYSTEM || item?.role === ROLE.DEVELOPER)) {
      remaining -= estimateInputTokens(group);
      for (let i = start; i <= end; i++) retained.add(i);
    } else if (start < HEAD_KEEP) {
      candidates.push({ start, end, tokens: estimateInputTokens(group) });
    }
  }
  for (const { start, end, tokens } of candidates) {
    if (tokens > remaining) break;
    remaining -= tokens;
    for (let i = start; i <= end; i++) retained.add(i);
  }
  if (retained.size === items.length) return body;
  return replace(items.filter((_, index) => retained.has(index)));
}

// Wrap a handleSingleModel callback so calls to a capacity-adapter model strip
// history to fit its context window first. No-op passthrough when the pool is empty.
export function withCapacityAdapterStripping(handleSingleModel, adapterModels, modelCapabilities = null) {
  const adapterSet = new Set(adapterModels);
  if (adapterSet.size === 0) return handleSingleModel;
  return (body, modelStr, ...rest) => {
    if (adapterSet.has(modelStr)) {
      const slash = modelStr.indexOf("/");
      const provider = slash > 0 ? modelStr.slice(0, slash) : "";
      const model = slash > 0 ? modelStr.slice(slash + 1) : modelStr;
      const { contextWindow } = modelCapabilities?.get(modelStr) || getCapabilitiesForModel(provider, model);
      body = stripHistoryForContext(body, contextWindow);
    }
    return handleSingleModel(body, modelStr, ...rest);
  };
}
