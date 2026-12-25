import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isDeepStrictEqual } from "node:util";

// These negative fixtures own only their exact warning/error arguments. Forward
// any unexpected diagnostic and fail the case; ordinary logs remain visible.
const expectedDiagnosticsByTest = {
  "routed credential persistence fences > does not repeat incurred inference or write account health when usage acceptance fails": {
    "error": [
      [
        "[USAGE] Persistence failed:",
        "Error"
      ]
    ]
  },
  "routed credential persistence fences > stops before fallback when usage from an HTTP error cannot be accepted": {
    "error": [
      [
        "[USAGE] Persistence failed:",
        "Error"
      ]
    ]
  },
  "routed credential persistence fences > preserves failed usage acceptance over concurrent cancellation of SSE aggregation": {
    "error": [
      [
        "[USAGE] Persistence failed:",
        "Error"
      ]
    ]
  },
  "routed credential persistence fences > accepts known auth-error usage before cancellation and preserves failed ACK priority (reject=true)": {
    "error": [
      [
        "[USAGE] Persistence failed:",
        "Error"
      ]
    ]
  }
};
let observedDiagnostics;
let diagnosticSpies;
let expectedDiagnostics;

beforeEach(() => {
  expectedDiagnostics = expectedDiagnosticsByTest[expect.getState().currentTestName] || {};
  observedDiagnostics = { warn: [], error: [] };
  diagnosticSpies = ["warn", "error"].map(level => {
    const original = console[level].bind(console);
    return vi.spyOn(console, level).mockImplementation((...args) => {
      const expected = expectedDiagnostics[level]?.[observedDiagnostics[level].length];
      observedDiagnostics[level].push(args);
      if (!isDeepStrictEqual(args, expected)) original(...args);
    });
  });
});

afterEach(() => {
  try {
    expect(observedDiagnostics.warn).toEqual(expectedDiagnostics.warn || []);
    expect(observedDiagnostics.error).toEqual(expectedDiagnostics.error || []);
  } finally {
    for (const spy of diagnosticSpies) spy.mockRestore();
  }
});

import { getEventListeners } from "node:events";

const io = vi.hoisted(() => ({
  eligibility: vi.fn(), blockGoogle: vi.fn(), admission: vi.fn(),
  credentials: vi.fn(), markUnavailable: vi.fn(), clearError: vi.fn(), refresh: vi.fn(),
  update: vi.fn(), proactive: vi.fn(), execute: vi.fn(), latest: vi.fn(), accountUpdate: vi.fn(),
  usage: vi.fn(async () => ({ accepted: true })),
}));
vi.mock("@/sse/services/auth.js", () => ({
  getProviderCredentials: io.credentials, revalidateAccountAdmission: io.admission, markAccountUnavailable: io.markUnavailable,
  clearAccountError: io.clearError, extractApiKey: () => null, isValidApiKey: async () => false,
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({ checkAndRefreshToken: io.proactive, updateProviderCredentials: io.update }));
vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({ requireApiKey: false, rtkEnabled: false }), isApiKeyRequired: () => false,
  getModelAliases: async () => ({}), getComboByName: async () => null, getProviderNodes: async () => [],
  getProviderConnectionById: io.latest,
  updateProviderConnection: io.accountUpdate,
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledByProvider: async () => [] }));
vi.mock("open-sse/services/projectId.js", () => ({
  verifyGoogleAccess: io.eligibility, blockGoogleAccess: io.blockGoogle, clearGoogleModelBackoff: vi.fn(),
}));
vi.mock("open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestDetail: async () => {},
  saveRequestUsage: io.usage, enqueueRequestUsage: io.usage,
}));
vi.mock("@/lib/pxpipe/loader.js", () => ({ getTransform: async () => null }));
vi.mock("@/lib/pxpipe/events.js", () => ({ appendPxpipeEvent() {} }));
vi.mock("@/sse/utils/logger.js", () => ({
  debug() {}, info() {}, warn() {}, error() {}, errorLine() {}, line() {}, nextTag: () => "", tagForSession: () => "", fmtThink: () => "auto", maskKey: () => "fixture",
}));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: () => { throw new Error("Unexpected network"); } }));
vi.mock("open-sse/executors/index.js", () => ({ getExecutor: provider => ({ provider, execute: io.execute, refreshCredentials: io.refresh }), hasSpecializedExecutor: () => true }));
vi.mock("open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {}, logProviderResponse() {}, logConvertedResponse() {}, logError() {},
}) }));

