import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import { fetch as socketFetch } from "undici/index.js";

const mocks = vi.hoisted(() => ({
  getProviderCredentials: vi.fn(),
  markAccountUnavailable: vi.fn(),
  clearAccountError: vi.fn(),
  getSettings: vi.fn(),
  getCombos: vi.fn(),
  updateProviderConnection: vi.fn(),
  logWarn: vi.fn(), record: vi.fn(),
}));
vi.mock("@/lib/usageDb.js", () => ({ enqueueRequestUsage: mocks.record }));
vi.mock("@/sse/services/auth.js", () => ({
  getProviderCredentials: mocks.getProviderCredentials,
  markAccountUnavailable: mocks.markAccountUnavailable,
  clearAccountError: mocks.clearAccountError,
  extractApiKey: () => null,
  isValidApiKey: async () => true,
}));
vi.mock("@/lib/localDb", () => ({
  getSettings: mocks.getSettings,
  getCombos: mocks.getCombos,
  updateProviderConnection: mocks.updateProviderConnection,
  isApiKeyRequired: () => false,
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({
  checkAndRefreshToken: async (_provider, credentials) => credentials,
  updateProviderCredentials: vi.fn(),
}));
vi.mock("@/sse/utils/logger.js", () => ({
  request: vi.fn(), info: vi.fn(), debug: vi.fn(), warn: mocks.logWarn, error: vi.fn(), maskKey: () => "fixture",
}));

import { handleSearch } from "@/sse/handlers/search.js";

import { removeConnection } from "open-sse/services/projectId.js";
import { clearGoogleOAuthModelsCache } from "open-sse/services/googleOAuthModels.js";
const wire = [];
let server;
let origin;
function request(body) {
  return new Request("http://localhost/v1/search", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: "fixture query", ...body }),
  });
}

beforeAll(async () => {
  server = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    if (req.url.endsWith(":loadCodeAssist")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({currentTier:{id:"active"},cloudaicompanionProject:"fixture-project"}));
      return;
    }
    if (req.url.endsWith(":fetchAvailableModels")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({models:{"gemini-2.5-flash":{}, "gemini-3.8-flash-medium":{},
        "gemini-pro-agent":{}, "fixture-ag-not-found":{}, "fixture-ag-denied":{},
        "fixture-ag-policy":{}, "fixture-ag-client":{}}}));
      return;
    }
    wire.push({ path: req.url, body, target: req.headers["x-fixture-target"] });
    if (body.model === "fixture-ag-policy" || body.model === "fixture-ag-client") {
      const denied = body.model === "fixture-ag-policy";
      res.writeHead(body.request.contents[0].parts[0].text === "in-band" ? 200 : 403, { "Content-Type": "application/json" });
      res.end(JSON.stringify([{ error: {
        code: 403, status: "PERMISSION_DENIED", message: "private upstream denial",
        details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", domain: "cloudcode-pa.googleapis.com",
          reason: denied ? "WORKSPACE_TOS_VIOLATION_CONTACT_SUPPORT" : "UNSUPPORTED_CLIENT" }],
      } }]));
      return;
    }
    if (body.model === "fixture-ag-denied") {
      res.writeHead(403);
      res.end("private denial");
      return;
    }
    const model = /\/models\/([^:]+):generateContent/.exec(req.url)?.[1] || body.model;
    if (model === "fixture-paid-rejection") {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "temporarily unavailable" },
        usageMetadata: { promptTokenCount: 8, cachedContentTokenCount: 2, thoughtsTokenCount: 3, candidatesTokenCount: 1, totalTokenCount: 12 } }));
      return;
    }

    const invalidModel = ["gemini", "antigravity", "ag", "fixture-invalid-model"].includes(model);
    if (model === "fixture-ag-not-found") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Requested entity was not found." } }));
      return;
    }
    res.writeHead(invalidModel ? 404 : 200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(invalidModel ? {
      error: { message: `models/${model} is not found for API version v1beta` },
    } : {
      candidates: [{ content: { parts: [{ text: "Grounded fixture answer" }] },
        groundingMetadata: { groundingChunks: [{ web: { uri: "https://example.com/fixture", title: "Fixture source" } }] } }],
      usageMetadata: { totalTokenCount: 12 },
    }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});
