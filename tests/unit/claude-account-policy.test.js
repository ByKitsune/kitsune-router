import { describe, expect, it } from "vitest";
import { CLAUDE_ACCESS, classifyClaudeRefreshDenial, classifyClaudeRequestDenial } from "../../open-sse/services/claudeAccountPolicy.js";
import { parseUpstreamError } from "../../open-sse/utils/error.js";
import { readClaudeOAuthError } from "../../open-sse/utils/oauthDiagnostics.js";
import { resetHealthStateOnActivation } from "../../src/lib/db/repos/connectionsRepo.js";
import { selectConnectionsNeedingRefresh } from "../../src/sse/services/backgroundTokenRefresh.js";

describe("Claude access error evidence", () => {
  it("classifies a structured account hold and omits the private URL from the refresh result", async () => {
    const response = Response.json({ error: "invalid_grant", error_uri: "https://claude.ai/restricted?ref=fixture-private-value" }, { status: 400 });
    expect(await readClaudeOAuthError(response)).toEqual({ code: "invalid_grant", claudeAccessFailure: CLAUDE_ACCESS.hold });
    expect(classifyClaudeRefreshDenial(400, { error: "invalid_grant", error_description: "account_on_hold" })).toBe(CLAUDE_ACCESS.hold);
  });

  it("distinguishes expired grants from ambiguous errors and plain text", async () => {
    expect(classifyClaudeRefreshDenial(400, { error: "invalid_grant", error_description: "Refresh token expired" })).toBe(CLAUDE_ACCESS.reauth);
    expect(classifyClaudeRefreshDenial(400, { error: "invalid_grant" })).toBeNull();
    expect(classifyClaudeRefreshDenial(400, { error: "invalid_grant", error_uri: "https://example.invalid/restricted" })).toBeNull();
    expect(classifyClaudeRefreshDenial(429, { error: "invalid_grant", error_description: "account_on_hold" })).toBeNull();
    expect(await readClaudeOAuthError(new Response("account_on_hold", { status: 400 }))).toBeNull();
  });

  it("keeps request refusal, organization policy, quota and unknown 403 distinct", async () => {
    const error = { type: "permission_error", message: "Request not allowed" };
    expect(classifyClaudeRequestDenial(403, { error })).toBe(CLAUDE_ACCESS.refused);
    expect(classifyClaudeRequestDenial(403, { error: { ...error, details: [{ error_code: "oauth_not_allowed_for_organization" }] } })).toBe(CLAUDE_ACCESS.policy);
    expect(classifyClaudeRequestDenial(403, { error: { type: "rate_limit_error", message: "Quota exhausted" } })).toBeNull();
    expect(classifyClaudeRequestDenial(403, { error: { type: "permission_error", message: "Permission denied" } })).toBeNull();
    const response = () => Response.json({ error }, { status: 403 });
    expect(await parseUpstreamError(response(), { provider: "claude" })).toMatchObject({ claudeAccessFailure: CLAUDE_ACCESS.refused });
    expect(await parseUpstreamError(response(), { provider: "anthropic" })).not.toHaveProperty("claudeAccessFailure");
  });

  it("keeps held credentials disabled through activation updates and scheduler selection", () => {
    const held = { id: "fixture-hold", provider: "claude", authType: "oauth", refreshToken: "fixture-credential",
      expiresAt: "2026-12-07T00:00:00Z", claudeAccessFailure: CLAUDE_ACCESS.hold };
    const patch = resetHealthStateOnActivation(held, { isActive: true, testStatus: "active", lastError: null });
    expect(patch).toMatchObject({ isActive: false, testStatus: "restricted", claudeAccessFailure: CLAUDE_ACCESS.hold });
    expect(selectConnectionsNeedingRefresh([{ ...held, ...patch }], Date.parse("2026-12-07T01:00:00Z"))).toEqual([]);
  });
});
