// https://commandcode.ai/docs/provider#session-id — primary first, then the
// documented agent aliases. These are conversation IDs, not authentication.
export const COMMAND_CODE_SESSION_HEADERS = Object.freeze([
  "CommandCode-Session-Id",
  "X-Claude-Code-Session-Id",
  "session-id",
  "session_id",
  "x-session-affinity",
  "x-deepseek-harness-session-id",
  "agent-session-id",
  "x-session-id",
]);

const base = "https://api.commandcode.ai/provider/v1";
const endpoints = new Set([`${base}/chat/completions`, `${base}/responses`, `${base}/messages`]);

// Callers pass the canonical, actual outbound URL, not the node's configured base.
export function isCommandCodeProviderEndpoint(url) {
  return endpoints.has(url);
}
