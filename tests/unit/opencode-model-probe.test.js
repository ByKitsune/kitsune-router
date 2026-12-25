import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPENCODE_FREE_COOLDOWN_MESSAGE } from "../../open-sse/config/errorConfig.js";
import { pingModelByKind } from "../../src/app/api/models/test/ping.js";

vi.mock("@/lib/localDb", () => ({ getApiKeys: async () => [{ key: "synthetic-key", isActive: true }] }));
vi.mock("@/shared/utils/machineId", () => ({ getConsistentMachineId: async () => "synthetic-cli" }));

beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
afterEach(() => vi.unstubAllGlobals());

describe("OpenCode dashboard model probe", () => {
  it.each([
    ["oc/big-pickle", 429, "free_usage_limit", "OpenCode Free usage limit"],
    ["opencode/big-pickle", 429, "inference_overloaded", "overloaded"],
    ["ocg/glm-5.3", 429, "plan_usage_limit", "plan usage limit"],
    ["opencode-zen/glm-5.3", 429, "workspace_budget_limit", "workspace spend limit"],
    ["opencode-zen/glm-5.3", 429, "model_budget_limit", "for this model"],
    ["oc/big-pickle", 403, "upstream_request_blocked", "eligible OpenCode session"],
    ["ocg/glm-5.3", 400, "missing_session_id", "conversation session ID"],
  ])("distinguishes %s HTTP %i %s without exposing private errors", async (model, status, code, label) => {
    fetch.mockResolvedValueOnce(Response.json({ error: { code, message: "private: sk-never-echo-this" } }, {
      status, headers: { "retry-after": "57" },
    }));
    const result = await pingModelByKind(model, "llm");
    expect(result).toMatchObject({ ok: false, status, code });
    expect(result.error).toContain(label);
    expect(JSON.stringify(result)).not.toContain("private");
    if (status === 429) {
      expect(result.retryAfterSeconds).toBe(57);
      expect(result.error).toContain("Retry after 57s");
    }
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0];
    expect(new URL(url).hostname).toBe("127.0.0.1");
    expect(init.redirect).toBe("error");
    if (model.startsWith("ocg/")) expect(init.headers["x-session-id"]).toEqual(expect.any(String));
    else expect(init.headers["x-session-id"]).toBeUndefined();
    expect(init.headers["x-opencode-session"]).toBeUndefined();
  });

  it("explains the earlier cooldown without inventing a reset deadline", async () => {
    fetch.mockResolvedValueOnce(Response.json({
      error: { code: "free_usage_limit", message: OPENCODE_FREE_COOLDOWN_MESSAGE },
    }, { status: 429 }));
    const result = await pingModelByKind("oc/big-pickle", "llm");
    expect(result.error).toContain("No new request was sent upstream.");
    expect(result.error).toContain("No reset time was provided.");
    expect(result).not.toHaveProperty("retryAfterSeconds");
  });

  it("keeps malformed 429s generic and bounds error body reads", async () => {
    fetch.mockResolvedValueOnce(Response.json({
      error: { code: "free_usage_limit", message: "private".repeat(5000) },
    }, { status: 429, headers: { "retry-after-ms": "1500" } }));
    const result = await pingModelByKind("oc/big-pickle", "llm");
    expect(result).toMatchObject({ code: "rate_limit_exceeded", retryAfterSeconds: 2, status: 429 });
    expect(result.error).toContain("Retry after 2s");
    expect(result.error).not.toMatch(/private|usage limit reached|eligible OpenCode/);
  });

  it("does not interpret another provider's diagnostic as OpenCode metadata", async () => {
    fetch.mockResolvedValueOnce(Response.json({ error: { code: "free_usage_limit", message: "private" } }, { status: 429 }));
    const result = await pingModelByKind("openai/fixture", "llm");
    expect(result.error).toBe("HTTP 429: Rate limit exceeded");
    expect(result).not.toHaveProperty("code");
  });
});