import { handleChat } from "@/sse/handlers/chat.js";

const model = "claude-sonnet-5-5";
function request(stream = false) {
  return new Request("http://127.0.0.1:20128/v1/messages", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: `claude/${model}`, stream, max_tokens: 1024, messages: [{ role: "user", content: "fixture" }] }) });
}
function result(status = 200) {
  return { response: Response.json(status === 200 ? {
    id: "msg_fixture", type: "message", role: "assistant", model, content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 },
  } : { error: { type: "authentication_error", message: "fixture expired token" } }, { status }), url: "https://upstream.invalid/messages", headers: {}, transformedBody: null };
}
function credential() {
  const selected = { id: "account", connectionId: "account", provider: "claude", authType: "oauth", accessToken: "old", refreshToken: "old-refresh", isActive: true,
    providerSpecificData: { clientId: "fixture-id", clientSecret: "fixture-secret", region: "fixture-region", strictProxy: true, connectionProxyEnabled: true, connectionProxyUrl: "http://proxy.invalid" } };
  Object.defineProperty(selected, "_writeFence", { value: { importRevision: "1", connection: structuredClone(selected) }, configurable: true });
  return selected;
}

beforeEach(() => {
  vi.clearAllMocks();
  io.credentials.mockResolvedValue(credential());
  io.admission.mockReset().mockResolvedValue(true);
  io.proactive.mockImplementation(async (_provider, selected) => selected);
  io.update.mockResolvedValue(true);
  io.accountUpdate.mockResolvedValue(true);
  io.markUnavailable.mockResolvedValue({ shouldFallback: false });
  io.clearError.mockResolvedValue();
  io.usage.mockReset().mockResolvedValue({ accepted: true });
  io.execute.mockReset().mockResolvedValue(result());
  io.refresh.mockResolvedValue({ accessToken: "new", refreshToken: "new-refresh", providerSpecificData: { profileArn: "new-profile" } });
  io.latest.mockResolvedValue({ ...credential(), accessToken: "new", refreshToken: "new-refresh", _writeFence: { importRevision: "2" } });
});

