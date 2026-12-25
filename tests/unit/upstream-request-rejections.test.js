import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Keep request/response conversion, account routing and cooldown decisions real.
// The provider, storage and authenticated project check are fixture boundaries.
const io = vi.hoisted(() => ({
  execute: vi.fn(), refresh: vi.fn(), usage: vi.fn(), write: vi.fn(), block: vi.fn(), probeQuota: vi.fn(),
  log: vi.fn(), accounts: [], unexpected: vi.fn(() => { throw new Error("Unexpected external access"); }),
}));
vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({ requireApiKey: false, quotaAwareSelection: false, fallbackStrategy: "fill-first" }),
  isApiKeyRequired: () => false, validateApiKey: async () => false,
  getProviderConnections: async ({ provider } = {}) => io.accounts.filter(conn => !provider || conn.provider === provider),
  getProviderConnectionById: async id => io.accounts.find(conn => conn.id === id), updateProviderConnection: io.write,
  getProxyPools: async () => [], getProviderNodes: async () => [], getModelAliases: async () => ({}), getComboByName: async () => null,
}));
vi.mock("@/lib/db/repos/aliasRepo.js", () => ({ getCustomModels: async () => [] }));
vi.mock("@/lib/db/driver.js", () => ({ getAdapter: io.unexpected, getAdapterSync: io.unexpected }));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledByProvider: async () => [] }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: async () => ({}), pickProxyPoolId: vi.fn() }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestDetail: async () => {}, saveRequestUsage: io.usage, enqueueRequestUsage: io.usage,
}));
vi.mock("@/lib/pxpipe/loader.js", () => ({ getTransform: async () => null }));
vi.mock("@/lib/pxpipe/events.js", () => ({ appendPxpipeEvent() {} }));
vi.mock("@/sse/utils/logger.js", () => ({
  debug() {}, info() {}, warn() {}, error() {}, errorLine: io.log, line() {}, nextTag: () => "", tagForSession: () => "", fmtThink: () => "auto", maskKey: () => "fixture",
}));
vi.mock("open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {}, logProviderResponse() {}, logConvertedResponse() {}, logError() {},
}) }));
vi.mock("open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.unexpected }));
vi.mock("open-sse/services/projectId.js", () => ({
  verifyGoogleAccess: async ({ projectId, wireModel }) => ({ eligible: true, projectId, wireModel }), blockGoogleAccess: io.block, clearGoogleModelBackoff: vi.fn(),
}));
vi.mock("open-sse/services/usage/google.js", () => ({ getAntigravityUsage: io.probeQuota }));
vi.mock("open-sse/executors/index.js", () => ({
  getExecutor: provider => ({ provider, execute: io.execute, refreshCredentials: io.refresh }), hasSpecializedExecutor: () => true,
}));

import { POST } from "@/app/api/v1/chat/completions/route.js";
import { parseUpstreamError, createErrorResult } from "open-sse/utils/error.js";
import { checkFallbackError } from "open-sse/services/accountFallback.js";
import { AntigravityExecutor } from "open-sse/executors/antigravity.js";
import { DEFER_RETRY_TO_ROUTER } from "open-sse/executors/base.js";
import { sanitizeClientError } from "open-sse/utils/clientErrors.js";

const ag = "antigravity/gemini-3.8-flash";
const compatible = "openai/gpt-5.5";
const generic429 = { code: 429, status: "RESOURCE_EXHAUSTED", message: "Resource has been exhausted (e.g. check quota)." };
const routeMessage = "Your model id does not exist, recognized as other:example-route. Please set model id as `small`.";
const request = async (model, status, body, headers = {}) => {
  const provider = model.split("/")[0];
  io.accounts = ["first", "second"].map(id => ({ id: `${provider}-${id}`, isActive: true, provider,
    apiKey: "fixture-key", authType: "apikey", providerSpecificData: {}, projectId: "fixture-project", accessToken: "fixture-access" }));
  io.execute.mockImplementation(async () => ({
    response: typeof body === "string" ? new Response(body, { status, headers }) : Response.json(body, { status, headers }),
    url: "https://upstream.invalid/generate", headers: {}, transformedBody: null,
  }));
  const response = await POST(new Request("http://localhost/v1/chat/completions", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, stream: false, messages: [{ role: "user", content: "fixture" }] }),
  }));
  const { error } = await response.json();
  expect(error.request_id).toBe(response.headers.get("x-request-id"));
  return { response, error };
};
const healthWrites = () => io.write.mock.calls.filter(([, patch]) =>
  Object.keys(patch).some(key => key.startsWith("modelLock_") || key === "lastError" || key === "testStatus"));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", io.unexpected);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-20T17:00:00Z"));
  io.usage.mockImplementation(async entry => ({ eventId: entry.eventId, accepted: true }));
  io.write.mockImplementation(async (id, patch) => Object.assign(io.accounts.find(account => account.id === id), patch));
  io.refresh.mockResolvedValue({ accessToken: "new-fixture-token" });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  expect(io.unexpected).not.toHaveBeenCalled();
});

