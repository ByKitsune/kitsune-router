import { MEMORY_CONFIG } from "../config/runtimeConfig.js";

const sessionStartStore = new Map();
const MAX_SESSION_STARTS = 5000;
const MAX_SESSION_BYTES = 16 * 1024 * 1024;
let sessionBytes = 0;

function forget(key, entry) {
  sessionBytes -= entry.bytes;
  sessionStartStore.delete(key);
}

function remember(key, entry) {
  while (sessionStartStore.size >= MAX_SESSION_STARTS || sessionBytes + entry.bytes > MAX_SESSION_BYTES) {
    const oldest = sessionStartStore.keys().next().value;
    forget(oldest, sessionStartStore.get(oldest));
  }
  sessionStartStore.set(key, entry);
  sessionBytes += entry.bytes;
}

function prefixed(message, prefix, modelId) {
  const user = message?.userInputMessage;
  const content = user?.content || "";
  return { userInputMessage: { ...user, modelId, content: prefix && content ? `${prefix}\n\n${content}` : prefix || content } };
}

// Only plain text can be a frozen start. In particular, a compacted thread
// starting with a tool reply must not persist that reply in an unrelated turn.
function plainStart(message) {
  const user = message?.userInputMessage;
  return !!user && !user.images?.length && !user.userInputMessageContext?.toolResults?.length;
}

/** Keep an explicit session's first timestamp, never replace caller-supplied history. */
export function applyKiroSessionReplay({
  conversationId, connectionId, credentialEpoch, importRevision, modelId,
  systemPrompt = "", contentPrefix = "", currentContentPrefix = "", history = [], currentMessage,
} = {}) {
  const key = connectionId && conversationId && JSON.stringify([connectionId, credentialEpoch, importRevision, conversationId]);
  const now = Date.now();
  const existing = key && sessionStartStore.get(key);
  const first = history[0];
  const supplied = plainStart(first);
  const replay = existing && now - existing.lastUsed < MEMORY_CONFIG.sessionTtlMs &&
    existing.modelId === modelId && existing.systemPrompt === systemPrompt &&
    (!first?.userInputMessage || (supplied && existing.text === first.userInputMessage.content));
  if (existing) forget(key, existing);

  // The canonicalizer owns the final containers. Copy only the changed path
  // here; never clone an entire image-bearing history for a timestamp.
  const turns = history.slice();
  let current;
  if (replay) {
    existing.lastUsed = now;
    remember(key, existing);
    const start = prefixed(null, existing.content, modelId);
    if (supplied) turns[0] = start;
    else {
      turns.unshift(start);
      if (!first) turns.push({ assistantResponseMessage: { content: "..." } });
    }
    current = prefixed(currentMessage, currentContentPrefix, modelId);
  } else {
    const source = first ?? currentMessage;
    if (first) {
      if (first.userInputMessage) turns[0] = prefixed(first, contentPrefix, modelId);
      else turns.unshift(prefixed(null, contentPrefix, modelId));
      current = prefixed(currentMessage, currentContentPrefix, modelId);
    } else {
      current = prefixed(currentMessage, contentPrefix, modelId);
    }
    if (key && plainStart(source)) {
      const text = source.userInputMessage.content;
      const content = (first ? turns[0] : current).userInputMessage.content;
      const bytes = Buffer.byteLength(key) + Buffer.byteLength(modelId) + Buffer.byteLength(text) + Buffer.byteLength(content) + Buffer.byteLength(systemPrompt);
      if (bytes <= MAX_SESSION_BYTES) remember(key, { lastUsed: now, bytes, text, content, systemPrompt, modelId });
    }
  }
  return { history: turns, currentMessage: current, replayed: Boolean(replay) };
}

export function clearKiroSessionReplayStore() {
  sessionStartStore.clear();
  sessionBytes = 0;
}

const cleanup = setInterval(() => {
  const cutoff = Date.now() - MEMORY_CONFIG.sessionTtlMs;
  for (const [key, entry] of sessionStartStore) {
    if (entry.lastUsed > cutoff) break;
    forget(key, entry);
  }
}, MEMORY_CONFIG.sessionCleanupIntervalMs);
cleanup.unref?.();
