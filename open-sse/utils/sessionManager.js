import crypto from "node:crypto";
import { MEMORY_CONFIG } from "../config/runtimeConfig.js";
import { GEMINI_ROLE, ROLE } from "../translator/schema/roles.js";
import { OPENAI_BLOCK, RESPONSES_ITEM } from "../translator/schema/blocks.js";

// Generated identities are local to this process. All three maps use the same
// sliding TTL and LRU order; cleanup is not the authority on expiry.
const runtimeSessionStore = new Map();
const assistantSessionStore = new Map();
const continuationStore = new Map();
const ASSISTANT_ANCHOR_LENGTH = 50;
const cleanupInterval = setInterval(() => {
  const cutoff = Date.now() - MEMORY_CONFIG.sessionTtlMs;
  for (const store of [runtimeSessionStore, assistantSessionStore, continuationStore]) {
    for (const [key, entry] of store) {
      if (entry.lastUsed > cutoff) break;
      store.delete(key);
    }
  }
}, MEMORY_CONFIG.sessionCleanupIntervalMs);
cleanupInterval.unref?.();

function cachedId(store, key, maxEntries, create) {
  const now = Date.now();
  let entry = store.get(key);
  if (entry) store.delete(key);
  if (entry && now - entry.lastUsed < MEMORY_CONFIG.sessionTtlMs) {
    entry.lastUsed = now;
  } else {
    if (store.size >= maxEntries) store.delete(store.keys().next().value);
    entry = { id: create(), lastUsed: now };
  }
  store.set(key, entry);
  return entry.id;
}

export function deriveSessionId(connectionId) {
  return connectionId ? cachedId(runtimeSessionStore, connectionId, 1000, generateBinaryStyleId) : generateBinaryStyleId();
}

export function generateBinaryStyleId() {
  return crypto.randomUUID() + Date.now().toString();
}

export function clearSessionStore() {
  runtimeSessionStore.clear();
  assistantSessionStore.clear();
  continuationStore.clear();
}

// Check bounds before trimming, parsing metadata or projecting IDs to HTTP.
export function normalizeSessionId(value) {
  if (typeof value !== "string" || value.length > 256 || /[^\x20-\x7e]/.test(value)) return null;
  return value.trim() || null;
}

const CLAUDE_SESSION = /_session_([a-f0-9-]+)$/i;
const ANTIGRAVITY_CONVERSATION = /^[a-z]+\/([0-9a-f-]{36})\//i;
const HEADER_KEYS = [
  "x-claude-code-session-id", "x-opencode-session-id", "x-session-id", "session-id", "session_id",
  "x-http-session-id", "x-amp-thread-id", "x-opencode-session", "x-nara-session-id",
  "x-naracli-session-id", "x-cline-session-id", "x-roo-session-id", "x-client-request-id",
];
const HEADER_RANK = new Map(HEADER_KEYS.map((key, index) => [key, index]));

// A record need not have canonical casing. Scan it once, not once per alias.
function sessionHeader(headers, kiro) {
  if (!headers) return null;
  let rank = HEADER_KEYS.length - Number(kiro);
  let id = null;
  if (typeof headers.get === "function") {
    for (let i = 0; i < rank; i++) {
      id = normalizeSessionId(headers.get(HEADER_KEYS[i]));
      if (id) { rank = i; break; }
    }
  } else {
    for (const key in headers) {
      const index = HEADER_RANK.get(key.toLowerCase());
      if (index === undefined || index >= rank || !Object.hasOwn(headers, key)) continue;
      const value = normalizeSessionId(headers[key]);
      if (value) { id = value; rank = index; }
      if (rank === 0) break;
    }
  }
  if (!id) return null;
  return rank === 0 ? `claude:${id}` : id;
}

function claudeSession(userId) {
  if (typeof userId !== "string" || !userId || userId.length > 4096) return null;
  if (userId[0] === "{") {
    try {
      const user = JSON.parse(userId);
      return normalizeSessionId(user.session_id) || normalizeSessionId(user.sessionId);
    } catch { return null; }
  }
  return normalizeSessionId(CLAUDE_SESSION.exec(userId)?.[1]);
}

function field(obj, snake, camel) {
  return normalizeSessionId(obj?.[snake]) || normalizeSessionId(obj?.[camel]);
}

function nativeSession(request, body, labels) {
  const rawId = request?.sessionId ?? request?.session_id;
  const session = Number.isSafeInteger(rawId) ? String(rawId) : normalizeSessionId(rawId);
  const id = session || field(labels, "cascade_id", "cascadeId") || field(labels, "trajectory_id", "trajectoryId")
    || field(labels, "root_cascade_id", "rootCascadeId")
    || (typeof body?.requestId === "string" && ANTIGRAVITY_CONVERSATION.exec(body.requestId)?.[1]);
  return id ? `antigravity:${id}` : null;
}

function conversationId(body) {
  const metadata = body?.metadata;
  return field(body, "session_id", "sessionId") || field(body, "conversation_id", "conversationId")
    || normalizeSessionId(body?.conversation) || normalizeSessionId(body?.conversation?.id)
    || field(metadata, "session_id", "sessionId") || normalizeSessionId(metadata?.session)
    || field(metadata, "conversation_id", "conversationId");
}