describe("request-only rejections through the public Chat API", () => {
  it.each([
    [compatible, 401, { type: "error", error: { type: "authentication_error", message: routeMessage } }, "model_not_found"],
    [compatible, 400, { error: { type: "invalid_request_error", code: "model_not_found", message: "unknown provider for model private-route" } }, "model_not_found"],
    [compatible, 403, "error code: 1010", "upstream_request_blocked"],
    [compatible, 403, { error: { type: "permission_error", code: "insufficient_quota", message: "error code: 1010" } }, "upstream_request_blocked"],
    [compatible, 422, { detail: [{ loc: ["body", "messages", 2], msg: "Received 'quota exceeded; retry in 4h'", input: "private-value" }] }, "validation_error"],
    [ag, 403, [{ candidates: [] }, { response: { error: { code: 7, status: "PERMISSION_DENIED", details: [
      { "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "AI_POLICY_REQUIRED", domain: "cloudcode-pa.googleapis.com" },
    ] } } }], "upstream_request_blocked"],
  ])("preserves %s HTTP %i without refreshing or cooling a credential: %#", async (model, status, body, code) => {
    const { response, error } = await request(model, status, body, { "retry-after": "300" });
    expect(response.status).toBe(status);
    expect(response.headers.get("retry-after")).toBeNull();
    expect(error.code).toBe(code);
    expect(JSON.stringify(error)).not.toMatch(/private-route|example-route|private-value|ErrorInfo/);
    expect(io.execute).toHaveBeenCalledOnce();
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.block).not.toHaveBeenCalled();
    expect(io.probeQuota).not.toHaveBeenCalled();
    expect(healthWrites()).toEqual([]);
    if (code === "model_not_found") expect(checkFallbackError(status, error, 0, response, "combo")).toMatchObject({ shouldFallback: true, cooldownMs: 0 });
  });

  it.each([
    ["codebuddy-intl/glm-5.2", 400, { code: 11128, msg: "request illegal", displayTips: { en: "private note" } }],
    ["codebuddy-cn/glm-5.2", 403, { error: { code: "11128", message: "private note" } }],
    ["codebuddy-intl/glm-5.2", 200, { code: 11128, msg: "conversation id missing" }],
  ])("reports a %s channel refusal once, without rotating or mutating accounts (HTTP %i)", async (model, status, body) => {
    const { response, error } = await request(model, status, body, { "retry-after": "300" });
    expect(response.status).toBe(403);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(response.headers.get("retry-after")).toBeNull();
    expect(error).toMatchObject({ code: "upstream_request_blocked", message: expect.stringMatching(/channel verification.*11128/i) });
    expect(JSON.stringify(error)).not.toMatch(/private note|request illegal|conversation id missing|codebuddy/i);
    expect(io.execute).toHaveBeenCalledOnce();
    expect(io.refresh).not.toHaveBeenCalled();
    expect(healthWrites()).toEqual([]);
  });

  it("does not turn a partial Kimi diagnostic or an unrelated 403 into an exception to credential handling", async () => {
    for (const [status, body] of [
      [401, { type: "error", error: { type: "authentication_error", message: `Rejected value: '${routeMessage}'` } }],
      [401, { type: "error", error: { type: "authentication_error", message: "Your model id does not exist" } }],
      [401, { error: { type: "authentication_error", message: routeMessage } }],
      [403, { error: { type: "permission_error", message: "Permission denied: 'error code: 1010'" } }],
    ]) {
      const parsed = await parseUpstreamError(Response.json(body, { status }));
      expect(parsed.requestScoped).not.toBe(true);
      expect(checkFallbackError(status, parsed).cooldownMs).toBeGreaterThan(0);
    }
  });

  it("returns the signal-less Antigravity 429 once; a reported deadline still applies to the genuine quota path", async () => {
    const source = Response.json([{ error: generic429 }], { status: 429 });
    expect(await new AntigravityExecutor().computeRetryDelay(source, 1)).toBe(DEFER_RETRY_TO_ROUTER);
    const { response, error } = await request(ag, 429, [{ error: generic429 }]);
    expect(response.status).toBe(429);
    expect(error.code).toBe("request_rate_limited");
    expect(response.headers.get("retry-after")).toBeNull();
    expect(io.execute).toHaveBeenCalledOnce();
    expect(io.probeQuota).not.toHaveBeenCalled();
    expect(healthWrites()).toEqual([]);
    const quota = await parseUpstreamError(Response.json({ error: generic429 }, { status: 429, headers: { "retry-after": "45" } }), new AntigravityExecutor());
    expect(quota.requestScoped).not.toBe(true);
    expect(quota.resetsAtMs).toBe(Date.now() + 45000);
  });

  it("keeps a charged array failure terminal while accepting the actual cost and counters only once", async () => {
    const { response, error } = await request(ag, 429, [
      { response: { usage_metadata: { prompt_token_count: 5, tool_use_prompt_token_count: 2, candidates_token_count: 3, total_token_count: 10, cost: 0.125 } } },
      { response: { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota reached", details: [
        { "@type": "type.googleapis.com/google.rpc.RetryInfo", retry_delay: "37s", hidden: "private-value" },
      ] } } },
    ]);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("37");
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(JSON.stringify(error)).not.toMatch(/private-value|usage_metadata|0\.125/);
    expect(io.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      status: "error", tokens: expect.objectContaining({ prompt_tokens: 7, completion_tokens: 3, cost: 0.125 }),
    }));
    expect(io.execute).toHaveBeenCalledOnce();
    expect(healthWrites()).toEqual([]);
  });

  it("keeps the real upstream 429 and deadline when all accounts reject a quota-bearing request", async () => {
    const { response, error } = await request(ag, 429, [{ candidates: [] }, { response: { error: {
      code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded", details: [
        { "@type": "type.googleapis.com/google.rpc.RetryInfo", retry_delay: "31.125s" },
      ],
    } } }]);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("32");
    expect(error.message).toBe("Quota exceeded");
    expect(io.execute.mock.calls.map(([params]) => params.credentials.connectionId)).toEqual(["antigravity-first", "antigravity-second"]);
    expect(io.probeQuota).not.toHaveBeenCalled();
    expect(healthWrites().map(([, patch]) => patch["modelLock_gemini-3.8-flash"])).toEqual(Array(2).fill("2026-12-20T17:00:31.125Z"));
  });

  it("does not replace a compatible provider's genuine quota error with a synthetic unavailable status", async () => {
    const { response, error } = await request(compatible, 429, { error: {
      code: "RateLimitExceeded.EndpointTPMExceeded", message: "Token limit reached",
    } }, { "retry-after": "90" });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("90");
    expect(error.code).toBe("RateLimitExceeded.EndpointTPMExceeded");
    expect(io.execute.mock.calls.map(([params]) => params.credentials.connectionId)).toEqual(["openai-first", "openai-second"]);
  });

  it("redacts bare OAuth, appeal parameters and credentials even from correlation and parameter fields", async () => {
    const text = "Invalid value: ya29.synthetic-token 1//synthetic-refresh ?plt=private-appeal sk-synthetic-key";
    const { error } = await request(compatible, 400, { error: {
      message: text, param: "ya29.private-parameter", code: "invalid_parameter", request_id: "ya29.private-request",
    } }, { "x-request-id": "ya29.private-id" });
    expect(error.message).toContain("Invalid value");
    expect(error).not.toHaveProperty("param");
    expect(JSON.stringify([error, io.log.mock.calls])).not.toMatch(/synthetic-(?:token|refresh|key)|private-(?:appeal|request|parameter|id)/);
    expect(sanitizeClientError({ code: "ya29.private-key", type: "ya29.private-type" }, { status: 400 }))
      .toMatchObject({ code: "bad_request", type: "invalid_request_error" });
  });

  it("publishes only the fixed local image-fetch guidance for its reserved code", async () => {
    const failure = createErrorResult(400, "upstream origin and private address", undefined,
      { code: "image_prefetch_failed", param: "sensitive_name" });
    expect(failure.response.headers.get("x-should-retry")).toBe("false");
    const { error } = await failure.response.json();
    expect(error).toMatchObject({ code: "image_prefetch_failed", type: "invalid_request_error",
      message: "A remote image could not be loaded. Supply a supported inline image." });
    expect(error).not.toHaveProperty("param");
  });
});
