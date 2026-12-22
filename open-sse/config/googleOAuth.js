// Applies only to Google Code Assist OAuth. Public Gemini API keys and Vertex
// have independent credentials and must never inherit this decision.
const codeAssistProfiles = new Map([
  ["antigravity", "antigravity"], ["ag", "antigravity"],
  ["gemini-cli", "gemini-cli"], ["gc", "gemini-cli"],
]);

export function googleOAuthProfile(provider) {
  return typeof provider === "string" ? codeAssistProfiles.get(provider.trim().toLowerCase()) ?? null : null;
}