describe("routed credential persistence fences", () => {
  it("stops a Claude request refusal before refresh or sibling selection", async () => {
    io.execute.mockResolvedValueOnce({ ...result(), response: Response.json({
      type: "error", error: { type: "permission_error", message: "Request not allowed" },
    }, { status: 403 }) });
    const response = await handleChat(request());
    expect(response.status).toBe(403);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect((await response.json()).error).toMatchObject({ code: "upstream_request_refused" });
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.execute).toHaveBeenCalledOnce();
    expect(io.credentials).toHaveBeenCalledOnce();
    expect(io.markUnavailable).not.toHaveBeenCalled();
    expect(io.accountUpdate).not.toHaveBeenCalled();
  });

  it.each([[false, false], [false, true], [true, false], [true, true]])("honors a typed Claude denial under HTTP 200 for caller stream=%s upstream SSE=%s", async (stream, isSSE) => {
    const denial = { type: "error", error: { type: "permission_error", code: "oauth_org_not_allowed", message: "private-organization-message" } };
    const upstream = isSSE ? new Response(`event: error\ndata: ${JSON.stringify(denial)}\n\n`, { headers: { "Content-Type": "text/event-stream" } })
      : Response.json(denial);
    io.execute.mockResolvedValueOnce({ ...result(), response: upstream });

    const response = await handleChat(request(stream));
    const late = stream && isSSE;
    expect(response.status).toBe(late ? 200 : 403);
    if (!late) expect(response.headers.get("x-should-retry")).toBe("false");
    const body = await response.text();
    expect(body).toContain("upstream account or organization does not allow this OAuth access");
    expect(body).toContain("upstream_oauth_access_denied");
    expect(body).not.toContain("private-organization-message");
    expect(io.execute).toHaveBeenCalledOnce();
    expect(io.credentials).toHaveBeenCalledOnce();
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.markUnavailable).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(io.accountUpdate).toHaveBeenCalledWith("account", expect.objectContaining({
      testStatus: "restricted", isActive: false, claudeAccessFailure: "claude_oauth_policy_denied",
    }), expect.objectContaining({ expected: expect.any(Object) })));
  });

  it("stops on an ambiguous Claude 403 without guessing account state", async () => {
    io.execute.mockResolvedValueOnce({ ...result(), response: Response.json({ error: { type: "permission_error", message: "Permission denied" } }, { status: 403 }) });
    const response = await handleChat(request());
    expect(response.status).toBe(403);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(io.execute).toHaveBeenCalledOnce();
    expect(io.credentials).toHaveBeenCalledOnce();
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.markUnavailable).not.toHaveBeenCalled();
    expect(io.accountUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ["claude_account_on_hold", "restricted", 403, "upstream_account_restricted"],
    ["claude_reauth_required", "needs_reauth", 401, "upstream_reauthentication_required"],
  ])("stops and persists the first confirmed %s OAuth refresh outcome", async (reason, testStatus, status, code) => {
    io.execute.mockResolvedValueOnce(result(401));
    io.refresh.mockResolvedValueOnce({ claudeAccessFailure: reason });
    const response = await handleChat(request());
    expect(response.status).toBe(status);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect((await response.json()).error).toMatchObject({ code });
    expect(io.refresh).toHaveBeenCalledOnce();
    expect(io.execute).toHaveBeenCalledOnce();
    expect(io.credentials).toHaveBeenCalledOnce();
    expect(io.accountUpdate).toHaveBeenCalledWith("account", expect.objectContaining({
      testStatus, isActive: false, claudeAccessFailure: reason,
    }), expect.objectContaining({ expected: expect.any(Object) }));
  });
  it("returns a typed Antigravity policy denial before refresh or selecting another account", async () => {
    const model = "gemini-3.8-flash";
    const selected = { ...credential(), provider: "antigravity", projectId: "test-project" };
    const expected = { importRevision: "1", connection: structuredClone(selected) };
    Object.defineProperty(selected, "_writeFence", { value: expected });
    io.credentials.mockResolvedValue(selected);
    const wireModel = "gemini-3.8-flash-medium";
    const access = { eligible: true, wireModel, projectId: "test-project", tierId: "test-tier" };
    io.eligibility.mockResolvedValueOnce(access);
    io.blockGoogle.mockReturnValueOnce({ httpStatus: 403, state: "restricted" });
    io.markUnavailable.mockResolvedValue({ shouldFallback: true });
    io.execute.mockResolvedValueOnce({
      ...result(), response: Response.json({ response: { error: {
        code: 403, status: "PERMISSION_DENIED", details: [
          { "@type": "type.googleapis.com/google.rpc.ErrorInfo", domain: "cloudcode-pa.googleapis.com", reason: "WORKSPACE_TOS_VIOLATION_CONTACT_SUPPORT",
            metadata: { appeal_url: "https://example.invalid/account/private-id" } },
        ],
      } } }, { status: 403 }),
    });
    const response = await handleChat(new Request("http://127.0.0.1:20128/v1/chat/completions", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        model: `antigravity/${model}`, stream: false, messages: [{ role: "user", content: "fixture" }],
      }),
    }));
    expect(io.eligibility).toHaveBeenCalledWith(expect.objectContaining({ provider: "antigravity", projectId: "test-project", wireModel }));
    expect(io.blockGoogle).toHaveBeenCalledOnce();
    expect(io.blockGoogle.mock.calls[0][4]).toMatchObject({ access, wireModel, code: "upstream_account_policy_denied",
      policyReason: "WORKSPACE_TOS_VIOLATION_CONTACT_SUPPORT" });
    expect(io.accountUpdate).toHaveBeenCalledWith("account",
      expect.objectContaining({ testStatus: "restricted", errorCode: 403 }), expect.objectContaining({ expected: expect.objectContaining({ ...expected, signal: expect.any(AbortSignal) }) }));
    expect(JSON.stringify(io.accountUpdate.mock.calls[0][1])).not.toContain("private-id");
    expect(response.status).toBe(403);
    expect(response.headers.get("x-should-retry")).toBe("false");
    const body = await response.json();
    expect(body.error).toMatchObject({ code: "upstream_account_policy_denied", type: "permission_error" });
    expect(JSON.stringify(body)).not.toContain("private-id");
    expect(io.execute).toHaveBeenCalledOnce();
    expect(io.credentials).toHaveBeenCalledOnce();
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.markUnavailable).not.toHaveBeenCalled();
  });

  it("rejects a mismatched Google preflight before dispatch without inventing a provider hold", async () => {
    io.credentials.mockResolvedValue({ ...credential(), provider: "antigravity", projectId: "bound" });
    io.eligibility.mockResolvedValueOnce({ eligible: true, wireModel: "unrelated", projectId: "bound" });
    const response = await handleChat(new Request("http://127.0.0.1:20128/v1/chat/completions", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        model: "ag/gemini-3.8-flash", stream: false, messages: [{ role: "user", content: "fixture" }],
      }),
    }));
    expect(response.status).toBe(403);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(io.execute).not.toHaveBeenCalled();
    expect(io.blockGoogle).not.toHaveBeenCalled();
    expect(io.accountUpdate).not.toHaveBeenCalled();
    expect(io.markUnavailable).not.toHaveBeenCalled();
  });

  it.each(["http", "json", "sse"])("persists a Codex workspace restriction from %s without exposing upstream metadata or replaying", async mode => {
    const selected = { ...credential(), provider: "codex" };
    const expected = { connection: structuredClone(selected), importRevision: "1" };
    Object.defineProperty(selected, "_writeFence", { value: expected });
    io.credentials.mockResolvedValue(selected);
    const error = { code: "workspace_deactivated", message: "private-workspace-reason" };
    const data = { object: "response", status: "failed", error, usage: { input_tokens: 7, output_tokens: 0, total_tokens: 7 } };
    const upstream = mode === "sse" ? new Response(`event: response.failed\ndata: ${JSON.stringify({ type: "response.failed", response: data })}\n\n`,
      { headers: { "content-type": "text/event-stream" } }) : Response.json(data, { status: mode === "json" ? 200 : 403 });
    io.execute.mockResolvedValueOnce({ ...result(), response: upstream });
    const response = await handleChat(new Request("http://localhost/v1/responses", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "cx/gpt-6.2-sol", input: "synthetic", stream: mode === "sse" }),
    }));
    const text = await response.text();
    expect(text).not.toMatch(/private-workspace|providerAccessFailure|noReplay/);
    expect(text).toContain("upstream_account_restricted");
    expect(io.execute).toHaveBeenCalledOnce();
    expect(io.credentials).toHaveBeenCalledOnce();
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.accountUpdate).toHaveBeenCalledWith("account",
      expect.objectContaining({ testStatus: "restricted", isActive: false, providerAccessFailure: "account_deactivated" }),
      expect.objectContaining({ expected: expect.objectContaining({ ...expected, signal: expect.any(AbortSignal) }) }));
    expect(io.usage).toHaveBeenCalledOnce();
    expect(io.usage.mock.calls[0][0].tokens).toMatchObject({ prompt_tokens: 7, completion_tokens: 0 });
  });

  it("does not turn a terminal Codex refresh error into a second grant or account retry", async () => {
    const selected = { ...credential(), provider: "codex" };
    Object.defineProperty(selected, "_writeFence", { value: { connection: structuredClone(selected), importRevision: "1" } });
    io.credentials.mockResolvedValue(selected);
    io.refresh.mockResolvedValueOnce({ error: "unrecoverable_refresh_error", code: "invalid_refresh_token" });
    io.execute.mockResolvedValueOnce(result(401));
    const response = await handleChat(new Request("http://localhost/v1/responses", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "cx/gpt-6.2-sol", input: "test", stream: false }),
    }));
    expect(response.status).toBe(401);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(io.credentials).toHaveBeenCalledOnce();
    expect(io.execute).toHaveBeenCalledOnce();
    expect(io.refresh).toHaveBeenCalledOnce();
    expect(io.accountUpdate.mock.calls[0][1]).toMatchObject({ isActive: false, testStatus: "needs_reauth" });
  });

  it("honors a typed Google 403 quota deadline without refreshing or replaying inference", async () => {
    const model = "gemini-3.1-pro-preview";
    io.credentials.mockResolvedValue({ ...credential(), provider: "gemini-cli", projectId: "test-project" });
    io.eligibility.mockResolvedValueOnce({ eligible: true, projectId: "test-project", tierId: "test-tier" });
    io.execute.mockResolvedValueOnce({
      response: Response.json({ error: { code: 403, status: "RESOURCE_EXHAUSTED", message: "Request unavailable", details: [
        { "@type": "type.googleapis.com/google.rpc.RetryInfo", retry_delay: "37s" },
      ] } }, { status: 403 }),
      url: "https://upstream.invalid/generate", headers: {}, transformedBody: null,
    });
    const response = await handleChat(new Request("http://127.0.0.1:20128/v1/chat/completions", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        model: `gemini-cli/${model}`, stream: false, messages: [{ role: "user", content: "fixture" }],
      }),
    }));
    expect(io.eligibility).toHaveBeenCalledWith(expect.objectContaining({ provider: "gemini-cli", projectId: "test-project" }));
    expect(io.blockGoogle).not.toHaveBeenCalled();
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("37");
    expect(io.execute).toHaveBeenCalledOnce();
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.markUnavailable.mock.calls[0].slice(0, 6)).toEqual([
      "account", 429, expect.objectContaining({ googleQuota: true }), "gemini-cli", model, expect.any(Number),
    ]);
  });

  it("merges a reactive metadata patch without losing OAuth or strict proxy fields", async () => {
    const selected = credential();
    io.credentials.mockResolvedValue(selected);
    io.execute.mockResolvedValueOnce(result(401)).mockResolvedValueOnce(result());
    const client = request();
    const listenersBefore = getEventListeners(client.signal, "abort").length;
    const response = await handleChat(client);
    expect(getEventListeners(client.signal, "abort")).toHaveLength(listenersBefore);
    expect(response.status).toBe(200);
    await response.text();
    expect(io.update).toHaveBeenCalledTimes(1);
    expect(io.update.mock.calls[0][1]).toMatchObject({ providerSpecificData: { profileArn: "new-profile" }, existingProviderSpecificData: selected.providerSpecificData });
    expect(io.execute.mock.calls[1][0].credentials.providerSpecificData).toMatchObject({ clientId: "fixture-id", clientSecret: "fixture-secret", region: "fixture-region", profileArn: "new-profile", strictProxy: true, connectionProxyUrl: "http://proxy.invalid" });
    expect(io.markUnavailable).not.toHaveBeenCalled();
  });

  it("does not retry or mark replacement account health after a rejected reactive commit", async () => {
    io.update.mockResolvedValue(false);
    io.execute.mockResolvedValueOnce(result(401));
    const response = await handleChat(request());
    expect(response.status).toBe(503);
    expect(await response.text()).toContain("Routing configuration changed");
    expect(io.execute).toHaveBeenCalledTimes(1);
    expect(io.markUnavailable).not.toHaveBeenCalled();
    expect(io.clearError).not.toHaveBeenCalled();
  });

  it("classifies cancellation during native JSON body consumption as 499 without account health writes", async () => {
    let entered;
    const ready = new Promise(resolve => { entered = resolve; });
    const abort = new AbortController();
    io.execute.mockImplementationOnce(async () => ({
      response: new Response(new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode('{"content":['));
        abort.signal.addEventListener("abort", () => controller.error(abort.signal.reason), { once: true });
        entered();
      } }), { headers: { "Content-Type": "application/json" } }),
      url: "https://upstream.invalid/messages", headers: {}, transformedBody: null,
    }));
    const original = request();
    const client = new Request(original, { signal: abort.signal });
    const pending = handleChat(client);
    await ready;
    abort.abort(new Error("caller cancelled JSON"));
    const response = await pending;
    expect(response.status).toBe(499);
    expect(io.execute).toHaveBeenCalledTimes(1);
    expect(io.markUnavailable).not.toHaveBeenCalled();
    expect(getEventListeners(client.signal, "abort")).toHaveLength(0);
  });

  it("does not repeat incurred inference or write account health when usage acceptance fails", async () => {
    io.usage.mockRejectedValueOnce(new Error("private database path"));
    const client = request();
    const response = await handleChat(client);
    expect(response.status).toBe(503);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.json()).toMatchObject({ error: { code: "usage_acceptance_failed" } });
    expect(io.execute).toHaveBeenCalledTimes(1);
    expect(io.usage).toHaveBeenCalledTimes(1);
    expect(io.markUnavailable).not.toHaveBeenCalled();
    expect(io.clearError).not.toHaveBeenCalled();
    expect(getEventListeners(client.signal, "abort")).toHaveLength(0);
  });

  it("stops before fallback when usage from an HTTP error cannot be accepted", async () => {
    io.execute.mockResolvedValueOnce({ ...result(), response: Response.json({ error: { message: "Upstream error" }, usage: { input_tokens: 2, output_tokens: 3 } }, { status: 500 }) });
    io.usage.mockRejectedValueOnce(new Error("private database path"));
    const response = await handleChat(request());
    expect(response.status).toBe(503);
    expect(response.headers.get("x-should-retry")).toBe("false");
    const payload = await response.json();
    expect(payload.error.code).toBe("usage_acceptance_failed");
    expect(JSON.stringify(payload)).not.toContain("private database path");
    expect(io.execute).toHaveBeenCalledTimes(1);
    expect(io.usage).toHaveBeenCalledTimes(1);
    expect(io.usage.mock.calls[0][0].tokens).toMatchObject({ prompt_tokens: 2, completion_tokens: 3 });
    expect(io.markUnavailable).not.toHaveBeenCalled();
    expect(io.clearError).not.toHaveBeenCalled();
  });

  it("preserves failed usage acceptance over concurrent cancellation of SSE aggregation", async () => {
    const abort = new AbortController();
    const usage = { type: "message_start", message: { id: "msg_cancel", type: "message", role: "assistant", model, content: [], usage: { input_tokens: 2, output_tokens: 0 } } };
    let delivered;
    const ready = new Promise(resolve => { delivered = resolve; });
    io.execute.mockResolvedValueOnce({ ...result(), response: new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode(`event: message_start\ndata: ${JSON.stringify(usage)}\n\n`)); },
      pull() { delivered(); },
    }, { highWaterMark: 0 }), { headers: { "Content-Type": "text/event-stream" } }) });
    io.usage.mockRejectedValueOnce(new Error("private database path"));
    const client = new Request(request(), { signal: abort.signal });
    const pending = handleChat(client);
    await ready;
    abort.abort(new Error("caller cancelled aggregation"));
    const response = await pending;
    expect(response.status).toBe(503);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect((await response.json()).error.code).toBe("usage_acceptance_failed");
    expect(io.execute).toHaveBeenCalledTimes(1);
    expect(io.usage).toHaveBeenCalledTimes(1);
    expect(io.usage.mock.calls[0][0].tokens.prompt_tokens).toBe(2);
    expect(io.markUnavailable).not.toHaveBeenCalled();
    expect(getEventListeners(client.signal, "abort")).toHaveLength(0);
  });

  it("does not refresh or hide usage already incurred in an unauthorized response", async () => {
    io.execute.mockResolvedValueOnce({ ...result(), response: Response.json({ error: { message: "Unauthorized" }, usage: { input_tokens: 2, output_tokens: 3 } }, { status: 401 }) });
    const response = await handleChat(request());
    expect(response.status).toBe(401);
    await response.text();
    expect(io.execute).toHaveBeenCalledTimes(1);
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.usage).toHaveBeenCalledTimes(1);
    expect(io.usage.mock.calls[0][0].tokens).toMatchObject({ prompt_tokens: 2, completion_tokens: 3 });
  });

  it("preserves actual usage reported by a failed post-refresh attempt", async () => {
    io.execute.mockResolvedValueOnce(result(401)).mockResolvedValueOnce({ ...result(), response: Response.json({ error: { message: "Invalid request" }, usage: { input_tokens: 4, output_tokens: 5 } }, { status: 400 }) });
    const response = await handleChat(request());
    expect(response.status).toBe(400);
    await response.text();
    expect(io.execute).toHaveBeenCalledTimes(2);
    expect(io.refresh).toHaveBeenCalledTimes(1);
    expect(io.usage).toHaveBeenCalledTimes(1);
    expect(io.usage.mock.calls[0][0].tokens).toMatchObject({ prompt_tokens: 4, completion_tokens: 5 });
  });

  it.each([401, 403, 500])("does not lose exact usage after a long private HTTP %s error prefix", async status => {
    const privateDetail = "private-account-detail".repeat(600);
    io.execute.mockResolvedValueOnce({ ...result(), response: Response.json({ error: { message: privateDetail, details: { secret: privateDetail } }, usage: { input_tokens: 2, output_tokens: 3 } }, { status }) });
    const response = await handleChat(request());
    expect(response.status).toBe(status);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.text()).not.toContain("private-account-detail");
    expect(io.execute).toHaveBeenCalledOnce();
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.usage).toHaveBeenCalledOnce();
    expect(io.usage.mock.calls[0][0].tokens).toMatchObject({ prompt_tokens: 2, completion_tokens: 3 });
  });

  it.each([401, 403, 500])("stops retry and account mutation when HTTP %s accounting exceeds its bounded capture", async status => {
    const cancel = vi.fn();
    const stream = new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode(JSON.stringify({ error: { message: "private-oversized-detail".repeat(8000) }, usage: { input_tokens: 2, output_tokens: 3 } })));
    }, cancel }, { highWaterMark: 0 });
    io.execute.mockResolvedValueOnce({ ...result(), response: new Response(stream, { status }) });
    const client = request(); const response = await handleChat(client);
    expect(response.status).toBe(503); expect(response.headers.get("x-should-retry")).toBe("false");
    expect(response.headers.get("retry-after")).toBeNull();
    expect(response.headers.get("access-control-expose-headers")).toContain("x-should-retry");
    const payload = await response.json(); expect(payload.error.code).toBe("usage_accounting_uncertain");
    expect(JSON.stringify(payload)).not.toContain("private-oversized-detail");
    expect(io.execute).toHaveBeenCalledOnce(); expect(io.refresh).not.toHaveBeenCalled(); expect(io.usage).not.toHaveBeenCalled();
    expect(io.markUnavailable).not.toHaveBeenCalled(); expect(io.clearError).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce(); expect(stream.locked).toBe(false);
    expect(getEventListeners(client.signal, "abort")).toHaveLength(0);
  });

  it.each([
    { error: { message: "Permission denied", code: "oauth_org_not_allowed" } },
    { error: { message: "Permission denied", details: { error_code: "oauth_org_not_allowed", private_note: "private-denial-note" } } },
    { error: { message: "Permission denied", details: [{ error_code: "oauth_not_allowed_for_organization" }] } },
  ])("classifies trusted typed permanent denial before hidden refresh %#", async errorBody => {
    io.execute.mockResolvedValueOnce({ ...result(), response: Response.json(errorBody, { status: 403 }) });
    const response = await handleChat(request());
    expect(response.status).toBe(403); expect(await response.text()).not.toContain("private-denial-note");
    expect(io.refresh).not.toHaveBeenCalled(); expect(io.execute).toHaveBeenCalledOnce(); expect(io.update).not.toHaveBeenCalled();
  });

  it.each(['Invalid label "oauth_org_not_allowed"', 'Invalid label "escaped \\" oauth_org_not_allowed"'])("does not mine quoted human input or unrelated nested records for permanent denial: %s", async message => {
    io.execute.mockResolvedValueOnce({ ...result(), response: Response.json({
      error: { message, details: { rejected_input: { error_code: "oauth_org_not_allowed" } } },
    }, { status: 401 }) }).mockResolvedValueOnce(result());
    const response = await handleChat(request());
    expect(response.status).toBe(200); await response.text();
    expect(io.refresh).toHaveBeenCalledOnce(); expect(io.execute).toHaveBeenCalledTimes(2);
  });

  it.each([
    { usage: { outputTokenDetails: { reasoningTokens: 6 } } },
    { response: { output: [{ type: "function_call", name: "submitted" }] } },
  ])("never refreshes or resubmits a 401 with native work evidence %#", async evidence => {
    io.execute.mockResolvedValueOnce({ ...result(), response: Response.json({
      ...evidence, error: { message: "Please authenticate again" },
    }, { status: 401 }) });
    const reply = await handleChat(request());
    expect(reply.status).toBe(401);
    expect(reply.headers.get("x-should-retry")).toBe("false");
    expect(io.execute).toHaveBeenCalledOnce();
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.markUnavailable).not.toHaveBeenCalled();
  });

  it.each([false, true])("accepts known auth-error usage before cancellation and preserves failed ACK priority (reject=%s)", async reject => {
    const abort = new AbortController();
    const text = JSON.stringify({ error: { message: "Unauthorized" }, usage: { input_tokens: 2, output_tokens: 3 } });
    let controller;
    const stream = new ReadableStream({ start(value) { controller = value; value.enqueue(new TextEncoder().encode(text)); },
      pull() { abort.abort(new Error("caller left after error bytes")); controller.close(); },
    }, { highWaterMark: 0 });
    io.execute.mockResolvedValueOnce({ ...result(), response: new Response(stream, { status: 401 }) });
    if (reject) io.usage.mockRejectedValueOnce(new Error("private accounting failure"));
    const client = new Request(request(), { signal: abort.signal });
    const response = await handleChat(client);
    expect(response.status).toBe(reject ? 503 : 499);
    if (reject) { expect(response.headers.get("x-should-retry")).toBe("false"); expect((await response.json()).error.code).toBe("usage_acceptance_failed"); }
    expect(io.execute).toHaveBeenCalledOnce(); expect(io.refresh).not.toHaveBeenCalled();
    expect(io.usage).toHaveBeenCalledOnce(); expect(io.usage.mock.calls[0][0].tokens).toMatchObject({ prompt_tokens: 2, completion_tokens: 3 });
    expect(io.markUnavailable).not.toHaveBeenCalled(); expect(io.clearError).not.toHaveBeenCalled();
    expect(stream.locked).toBe(false); expect(getEventListeners(client.signal, "abort")).toHaveLength(0);
  });

  it("keeps cancellation without observed usage at 499 without health writes or an attempted accounting ACK", async () => {
    const abort = new AbortController();
    const cancel = vi.fn(); let entered;
    const pendingBody = new Promise(resolve => { entered = resolve; });
    const stream = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('{"error":{"message":"')); },
      pull() { entered(); }, cancel,
    }, { highWaterMark: 0 });
    io.execute.mockResolvedValueOnce({ ...result(), response: new Response(stream, { status: 400 }) });
    const client = new Request(request(), { signal: abort.signal });
    const pending = handleChat(client);
    await pendingBody; abort.abort(new Error("caller left while diagnostic pending"));
    const response = await pending;
    expect(response.status).toBe(499);
    expect(response.headers.get("x-should-retry")).toBeNull();
    expect(io.usage).not.toHaveBeenCalled(); expect(io.markUnavailable).not.toHaveBeenCalled(); expect(io.clearError).not.toHaveBeenCalled();
    expect(io.execute).toHaveBeenCalledOnce(); expect(io.refresh).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce(); expect(stream.locked).toBe(false);
    expect(getEventListeners(client.signal, "abort")).toHaveLength(0);
  });

  it("reselects before dispatch when a selected credential changes during preparation", async () => {
    const selected = credential();
    Object.defineProperty(selected, "_healthWriteFence", { value: {} });
    io.credentials.mockResolvedValueOnce(selected).mockResolvedValueOnce({ ...credential(), id: "next", connectionId: "next" });
    io.admission.mockResolvedValueOnce(false);
    const response = await handleChat(request());
    expect(response.status).toBe(200);
    await response.text();
    expect(io.execute).toHaveBeenCalledOnce();
    expect(io.execute.mock.calls[0][0].credentials.connectionId).toBe("next");
    expect(io.markUnavailable).not.toHaveBeenCalled();
    expect(io.usage).toHaveBeenCalledOnce();
  });

  it("stops a rejected grant before renewal if the selected account changed after the first dispatch", async () => {
    const selected = credential();
    Object.defineProperty(selected, "_healthWriteFence", { value: {} });
    io.credentials.mockResolvedValueOnce(selected);
    io.admission.mockImplementation(async () => !io.execute.mock.calls.length);
    io.execute.mockResolvedValueOnce(result(401));
    const response = await handleChat(request());
    expect(response.status).toBe(503);
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.update).not.toHaveBeenCalled();
    expect(io.markUnavailable).not.toHaveBeenCalled();
    expect(io.execute).toHaveBeenCalledOnce();
  });

  it("does not replay or mark a changed account after a successful reactive credential write", async () => {
    const selected = credential();
    Object.defineProperty(selected, "_healthWriteFence", { value: {} });
    io.credentials.mockResolvedValueOnce(selected);
    io.admission.mockImplementation(async () => !io.update.mock.calls.length);
    io.execute.mockResolvedValueOnce(result(401));
    const response = await handleChat(request());
    expect(response.status).toBe(503);
    expect(io.update).toHaveBeenCalledOnce();
    expect(io.execute).toHaveBeenCalledOnce();
    expect(io.markUnavailable).not.toHaveBeenCalled();
    expect(io.usage).not.toHaveBeenCalled();
  });

  it("does not replay a rejected generation with a provider charge and no token counters", async () => {
    io.execute.mockResolvedValueOnce({ ...result(), response: Response.json({
      error: { message: "temporary overload" }, usage: { cost: 0.125 },
    }, { status: 503 }) });
    const response = await handleChat(request());
    expect(response.status).toBe(503);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(io.execute).toHaveBeenCalledOnce();
    expect(io.markUnavailable).not.toHaveBeenCalled();
    expect(io.usage).toHaveBeenCalledOnce();
    expect(io.usage.mock.calls[0][0].tokens.cost).toBe(0.125);
  });

  it("reselects after a stale proactive snapshot without writing account health", async () => {
    io.proactive.mockRejectedValueOnce(Object.assign(new Error("replaced during refresh"), { code: "STALE_CONNECTION_WRITE" }));
    io.credentials.mockResolvedValueOnce(credential()).mockResolvedValueOnce({ ...credential(), id: "second", connectionId: "second" });
    const response = await handleChat(request());
    expect(response.status).toBe(200);
    await response.text();
    expect(io.credentials).toHaveBeenCalledTimes(2);
    expect(io.execute).toHaveBeenCalledTimes(1);
    expect(io.execute.mock.calls[0][0].credentials.connectionId).toBe("second");
    expect(io.markUnavailable).not.toHaveBeenCalled();
  });
});
