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

const MAX_SESSION_LENGTH = 256;

// Check bounds before trimming, parsing metadata or projecting IDs to HTTP.
export function normalizeSessionId(value) {
  if (typeof value !== "string" || value.length > MAX_SESSION_LENGTH || /[^\x20-\x7e]/.test(value)) return null;
  return value.trim() || null;
}

const CLAUDE_SESSION = /_session_([a-f0-9-]+)$/i;
const ANTIGRAVITY_CONVERSATION = /^[a-z]+\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\//i;
const SESSION_HEADERS = [
  "x-opencode-session-id", "session-id", "session_id", "x-session-id",
  "x-http-session-id", "x-amp-thread-id", "x-opencode-session", "x-nara-session-id",
  "x-naracli-session-id", "x-cline-session-id", "x-roo-session-id", "x-slot-session-id",
  "x-conversation-id", "conversation-id", "conversation_id",
];
const THREAD_HEADERS = ["x-thread-id", "thread-id", "thread_id"];
const TASK_HEADERS = ["x-task-id", "x-task_id", "task-id", "task_id"];
const KNOWN_HEADERS = new Set([
  ...SESSION_HEADERS, ...THREAD_HEADERS, ...TASK_HEADERS, "x-claude-code-session-id",
  "x-session-affinity", "x-client-request-id", "x-agent-id", "x-claude-code-agent-id",
  "x-parent-agent-id", "x-claude-code-parent-agent-id", "x-codex-parent-thread-id",
]);
const MAX_HEADER_NAME = Math.max(...Array.from(KNOWN_HEADERS, name => name.length));

// Fetch Headers already provide case-insensitive lookup. Index a plain record
// once, reading only known fields. Conflicting spellings are not a single ID.
function sessionHeaders(headers) {
  if (!headers || typeof headers.get === "function") return headers;
  let fields;
  for (const key in headers) {
    if (key.length > MAX_HEADER_NAME || !Object.hasOwn(headers, key)) continue;
    const name = key.toLowerCase();
    if (!KNOWN_HEADERS.has(name)) continue;
    fields ??= Object.create(null);
    fields[name] = Object.hasOwn(fields, name) ? null : headers[key];
  }
  return fields;
}

function header(headers, name) {
  if (!headers) return null;
  const id = normalizeSessionId(headers.get ? headers.get(name) : headers[name]);
  // Fetch joins repeated values with a comma. Never bind that composite.
  return id && !/[ ,]/.test(id) ? id : null;
}

function firstHeader(headers, names) {
  if (headers) for (const name of names) {
    const id = header(headers, name);
    if (id) return id;
  }
  return null;
}

function claudeSession(userId) {
  if (typeof userId !== "string" || !userId || userId.length > 4096) return null;
  if (userId.trimStart()[0] === "{") {
    try {
      return sessionField(JSON.parse(userId));
    } catch { return null; }
  }
  return normalizeSessionId(CLAUDE_SESSION.exec(userId)?.[1]);
}

// A structured user_id can contain unrelated metadata. An absent or invalid
// session within it must never turn the entire JSON document into a header.
function legacyUserId(value) {
  const id = normalizeSessionId(value);
  return id?.startsWith("{") || id?.startsWith("[") ? null : id;
}

function field(obj, snake, camel) {
  return normalizeSessionId(obj?.[snake]) || normalizeSessionId(obj?.[camel]);
}

function sessionField(obj) {
  return field(obj, "session_id", "sessionId") || normalizeSessionId(obj?.sessionID);
}

function nativeId(value) {
  if (Number.isSafeInteger(value)) return String(value);
  const id = normalizeSessionId(value);
  return id && !/[ ,]/.test(id) ? id : null;
}

function tagged(prefix, id) {
  return prefix + (prefix.length + id.length <= MAX_SESSION_LENGTH ? id : keyHash(prefix, id));
}

function nativeSession(request, labels) {
  const id = nativeId(request?.sessionId) || nativeId(request?.session_id) || nativeId(request?.sessionID)
    || field(labels, "cascade_id", "cascadeId") || field(labels, "trajectory_id", "trajectoryId")
    || field(labels, "root_cascade_id", "rootCascadeId");
  return id ? tagged("antigravity:", id) : null;
}