// Only short, explicitly selected identifier segments may be hashed. Never
// serialize a request, an entire turn, inline media or opaque thought blocks.
function keyHash(...segments) {
  return crypto.createHash("sha256").update(JSON.stringify(segments)).digest("hex").slice(0, 32);
}

function extractClientSessionId(headers, body, scope) {
  const kiro = scope === "kiro";
  const request = Array.isArray(body?.contents) && body.contents.length ? null : body?.request;
  const metadata = body?.metadata;
  const nested = request?.metadata;
  const labels = request?.labels ?? body?.labels;
  const claude = claudeSession(metadata?.user_id) || claudeSession(nested?.user_id);
  const header = claude ? null : sessionHeader(headers, kiro);
  const client = claude ? `claude:${claude}` : header?.startsWith("claude:") ? header
    : nativeSession(request, body, labels) || header || normalizeSessionId(body?.prompt_cache_key)
      || conversationId(body) || conversationId(request)
      || (!kiro && (normalizeSessionId(metadata?.user_id) || normalizeSessionId(nested?.user_id)));
  if (!client) return null;

  // Subagents must never overwrite a parent's or a sibling's cache binding.
  // Parent identifiers are only meaningful inside their own root conversation.
  const agent = field(metadata, "subagent_id", "subagentId") || field(nested, "subagent_id", "subagentId")
    || field(metadata, "agent_id", "agentId") || field(nested, "agent_id", "agentId");
  const parentCascade = field(labels, "parent_cascade_id", "parentCascadeId");
  if ((!agent || agent === "main") && !parentCascade && body?.requestType !== "custom_agent" && request?.requestType !== "custom_agent") return client;
  const parent = field(metadata, "parent_agent_id", "parentAgentId") || field(nested, "parent_agent_id", "parentAgentId");
  return `agent:${keyHash(client, agent, parent === "main" || parent === agent ? null : parent, parentCascade)}`;
}

function assistantAnchor(body) {
  const items = Array.isArray(body?.messages) ? body.messages : Array.isArray(body?.input) ? body.input
    : Array.isArray(body?.contents) && body.contents.length ? body.contents : body?.request?.contents;
  if (!Array.isArray(items)) return null;
  let text = "";
  for (const item of items) {
    const role = typeof item?.role === "string" ? item.role.toLowerCase() : null;
    if (role !== ROLE.ASSISTANT && role !== GEMINI_ROLE.MODEL) continue;
    const content = item.content ?? item.parts;
    if (typeof content === "string") text += content.slice(0, ASSISTANT_ANCHOR_LENGTH - text.length);
    else if (Array.isArray(content)) {
      for (const part of content) {
        if (part?.thought || (part?.type != null && part.type !== OPENAI_BLOCK.TEXT && part.type !== RESPONSES_ITEM.OUTPUT_TEXT)) continue;
        if (typeof part?.text === "string") text += part.text.slice(0, ASSISTANT_ANCHOR_LENGTH - text.length);
        if (text.length === ASSISTANT_ANCHOR_LENGTH) return text;
      }
    }
    if (text.length === ASSISTANT_ANCHOR_LENGTH) return text;
  }
  return null;
}

// Explicit caller identity > shared conversation anchor > workspace > account.
// Headerless Kiro requests must not share a conversation or continuation ID.
export function resolveSessionIdentity({ headers, body, connectionId, workspaceId, scope = "" } = {}) {
  const client = extractClientSessionId(headers, body, scope);
  if (client) return { sessionId: client, ephemeral: false };
  const anchor = scope === "kiro" ? null : assistantAnchor(body);
  if (anchor) {
    const key = keyHash(scope, connectionId, anchor);
    return { sessionId: cachedId(assistantSessionStore, key, 5000, generateBinaryStyleId), ephemeral: false };
  }
  const workspace = normalizeSessionId(workspaceId);
  if (workspace) return { sessionId: workspace, ephemeral: false };
  if (scope === "kiro") return { sessionId: generateBinaryStyleId(), ephemeral: true };
  const key = connectionId && scope ? JSON.stringify([scope, connectionId]) : connectionId;
  return { sessionId: deriveSessionId(key), ephemeral: false };
}

// Account selection has no connection ID yet. A one-shot generated ID is
// not a conversation key: without evidence use the configured priority.
export function resolveAffinityKey(headers, body, scope) {
  const client = extractClientSessionId(headers, body, scope);
  if (client) return client;
  const anchor = scope === "kiro" ? null : assistantAnchor(body);
  return anchor ? keyHash(scope, anchor) : "";
}

export function resolveSessionId(opts = {}) {
  return resolveSessionIdentity(opts).sessionId;
}

export function resolveContinuationId({ sessionId, connectionId, scope = "", ephemeral = false } = {}) {
  if (ephemeral) return crypto.randomUUID();
  return cachedId(continuationStore, keyHash(scope, connectionId, sessionId), 5000, crypto.randomUUID);
}

export function captureSessionId(body, credentials, connectionId, scope = "") {
  return resolveSessionId({ headers: credentials?.rawHeaders, body, connectionId, scope });
}

// Native numeric Antigravity IDs pass through. Other sessions use a stable int64.
export function toNumericSessionId(sessionId) {
  const value = normalizeSessionId(sessionId);
  if (!value) return null;
  if (/^-?\d+$/.test(value)) return value;
  const hash = crypto.createHash("sha256").update(value).digest();
  return `-${hash.readBigUInt64BE(0) & 0x7fffffffffffffffn}`;
}
