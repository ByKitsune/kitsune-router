/**
 * Executor.canRefreshCredentials() gating (decolua/9router#6120).
 *
 * Handlers must not enter the multi-attempt refreshWithRetry sleep loop for
 * API-key connections whose executors deterministically return null.
 */
import { describe, expect, it } from "vitest";
import { getExecutor } from "../../open-sse/executors/index.js";

describe("executor canRefreshCredentials", () => {
  it("API-key-only credentials are not refreshable", () => {
    expect(getExecutor("openai").canRefreshCredentials({ apiKey: "sk-test" })).toBe(false);
    expect(getExecutor("codex").canRefreshCredentials({ apiKey: "sk-test" })).toBe(false);
    expect(getExecutor("claude").canRefreshCredentials({ apiKey: "sk-ant-api03-x" })).toBe(false);
    expect(getExecutor("openai").canRefreshCredentials({})).toBe(false);
    expect(getExecutor("openai").canRefreshCredentials(null)).toBe(false);
  });

  it("refresh-token credentials are refreshable for grant providers", () => {
    expect(getExecutor("claude").canRefreshCredentials({ refreshToken: "rt" })).toBe(true);
    expect(getExecutor("codex").canRefreshCredentials({ refreshToken: "rt" })).toBe(true);
    expect(getExecutor("gemini-cli").canRefreshCredentials({ refreshToken: "rt" })).toBe(true);
    expect(getExecutor("kimi").canRefreshCredentials({ refreshToken: "rt" })).toBe(true);
  });

  it("unknown providers on the default executor stay unrefreshable even with a token", () => {
    expect(getExecutor("openai").canRefreshCredentials({ refreshToken: "rt" })).toBe(false);
    expect(getExecutor("some-custom-provider").canRefreshCredentials({ refreshToken: "rt", apiKey: "k" })).toBe(false);
  });

  it("does not refresh restricted and already revoked accounts even with an old token", () => {
    for (const provider of ["claude", "kimi", "cline"]) {
      for (const status of [{ isActive: false }, { testStatus: "restricted" }, { testStatus: "needs_reauth" },
        { authType: "apikey" }, { providerAccessFailure: "account_suspended" }]) {
        expect(getExecutor(provider).canRefreshCredentials({ ...status, refreshToken: "fixture" })).toBe(false);
      }
    }
    expect(getExecutor("kilocode").canRefreshCredentials({ refreshToken: "fixture" })).toBe(false);
  });

  it("GitHub mints a Copilot token from the access token alone", () => {
    expect(getExecutor("github").canRefreshCredentials({ accessToken: "gho_x" })).toBe(true);
    expect(getExecutor("github").canRefreshCredentials({ refreshToken: "rt" })).toBe(true);
    expect(getExecutor("github").canRefreshCredentials({ apiKey: "k" })).toBe(false);
  });

  it("Vertex refreshes only from a service-account JSON key", () => {
    const sa = JSON.stringify({
      type: "service_account",
      client_email: "svc@proj.iam.gserviceaccount.com",
      private_key: "-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----\n",
      project_id: "fixture-project",
    });
    expect(getExecutor("vertex").canRefreshCredentials({ apiKey: sa })).toBe(true);
    expect(getExecutor("vertex").canRefreshCredentials({ apiKey: sa.replace("fixture-project", "proj") })).toBe(false);
    expect(getExecutor("vertex").canRefreshCredentials({ apiKey: "plain-key" })).toBe(false);
    expect(getExecutor("vertex").canRefreshCredentials({ refreshToken: "rt" })).toBe(false);
  });

  it("never-refresh executors report false even with a refresh token", () => {
    for (const provider of ["cursor", "qoder", "trae", "windsurf", "zed"]) {
      expect(getExecutor(provider).canRefreshCredentials({ refreshToken: "rt", accessToken: "at" }), provider).toBe(false);
    }
  });
});
