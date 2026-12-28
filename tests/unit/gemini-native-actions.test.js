import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Exercise the actual HTTP handler, bounded decoder, limiter, account transport,
// Google protocol parsers and admission fences. Only the final fetch is synthetic.
const state = vi.hoisted(() => ({
  accounts: [], select: vi.fn(), revalidate: vi.fn(), fail: vi.fn(), clear: vi.fn(),
  disabled: vi.fn(), validate: vi.fn(), enqueue: vi.fn(), chat: vi.fn(), upstream: vi.fn(),
}));
vi.mock("@/lib/localDb", () => ({ getSettings: async () => ({ requireApiKey: true }), isApiKeyRequired: () => true }));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: state.disabled }));
vi.mock("@/sse/services/auth.js", () => ({
  getProviderCredentials: state.select, revalidateAccountAdmission: state.revalidate,
  markAccountUnavailable: state.fail, clearAccountError: state.clear, isValidApiKey: state.validate,
}));
vi.mock("@/lib/usageDb.js", () => ({ enqueueRequestUsage: state.enqueue }));
vi.mock("@/sse/handlers/chat.js", () => ({ handleChat: state.chat }));

import { OPTIONS, POST } from "@/app/api/v1beta/models/[...path]/route.js";
import { OPTIONS as listOptions } from "@/app/api/v1beta/models/route.js";
import { FETCH_CONNECT_TIMEOUT_MS, GEMINI_NATIVE_TTS_FETCH_TIMEOUT_MS, STREAM_STALL_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";
import { RATE_LIMIT_RPM, resetRateLimiter } from "@/lib/rateLimit/v1Limiter.js";

const model = "gemini-3.8-flash";
const embed = "gemini-embedding-2";
const speech = "gemini-3.8-flash-tts";
const countPath = `${model}:countTokens`;
const embedPath = `${embed}:embedContent`;
const batchPath = `${embed}:batchEmbedContents`;
const content = { parts: [{ text: "東京" }] };
const countRequest = { contents: [content] };
const usageMetadata = { promptTokenCount: 7, totalTokenCount: 7 };
const embedding = { values: [-0.5, 0, 0.3] };
const base = "https://generativelanguage.googleapis.com/v1beta/models/";

function account(connectionId, changes = {}) {
  const credentials = { authType: "apikey", apiKey: `synthetic-${connectionId}`, connectionId, providerSpecificData: {}, ...changes };
  return Object.defineProperty(credentials, "_healthWriteFence", { value: { id: connectionId } });
}

function dispatch(path, payload, { query = "", headers, signal } = {}) {
  const request = new Request(`https://router.test/v1beta/models/${path}${query}`, {
    method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": "caller-fixture", ...headers },
    body: typeof payload === "string" ? payload : JSON.stringify(payload), signal,
  });
  return POST(request, { params: Promise.resolve({ path: path.split("/") }) });
}

beforeEach(() => {
  for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "NO_PROXY", "no_proxy"]) vi.stubEnv(name, "");
  vi.resetAllMocks();
  resetRateLimiter();
  vi.stubGlobal("fetch", state.upstream);
  state.accounts = [account("native-key"), account("another-key")];
  state.select.mockImplementation(async (provider, excluded, _model, options) => {
    if (provider !== "gemini") throw new Error("Unexpected selection");
    return state.accounts.find(row => !excluded.has(row.connectionId)
      && (!options.requiredConnectionId || options.requiredConnectionId === row.connectionId));
  });
  state.disabled.mockResolvedValue({});
  state.validate.mockImplementation(async key => key === "caller-fixture");
  state.revalidate.mockResolvedValue(true);
  state.fail.mockResolvedValue({ shouldFallback: true });
  state.enqueue.mockResolvedValue({ accepted: true });
  state.upstream.mockRejectedValue(new Error("Unexpected outbound request"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetRateLimiter();
  expect(state.chat).not.toHaveBeenCalled();
});

describe("Google native action selection and wire authority", () => {
  it("counts an isolated tool response with media without injecting history, estimating usage or forwarding client authority", async () => {
    const request = { contents: [{ role: "user", parts: [
      { functionResponse: { name: "lookup", response: { model: "literal data", result: [1] } } },
      { inlineData: { mimeType: "image/png", data: "AAE=" } },
    ] }] };
    const result = { totalTokens: 17, cachedContentTokenCount: 5, promptTokensDetails: [{ modality: "IMAGE", tokenCount: 11 }] };
    state.upstream.mockResolvedValueOnce(Response.json(result, { headers: { "Set-Cookie": "private", "X-Provider": "hidden" } }));
    const response = await dispatch(`gemini/${countPath}`, request, {
      query: "?key=ignored&api_key=private&access_token=private&model=other&fields=error&callback=client&quotaUser=tenant",
      headers: { "X-Goog-User-Project": "foreign", "X-HTTP-Method-Override": "GET", "X-Relay-Target": "https://example.invalid" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(result);
    expect(response.headers.get("x-ratelimit-remaining")).toBe(String(RATE_LIMIT_RPM - 1));
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(response.headers.has("x-provider")).toBe(false);
    const [[url, init]] = state.upstream.mock.calls;
    expect(url).toBe(base + countPath);
    expect(init).toMatchObject({ method: "POST", redirect: "manual", headers: { "x-goog-api-key": "synthetic-native-key" } });
    expect(JSON.stringify(init.headers)).not.toMatch(/caller-fixture|foreign|example\.invalid|override|authorization/i);
    expect(JSON.parse(init.body)).toEqual(request);
    expect(state.upstream).toHaveBeenCalledOnce();
    expect(state.enqueue).not.toHaveBeenCalled();
    expect(state.clear).toHaveBeenCalledOnce();
  });

  it.each(["generateContentRequest", "generate_content_request"])("binds %s to the canonical path without a generation cap", async field => {
    const nested = { contents: [content], tools: [{ functionDeclarations: [{ name: "lookup" }] }], systemInstruction: content };
    state.upstream.mockResolvedValueOnce(Response.json({ totalTokens: 0 }));
    const response = await dispatch(`MODELS/${countPath}`, { model, [field]: { ...nested, model: `MoDeLs/${model}` } });
    expect(await response.json()).toEqual({ totalTokens: 0 });
    const [[url, init]] = state.upstream.mock.calls;
    expect(url).toBe(base + countPath);
    expect(JSON.parse(init.body)).toEqual({ [field]: { ...nested, model: `models/${model}` } });
  });

  it("fills a missing nested model and keeps tool arguments opaque", async () => {
    const nested = { contents: [{ parts: [{ functionCall: { name: "route", args: { model: "other" } } }] }] };
    state.upstream.mockResolvedValueOnce(Response.json({ total_tokens: 9 }));
    const response = await dispatch(countPath, { generateContentRequest: nested });
    expect(await response.json()).toEqual({ total_tokens: 9 });
    expect(JSON.parse(state.upstream.mock.calls[0][1].body)).toEqual({ generateContentRequest: { ...nested, model: `models/${model}` } });
  });

  it("preserves Developer API proto-name tool, safety and media fields in isolated token measurements", async () => {
    const request = { generate_content_request: {
      model: `models/gemini/${model}`,
      contents: [{ parts: [
        { text: null, functionCall: null, function_call: { name: "read", args: { model: "literal" } } },
        { function_response: { name: "read", response: { result: "ok" },
          parts: [{ inlineData: null, inline_data: { mime_type: "image/png", data: "YQ==" } }] } },
        { executable_code: { language: "PYTHON", code: "print(1)" } },
        { code_execution_result: { outcome: "OUTCOME_OK", output: "1" } },
      ] }],
      system_instruction: { role: "system", parts: [{ text: "Do not change me" }] },
      generation_config: { thinking_config: { thinking_level: "low" } },
      tools: [{ function_declarations: [{ name: "read", parameters: { type: "OBJECT" } }] }],
      tool_config: { function_calling_config: { mode: "AUTO" } },
      safety_settings: [{ category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_LOW_AND_ABOVE" }],
    } };
    const result = { total_tokens: 8, cached_content_token_count: 2,
      prompt_tokens_details: [{ modality: "TEXT", token_count: 7 }], cache_tokens_details: [{ modality: "TEXT", token_count: 2 }] };
    state.upstream.mockResolvedValueOnce(Response.json(result));
    const response = await dispatch(countPath, request);
    expect(await response.json()).toEqual(result);
    expect(JSON.parse(state.upstream.mock.calls[0][1].body)).toEqual({
      generate_content_request: { ...request.generate_content_request, model: `models/${model}` },
    });
    expect(state.enqueue).not.toHaveBeenCalled();
  });

  it("keeps server-side tool and function signatures on their original parts when counting partial history", async () => {
    const request = { contents: [{ role: "model", parts: [
      { toolCall: { id: "web", toolType: "GOOGLE_SEARCH_WEB", args: { queries: ["query"] } }, thoughtSignature: "c2VydmVy" },
      { functionCall: { id: "lookup", name: "read", args: {} } },
      { tool_response: { id: "web", tool_type: "GOOGLE_SEARCH_WEB", response: { results: [] } }, thought_signature: "cmVwbHk=" },
    ] }] };
    state.upstream.mockResolvedValueOnce(Response.json({ totalTokens: 37 }));
    expect(await (await dispatch(countPath, request)).json()).toEqual({ totalTokens: 37 });
    expect(JSON.parse(state.upstream.mock.calls[0][1].body)).toEqual(request);
    expect(state.enqueue).not.toHaveBeenCalled();
  });

  it("preserves single embedding options, native media and an exact input-only usage event", async () => {
    const item = { content: { parts: [{ inlineData: { mimeType: "image/png", data: "AAE=" } }, ...content.parts] },
      taskType: "RETRIEVAL_DOCUMENT", title: "document", outputDimensionality: 3 };
    const result = { embedding, usageMetadata };
    state.upstream.mockResolvedValueOnce(Response.json(result));
    const response = await dispatch(`gemini/${embedPath}`, item, { query: "?key=caller-fixture", headers: { "x-goog-api-key": "" } });
    expect(await response.json()).toEqual(result);
    const [[url, init]] = state.upstream.mock.calls;
    expect(url).toBe(base + embedPath);
    expect(JSON.parse(init.body)).toEqual({ ...item, model: `models/${embed}` });
    expect(state.enqueue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      eventId: expect.stringMatching(/^[0-9a-f-]{36}$/), timestamp: expect.any(String), provider: "gemini", model: embed,
      connectionId: "native-key", apiKey: "caller-fixture", endpoint: `/v1beta/models/gemini/${embedPath}`,
      tokens: expect.objectContaining({ prompt_tokens: 7, completion_tokens: 0, total_tokens: 7 }), status: "success",
    }));
  });

  it("binds every batch entry to one model and preserves input order and per-item dimensions through a strict relay", async () => {
    state.accounts[0].providerSpecificData = { strictProxy: true, vercelRelayUrl: "https://relay.test/forward" };
    const first = { content, output_dimensionality: 3, task_type: "RETRIEVAL_QUERY" };
    const second = { model: `gemini/${embed}`, content: { parts: [{ text: "second" }] }, outputDimensionality: 1 };
    const result = { embeddings: [embedding, { values: [0.25] }], usage_metadata: { prompt_token_count: 7, total_token_count: 7 } };
    state.upstream.mockResolvedValueOnce(Response.json(result));
    const response = await dispatch(batchPath, { requests: [first, second] });
    expect(await response.json()).toEqual(result);
    const [[url, init]] = state.upstream.mock.calls;
    expect(url).toBe("https://relay.test/forward");
    expect(init.headers.get("x-relay-target")).toBe("https://generativelanguage.googleapis.com");
    expect(init.headers.get("x-relay-path")).toBe(`/v1beta/models/${batchPath}`);
    expect(init.headers.get("x-goog-api-key")).toBe("synthetic-native-key");
    expect(JSON.parse(init.body)).toEqual({ requests: [first, second].map(item => ({ ...item, model: `models/${embed}` })) });
    expect(state.upstream).toHaveBeenCalledOnce();
    expect(state.enqueue).toHaveBeenCalledOnce();
    expect(state.enqueue.mock.calls[0][0].tokens.total_tokens).toBe(7);
  });

  it.each([
    ["other/" + countPath, countRequest, 400], ["projects/p/models/" + countPath, countRequest, 400],
    ["models/models/" + countPath, countRequest, 400], ["..:countTokens", countRequest, 400],
    [model + ":generateContent:countTokens", countRequest, 400], [model + "%2fother:countTokens", countRequest, 400],
    ["unregistered:countTokens", countRequest, 404], [model + ":embedContent", { content }, 404],
    [embed + ":embedText", { content }, 404], [embed + ":asyncBatchEmbedContents", {}, 404],
    [model + ":batchGenerateContent", { requests: [countRequest] }, 404],
    [model + ":generateContent", "{", 400], [model + ":generateContent", {}, 400],
    [model + ":generateContent", { contents: [{ parts: [] }] }, 400],
    [model + ":streamGenerateContent", { contents: [{ parts: [{ text: null, function_call: null }] }] }, 400],
    [`ag/${model}:generateContent`, { ...countRequest, system_instruction: { parts: [{}] } }, 400],
    [`ag/${model}:streamGenerateContent`, { ...countRequest, systemInstruction: { parts: [null] } }, 400],
    [countPath, [], 400], [countPath, "{", 400], [countPath, {}, 400], [countPath, { contents: [] }, 400],
    [countPath, { contents: [{ parts: [null] }] }, 400], [countPath, { ...countRequest, model: 7 }, 400],
    [countPath, { contents: [{ parts: [{ action: "generateContent" }] }] }, 400],
    [countPath, { ...countRequest, generateContentRequest: countRequest }, 400],
    [countPath, { generateContentRequest: countRequest, generate_content_request: countRequest }, 400],
    [countPath, { generate_content_request: { ...countRequest, model: "models/other" } }, 400],
    [countPath, { generateContentRequest: { ...countRequest, Model: "other" } }, 400],
    [countPath, { generateContentRequest: { ...countRequest, systemInstruction: { parts: [{}] } } }, 400],
    [countPath, { generate_content_request: { ...countRequest, system_instruction: "prompt" } }, 400],
    [countPath, { generateContentRequest: { ...countRequest, toolConfig: {}, tool_config: {} } }, 400],
    [countPath, { generate_content_request: { ...countRequest, safety_settings: [null] } }, 400],
    [countPath, { generateContentRequest: { ...countRequest, generationConfig: [] } }, 400],
    [countPath, { generateContentRequest: { ...countRequest, tools: [{ function_declarations: [null] }] } }, 400],
    [countPath, { generateContentRequest: { ...countRequest, session_id: "not-a-Developer-API-field" } }, 400],
    [countPath, { contents: [{ parts: [{ text: "hi", inlineData: { data: "YQ==", mimeType: "image/png" } }] }] }, 400],
    [countPath, { contents: [{ parts: [{ functionCall: { name: "run", args: [] } }] }] }, 400],
    [countPath, { contents: [{ parts: [{ functionResponse: { name: "tool", response: "quoted" } }] }] }, 400],
    [countPath, { contents: [{ parts: [{ function_response: { name: " ", response: {} } }] }] }, 400],
    [countPath, { contents: [{ parts: [{ toolCall: null, tool_response: 4 }] }] }, 400],
    [countPath, { contents: [{ parts: [{ functionResponse: { name: "tool", response: {}, parts: [{}] } }] }] }, 400],
    [countPath, { contents: [{ role: 1, parts: content.parts }] }, 400],
    [`${embed}:generateContent`, countRequest, 404],
    [`${embed}:streamGenerateContent`, { ...countRequest, generationConfig: { responseModalities: ["AUDIO"] } }, 404],
    [`${model}:generateContent`, { ...countRequest, generation_config: { response_modalities: ["AUDIO"] } }, 404],
    [`${speech}:generateContent`, { ...countRequest, model: `ag/${speech}` }, 400],
    [`${speech}:generateContent`, { ...countRequest, apiKey: "not-a-request-field" }, 400],
    [`${speech}:generateContent`, { generationConfig: {} }, 400],
    [embedPath, { content, action: "generateContent" }, 400], [embedPath, { content, stream: true }, 400],
    [embedPath, { content, model: null }, 400], [embedPath, { content, outputDimensionality: 0 }, 400],
    [embedPath, { content, output_dimensionality: 3, outputDimensionality: 4 }, 400],
    [batchPath, { requests: [] }, 400], [batchPath, { requests: Array(101).fill({ content }) }, 400],
    [batchPath, { model: "other", requests: [{ content }] }, 400],
    [batchPath, { requests: [{ content }, { content: { parts: [{ inline_data: {} }] } }] }, 400],
    [batchPath, { requests: [{ content }, { content: { parts: [{ fileData: { fileUri: 5 } }] } }] }, 400],
    [batchPath, { requests: [{ content }, { content: { parts: [{ text: null, functionResponse: null }] } }] }, 400],
    [batchPath, { requests: [{ content }, { content, title: "wrong task", task_type: "RETRIEVAL_QUERY" }] }, 400],
    [batchPath, { requests: [{ content }, { content, task_type: 2 ** 32 }] }, 400],
    [batchPath, { requests: [{ content }, { content, model: "models/gemini-embedding-001" }] }, 400],
  ])("rejects invalid resource, action or envelope before account selection %#", async (path, body, status) => {
    const response = await dispatch(path, body);
    expect(response.status).toBe(status);
    expect((await response.json()).error).toMatchObject({
      code: status, status: status === 404 ? "NOT_FOUND" : "INVALID_ARGUMENT",
      request_id: response.headers.get("x-request-id"),
    });
    expect(state.select).not.toHaveBeenCalled();
    expect(state.upstream).not.toHaveBeenCalled();
  });
});

describe("native account admission and egress", () => {
  it("authorizes before JSON reads and admits Google's SDK headers on preflight", async () => {
    const request = new Request(`https://router.test/v1beta/models/${countPath}`, { method: "POST", body: "{" });
    const response = await POST(request, { params: { path: [countPath] } });
    expect(response.status).toBe(401);
    expect((await response.json()).error).toMatchObject({ code: 401, status: "UNAUTHENTICATED" });
    expect(request.bodyUsed).toBe(false);
    for (const options of [OPTIONS, listOptions]) {
      const headers = (await options()).headers.get("access-control-allow-headers");
      expect(headers).toMatch(/x-goog-api-key/i);
      expect(headers).toMatch(/x-goog-api-client/i);
    }
    expect(state.select).not.toHaveBeenCalled();
  });

  it("refuses oversized requests before credentials and honors disabled policy, including lookup failure", async () => {
    expect((await dispatch(embedPath, { content }, { headers: { "Content-Length": "999999999" } })).status).toBe(413);
    state.disabled.mockResolvedValueOnce({ gemini: ["*"] }).mockResolvedValueOnce({ gemini: [embed] })
      .mockRejectedValueOnce(new Error("private database path"));
    expect((await dispatch(countPath, countRequest)).status).toBe(403);
    expect((await dispatch(`gemini/${embedPath}`, { content })).status).toBe(403);
    const failed = await dispatch(countPath, countRequest);
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain("private");
    expect(state.select).not.toHaveBeenCalled();
  });

  it("ignores OAuth, an ineligible sibling and a stale key without spending another inference admission", async () => {
    state.accounts.unshift(account("oauth", { authType: "oauth", accessToken: "oauth-only" }),
      account("restricted", { providerSpecificData: { enabledModels: [model] } }), account("stale"));
    state.accounts[3].providerSpecificData = { enabledModels: [`gemini/${embed}`] };
    state.revalidate.mockImplementation(async row => row.connectionId !== "stale");
    state.upstream.mockResolvedValueOnce(Response.json({ embedding }));
    const response = await dispatch(embedPath, { content });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-ratelimit-remaining")).toBe(String(RATE_LIMIT_RPM - 1));
    expect(state.upstream).toHaveBeenCalledOnce();
    expect(state.upstream.mock.calls[0][1].headers["x-goog-api-key"]).toBe("synthetic-native-key");
    expect(state.fail).not.toHaveBeenCalled();
  });

  it("never borrows a different account when a pinned key no longer admits the model", async () => {
    state.revalidate.mockImplementation(async row => {
      row._healthWriteFence.connection = { ...row, providerSpecificData: { enabledModels: [model] } };
      return true;
    });
    expect((await dispatch(embedPath, { content }, { headers: { "x-connection-id": "native-key" } })).status).toBe(503);
    expect(state.upstream).not.toHaveBeenCalled();
    expect(state.fail).not.toHaveBeenCalled();
  });

  it("disallows a model disabled during grant revalidation, even on a still-active account", async () => {
    state.revalidate.mockImplementationOnce(async () => {
      state.disabled.mockResolvedValue({ gemini: [embed] });
      return true;
    });
    const response = await dispatch(batchPath, { requests: [{ content }] });
    expect(response.status).toBe(403);
    expect(state.upstream).not.toHaveBeenCalled();
    expect(state.fail).not.toHaveBeenCalled();
  });

  it.each(["validate", "disabled", "select", "revalidate"])("stops waiting on %s when the caller disconnects before dispatch", async stage => {
    const gate = Promise.withResolvers(), started = Promise.withResolvers();
    const caller = new AbortController();
    state[stage].mockImplementationOnce(() => { started.resolve(); return gate.promise; });
    const pending = dispatch(countPath, countRequest, { signal: caller.signal });
    await started.promise;
    caller.abort(new Error("client disconnected"));
    try {
      const response = await pending;
      expect(response.status).toBe(499);
      expect(response.headers.get("x-should-retry")).toBe("false");
    } finally {
      gate.resolve(stage === "select" ? state.accounts[0] : true);
    }
    expect(state.upstream).not.toHaveBeenCalled();
    expect(state.fail).not.toHaveBeenCalled();
    expect(state.clear).not.toHaveBeenCalled();
  });

  it.each([
    { authType: "oauth", accessToken: "oauth-only" },
    { authType: "oauth", accessToken: "oauth-only", apiKey: null },
    { provider: "antigravity" },
    { providerSpecificData: { enabledModels: [embed] } },
    { providerSpecificData: { prefix: "disabled-owner" } },
  ])("refuses an ineligible pinned speech owner without borrowing a sibling %#", async changes => {
    state.accounts[0] = account("native-key", changes);
    state.disabled.mockResolvedValue({ "disabled-owner": [speech] });
    const response = await dispatch(`${speech}:generateContent`, countRequest, { headers: { "x-connection-id": "native-key" } });
    expect(response.status).toBe(503);
    expect(state.upstream).not.toHaveBeenCalled();
    expect(state.fail).not.toHaveBeenCalled();
  });

  it("uses only the pinned current key for native speech and canonicalizes its resource name", async () => {
    const body = { ...countRequest, model: `gemini/${speech}`, generation_config: { response_modalities: ["AUDIO"] } };
    state.upstream.mockResolvedValueOnce(Response.json({ candidates: [{ content }] }));
    const response = await dispatch(`MoDeLs/gemini/${speech}:generateContent`, body, { headers: { "x-connection-id": "another-key" } });
    expect(await response.json()).toEqual({ candidates: [{ content }] });
    const [[url, init]] = state.upstream.mock.calls;
    expect(url).toBe(`${base}${speech}:generateContent`);
    expect(init.headers["x-goog-api-key"]).toBe("synthetic-another-key");
    expect(init.headers.Authorization).toBeUndefined();
    expect(JSON.parse(init.body)).toEqual({ ...body, model: `models/${speech}` });
  });

  it.each([["ECONNREFUSED", true], ["ECONNRESET", false]])(
    "revalidates speech and applies the selected credential fence only to a failed dial (%s)", async (code, dialFailed) => {
      state.revalidate.mockResolvedValueOnce(false);
      state.fail.mockResolvedValueOnce({ shouldFallback: !dialFailed });
      state.upstream.mockRejectedValueOnce(Object.assign(new Error("private connection string"), { code }));
      const response = await dispatch(`${speech}:generateContent`, countRequest);
      expect(response.status).toBe(502);
      expect(response.headers.get("x-should-retry")).toBe("false");
      expect(await response.text()).not.toContain("private");
      expect(state.upstream).toHaveBeenCalledOnce();
      expect(state.upstream.mock.calls[0][1].headers["x-goog-api-key"]).toBe("synthetic-another-key");
      if (dialFailed) {
        expect(state.fail).toHaveBeenCalledExactlyOnceWith("another-key", 502, expect.stringContaining(code), "gemini", speech, null, null,
          state.accounts[1]._healthWriteFence);
      } else {
        expect(state.fail).not.toHaveBeenCalled();
      }
    },
  );

  it.each([{ strictProxy: true }, { proxyPoolId: "unavailable" }])("fails closed on unavailable proxy policy %#", async policy => {
    state.accounts[0].providerSpecificData = policy;
    const response = await dispatch(embedPath, { content });
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(state.upstream).not.toHaveBeenCalled();
    expect(state.select).toHaveBeenCalledOnce();
    expect(state.fail).not.toHaveBeenCalled();
  });

  it("refuses upstream redirection, discards the body and never retries with another identity", async () => {
    const cancel = vi.fn();
    state.upstream.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { status: 307, headers: { location: "https://other.test" } }));
    const response = await dispatch(countPath, countRequest);
    expect(response.status).toBe(502);
    expect(response.headers.has("location")).toBe(false);
    expect(cancel).toHaveBeenCalledOnce();
    expect(state.fail).not.toHaveBeenCalled();
    expect(state.upstream).toHaveBeenCalledOnce();
  });
});

describe("native action responses and accounting", () => {
  it.each([200, 429])("classifies array-wrapped, nested RPC errors on HTTP %i without leaking or rotating", async status => {
    const quota = { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded for private@example.test Bearer hidden-fixture",
      details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "37s", extra: "private-field" }] };
    state.upstream.mockResolvedValueOnce(Response.json([{ candidates: [] }, { response: { error: quota } }], { status }));
    const response = await dispatch(countPath, countRequest);
    expect(response.status).toBe(429);
    const { error } = await response.json();
    expect(error).toMatchObject({ code: 429, status: "RESOURCE_EXHAUSTED", request_id: response.headers.get("x-request-id") });
    expect(JSON.stringify(error)).not.toMatch(/private|hidden-fixture|details/);
    expect(response.headers.get("retry-after")).toBe("37");
    expect(state.fail).toHaveBeenCalledExactlyOnceWith("native-key", 429, expect.any(String), "gemini", model, expect.any(Number), null,
      state.accounts[0]._healthWriteFence);
    expect(state.upstream).toHaveBeenCalledOnce();
    expect(state.clear).not.toHaveBeenCalled();
    expect(state.enqueue).not.toHaveBeenCalled();
  });

  it.each([[401, "UNAUTHENTICATED", 16], [403, "PERMISSION_DENIED", 7], [400, "INVALID_ARGUMENT", 3]])(
    "keeps a %i in-band denial terminal even when token totals and retry headers are present", async (status, rpcStatus, code) => {
      state.upstream.mockResolvedValueOnce(Response.json({ totalTokens: 4, response: { error: { code, status: rpcStatus, message: "denied" } } },
        { headers: { "Retry-After": "90" } }));
      const response = await dispatch(countPath, countRequest);
      expect(response.status).toBe(status);
      expect((await response.json()).error).toMatchObject({ code: status, status: rpcStatus });
      expect(response.headers.get("x-should-retry")).toBe("false");
      expect(response.headers.has("retry-after")).toBe(false);
      expect(state.fail).not.toHaveBeenCalled();
      expect(state.clear).not.toHaveBeenCalled();
      expect(state.upstream).toHaveBeenCalledOnce();
    });

  it.each([200, 501])("does not cool an inference key for an unsupported tokenizer (HTTP %i)", async status => {
    state.upstream.mockResolvedValueOnce(Response.json({ error: { code: 12, status: "UNIMPLEMENTED", message: "Tokenizer not implemented" } },
      { status, headers: { "retry-after": "45" } }));
    const response = await dispatch(countPath, countRequest);
    expect(response.status).toBe(501);
    expect((await response.json()).error.status).toBe("UNIMPLEMENTED");
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(response.headers.has("retry-after")).toBe(false);
    expect(state.fail).not.toHaveBeenCalled();
    expect(state.clear).not.toHaveBeenCalled();
    expect(state.upstream).toHaveBeenCalledOnce();
  });

  it.each([countPath, `${speech}:generateContent`])("honors an upstream no-retry header on %s", async path => {
    state.upstream.mockResolvedValueOnce(Response.json({ error: { code: 503, status: "UNAVAILABLE" } },
      { status: 503, headers: { "X-Should-Retry": "true, false", "Retry-After": "60" } }));
    const response = await dispatch(path, countRequest);
    expect(response.status).toBe(503);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(response.headers.has("retry-after")).toBe(false);
    expect(state.upstream).toHaveBeenCalledOnce();
  });

  it.each(["", "<html>private</html>", "{}", "null", "[]"])("does not turn an invalid HTTP 200 into a zero count %#", async body => {
    state.upstream.mockResolvedValueOnce(new Response(body));
    const response = await dispatch(countPath, countRequest);
    expect(response.status).toBe(502);
    expect(await response.text()).not.toMatch(/private|totalTokens/);
    expect(state.fail).not.toHaveBeenCalled();
    expect(state.clear).not.toHaveBeenCalled();
  });

  it.each([countPath, `${speech}:generateContent`])("discards an HTTP 200 HTML login page before returning %s", async path => {
    const cancel = vi.fn();
    state.upstream.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { headers: { "content-type": "text/html; charset=utf-8" } }));
    const response = await dispatch(path, countRequest);
    expect(response.status).toBe(502);
    expect((await response.json()).error.status).toBe("UNAVAILABLE");
    expect(cancel).toHaveBeenCalledOnce();
    expect(state.fail).not.toHaveBeenCalled();
    expect(state.clear).not.toHaveBeenCalled();
  });

  it.each([{ "content-length": "400" }, { "content-range": "bytes 0-17/64" }])(
    "rejects a syntactically complete partial document before trusting counters or status %#", async headers => {
      state.upstream.mockResolvedValueOnce(Response.json({ embedding, usageMetadata, error: { code: 429, status: "RESOURCE_EXHAUSTED" } }, { headers }));
      const response = await dispatch(embedPath, { content });
      expect(response.status).toBe(502);
      expect(state.fail).not.toHaveBeenCalled();
      expect(state.enqueue).not.toHaveBeenCalled();
    });

  it.each([
    [countPath, countRequest, { usageMetadata, promptFeedback: { blockReason: "SAFETY" } }],
    [countPath, countRequest, { totalTokens: "5" }], [countPath, countRequest, { totalTokens: -1 }],
    [countPath, countRequest, { totalTokens: 3.5 }], [countPath, countRequest, { totalTokens: 4, total_tokens: 8 }],
    [countPath, countRequest, { totalTokens: 2, cachedContentTokenCount: 3 }],
    [countPath, countRequest, { totalTokens: 0, promptTokensDetails: [{ modality: "TEXT", tokenCount: 1 }] }],
    [countPath, countRequest, { totalTokens: 4, prompt_tokens_details: [{ modality: "TEXT", token_count: -1 }] }],
    [countPath, countRequest, { totalTokens: 4, cachedContentTokenCount: 1, cacheTokensDetails: [{ modality: "TEXT", tokenCount: 2 }] }],
    [countPath, countRequest, { totalTokens: 8, promptTokensDetails: [{ modality: "TEXT", tokenCount: 7 }, { modality: "IMAGE", tokenCount: 2 }] }],
    [embedPath, { content }, { embedding: { values: [] } }], [embedPath, { content }, { embedding: { values: ["1"] } }],
    [embedPath, { content }, { embedding: { values: [null] } }], [embedPath, { content, outputDimensionality: 1 }, { embedding }],
    [batchPath, { requests: [{ content }, { content }] }, { embeddings: [embedding] }],
    [batchPath, { requests: [{ content }, { content }] }, { embeddings: [embedding, { values: [1] }] }],
    [batchPath, { requests: [{ content }] }, { embeddings: [embedding, embedding] }],
    [batchPath, { requests: [{ content }] }, { embeddings: [{ error: { code: 400 }, values: [1] }] }],
  ])("rejects malformed counts, mismatched dimensions and incomplete batches %#", async (path, request, payload) => {
    state.upstream.mockResolvedValueOnce(Response.json(payload));
    const response = await dispatch(path, request);
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(state.upstream).toHaveBeenCalledOnce();
    expect(state.fail).not.toHaveBeenCalled();
    expect(state.clear).not.toHaveBeenCalled();
    expect(state.enqueue).not.toHaveBeenCalled();
  });

  it("never substitutes generated usage for a token count, even beside a valid measurement", async () => {
    state.upstream.mockResolvedValueOnce(Response.json({ totalTokens: 4, usageMetadata }));
    expect((await (await dispatch(countPath, countRequest)).json()).totalTokens).toBe(4);
    expect(state.enqueue).not.toHaveBeenCalled();
  });

  it.each([{ totalTokenCount: 0 }, { ...usageMetadata, estimated: true }, { ...usageMetadata, candidatesTokenCount: 1 },
    { ...usageMetadata, totalTokenCount: 8 }, { ...usageMetadata, prompt_token_count: 9 }, { ...usageMetadata, toolUsePromptTokenCount: 7 },
    { ...usageMetadata, promptTokensDetails: [{ modality: "TEXT", tokenCount: 11 }] },
    { promptTokenCount: 0, totalTokenCount: 0, token_counts_missing: true }])(
    "does not manufacture billable embedding tokens from counter snapshot %#", async counters => {
      state.upstream.mockResolvedValueOnce(Response.json({ embedding, usageMetadata: counters }));
      expect((await dispatch(embedPath, { content })).status).toBe(200);
      expect(state.enqueue).not.toHaveBeenCalled();
    });

  it.each([
    [embedPath, { content }, { embedding }],
    [batchPath, { requests: [{ content }] }, { embeddings: [embedding] }],
  ])("keeps a complete measured zero only on a valid %s delivery", async (path, body, result) => {
    const zero = { promptTokenCount: 0, totalTokenCount: 0 };
    state.upstream.mockResolvedValueOnce(Response.json({ usageMetadata: zero }));
    expect((await dispatch(path, body)).status).toBe(502);
    expect(state.enqueue).not.toHaveBeenCalled();
    state.upstream.mockResolvedValueOnce(Response.json({ ...result, usageMetadata: zero }));
    expect((await dispatch(path, body)).status).toBe(200);
    expect(state.enqueue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      status: "success", tokens: expect.objectContaining({ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }),
    }));
  });

  it.each([
    [{ promptTokenCount: 5 }, { prompt_tokens: 5 }, "total_tokens"],
    [{ totalTokenCount: 7 }, { total_tokens: 7 }, "prompt_tokens"],
  ])("keeps reported embedding subtotals separate from unknown counters %#", async (usageMetadata, observed, missing) => {
    state.upstream.mockResolvedValueOnce(Response.json({ embedding, usageMetadata }));
    expect((await dispatch(embedPath, { content })).status).toBe(200);
    const { tokens } = state.enqueue.mock.calls[0][0];
    expect(tokens).toMatchObject({ ...observed, token_counts_partial: true });
    expect(tokens).not.toHaveProperty(missing);
    expect(tokens).not.toHaveProperty("completion_tokens");
  });

  it("retains exact native modality counters, reported charge and gateway identity through acceptance", async () => {
    const metadata = { ...usageMetadata, promptTokensDetails: [
      { modality: "TEXT", tokenCount: 3 }, { modality: "IMAGE", tokenCount: 4 },
    ], cost: 0 };
    const request = new Request(`https://router.test/v1beta/models/${embedPath}`, {
      method: "POST", headers: { "x-goog-api-key": "caller-fixture" }, body: JSON.stringify({ content }),
    });
    state.upstream.mockImplementationOnce(() => {
      request.headers.set("x-goog-api-key", "later-unverified-key");
      return Response.json({ embedding, usageMetadata: metadata });
    });
    const response = await POST(request, { params: { path: [embedPath] } });
    expect(response.status).toBe(200);
    expect(state.enqueue.mock.calls[0][0]).toMatchObject({
      apiKey: "caller-fixture", tokens: { prompt_tokens: 7, cost: 0, prompt_tokens_details: { text_tokens: 3, image_tokens: 4 } },
    });
  });

  it("does not combine unrelated response IDs into a synthetic failed embedding receipt", async () => {
    state.upstream.mockResolvedValueOnce(Response.json([
      { responseId: "first", usageMetadata }, { responseId: "second", error: { code: 429, status: "RESOURCE_EXHAUSTED" } },
    ]));
    const response = await dispatch(embedPath, { content });
    expect(response.status).toBe(429);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(state.enqueue).not.toHaveBeenCalled();
  });

  it("retains one measured snapshot before a later array error without counting trailing zeros or replaying", async () => {
    state.upstream.mockResolvedValueOnce(Response.json([
      { usageMetadata }, { usageMetadata: { promptTokenCount: 0, totalTokenCount: 0 } },
      { response: { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded" } } },
    ], { status: 429 }));
    const response = await dispatch(embedPath, { content });
    expect(response.status).toBe(429);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(state.enqueue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      status: "error", tokens: expect.objectContaining({ prompt_tokens: 7, completion_tokens: 0, total_tokens: 7 }),
    }));
    expect(state.upstream).toHaveBeenCalledOnce();
  });

  it("keeps native speech framing untouched while observing indented data, split CR lines and null/zero trailers", async () => {
    const text = ` \tdata: {"usageMetadata":{"promptTokenCount":3,"candidatesTokenCount":5}}\r\r`
      + `data: {"usageMetadata":{"promptTokenCount":0,"candidatesTokenCount":0}}\r\n\r\n`
      + `data: {"error":null,"usageMetadata":null}\n\n`;
    state.upstream.mockResolvedValueOnce(new Response(text, { headers: { "content-type": "text/event-stream" } }));
    const response = await dispatch(`${speech}:streamGenerateContent`, countRequest);
    expect(await response.text()).toBe(text);
    expect(state.enqueue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      status: "success", tokens: expect.objectContaining({ prompt_tokens: 3, completion_tokens: 5, total_tokens: 8 }),
    }));
  });

  it.each([{ totalTokenCount: 0 }, { promptTokenCount: 0, candidatesTokenCount: 0 }])(
    "does not complete a partial speech receipt with a leading placeholder %#", async placeholder => {
      const text = `data: ${JSON.stringify({ usageMetadata: placeholder })}\n\ndata: {"usage_metadata":{"prompt_token_count":7}}\n\n`;
      state.upstream.mockResolvedValueOnce(new Response(text, { headers: { "content-type": "text/event-stream" } }));
      expect(await (await dispatch(`${speech}:streamGenerateContent`, countRequest)).text()).toBe(text);
      const { tokens } = state.enqueue.mock.calls[0][0];
      expect(tokens).toMatchObject({ prompt_tokens: 7, token_counts_partial: true });
      expect(tokens).not.toHaveProperty("completion_tokens");
      expect(tokens).not.toHaveProperty("total_tokens");
    });

  it.each([
    ["data: [DONE]\n\n", "Incomplete Gemini speech body"],
    ['data: {"candidates":[', "Incomplete Gemini speech body"],
    ['data: {"error":{"code":503,"status":"UNAVAILABLE","message":"private"}}\n\n', "Gemini speech generation failed"],
  ])("does not replay speech or change health on an empty, truncated or refused SSE body %#", async (text, message) => {
    state.upstream.mockResolvedValueOnce(new Response(`: heartbeat\n\n${text}`, { headers: { "content-type": "text/event-stream" } }));
    const response = await dispatch(`${speech}:streamGenerateContent`, countRequest);
    await expect(response.text()).rejects.toThrow(message);
    expect(state.upstream).toHaveBeenCalledOnce();
    expect(state.fail).not.toHaveBeenCalled();
    expect(state.clear).not.toHaveBeenCalled();
    expect(state.enqueue).not.toHaveBeenCalled();
  });

  it("merges split native speech receipts without inventing a split from leading zeroes or losing tool prompts", async () => {
    const text = [
      { usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0 } },
      { response: { usage_metadata: { prompt_token_count: 2, tool_use_prompt_token_count: 1, cached_content_token_count: 1 } } },
      { usageMetadata: { candidatesTokenCount: 3, thoughtsTokenCount: 2 } },
      { usageMetadata: { totalTokenCount: 8, candidatesTokensDetails: [{ modality: "AUDIO", tokenCount: 3 }] } },
      { usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0 } },
    ].map(value => `data: ${JSON.stringify(value)}\n\n`).join("");
    state.upstream.mockResolvedValueOnce(new Response(text, { headers: { "content-type": "text/event-stream" } }));
    expect(await (await dispatch(`${speech}:streamGenerateContent`, countRequest)).text()).toBe(text);
    expect(state.enqueue).toHaveBeenCalledOnce();
    expect(state.enqueue.mock.calls[0][0]).toMatchObject({ status: "success", tokens: {
      prompt_tokens: 3, cached_tokens: 1, completion_tokens: 5, reasoning_tokens: 2, total_tokens: 8,
      completion_tokens_details: { audio_tokens: 3 },
    } });
  });

  it.each([
    ['{"usageMetadata":{"promptTokenCount":4},"candidates":[', "Incomplete Gemini speech body"],
    ['{"usageMetadata":{"promptTokenCount":4},"response":{"error":{"message":"private"}}}', "Gemini speech generation failed"],
  ])("fails incomplete or refused native speech without clearing account state or replaying %#", async (text, message) => {
    state.upstream.mockResolvedValueOnce(new Response(text, { headers: { "content-type": "application/json" } }));
    const response = await dispatch(`${speech}:generateContent`, countRequest);
    await expect(response.text()).rejects.toThrow(message);
    expect(state.enqueue).toHaveBeenCalledOnce();
    const { status, tokens } = state.enqueue.mock.calls[0][0];
    expect(status).toBe("error");
    expect(tokens).toMatchObject({ prompt_tokens: 4, token_counts_partial: true });
    expect(tokens).not.toHaveProperty("completion_tokens");
    expect(state.fail).not.toHaveBeenCalled();
    expect(state.clear).not.toHaveBeenCalled();
    expect(state.upstream).toHaveBeenCalledOnce();
  });

  it("does not resubmit speech after a local deadline with an unconfirmed upstream outcome", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const started = Promise.withResolvers(), late = Promise.withResolvers(), cancelled = Promise.withResolvers();
    state.upstream.mockImplementationOnce(() => { started.resolve(); return late.promise; });
    const pending = dispatch(`${speech}:generateContent`, countRequest);
    await started.promise;
    await vi.advanceTimersByTimeAsync(GEMINI_NATIVE_TTS_FETCH_TIMEOUT_MS);
    const response = await pending;
    expect(response.status).toBe(504);
    expect(response.headers.get("x-should-retry")).toBe("false");
    late.resolve(new Response(new ReadableStream({ cancel: () => cancelled.resolve() })));
    await cancelled.promise;
    expect(state.upstream).toHaveBeenCalledOnce();
    expect(state.fail).not.toHaveBeenCalled();
  });

  it("bounds a stalled native speech read and releases transport even when cleanup does not settle", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const cancel = vi.fn(() => new Promise(() => {}));
    const source = new ReadableStream({ cancel });
    state.upstream.mockResolvedValueOnce(new Response(source, { headers: { "content-type": "text/event-stream" } }));
    const response = await dispatch(`${speech}:streamGenerateContent`, countRequest);
    const result = expect(response.text()).rejects.toThrow("Gemini speech body timed out");
    await vi.advanceTimersByTimeAsync(STREAM_STALL_TIMEOUT_MS);
    await result;
    expect(cancel).toHaveBeenCalledOnce();
    expect(source.locked).toBe(false);
    expect(state.fail).not.toHaveBeenCalled();
    expect(state.clear).not.toHaveBeenCalled();
    expect(state.upstream).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([200, 503])("records measured usage once on HTTP %i failure without replay", async status => {
    state.upstream.mockResolvedValueOnce(Response.json({ usageMetadata, error: { code: 503, status: "UNAVAILABLE", message: "temporary" } }, { status }));
    const response = await dispatch(embedPath, { content });
    expect(response.status).toBe(503);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(state.enqueue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error", tokens: expect.objectContaining({ total_tokens: 7 }) }));
    expect(state.upstream).toHaveBeenCalledOnce();
  });

  it("fails locally if durable acceptance fails, without clearing health or replaying the paid call", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    state.upstream.mockResolvedValueOnce(Response.json({ embedding, usageMetadata }));
    state.enqueue.mockRejectedValueOnce(new Error("private DB path"));
    const response = await dispatch(embedPath, { content });
    expect(response.status).toBe(503);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect((await response.json()).error.code).toBe("usage_acceptance_failed");
    expect(log).toHaveBeenCalledExactlyOnceWith("[GEMINI_NATIVE] Durable usage acceptance failed");
    expect(state.upstream).toHaveBeenCalledOnce();
    expect(state.fail).not.toHaveBeenCalled();
    expect(state.clear).not.toHaveBeenCalled();
  });

  it("rejects malformed UTF-8, an unfinished document and an oversized response instead of publishing a valid prefix", async () => {
    const encoder = new TextEncoder();
    const badUtf8 = new Uint8Array([...encoder.encode('{"totalTokens":1,"text":"'), 255, ...encoder.encode('"}')]);
    const cancel = vi.fn();
    const large = new ReadableStream({ start(controller) {
      controller.enqueue(encoder.encode('{"totalTokens":1}'));
      controller.enqueue(new Uint8Array(256 * 1024).fill(32));
    }, cancel });
    for (const body of [badUtf8, '{"totalTokens":1', large]) {
      state.upstream.mockResolvedValueOnce(new Response(body));
      expect((await dispatch(countPath, countRequest)).status).toBe(502);
    }
    expect(cancel).toHaveBeenCalledOnce();
    expect(large.locked).toBe(false);
    expect(state.clear).not.toHaveBeenCalled();
    expect(state.fail).not.toHaveBeenCalled();
  });

  it.each(["caller", "deadline"])("cancels a stalled success body on %s without waiting for cleanup", async reason => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const caller = new AbortController();
    const started = Promise.withResolvers();
    const cancel = vi.fn(() => new Promise(() => {}));
    const source = new ReadableStream({ pull() { started.resolve(); }, cancel }, { highWaterMark: 0 });
    state.upstream.mockResolvedValueOnce(new Response(source));
    const pending = dispatch(countPath, countRequest, { signal: caller.signal });
    await started.promise;
    if (reason === "caller") caller.abort(new Error("caller disconnected"));
    else await vi.advanceTimersByTimeAsync(FETCH_CONNECT_TIMEOUT_MS);
    expect((await pending).status).toBe(reason === "caller" ? 499 : 504);
    expect(state.upstream.mock.calls[0][1].signal.aborted).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
    expect(source.locked).toBe(false);
    expect(state.fail).not.toHaveBeenCalled();
    expect(state.clear).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("returns on caller abort during fetch, then discards late response bytes without health writes", async () => {
    const caller = new AbortController();
    const started = Promise.withResolvers(), late = Promise.withResolvers(), cancelled = Promise.withResolvers();
    state.upstream.mockImplementationOnce(() => { started.resolve(); return late.promise; });
    const pending = dispatch(embedPath, { content }, { signal: caller.signal });
    await started.promise;
    caller.abort(new Error("caller left"));
    expect((await pending).status).toBe(499);
    late.resolve(new Response(new ReadableStream({ cancel: () => cancelled.resolve() })));
    await cancelled.promise;
    expect(state.upstream).toHaveBeenCalledOnce();
    expect(state.fail).not.toHaveBeenCalled();
    expect(state.clear).not.toHaveBeenCalled();
    expect(state.enqueue).not.toHaveBeenCalled();
  });
});
