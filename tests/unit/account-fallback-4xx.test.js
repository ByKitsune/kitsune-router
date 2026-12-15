import { describe, expect, it } from "vitest";
import { checkFallbackError, isAccountStateDenial, isGoogleMonthlyAllowanceDenial } from "../../open-sse/services/accountFallback.js";
import { FALLBACK_SCOPE } from "../../open-sse/config/errorConfig.js";

describe("checkFallbackError — request-scoped vs account-scoped failures (#20a43f5a2)", () => {
  it("does not cool the account down for a 400 caused by the request payload", () => {
    const result = checkFallbackError(400, JSON.stringify({
      error: {
        message: "This model's maximum context length is 1048576 tokens. However, you requested 1186139 tokens",
        type: "invalid_request_error",
      },
    }));

    expect(result).toEqual({ shouldFallback: false, cooldownMs: 0 });
  });

  it("does not cool the account down for 405, 413, or 415 client errors", () => {
    expect(checkFallbackError(405, "Method Not Allowed")).toEqual({ shouldFallback: false, cooldownMs: 0 });
    expect(checkFallbackError(413, "Payload Too Large")).toEqual({ shouldFallback: false, cooldownMs: 0 });
    expect(checkFallbackError(415, "Unsupported Media Type")).toEqual({ shouldFallback: false, cooldownMs: 0 });
  });

  it("still falls back for account-scoped statuses", () => {
    for (const status of [401, 402, 403, 404, 429]) {
      expect(checkFallbackError(status, "nope").shouldFallback).toBe(true);
    }
  });

  it("does not attach a cooldown to a provider model-not-found response", () => {
    const error = { code: 404, status: "NOT_FOUND", message: "Requested entity was not found" };
    expect(checkFallbackError(404, error)).toEqual({ shouldFallback: true, cooldownMs: 0 });
  });

  it("still honours rate-limit / quota wording on any 4xx", () => {
    expect(checkFallbackError(400, "rate limit reached").shouldFallback).toBe(true);
    expect(checkFallbackError(422, "quota exceeded").shouldFallback).toBe(true);
  });

  it.each([
    "You have insufficient credits to make this request. Please purchase more credits to continue using the service.",
    "INSUFFICIENT CREDITS",
    "Insufficient credit balance",
  ])("falls back with backoff for a 400 credit error: %s", (message) => {
    expect(checkFallbackError(400, message)).toEqual({
      shouldFallback: true, cooldownMs: 2000, newBackoffLevel: 1,
    });
    expect(checkFallbackError(400, message, 1)).toEqual({
      shouldFallback: true, cooldownMs: 4000, newBackoffLevel: 2,
    });
  });

  it("does not fall back for an ordinary bad request", () => {
    expect(checkFallbackError(400, "Bad request")).toEqual({
      shouldFallback: false, cooldownMs: 0,
    });
  });

  it("returns OpenRouter guardrail refusals untouched: no fallback, no cooldown (OmniRoute#22950)", () => {
    const body = JSON.stringify({ error: { code: 403, message: "Request blocked: prompt injection patterns detected", metadata: { patterns: ["ignore all previous instructions"] } } });
    expect(checkFallbackError(403, body)).toEqual({ shouldFallback: false, cooldownMs: 0 });
    expect(checkFallbackError(403, body, 0, null, "combo")).toEqual({ shouldFallback: false, cooldownMs: 0 });
  });

  it("returns relay official-client refusals untouched (OmniRoute#22785)", () => {
    const coded = JSON.stringify({ error: { code: "client_not_allowed", message: "本站仅支持最新版官方编程客户端使用（Codex、Claude Code、OpenCode 1.x/2.x）。脚本直连暂不支持" } });
    expect(checkFallbackError(403, coded)).toEqual({ shouldFallback: false, cooldownMs: 0 });
    const uncoded = JSON.stringify({ error: { message: "本站 OpenAI 模型仅支持最新交互式官方编程客户端使用（Codex Desktop/TUI/VSCode）。不支持无头批处理" } });
    expect(checkFallbackError(403, uncoded)).toEqual({ shouldFallback: false, cooldownMs: 0 });
  });

  it("keeps ordinary permission 403 handling unchanged", () => {
    expect(checkFallbackError(403, "Permission denied")).toEqual({ shouldFallback: true, cooldownMs: 120000 });
  });

  it("treats account-state 403 denials as terminal extended cooldowns (OmniRoute#22817)", () => {
    expect(checkFallbackError(403, "403 Aliyun account is not real-name verified")).toEqual({ shouldFallback: true, cooldownMs: 900000, terminal: true });
    expect(checkFallbackError(403, "Please bind your Alibaba Cloud account")).toEqual({ shouldFallback: true, cooldownMs: 900000, terminal: true });
    expect(isAccountStateDenial(403, "403 Aliyun account is not real-name verified")).toBe(true);
    expect(isAccountStateDenial(403, "Model qwen3-coder-plus forbidden")).toBe(false);
    expect(isAccountStateDenial(429, "real-name verified")).toBe(false);
  });

  it("treats token-plan entitlement exhaustion as terminal quota, not rate-limit backoff (OmniRoute#22816)", () => {
    expect(checkFallbackError(429, "429 token plan entitlement exhausted")).toEqual({ shouldFallback: true, cooldownMs: 900000, terminal: true });
    const plain = checkFallbackError(429, "Too many requests");
    expect(plain.shouldFallback).toBe(true);
    expect(plain.newBackoffLevel).toBe(1);
    expect(plain.terminal).toBeUndefined();
  });

  it("recognizes Google monthly allowance denials (CLIProxyAPI#9104)", () => {
    const body = JSON.stringify({ error: { message: "You've reached your monthly Google AI Ultra allowance in third-party apps. Switch to a Gemini API key or wait for it to reset.", code: "RESOURCE_EXHAUSTED" } });
    expect(isGoogleMonthlyAllowanceDenial(429, body)).toBe(true);
    expect(isGoogleMonthlyAllowanceDenial(429, "429 rate limit exceeded")).toBe(false);
    expect(isGoogleMonthlyAllowanceDenial(403, body)).toBe(false);
  });

  it("advances combos past capability rejections without cooling the account (OmniRoute#22558)", () => {
    const msg = "This model does not support image input. Please use a vision-capable model.";
    expect(checkFallbackError(400, msg, 0, null, FALLBACK_SCOPE.COMBO)).toEqual({ shouldFallback: true, cooldownMs: 0 });
    expect(checkFallbackError(400, msg, 0, null, FALLBACK_SCOPE.ACCOUNT)).toEqual({ shouldFallback: false, cooldownMs: 0 });
    expect(checkFallbackError(400, "image input is not supported by this model", 0, null, FALLBACK_SCOPE.COMBO)).toEqual({ shouldFallback: true, cooldownMs: 0 });
  });

  it("keeps the transient cooldown for unmatched server errors (5xx)", () => {
    const result = checkFallbackError(503, "upstream exploded");
    expect(result.shouldFallback).toBe(true);
    expect(result.cooldownMs).toBeGreaterThan(0);
  });
});
