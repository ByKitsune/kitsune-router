import { createHash } from "node:crypto";
import { normalizeSessionId, resolveAffinityKey } from "./sessionManager.js";

// App.useragent in OpenCode V2: opencode/<channel>/<version>/<client>.
// A user agent is a protocol hint, never proof of entitlement.
const V2_AGENT = /^opencode\/[a-z0-9-]+\/(\d+)\.\d+\.\d+(?:[-+][a-z0-9.-]+)?\/([a-z0-9-]+)$/i;
const LEGACY_AGENT = /^opencode\/\d+\.\d+\.\d+(?:[-+][a-z0-9.-]+)?$/i;
const NATIVE_HEADERS = new Set([
  "user-agent", "x-opencode-client", "x-opencode-request", "x-opencode-project", "x-opencode-session",
  "x-opencode-session-id", "x-opencode-parent-session-id", "x-parent-session-id", "x-session-affinity", "x-session-id",
]);

function allowedHeaders(rawHeaders, names) {
  const headers = {};
  const entries = typeof rawHeaders?.entries === "function" ? rawHeaders.entries() : Object.entries(rawHeaders || {});
  for (const [key, value] of entries) {
    if (typeof key !== "string" || typeof value !== "string") continue;
    const name = key.toLowerCase();
    if (!names.has(name) || value.length > (name === "user-agent" ? 512 : 256) || /[^\x20-\x7e]/.test(value)) continue;
    const clean = value.trim();
    // A comma-joined duplicate cannot identify one session.
    if (clean && !/[\s,]/.test(clean)) headers[name] = clean;
  }
  return headers;
}

// Read identity from each request so concurrent sessions stay independent.
export function readNativeOpenCodeHeaders(rawHeaders) {
  const native = allowedHeaders(rawHeaders, NATIVE_HEADERS);
  const agent = native["user-agent"] || "";
  const v2 = V2_AGENT.exec(agent);
  if (v2 && Number(v2[1]) >= 2) {
    delete native["x-opencode-request"]; // V1 per-message header
    native["x-opencode-client"] ??= v2[2];
    native["x-opencode-project"] ??= "global";
  } else if (!LEGACY_AGENT.test(agent)) {
    return null;
  }

  // In V2 a child or fork can share cache affinity with its parent or source
  // while keeping its own session ID. Unrelated legacy aliases still lose to the ID.
  const supplied = native["x-opencode-session"];
  const session = native["x-opencode-session-id"] || supplied;
  const parent = native["x-opencode-parent-session-id"] || native["x-parent-session-id"];
  const affinity = supplied && (supplied === parent || supplied === native["x-session-affinity"]) ? supplied : session;
  if (session) {
    native["x-opencode-session-id"] = session;
    native["x-opencode-session"] = affinity;
  }
  if (parent) {
    native["x-opencode-parent-session-id"] = parent;
    native["x-parent-session-id"] = parent;
  }
  // Forward generic IDs only when they duplicate the OpenCode affinity.
  for (const name of ["x-session-id", "x-session-affinity"]) {
    if (v2 && affinity && !native[name]) native[name] = affinity;
    if (native[name] !== affinity) delete native[name];
  }
  return native;
}

const GO_SESSION_HEADERS = new Set([
  "x-opencode-session", "x-claude-code-session-id", "x-session-id", "session-id", "session_id",
  "x-http-session-id", "x-amp-thread-id", "x-cline-session-id", "x-roo-session-id",
]);

// Go supports other coding agents. Use explicit conversation hints from the
// source request, before translation. Never group by a request ID, a prompt,
// a generic user_id, or the provider connection alone.
export function goConversationId(rawHeaders, body, connectionId, apiKey) {
  if (!connectionId) return null;
  const headers = allowedHeaders(rawHeaders, GO_SESSION_HEADERS);
  // A namespaced OpenCode header from a different client needs a downstream
  // key scope. Native Codex/Claude conversation headers remain usable locally.
  if (!apiKey) delete headers["x-opencode-session"];
  const { session_id, sessionId, conversation_id, conversationId, conversation, prompt_cache_key, metadata } = body || {};
  const source = {
    session_id, sessionId, conversation_id, conversationId, conversation,
    metadata: metadata && {
      session_id: metadata.session_id, sessionId: metadata.sessionId, session: metadata.session,
      conversation_id: metadata.conversation_id, conversationId: metadata.conversationId,
      subagent_id: metadata.subagent_id, agent_id: metadata.agent_id,
    },
  };
  // Several conversations may share one cache prefix.
  const key = resolveAffinityKey(headers, source, "opencode-go") || normalizeSessionId(prompt_cache_key);
  if (!key) return null;
  // Namespace non-native IDs across downstream keys and upstream accounts.
  const digest = createHash("sha256").update(JSON.stringify(["opencode-go", connectionId, apiKey, key])).digest("hex");
  return `ses_${digest.slice(0, 32)}`;
}