function conversationId(body) {
  const metadata = body?.metadata;
  return sessionField(body) || field(body, "conversation_id", "conversationId")
    || normalizeSessionId(body?.conversation) || normalizeSessionId(body?.conversation?.id)
    || sessionField(metadata) || normalizeSessionId(metadata?.session)
    || field(metadata, "conversation_id", "conversationId")
    || sessionField(body?.extra_body) || sessionField(body?.extraBody);
}

function workId(body, snake, camel) {
  return field(body, snake, camel) || field(body?.metadata, snake, camel);
}

// Only short, explicitly selected identifier segments may be hashed. Never
// serialize a request, an entire turn, inline media or opaque thought blocks.
function keyHash(...segments) {
  return crypto.createHash("sha256").update(JSON.stringify(segments)).digest("hex").slice(0, 32);
}

// An agent or a fork source alone cannot establish a conversation. Scope each
// branch to its actual root, regardless of where that root was supplied.
function bindChild(client, headers, body, request, labels, child) {
  const metadata = body?.metadata;
  const nested = request?.metadata;
  const agent = field(metadata, "subagent_id", "subagentId") || field(nested, "subagent_id", "subagentId")
    || field(metadata, "agent_id", "agentId") || field(nested, "agent_id", "agentId")
    || header(headers, "x-agent-id") || header(headers, "x-claude-code-agent-id");
  const parentCascade = field(labels, "parent_cascade_id", "parentCascadeId");
  const custom = body?.requestType === "custom_agent" || request?.requestType === "custom_agent"
    || body?.request_type === "custom_agent" || request?.request_type === "custom_agent";
  const parentThread = header(headers, "x-codex-parent-thread-id");
  const thread = parentThread && (firstHeader(headers, THREAD_HEADERS)
    || workId(body, "thread_id", "threadId") || workId(request, "thread_id", "threadId"));
  const branch = child && child !== client ? child : thread !== parentThread && thread !== client ? thread : null;
  const cascade = field(labels, "cascade_id", "cascadeId") || field(labels, "trajectory_id", "trajectoryId");
  const root = field(labels, "root_cascade_id", "rootCascadeId");
  // A native session can stay on the root while the active cascade advances.
  // If the cascade itself supplied the key, it is already the active ID.
  const childCascade = root && cascade && root !== cascade && client !== tagged("antigravity:", cascade);
  const source = sessionField(body?.forkSource) || sessionField(body?.fork_source)
    || sessionField(request?.forkSource) || sessionField(request?.fork_source);
  const forkChild = child && source && child !== source;
  if ((!agent || agent === "main") && !parentCascade && !custom && !branch && !childCascade && !forkChild) return client;

  const parent = field(metadata, "parent_agent_id", "parentAgentId") || field(nested, "parent_agent_id", "parentAgentId")
    || header(headers, "x-parent-agent-id") || header(headers, "x-claude-code-parent-agent-id");
  const parentAgent = parent === "main" || parent === agent ? null : parent;
  return `agent:${keyHash("agent", client, agent, parentAgent, parentCascade, cascade, root, branch, source, thread && parentThread)}`;
}

function childSession(body, request) {
  return workId(body, "child_session_id", "childSessionId") || workId(request, "child_session_id", "childSessionId");
}

