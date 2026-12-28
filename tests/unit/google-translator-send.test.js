import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { POST } from "../../src/app/api/translator/send/route.js";
import { removeConnection } from "../../open-sse/services/projectId.js";
import { clearGoogleOAuthModelsCache } from "../../open-sse/services/googleOAuthModels.js";

const io = vi.hoisted(() => ({
  read: vi.fn(), save: vi.fn(), settings: vi.fn(), resolve: vi.fn(), fetch: vi.fn(),
  execute: vi.fn(), refresh: vi.fn(), accept: vi.fn(),
}));
vi.mock("@/lib/usageDb.js", () => ({ enqueueRequestUsage: io.accept }));
vi.mock("@/lib/localDb.js", () => ({
  getProviderConnections: io.read, updateProviderConnection: io.save, getSettings: io.settings,
}));
vi.mock("@/lib/network/connectionProxy.js", () => ({ resolveConnectionProxyConfig: io.resolve }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.fetch }));
vi.mock("open-sse/index.js", () => ({
  getExecutor: () => ({ execute: io.execute, refreshCredentials: io.refresh }),
}));

const account = { id: "translator", accessToken: "fixture", providerSpecificData: { proxyPoolId: "pool" } };
const proxy = { proxyPoolId: "pool", connectionProxyEnabled: true, connectionProxyUrl: "http://proxy.invalid", strictProxy: true };
const verified = { currentTier: { id: "active" }, cloudaicompanionProject: "bound" };
const streamText = 'data: {"response":{"candidates":[{"finishReason":"STOP"}]}}\n\n';
const sse = text => new Response(text, { headers: { "Content-Type": "text/event-stream" } });
const send = (provider, body = { request: {} }, model = "m") => POST(new Request("http://localhost/api/translator/send", {
  method: "POST", body: JSON.stringify({ provider, model, body }),
}));

beforeEach(() => {
  vi.resetAllMocks();
  io.read.mockResolvedValue([account, { id: "other", accessToken: "other" }]);
  io.resolve.mockResolvedValue(proxy);
  io.settings.mockResolvedValue({});
  io.fetch.mockImplementation(async url => {
    if (url.endsWith(":loadCodeAssist")) return Response.json(verified);
    if (url.endsWith(":fetchAvailableModels")) return Response.json({ models: { m: {} } });
    throw new Error("unexpected request");
  });
  io.accept.mockResolvedValue({ accepted: true });
  io.execute.mockImplementation(async () => ({ response: sse(streamText) }));
  io.refresh.mockResolvedValue({ accessToken: "new" });
});
afterEach(() => {
  removeConnection(account.id);
  clearGoogleOAuthModelsCache();
});

for (const provider of ["antigravity", "gemini-cli"]) {
  describe(provider + " translator dispatch", () => {
    it("checks the tier and catalog with the same route, token and project", async () => {
      const response = await send(provider);
      expect(await response.text()).toBe(streamText);
      expect(io.resolve).toHaveBeenCalledWith(account.providerSpecificData);
      expect(io.fetch).toHaveBeenCalledTimes(2);
      const [url, init, policy] = io.fetch.mock.calls[0];
      expect(url).toContain(":loadCodeAssist");
      expect(init.headers.Authorization).toBe("Bearer fixture");
      expect(policy).toMatchObject(proxy);
      const [catalogUrl, catalogInit, catalogPolicy] = io.fetch.mock.calls[1];
      expect(catalogUrl).toContain(":fetchAvailableModels");
      expect(catalogInit).toMatchObject({ method: "POST", headers: { Authorization: "Bearer fixture" } });
      expect(JSON.parse(catalogInit.body)).toEqual({ project: "bound" });
      expect(catalogPolicy).toEqual(policy);
      expect(io.execute.mock.calls[0][0].proxyOptions).toBe(policy);
      expect(io.execute.mock.calls[0][0].credentials).toMatchObject({
        connectionId: "translator", accessToken: "fixture", projectId: "bound",
      });
      expect(io.save).not.toHaveBeenCalled();
    });

    it("checks operator policy for the underlying model and fails without executing", async () => {
      io.settings.mockResolvedValue({ providerStrategies: { [provider]: { tierRequirements: { m: ["other"] } } } });
      expect((await send(provider, {}, provider === "gemini-cli" ? "m(high)" : "m-1x1")).status).toBe(403);
      expect(io.fetch).toHaveBeenCalledTimes(1);
      expect(io.execute).not.toHaveBeenCalled();
    });

    it.each([
      [{ scope: "openid email" }, 403],
      [{ expiresAt: "2000-01-01T00:00:00Z" }, 401],
    ])("does not let diagnostic JSON override the selected grant %#", async (grant, status) => {
      io.read.mockResolvedValue([{ ...account, ...grant }]);
      const response = await send(provider, {
        scope: "https://www.googleapis.com/auth/cloud-platform", expiresAt: "2090-01-01T00:00:00Z",
        googleAccount: { scope: "https://www.googleapis.com/auth/cloud-platform" }, request: {},
      });
      expect(response.status).toBe(status);
      expect(io.fetch).not.toHaveBeenCalled();
      expect(io.execute).not.toHaveBeenCalled();
      expect(io.refresh).not.toHaveBeenCalled();
      expect(io.save).not.toHaveBeenCalled();
    });

    it("rejects edits and stale project bindings", async () => {
      expect((await send(provider, { model: "other" })).status).toBe(400);
      expect((await send(provider, { project: "other" })).status).toBe(400);
      io.read.mockResolvedValue([{ ...account, projectId: "other" }]);
      expect((await send(provider)).status).toBe(503);
      expect(io.execute).not.toHaveBeenCalled();
    });

    it("stops on a failed check without onboarding, alternate dispatch, refresh or sensitive data", async () => {
      io.fetch.mockResolvedValueOnce(new Response("private", { status: 403 }));
      const response = await send(provider);
      expect(response.status).toBe(403);
      expect(await response.text()).not.toContain("private");
      expect(io.fetch).toHaveBeenCalledTimes(1);
      expect(io.execute).not.toHaveBeenCalled();
      expect(io.refresh).not.toHaveBeenCalled();
    });

    it("never falls back to direct egress on a proxy setup failure", async () => {
      io.resolve.mockRejectedValueOnce(new Error("private proxy details"));
      const response = await send(provider);
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain("private");
      expect(io.fetch).not.toHaveBeenCalled();
      expect(io.execute).not.toHaveBeenCalled();
    });
  });
}

