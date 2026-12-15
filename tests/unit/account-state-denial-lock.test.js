/**
 * Credential-wide vs per-model lock scope in markAccountUnavailable.
 *
 * Covers: ModelScope account-state 403 (OmniRoute#22817), Google AI Ultra
 * monthly allowance 429 (CLIProxyAPI#9104), and OpenRouter guardrail 403
 * refusals leaving the healthy connection untouched (OmniRoute#22950).
 * Harness mirrors github-monthly-usage-lock.test.js.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dbMocks = vi.hoisted(() => ({
  getProviderConnections: vi.fn(),
  updateProviderConnection: vi.fn(),
}));

vi.mock("@/lib/localDb", () => dbMocks);
vi.mock("@/lib/network/connectionProxy", () => ({
  pickProxyPoolId: vi.fn(),
  resolveConnectionProxyConfig: vi.fn(),
}));
vi.mock("@/shared/constants/providers.js", () => ({
  FREE_PROVIDERS: {},
  resolveProviderId: (provider) => provider,
}));
vi.mock("@/sse/utils/logger.js", () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn() }));

const { markAccountUnavailable } = await import("../../src/sse/services/auth.js");

beforeEach(() => {
  vi.clearAllMocks();
  dbMocks.getProviderConnections.mockResolvedValue([{
    id: "conn-a",
    provider: "modelscope",
    name: "conn-a",
    backoffLevel: 2,
  }]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("account-state and monthly-allowance lock scope", () => {
  it("locks the whole credential for a ModelScope account-state 403", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-04T19:30:00.000Z"));

    const result = await markAccountUnavailable(
      "conn-a", 403, "403 Aliyun account is not real-name verified", "modelscope", "qwen3-coder-plus",
    );

    expect(result.shouldFallback).toBe(true);
    expect(dbMocks.updateProviderConnection).toHaveBeenCalledWith(
      "conn-a",
      expect.objectContaining({
        modelLock___all: "2026-08-04T19:45:00.000Z",
        testStatus: "unavailable",
        errorCode: 403,
      }),
    );
    expect(dbMocks.updateProviderConnection.mock.calls[0][1])
      .not.toHaveProperty("modelLock_qwen3-coder-plus");
  });

  it("keeps a genuine model-access 403 model-scoped", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-04T19:30:00.000Z"));

    await markAccountUnavailable(
      "conn-a", 403, "Model qwen3-coder-plus forbidden (per-model access/subscription)", "modelscope", "qwen3-coder-plus",
    );

    expect(dbMocks.updateProviderConnection).toHaveBeenCalledWith(
      "conn-a",
      expect.objectContaining({
        "modelLock_qwen3-coder-plus": "2026-08-04T19:32:00.000Z",
      }),
    );
    expect(dbMocks.updateProviderConnection.mock.calls[0][1])
      .not.toHaveProperty("modelLock___all");
  });

  it("locks the whole credential for Google monthly allowance exhaustion", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-04T19:30:00.000Z"));

    const result = await markAccountUnavailable(
      "conn-a",
      429,
      "You've reached your monthly Google AI Ultra allowance in third-party apps. Switch to a Gemini API key (https://ai.dev/rate-limit) or wait for it to reset.",
      "antigravity",
      "gemini-4-neon",
    );

    expect(result.shouldFallback).toBe(true);
    expect(dbMocks.updateProviderConnection).toHaveBeenCalledWith(
      "conn-a",
      expect.objectContaining({
        modelLock___all: "2026-08-05T19:30:00.000Z",
        testStatus: "unavailable",
        errorCode: 429,
        backoffLevel: 0,
      }),
    );
    expect(dbMocks.updateProviderConnection.mock.calls[0][1])
      .not.toHaveProperty("modelLock_gemini-4-neon");
  });

  it("leaves the connection untouched for an OpenRouter guardrail refusal", async () => {
    const result = await markAccountUnavailable(
      "conn-a",
      403,
      JSON.stringify({ error: { code: 403, message: "Request blocked: prompt injection patterns detected", metadata: { patterns: ["x"] } } }),
      "openrouter",
      "openai/gpt-5",
    );

    expect(result).toEqual({ shouldFallback: false, cooldownMs: 0 });
    expect(dbMocks.updateProviderConnection).not.toHaveBeenCalled();
  });
});
