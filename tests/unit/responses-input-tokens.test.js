import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureExpectedDiagnostics } from "../helpers/expectedDiagnostics.js";

// Exercise real alias resolution, account selection and revalidation, transport,
// limiter and body readers. Only persistence and the last network hop are local fixtures.
const state = vi.hoisted(() => {
  vi.stubEnv("LOG_LEVEL", "error");
  return {
    rows: [], settings: {}, revision: 0, current: vi.fn(), aliases: vi.fn(), disabled: vi.fn(), select: vi.fn(),
    reload: vi.fn(), update: vi.fn(), validate: vi.fn(), upstream: vi.fn(), enqueue: vi.fn(), chat: vi.fn(),
  };
});
vi.mock("@/lib/db/index.js", () => ({
  getSettings: async () => state.settings, isApiKeyRequired: () => true, validateApiKey: state.validate,
  getModelAliases: state.aliases, getDisabledModels: state.disabled, getProviderNodes: async () => [],
  getComboByName: async name => name === "panel" ? { name, models: ["openai/gpt-5.5"] } : null,
  getProviderConnections: state.select, getProviderConnectionById: state.reload,
  updateProviderConnection: state.update, enqueueRequestUsage: state.enqueue,
}));
vi.mock("@/lib/usageDb.js", () => ({ enqueueRequestUsage: state.enqueue, saveRequestUsage: state.enqueue }));
vi.mock("@/sse/handlers/chat.js", () => ({ handleChat: state.chat }));

import { OPTIONS, POST } from "@/app/api/v1/responses/input_tokens/route.js";
import { consume, rateLimitKey, RATE_LIMIT_BURST, RATE_LIMIT_RPM, resetRateLimiter } from "@/lib/rateLimit/v1Limiter.js";
import { isModelLockActive } from "open-sse/services/accountFallback.js";
import { FETCH_CONNECT_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";

const model = "gpt-6.2-sol";
const endpoint = "https://api.openai.com/v1/responses/input_tokens";
const key = "client-fixture";
const secret = /synthetic-|client-fixture|fixture-private|foreign\.invalid|secret-account/;
const simple = { model, input: "hello" };
const counted = (n = 17) => ({ object: "response.input_tokens", input_tokens: n });
const account = id => ({ id, provider: "openai", authType: "apikey", isActive: true, apiKey: `synthetic-${id}`,
  name: "secret-account", testStatus: "active", credentialEpoch: "original", providerSpecificData: {} });

function request(body = simple, headers, signal) {
  return new Request("https://router.invalid/v1/responses/input_tokens?key=ignored&model=other", {
    method: "POST", signal,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, ...headers },
    body: typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "NO_PROXY", "no_proxy"]) vi.stubEnv(name, "");
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date("2026-12-28T12:00:00Z"));
  resetRateLimiter();
  state.rows = [account("a"), account("b")];
  state.settings = { fallbackStrategy: "fill-first", quotaAwareSelection: false };
  state.revision++;
  state.current.mockReturnValue(true);
  state.validate.mockImplementation(async value => value === key);
  state.disabled.mockResolvedValue({});
  state.aliases.mockResolvedValue({ saved: `openai/${model}`, subscription: `cx/${model}`, retired: "openai/gpt-4-turbo" });
  state.select.mockImplementation(async ({ provider, isActive }, snapshot) => {
    snapshot.importRevision = state.revision;
    snapshot.isCurrent = state.current;
    return state.rows.filter(row => row.provider === provider && row.isActive === isActive);
  });
  state.reload.mockImplementation(async id => ({ ...state.rows.find(row => row.id === id), _writeFence: { importRevision: state.revision } }));
  state.update.mockImplementation(async (id, patch, { resolveHealth }) => {
    const index = state.rows.findIndex(row => row.id === id);
    const update = resolveHealth(state.rows[index], patch);
    if (!update) return null;
    return state.rows[index] = { ...state.rows[index], ...update };
  });
  state.upstream.mockRejectedValue(new Error("Unexpected outbound request"));
  vi.stubGlobal("fetch", state.upstream);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetRateLimiter();
  expect(state.chat).not.toHaveBeenCalled();
  expect(state.enqueue).not.toHaveBeenCalled();
});