for (const provider of ["antigravity", "gemini-cli", "gemini"]) {
  it.each([401, 403])(provider + " never replays a rejected prompt on HTTP %s", async status => {
    io.execute.mockResolvedValueOnce({ response: new Response("private", { status }) });
    const response = await send(provider);
    expect(response.status).toBe(status);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.text()).not.toContain("private");
    if (provider !== "gemini" && status === 403) expect((await send(provider)).status).toBe(403);
    expect(io.execute).toHaveBeenCalledTimes(1);
    expect(io.fetch).toHaveBeenCalledTimes(provider === "gemini" ? 0 : 2);
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.save).not.toHaveBeenCalled();
  });
}

it.each([[{}, false, false], [{ stream: false }, true, false], [{ stream: true }, false, true]])(
  "uses the native stream control before the fallback envelope flag (%j, %s)", async (body, stream, requested) => {
    const response = await POST(new Request("http://localhost/api/translator/send", { method: "POST",
      body: JSON.stringify({ provider: "gemini-cli", model: "m", body, stream }) }));
    expect(response.status).toBe(200);
    expect(io.execute.mock.calls[0][0]).toMatchObject({ body, stream: requested });
    expect(io.execute.mock.calls[0][0].body).toEqual(body);
  });

it.each([{ model: "m?key=fixture" }, { stream: "false" }, { body: { stream: null } }, { provider: "sk-private-canary" }])(
  "rejects malformed diagnostic intent before reading an account %#", async patch => {
    const response = await POST(new Request("http://localhost/api/translator/send", { method: "POST",
      body: JSON.stringify({ provider: "openai", model: "m", body: {}, ...patch }) }));
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain("private-canary");
    expect(io.read).not.toHaveBeenCalled();
  });

it("preserves other providers' refresh and retry", async () => {
  io.read.mockResolvedValueOnce([account]).mockResolvedValue([{ ...account, accessToken: "new" }]);
  io.execute.mockResolvedValueOnce({ response: new Response(null, { status: 401 }) });
  expect((await send("openai")).status).toBe(200);
  expect(io.fetch).not.toHaveBeenCalled();
  expect(io.execute).toHaveBeenCalledTimes(2);
  expect(io.save).toHaveBeenCalledWith(account.id, { accessToken: "new" },
    expect.objectContaining({ expectedValues: expect.objectContaining({ accessToken: account.accessToken }) }));
  expect(io.execute.mock.calls[1][0].proxyOptions).toMatchObject(proxy);
});

it.each([
  [403, "private message"], [401, '{"usage":{"total_tokens":7},"message":"private"}'],
  [401, '{"error":"private"'], [401, "private".repeat(20000)],
])("never replays restricted or uncertain HTTP %i diagnostics", async (status, message) => {
  io.execute.mockResolvedValueOnce({ response: new Response(message, { status }) });
  const result = await send("openai");
  expect(result.status).toBe(status);
  expect(await result.text()).not.toContain("private");
  expect(io.execute).toHaveBeenCalledOnce();
  expect(io.refresh).not.toHaveBeenCalled();
});