function extractClientSessionId(rawHeaders, body, scope) {
  const headers = sessionHeaders(rawHeaders);
  const kiro = scope === "kiro";
  const request = Array.isArray(body?.contents) && body.contents.length ? null : body?.request;
  const labels = request?.labels ?? body?.labels;
  const child = childSession(body, request);
  const claude = header(headers, "x-claude-code-session-id")
    || claudeSession(body?.metadata?.user_id) || claudeSession(request?.metadata?.user_id);
  // A request ID can change every turn. Keep it only as a legacy fallback
  // after explicit conversation, session, cache and work identifiers.
  const native = scope === "antigravity" && Array.isArray(body?.contents) && !request ? body : request;
  let root = claude ? tagged("claude:", claude) : nativeSession(native, labels)
    || firstHeader(headers, SESSION_HEADERS) || conversationId(body) || conversationId(request) || child
    || (!kiro && header(headers, "x-session-affinity"))
    || normalizeSessionId(body?.prompt_cache_key) || normalizeSessionId(request?.prompt_cache_key)
    || (!kiro && (firstHeader(headers, THREAD_HEADERS) || workId(body, "thread_id", "threadId")
      || workId(request, "thread_id", "threadId") || firstHeader(headers, TASK_HEADERS)
      || workId(body, "task_id", "taskId") || workId(request, "task_id", "taskId")));
  if (!root) {
    const requestId = normalizeSessionId(body?.requestId);
    const conversation = requestId && ANTIGRAVITY_CONVERSATION.exec(requestId)?.[1];
    if (conversation) root = `antigravity:${conversation}`;
    else if (!kiro) root = header(headers, "x-client-request-id")
      || legacyUserId(body?.metadata?.user_id) || legacyUserId(request?.metadata?.user_id);
  }
  return root ? bindChild(root, headers, body, request, labels, child) : null;
}

function assistantAnchor(body) {
  const items = Array.isArray(body?.messages) ? body.messages : Array.isArray(body?.input) ? body.input
    : Array.isArray(body?.contents) && body.contents.length ? body.contents : body?.request?.contents;
  if (!Array.isArray(items)) return null;
  let text = "";
  for (const item of items) {
    const role = typeof item?.role === "string" && item.role.length <= ROLE.ASSISTANT.length ? item.role.toLowerCase() : null;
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
  if (scope === "antigravity") connectionId ??= credentials?.connectionId;
  const id = resolveSessionId({ headers: credentials?.rawHeaders, body, connectionId, scope });
  return scope === "antigravity" ? projectedSession(id, credentials, connectionId) : id;
}

function numericHash(value) {
  const hash = crypto.createHash("sha256").update(value).digest();
  const number = hash.readBigUInt64BE(0) & 0x7fffffffffffffffn;
  return number ? `-${number}` : "0";
}

// Native numeric Antigravity IDs pass through. Other sessions use a stable int64.
export function toNumericSessionId(sessionId) {
  const value = normalizeSessionId(sessionId);
  if (!value) return null;
  if (/^(?:0|-?[1-9]\d{0,18})$/.test(value)) {
    const number = BigInt(value);
    if (BigInt.asIntN(64, number) === number) return value;
  }
  return numericHash(value);
}

// Only synthesized Cloud Code IDs use the selected account's local scope.
// A token refresh is not a new registration. Never include tokens or projects.
function projectedSession(id, credentials, connectionId) {
  const account = connectionId || credentials?.connectionId;
  if (!account) return numericHash(generateBinaryStyleId());
  return numericHash(JSON.stringify(["antigravity", account,
    credentials?.credentialEpoch ?? credentials?._writeFence?.connection?.credentialEpoch ?? credentials?._connection?.credentialEpoch,
    credentials?._writeFence?.importRevision, id]));
}

export function resolveAntigravitySessionId(body, credentials) {
  const request = body.request;
  let native;
  for (const source of request ? [request, body] : [body]) {
    for (const key of ["sessionId", "session_id", "sessionID"]) {
      if (source[key] == null) continue;
      const id = nativeId(source[key]);
      if (!id || (native && id !== native)) {
        throw Object.assign(new Error("Supply one valid Antigravity session identifier."), {
          code: "unsupported_parameter", type: "invalid_request_error", status: 400,
          param: source === request ? `request.${key}` : key,
        });
      }
      native = id;
    }
  }
  if (!native) return captureSessionId(body, credentials, credentials?.connectionId, "antigravity");
  // Translation already projected the original request before removing its
  // metadata. Never bind its agent a second time from the surviving headers.
  if (native === credentials?._clientSessionId) return native;
  const root = tagged("antigravity:", native);
  const child = bindChild(root, sessionHeaders(credentials?.rawHeaders), body, request,
    request?.labels ?? body.labels, childSession(body, request));
  return child === root ? native : projectedSession(child, credentials);
}
