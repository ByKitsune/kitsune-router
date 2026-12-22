import { googleOAuthProfile } from "../config/googleOAuth.js";

// https://antigravity.google/docs/faq and Gemini CLI docs/resources/tos-privacy.md.
// Read only server configuration. A client cannot opt a shared installation
// into using a Google session via headers, localStorage or request parameters.
export function googleOAuthRiskAccepted(provider) {
  const profile = googleOAuthProfile(provider);
  if (!profile) return false;
  const accepted = process.env.KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED ?? "";
  return accepted.split(",").some(item => item.trim() === profile);
}

export function requiresOfficialAgent(provider) {
  // App entry points enforce the policy for new and existing connections.
  // API enrollment checks the server opt-in independently of the entry point.
  return process.env.KITSUNE_OFFICIAL_AGENT_ONLY === "1"
    && !!googleOAuthProfile(provider) && !googleOAuthRiskAccepted(provider);
}

export function officialAgentResponse() {
  const message = "Google Code Assist OAuth is disabled. Using it in third-party software can lead to suspension or a permanent ban. Use the official client, a separate Gemini API key, or review the risk notice in the provider dashboard.";
  return Response.json({ success: false, error: {
    message, type: "permission_error", code: "official_agent_required",
  } }, { status: 403, headers: { "x-should-retry": "false", "Cache-Control": "no-store" } });
}