it.each(["json", "sse"])("records a charged %s policy denial once and withholds private fields", async mode => {
  const active = { ...account, provider: "codex", isActive: true };
  io.read.mockImplementationOnce((_, snapshot) => { snapshot.importRevision = 42; return [active]; });
  const event = { type: "response.failed", response: { status: "failed",
    error: { code: "workspace_deactivated", message: "private-canary" }, usage: { input_tokens: 9, output_tokens: 2 } } };
  io.execute.mockResolvedValueOnce({ response: mode === "sse" ? sse(`data: ${JSON.stringify(event)}\n\n`) : Response.json(event) });
  const result = await send("codex");
  expect(result.status).toBe(403);
  expect(result.headers.get("x-should-retry")).toBe("false");
  expect(await result.text()).not.toContain("private-canary");
  expect(io.save).toHaveBeenCalledWith(account.id, expect.objectContaining({ testStatus: "restricted", isActive: false }), expect.anything());
  expect(io.accept).toHaveBeenCalledOnce();
  expect(io.accept.mock.calls[0][0]).toMatchObject({ status: "error", endpoint: "/api/translator/send", provider: "codex",
    tokens: { prompt_tokens: 9, completion_tokens: 2 } });
  expect(io.refresh).not.toHaveBeenCalled();
});

it("merges Messages usage before releasing a live diagnostic and surfaces failed acceptance", async () => {
  const events = [
    { type: "message_start", message: { usage: { input_tokens: 7, cache_read_input_tokens: 20 } } },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } }, { type: "message_stop" },
  ].map(item => `data: ${JSON.stringify(item)}\n\n`).join("");
  io.execute.mockImplementation(async () => ({ response: sse(events) }));
  expect(await (await send("claude")).text()).toBe(events);
  expect(io.accept).toHaveBeenCalledOnce();
  expect(io.accept.mock.calls[0][0]).toMatchObject({ tokens: { prompt_tokens: 27, completion_tokens: 3 }, status: "ok" });
  io.accept.mockResolvedValueOnce({ accepted: false });
  const failed = await send("claude");
  expect(failed.status).toBe(503);
  expect(failed.headers.get("x-should-retry")).toBe("false");
  expect(io.execute).toHaveBeenCalledTimes(2);
});

it("records observed tokens on a failed HTTP diagnostic without attempting a refresh", async () => {
  io.execute.mockResolvedValueOnce({ response: Response.json({ usage: { total_tokens: 32 }, error: { message: "expired" } }, { status: 401 }) });
  expect((await send("openai")).status).toBe(401);
  expect(io.accept).toHaveBeenCalledOnce();
  expect(io.accept.mock.calls[0][0].tokens).toMatchObject({ total_tokens: 32, token_counts_partial: true });
  expect(io.refresh).not.toHaveBeenCalled();
});

it.each([new Response("raw private-canary"), sse('data: {"choices":[{"delta":{"content":"private-canary"}}]}\n\n'),
  new Response("{}", { headers: { "content-length": "4194305" } })])("suppresses invalid or oversized provider data %#", async response => {
  io.execute.mockResolvedValueOnce({ response });
  const result = await send("openai");
  expect(result.status).toBe(502);
  expect(await result.text()).not.toContain("private-canary");
  expect(io.accept).not.toHaveBeenCalled();
});

it.each([{ modelLock___all: "2099-01-01T00:00:00Z" }, { modelLock_m: "2099-01-01T00:00:00Z" },
  { providerSpecificData: { enabledModels: ["codex/other"] } }])("honors account-level model restrictions %#", async patch => {
  io.read.mockResolvedValueOnce([{ ...account, provider: "codex", ...patch }]);
  expect((await send("codex")).status).toBe(409);
  expect(io.execute).not.toHaveBeenCalled();
});

it("blocks oversized diagnostics before reading credentials", async () => {
  const response = await send("openai", { prompt: "a".repeat(4 * 1024 * 1024) });
  expect(response.status).toBe(413);
  expect(io.read).not.toHaveBeenCalled();
});

describe("official Google clients in the packaged worker", () => {
  afterEach(() => vi.unstubAllEnvs());
  it.each(["ag", "gc", "antigravity", "gemini-cli", "Gemini-CLI"])("blocks %s before reading any account", async provider => {
    vi.stubEnv("KITSUNE_OFFICIAL_AGENT_ONLY", "1");
    const response = await send(provider);
    expect(response.status).toBe(403);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect((await response.json()).error.code).toBe("official_agent_required");
    expect(io.read).not.toHaveBeenCalled();
    expect(io.fetch).not.toHaveBeenCalled();
    expect(io.execute).not.toHaveBeenCalled();
  });
});