beforeEach(() => {
  // The terminal fetch is deliberately redirected to this loopback fixture.
  // Host proxy settings would otherwise attach a real proxy dispatcher before
  // the redirect, defeating the fixture and changing the error under test.
  for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "NO_PROXY", "no_proxy"]) {
    vi.stubEnv(name, "");
  }
  vi.clearAllMocks();
  wire.length = 0;
  mocks.getSettings.mockResolvedValue({});
  mocks.record.mockResolvedValue({ accepted: true });
  mocks.getCombos.mockResolvedValue([]);
  mocks.getProviderCredentials.mockImplementation(async (_provider, excluded) => excluded.size ? null : {
    apiKey: "fixture-not-a-secret", accessToken: "fixture-not-a-secret", projectId: "fixture-project",
    connectionId: "fixture-connection", connectionName: "fixture-account",
  });
  mocks.markAccountUnavailable.mockResolvedValue({ shouldFallback: true });
  vi.stubGlobal("fetch", vi.fn((url, init) => {
    // Exercise real HTTP serialization without ever contacting an upstream account.
    expect(init.dispatcher, "fixture requests must not use a host proxy dispatcher").toBeUndefined();
    const target = new URL(url);
    return socketFetch(origin + target.pathname + target.search, {
      ...init, headers: { ...init.headers, "x-fixture-target": target.origin },
    });
  }));
});
afterEach(() => {
  removeConnection("fixture-connection");
  clearGoogleOAuthModelsCache();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("search selector reaches the final upstream wire", () => {

  it("records a grounded aggregate without inventing costs, splits or repeating a charged search", async () => {
    const response = await handleSearch(request({ model: "gemini" }));
    expect(response.status).toBe(200);
    expect((await response.json()).usage).toEqual({ queries_used: 1, search_cost_usd: null, llm_tokens: 12 });
    expect(mocks.record).toHaveBeenCalledOnce();
    const entry = mocks.record.mock.calls[0][0];
    expect(entry).toMatchObject({ provider: "gemini", endpoint: "/v1/search", status: "ok", connectionId: "fixture-connection" });
    expect(entry.tokens).toEqual({ total_tokens: 12, token_counts_partial: true });
    expect(JSON.stringify(entry)).not.toContain("fixture query");
  });

  it("vetoes fallback for a metered failure and for an unacknowledged search receipt", async () => {
    mocks.getCombos.mockResolvedValue([{ name: "metered", models: ["gemini/fixture-paid-rejection", "gemini"] }]);
    const response = await handleSearch(request({ model: "metered" }));
    expect(response.status).toBe(503);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(wire).toHaveLength(1);
    expect(mocks.record).toHaveBeenCalledOnce();
    expect(mocks.record.mock.calls[0][0]).toMatchObject({ status: "error", tokens: { total_tokens: 12, prompt_tokens: 8,
      completion_tokens: 4, cached_tokens: 2, reasoning_tokens: 3 } });
    mocks.record.mockResolvedValueOnce({ accepted: false });
    const rejected = await handleSearch(request({ model: "gemini" }));
    expect(rejected.status).toBe(503);
    expect((await rejected.json()).error.code).toBe("usage_acceptance_failed");
    expect(wire).toHaveLength(2);
    expect(mocks.markAccountUnavailable).not.toHaveBeenCalled();
    expect(mocks.clearAccountError).not.toHaveBeenCalled();
  });
  it.each([{ model: "minimax/search" }, { provider: "minimax", model: "MiniMax-M4" }])(
    "rejects the retired MiniMax search adapter before credential selection for %j", async selector => {
      const response = await handleSearch(request(selector));
      expect(response.status).toBe(400);
      expect(mocks.logWarn).toHaveBeenCalledWith("SEARCH", "Provider does not support web search", { provider: "minimax" });
      expect(mocks.getProviderCredentials).not.toHaveBeenCalled();
      expect(wire).toHaveLength(0);
    },
  );
  it("uses the grounding default when model is the bare Gemini provider selector", async () => {
    const response = await handleSearch(request({ model: "gemini" }));
    expect(response.status).toBe(200);
    expect(wire).toHaveLength(1);
    expect(wire[0].path).toBe("/v1beta/models/gemini-3.8-flash:generateContent");
    expect(mocks.markAccountUnavailable).not.toHaveBeenCalled();
    expect((await response.json()).results[0].url).toBe("https://example.com/fixture");
  });

  it("keeps the existing provider-only request default", async () => {
    const response = await handleSearch(request({ provider: "gemini" }));
    expect(response.status).toBe(200);
    expect(wire[0].path).toBe("/v1beta/models/gemini-3.8-flash:generateContent");
  });

  it("treats duplicate provider/model selectors as a default-model request", async () => {
    const response = await handleSearch(request({ provider: "gemini", model: "gemini" }));
    expect(response.status).toBe(200);
    expect(wire[0].path).toBe("/v1beta/models/gemini-3.8-flash:generateContent");
    expect(mocks.markAccountUnavailable).not.toHaveBeenCalled();
  });

  it("preserves an explicit separate Gemini grounding model", async () => {
    const response = await handleSearch(request({ provider: "gemini", model: "gemini-3.8-flash" }));
    expect(response.status).toBe(200);
    expect(wire[0].path).toBe("/v1beta/models/gemini-3.8-flash:generateContent");
  });

  it("uses the dedicated Antigravity search host and keeps its grounded-search model", async () => {
    const response = await handleSearch(request({ model: "antigravity" }));
    expect(response.status).toBe(200);
    expect(wire[0].target).toBe("https://daily-cloudcode-pa.sandbox.googleapis.com");
    expect(wire[0].body.model).toBe("gemini-2.5-flash");
    expect(wire[0].body.request.tools).toEqual([{ googleSearch: {} }]);
  });

  it("maps an Antigravity public model to its exact wire ID and native thinking level", async () => {
    const response = await handleSearch(request({ model: "ag/gemini-3.8-flash" }));
    expect(response.status).toBe(200);
    expect(wire[0].body.model).toBe("gemini-3.8-flash-medium");
    expect(wire[0].body.request.generationConfig.thinkingConfig.thinkingLevel).toBe("medium");
    expect(wire[0].body.request.tools).toEqual([{ googleSearch: {} }]);
    expect((await response.json()).answer.model).toBe("gemini-3.8-flash");
  });

  it("includes Antigravity request and session IDs without an unsupported requestType", async () => {
    const response = await handleSearch(request({ model: "ag/gemini-pro-agent" }));
    expect(response.status).toBe(200);
    expect(wire[0].body.requestId).toMatch(/^agent\/[0-9a-f-]{36}\/\d+\/[0-9a-f-]{36}\/1$/);
    expect(wire[0].body.request.sessionId).toEqual(expect.any(String));
    expect(wire[0].body).not.toHaveProperty("requestType");
    expect(wire[0].body.request.tools).toEqual([{ googleSearch: {} }]);
  });

  it("preserves an explicit provider/model selector", async () => {
    const response = await handleSearch(request({ model: "gemini/gemini-3.8-flash" }));
    expect(response.status).toBe(200);
    expect(wire[0].path).toBe("/v1beta/models/gemini-3.8-flash:generateContent");
  });

  it("routes the advertised gemini/search service ID to the grounding default", async () => {
    const response = await handleSearch(request({ model: "gemini/search" }));
    expect(response.status).toBe(200);
    expect(wire[0].path).toBe("/v1beta/models/gemini-3.8-flash:generateContent");
  });

  it("rejects a non-string explicit upstream model before selecting any account", async () => {
    const response = await handleSearch(request({ provider: "gemini", model: { id: "gemini-3.8-flash" } }));
    expect(response.status).toBe(400);
    expect(wire).toHaveLength(0);
    expect(mocks.getProviderCredentials).not.toHaveBeenCalled();
  });

  it("rejects a malformed combo member without throwing or reaching the upstream", async () => {
    mocks.getCombos.mockResolvedValue([{ name: "fixture-search-combo", models: [17] }]);
    const response = await handleSearch(request({ model: "fixture-search-combo" }));
    expect(response.status).toBe(400);
    expect(wire).toHaveLength(0);
    expect(mocks.getProviderCredentials).not.toHaveBeenCalled();
  });

  it("returns a Gemini model-not-found error without locking or rotating healthy accounts", async () => {
    const response = await handleSearch(request({ provider: "gemini", model: "fixture-invalid-model" }));
    expect(response.status).toBe(404);
    expect(mocks.markAccountUnavailable).not.toHaveBeenCalled();
    expect(mocks.getProviderCredentials).toHaveBeenCalledTimes(1);
    expect(wire).toHaveLength(1);
    expect(mocks.logWarn).toHaveBeenCalledWith("SEARCH", expect.stringContaining("upstream error provider=gemini status=404"));
  });

  it("rejects a model outside this account catalog before sending the search", async () => {
    const response = await handleSearch(request({model:"ag/fixture-ag-absent"}));
    expect(response.status).toBe(403);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(wire).toHaveLength(0);
    expect(mocks.getProviderCredentials).toHaveBeenCalledTimes(1);
  });

  it("stops a combo on a non-JSON 403 and backs off only the denied model", async () => {
    mocks.getCombos.mockResolvedValue([{name:"blocked",models:["ag/fixture-ag-denied","gemini"]}]);
    const response = await handleSearch(request({model:"blocked"}));
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain("private denial");
    expect(mocks.getProviderCredentials).toHaveBeenCalledTimes(1);
    expect((await handleSearch(request({ model: "ag/fixture-ag-denied" }))).status).toBe(403);
    expect(wire).toHaveLength(1);
    expect(mocks.logWarn).toHaveBeenCalledWith("SEARCH", expect.any(String), expect.objectContaining({
      reason: "upstream_403", resetsAtMs: expect.any(Number),
    }));
    expect(JSON.stringify(mocks.logWarn.mock.calls)).not.toContain("private denial");
    expect((await handleSearch(request({ model: "antigravity" }))).status).toBe(200);
    expect(wire.map(entry => entry.body.model)).toEqual(["fixture-ag-denied", "gemini-2.5-flash"]);
    expect(mocks.markAccountUnavailable).not.toHaveBeenCalled();
  });

  it.each(["http", "in-band"])("keeps a typed %s policy denial credential-wide and terminal", async query => {
    mocks.getCombos.mockResolvedValue([{ name: "denied", models: ["ag/fixture-ag-policy", "gemini"] }]);
    const expected = { connection: { id: "fixture-connection", provider: "antigravity" }, importRevision: 42 };
    const selected = { apiKey: "unrelated", accessToken: "fixture-not-a-secret", projectId: "fixture-project",
      connectionId: "fixture-connection", connectionName: "fixture-account" };
    Object.defineProperty(selected, "_writeFence", { value: expected });
    mocks.getProviderCredentials.mockResolvedValueOnce(selected);
    mocks.updateProviderConnection.mockResolvedValueOnce(true);
    const original = request({ model: "denied", query });
    const response = await handleSearch(original);
    expect(response.status).toBe(403);
    expect(response.headers.get("x-should-retry")).toBe("false");
    const body = await response.json();
    expect(body.error.code).toBe("upstream_account_policy_denied");
    expect(JSON.stringify(body)).not.toContain("private upstream denial");
    expect(mocks.updateProviderConnection).toHaveBeenCalledExactlyOnceWith("fixture-connection", expect.objectContaining({
      providerAccessFailure: "WORKSPACE_TOS_VIOLATION_CONTACT_SUPPORT", isActive: false, testStatus: "restricted",
    }), expect.objectContaining({ expected: { ...expected, signal: original.signal } }));
    expect(selected.apiKey).toBe("unrelated");
    expect((await handleSearch(request({ model: "ag/gemini-pro-agent" }))).status).toBe(403);
    expect(wire).toHaveLength(1);
    expect(mocks.markAccountUnavailable).not.toHaveBeenCalled();
  });

  it.each(["http", "in-band"])("does not cache a request-only %s client refusal", async query => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await handleSearch(request({ model: "ag/fixture-ag-client", query }));
      expect(response.status).toBe(403);
      expect(response.headers.get("x-should-retry")).toBe("false");
    }
    expect(wire).toHaveLength(2);
    expect(mocks.markAccountUnavailable).not.toHaveBeenCalled();
  });

  it("never probes other projects after an ambiguous Antigravity 404", async () => {
    const response = await handleSearch(request({ model: "ag/fixture-ag-not-found" }));
    expect(response.status).toBe(404);
    expect(wire).toHaveLength(1);
    expect(mocks.getProviderCredentials).toHaveBeenCalledTimes(1);
    expect(mocks.markAccountUnavailable).not.toHaveBeenCalled();
    expect(response.headers.get("x-should-retry")).toBe("false");
  });

  it("clears only the successful search scope", async () => {
    const response = await handleSearch(request({ provider: "gemini" }));
    expect(response.status).toBe(200);
    expect(mocks.clearAccountError).toHaveBeenCalledWith(
      "fixture-connection", expect.any(Object), "websearch:gemini",
    );
  });

  it("uses each combo member rather than the original combo provider field", async () => {
    mocks.getCombos.mockResolvedValue([{ name: "fixture-search-combo", models: ["gemini"] }]);
    const response = await handleSearch(request({ provider: "fixture-search-combo" }));
    expect(response.status).toBe(200);
    expect(wire).toHaveLength(1);
    expect(wire[0].path).toBe("/v1beta/models/gemini-3.8-flash:generateContent");
  });

  it("uses a combo member model rather than leaking the original model selector", async () => {
    mocks.getCombos.mockResolvedValue([{ name: "fixture-search-combo", models: ["gemini/gemini-3.8-flash"] }]);
    const response = await handleSearch(request({ model: "fixture-search-combo" }));
    expect(response.status).toBe(200);
    expect(wire).toHaveLength(1);
    expect(wire[0].path).toBe("/v1beta/models/gemini-3.8-flash:generateContent");
  });
});

it("blocks Antigravity search before credential selection while preserving Gemini API search", async () => {
  vi.stubEnv("KITSUNE_OFFICIAL_AGENT_ONLY", "1");
  const response = await handleSearch(request({ model: "ag/gemini-pro-agent" }));
  expect(response.status).toBe(403);
  expect(response.headers.get("x-should-retry")).toBe("false");
  expect((await response.json()).error.code).toBe("official_agent_required");
  expect(mocks.getProviderCredentials).not.toHaveBeenCalled();
  expect(wire).toHaveLength(0);
  expect((await handleSearch(request({ model: "gemini" }))).status).toBe(200);
  expect(wire).toHaveLength(1);
});