describe("POST /v1/responses/input_tokens", () => {
  it("forwards inline text, explicit cache boundaries and local function schemas to the registered tokenizer only", async () => {
    const payload = {
      model: "saved", instructions: "Use the reference", input: [
        { role: "developer", type: "message", content: [{ type: "input_text", text: "guide", prompt_cache_breakpoint: { mode: "explicit", ttl: "12h" } }] },
        { role: "assistant", phase: "commentary", content: "context" }, { role: "user", content: "東京" },
      ],
      tools: [{ type: "function", name: "read", strict: false, description: "Read", parameters: { type: "object",
        $defs: { Path: { type: "string" } }, properties: { file_id: { $ref: "#/$defs/Path" }, model: { type: "number" } } } }],
      tool_choice: { type: "function", name: "read" }, parallel_tool_calls: false,
    };
    state.upstream.mockResolvedValueOnce(Response.json(counted(0), { headers: { "x-provider": "private", "Set-Cookie": "private" } }));
    const response = await POST(request(gzipSync(JSON.stringify(payload)), { "Content-Encoding": "gzip", "x-connection-id": "b",
      "OpenAI-Project": "fixture-private", "X-Relay-Target": "https://foreign.invalid", "X-HTTP-Method-Override": "GET" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(counted(0));
    expect(response.headers.get("x-kitsune-router-token-count")).toBe("upstream");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-ratelimit-remaining")).toBe(String(RATE_LIMIT_RPM - 1));
    expect(response.headers.has("x-provider")).toBe(false);
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(state.upstream).toHaveBeenCalledOnce();
    const [[url, init]] = state.upstream.mock.calls;
    expect(url).toBe(endpoint);
    expect(init).toMatchObject({ method: "POST", redirect: "manual", headers: { Authorization: "Bearer synthetic-b" } });
    expect(JSON.stringify(init.headers)).not.toMatch(/client-fixture|fixture-private|foreign\.invalid|override|content-encoding/i);
    expect(JSON.parse(init.body)).toEqual({ ...payload, model });
    expect(state.update).not.toHaveBeenCalled();
  });

  it("keeps preflight, failed authentication and exhausted client budgets ahead of body reads", async () => {
    const preflight = OPTIONS();
    expect(preflight.headers.get("access-control-allow-methods")).toBe("POST, OPTIONS");
    expect(preflight.headers.has("x-ratelimit-remaining")).toBe(false);
    const invalid = request("{", { Authorization: "Bearer unknown" });
    expect((await POST(invalid)).status).toBe(401);
    expect(invalid.bodyUsed).toBe(false);
    for (let i = 0; i < RATE_LIMIT_BURST; i++) consume(rateLimitKey(key));
    const denied = request("{");
    const limited = await POST(denied);
    expect(limited.status).toBe(429);
    expect(limited.headers.has("Retry-After")).toBe(true);
    expect(denied.bodyUsed).toBe(false);
    expect(state.select).not.toHaveBeenCalled();
    expect(state.upstream).not.toHaveBeenCalled();
  });

  it.each([
    ["invalid JSON", "{"], ["array", []], ["missing model", { input: "hi" }], ["missing input", { model }],
    ["empty item list", { ...simple, input: [] }], ["conversation", { ...simple, conversation: { id: "c" } }],
    ["previous response", { ...simple, previous_response_id: "resp_1" }], ["generation", { ...simple, max_output_tokens: 1 }],
    ["stream", { ...simple, stream: false }], ["stored prompt", { ...simple, prompt: { id: "p" } }],
    ["stored item", { ...simple, input: [{ type: "item_reference", id: "i" }] }],
    ["hidden message id", { ...simple, input: [{ type: "message", role: "user", id: "i", content: "test" }] }],
    ["file alongside text", { ...simple, input: [{ role: "user", content: [{ type: "input_text", text: "test", file_id: "file" }] }] }],
    ["remote image", { ...simple, input: [{ role: "user", content: [{ type: "input_image", image_url: "https://foreign.invalid" }] }] }],
    ["cache TTL", { ...simple, input: [{ role: "user", content: [{ type: "input_text", text: "x", prompt_cache_breakpoint: { mode: "explicit", ttl: "5m" } }] }] }],
    ["hosted tools", { ...simple, tools: [{ type: "file_search", vector_store_ids: ["vs"] }] }],
    ["remote schema", { ...simple, tools: [{ type: "function", name: "read", parameters: { items: { $ref: "https://foreign.invalid" } } }] }],
    ["named undeclared tool", { ...simple, tool_choice: { type: "function", name: "read" } }],
    ["model proxy", { ...simple, base_url: "https://foreign.invalid" }],
  ])("rejects %s before provider credentials", async (_, body) => {
    const response = await POST(request(body));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { type: "invalid_request_error", request_id: response.headers.get("x-request-id") } });
    expect(state.select).not.toHaveBeenCalled();
    expect(state.upstream).not.toHaveBeenCalled();
  });

  it.each([
    ["subscription", 404], ["panel", 404], ["openai-compatible-proxy/gpt-5.5", 404], ["cx/gpt-6.2-sol", 404],
    ["openai/unknown", 404], ["openai/gpt-6.2-sol(high)", 404], ["openai/gpt-audio-1.5", 404],
    ["openai/text-embedding-3-small", 404], ["retired", 410],
  ])("rejects unsupported or retired model %s before account reads", async (route, status) => {
    const response = await POST(request({ ...simple, model: route }));
    expect(response.status).toBe(status);
    expect(state.select).not.toHaveBeenCalled();
    expect(state.upstream).not.toHaveBeenCalled();
  });

  it("fails closed for wildcard, alias-resolved and unreadable disabled policies", async () => {
    state.disabled.mockResolvedValueOnce({ openai: ["*"] }).mockResolvedValueOnce({ openai: [model] })
      .mockRejectedValueOnce(new Error("fixture-private database"));
    for (const expected of [403, 403, 503]) {
      const response = await POST(request({ ...simple, model: "saved" }));
      expect(response.status).toBe(expected);
      expect(await response.text()).not.toMatch(secret);
    }
    expect(state.select).not.toHaveBeenCalled();
    expect(state.upstream).not.toHaveBeenCalled();
  });

  it("skips ineligible and superseded reservations before a single send with a second credential", async () => {
    state.rows.unshift({ ...account("oauth"), authType: "oauth" }, { ...account("held"), testStatus: "restricted" },
      { ...account("off"), providerSpecificData: { enabledModels: ["gpt-5.5"] } });
    state.current.mockReturnValueOnce(false);
    state.reload.mockResolvedValueOnce({ ...account("a"), credentialEpoch: "replaced", _writeFence: { importRevision: state.revision } });
    state.upstream.mockResolvedValueOnce(Response.json(counted()));
    const response = await POST(request({ ...simple, model: `openai/${model}` }));
    expect(await response.json()).toEqual(counted());
    expect(state.upstream).toHaveBeenCalledOnce();
    expect(state.upstream.mock.calls[0][1].headers.Authorization).toBe("Bearer synthetic-b");
    expect(response.headers.get("x-ratelimit-remaining")).toBe(String(RATE_LIMIT_RPM - 1));
  });

  it.each([
    { testStatus: "needs_reauth" }, { providerAccessFailure: "credential_revoked" }, { authType: "oauth" }, { isActive: false },
    { apiKey: "bad key" }, { providerSpecificData: { enabledModels: ["gpt-5.4-mini"] } }, { providerSpecificData: { prefix: "blocked" } },
    { providerSpecificData: { baseUrl: "https://foreign.invalid/v1" } }, { pausedUntil: "2099-01-01T00:00:00Z" },
  ])("does not borrow another key when a pin loses eligibility %#", async overrides => {
    state.rows[0] = { ...state.rows[0], ...overrides };
    state.disabled.mockResolvedValue({ blocked: [model] });
    expect((await POST(request(simple, { "x-connection-id": "a" }))).status).toBe(503);
    expect(state.upstream).not.toHaveBeenCalled();
  });

  it("rechecks alias, disable policy and attempt window after selection", async () => {
    state.aliases.mockResolvedValueOnce({ saved: `openai/${model}` }).mockResolvedValueOnce({ saved: `cx/${model}` });
    expect((await POST(request({ ...simple, model: "saved" }))).status).toBe(503);
    state.disabled.mockResolvedValueOnce({}).mockResolvedValueOnce({ openai: [model] });
    expect((await POST(request())).status).toBe(403);
    state.settings.providerAttemptBudget = { openai: { maxWindowMs: 1000 } };
    state.current.mockImplementationOnce(() => { vi.advanceTimersByTime(1001); return true; });
    expect((await POST(request())).status).toBe(503);
    expect(state.upstream).not.toHaveBeenCalled();
  });

  it("does not reuse a candidate ID after an import while waiting for selection", async () => {
    state.select.mockImplementationOnce(async (_filter, snapshot) => {
      snapshot.importRevision = state.revision++;
      return state.rows;
    });
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect(state.upstream).not.toHaveBeenCalled();
  });

  it("blocks a pinned key revoked while the final disabled-model check is pending", async () => {
    state.disabled.mockResolvedValueOnce({}).mockImplementationOnce(async () => {
      state.current.mockReturnValue(false);
      return {};
    });
    const response = await POST(request(simple, { "x-connection-id": "a" }));
    expect(response.status).toBe(503);
    expect(state.upstream).not.toHaveBeenCalled();
  });

  it.each([[429, 429], [undefined, 503]])("honors model locks with or without explicit quota evidence (%s)", async (errorCode, status) => {
    state.rows[0][`modelLock_${model}`] = new Date(Date.now() + 30000).toISOString();
    state.rows[0].errorCode = errorCode;
    const response = await POST(request(simple, { "x-connection-id": "a" }));
    expect(response.status).toBe(status);
    expect(Number(response.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(state.upstream).not.toHaveBeenCalled();
  });

  it("does not bypass required account egress or follow a redirect", async () => {
    state.rows[0].providerSpecificData.strictProxy = true;
    expect((await POST(request())).status).toBe(502);
    expect(state.upstream).not.toHaveBeenCalled();
    state.rows[0].providerSpecificData = {};
    state.upstream.mockResolvedValueOnce(new Response(null, { status: 307, headers: { Location: "https://foreign.invalid" } }));
    const response = await POST(request());
    expect(response.status).toBe(502);
    expect(await response.text()).not.toMatch(secret);
    expect(state.upstream).toHaveBeenCalledOnce();
    expect(state.update).not.toHaveBeenCalled();
  });

  it.each([
    ["generation response", { object: "response", usage: { input_tokens: 9 } }], ["wrong discriminator", { ...counted(), object: "response" }],
    ["in-band error", { ...counted(), error: { message: "fixture-private" } }], ["ambiguous usage", { ...counted(), output: [] }],
    ["missing", { object: "response.input_tokens" }], ["null", counted(null)], ["string", counted("1")],
    ["negative", counted(-1)], ["fraction", counted(1.5)], ["unsafe integer", counted(2 ** 53)],
  ])("never fabricates a count or retries for a %s result", async (_, value) => {
    state.upstream.mockResolvedValueOnce(Response.json(value));
    const response = await POST(request());
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.text()).not.toMatch(secret);
    expect(state.update).not.toHaveBeenCalled();
    expect(state.upstream).toHaveBeenCalledOnce();
  });

  it.each([
    ["partial", () => Response.json(counted(), { status: 206 })],
    ["truncated", () => Response.json(counted(), { headers: { "content-length": "5000" } })],
    ["oversize", () => new Response(JSON.stringify(counted()) + " ".repeat(8192), { headers: { "content-type": "application/json" } })],
    ["invalid UTF-8", () => new Response(new Uint8Array([0xff]), { headers: { "content-type": "application/json" } })],
    ["bad type", () => new Response(JSON.stringify(counted()), { headers: { "content-type": "text/html" } })],
    ["network loss", () => Promise.reject(new Error("fixture-private connection"))],
  ])("rejects %s without replaying or changing inference state", async (_, fixture) => {
    state.upstream.mockImplementationOnce(fixture);
    const response = await POST(request());
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.text()).not.toMatch(secret);
    expect(state.update).not.toHaveBeenCalled();
    expect(state.upstream).toHaveBeenCalledOnce();
  });

  it.each([400, 403, 404, 422, 429, 501, 503])("keeps HTTP %i failures private and neutral to account selection", async status => {
    state.upstream.mockResolvedValueOnce(Response.json({ error: { message: "fixture-private synthetic-a secret-account" } },
      { status, headers: { "x-should-retry": "false", "Retry-After": "30" } }));
    const response = await POST(request());
    expect(response.status).toBe(status);
    expect(response.headers.get("x-should-retry")).toBe("false");
    if (status === 429 || status === 503) expect(response.headers.get("Retry-After")).toBe("30");
    expect(await response.text()).not.toMatch(secret);
    expect(state.upstream).toHaveBeenCalledOnce();
    expect(state.update).not.toHaveBeenCalled();
  });

  it.each([
    { error: { code: "rate_limit_exceeded", type: "invalid_request_error" } },
    { error: { code: "rate_limit_exceeded", param: "input" } },
    { error: { code: "rate_limit_exceeded" }, usage: { input_tokens: 1 } },
  ])("rejects conflicting throttle evidence without writing account state %#", async body => {
    state.upstream.mockResolvedValueOnce(Response.json(body, { status: 429, headers: { "Retry-After": "30" } }));
    const response = await POST(request());
    expect(response.status).toBe(429);
    expect(state.update).not.toHaveBeenCalled();
    expect(state.upstream).toHaveBeenCalledOnce();
  });

  it("applies a complete throttle only to this tokenizer and leaves inference available", async () => {
    const diagnostics = captureExpectedDiagnostics();
    diagnostics.expectError(expect.stringContaining("openai [429]: Rate limit exceeded"));
    state.upstream.mockResolvedValueOnce(Response.json({ error: { code: "rate_limit_exceeded", message: "fixture-private" } },
      { status: 429, headers: { "Retry-After": "30" } }));
    const pinned = () => request(simple, { "x-connection-id": "a" });
    expect((await POST(pinned())).status).toBe(429);
    expect((await POST(pinned())).status).toBe(429);
    expect(state.upstream).toHaveBeenCalledOnce();
    expect(state.update).toHaveBeenCalledOnce();
    expect(isModelLockActive(state.rows[0], model)).toBe(false);
    expect(state.rows[0].lastError).not.toMatch(secret);
    diagnostics.verify();
  });

  it.each(["validate", "disabled", "select", "upstream"])("stops waiting on %s as soon as the caller leaves", async stage => {
    const gate = Promise.withResolvers(), started = Promise.withResolvers();
    const caller = new AbortController();
    state[stage].mockImplementationOnce(() => { started.resolve(); return gate.promise; });
    const pending = POST(request(simple, {}, caller.signal));
    await started.promise;
    caller.abort(new Error("fixture-private"));
    try {
      const response = await pending;
      expect(response.status).toBe(499);
      expect(response.headers.get("x-should-retry")).toBe("false");
      expect(await response.text()).not.toMatch(secret);
    } finally { gate.resolve(stage === "upstream" ? Response.json(counted()) : true); }
    expect(state.upstream).toHaveBeenCalledTimes(stage === "upstream" ? 1 : 0);
    expect(state.update).not.toHaveBeenCalled();
  });

  it("cancels a pending bounded body read, even if upstream cleanup stalls", async () => {
    const caller = new AbortController();
    const cancel = vi.fn(() => new Promise(() => {}));
    state.upstream.mockResolvedValueOnce(new Response(new ReadableStream({
      pull() { caller.abort(new Error("fixture-private")); }, cancel,
    }, { highWaterMark: 0 }), { headers: { "content-type": "application/json" } }));
    const response = await POST(request(simple, {}, caller.signal));
    expect(response.status).toBe(499);
    expect(cancel).toHaveBeenCalledOnce();
    expect(state.upstream).toHaveBeenCalledOnce();
    expect(state.update).not.toHaveBeenCalled();
  });

  it("bounds an unresponsive send and cleans up a late body without retry", async () => {
    const gate = Promise.withResolvers(), started = Promise.withResolvers();
    state.upstream.mockImplementationOnce(() => { started.resolve(); return gate.promise; });
    const pending = POST(request());
    await started.promise;
    await vi.advanceTimersByTimeAsync(FETCH_CONNECT_TIMEOUT_MS + 1);
    const response = await pending;
    expect(response.status).toBe(504);
    expect(response.headers.get("x-should-retry")).toBe("false");
    const cancelled = Promise.withResolvers();
    gate.resolve(new Response(new ReadableStream({ cancel() { cancelled.resolve(); } })));
    await cancelled.promise;
    expect(state.upstream).toHaveBeenCalledOnce();
    expect(state.update).not.toHaveBeenCalled();
  });
});
