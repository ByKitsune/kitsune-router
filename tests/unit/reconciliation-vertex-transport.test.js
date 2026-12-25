import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import { generateKeyPairSync } from "node:crypto";

// Keep the real proxy transport. Only its bottom-most fetch may reach a socket,
// and that socket must be an ephemeral loopback fixture, never Google/accounts.
const network = vi.hoisted(() => {
  const nativeFetch = globalThis.fetch;
  const blocked = [];
  const rejectedDispatchers = [];
  globalThis.fetch = (url, options) => {
    if (new URL(url).hostname !== "127.0.0.1") {
      blocked.push(String(url));
      rejectedDispatchers.push(options?.dispatcher);
      return Promise.reject(new Error(`fixture forbids direct egress: ${url}`));
    }
    return nativeFetch(url, options);
  };
  return { blocked, rejectedDispatchers };
});

import { VertexExecutor } from "../../open-sse/executors/vertex.js";
import { getDefaultAgent } from "../../open-sse/utils/proxyFetch.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { translateRequest, translateResponse } from "../../open-sse/translator/index.js";
import { splitToolCallId } from "../../open-sse/translator/concerns/thoughtSignature.js";
import { AttemptWindowExpired } from "../../open-sse/services/attemptBudget.js";

const servers = [];
const body = { messages: [{ role: "user", content: "fixture" }], max_tokens: 37 };
const log = { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() };

async function listen(handler) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

async function capture(request) {
  let text = "";
  for await (const chunk of request) text += chunk;
  return { target: request.headers["x-relay-target"], path: request.headers["x-relay-path"],
    authorization: request.headers.authorization, apiKey: request.headers["x-goog-api-key"], body: JSON.parse(text) };
}

function probeResponse(response, project = "123456789012", status = 404) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify({ error: { message: `Publisher Model projects/${project}/locations/global/publishers/google/models/__probe__ was not found` } }));
}

async function projectRelay(project = "123456789012") {
  const seen = [];
  const { url } = await listen(async (request, response) => {
    const entry = await capture(request);
    seen.push(entry);
    if (entry.path?.includes("/__probe__:")) probeResponse(response, project);
    else { response.setHeader("Content-Type", "application/json"); response.end('{"id":"fixture-result"}'); }
  });
  return { seen, proxyOptions: { strictProxy: true, vercelRelayUrl: url } };
}

function execute(credentials, proxyOptions, extra = {}) {
  return new VertexExecutor("vertex-partner").execute({ model: "qwen/fixture-model", body, stream: false,
    credentials, proxyOptions, log, ...extra });
}

async function within(promise, ms = 500) {
  let timer;
  try {
    return await Promise.race([promise, new Promise(resolve => { timer = setTimeout(() => resolve("did not settle"), ms); })]);
  } finally { clearTimeout(timer); }
}

beforeEach(() => {
  network.blocked.length = 0;
  network.rejectedDispatchers.length = 0;
  vi.clearAllMocks();
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "NO_PROXY", "no_proxy"]) {
    vi.stubEnv(key, "");
  }
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

describe("Vertex actual dispatch", () => {
  it.each([false, true])("sends the configured Gemini route through the caller relay (stream=%s)", async (stream) => {
    const relay = await projectRelay();
    const caller = new AbortController();
    const credentials = { apiKey: "dispatch+key&key=second#fragment", providerSpecificData: { projectId: "research-project", location: "eu" } };
    const payload = { contents: [{ role: "user", parts: [{ text: "fixture" }, { inlineData: { mimeType: "image/png", data: "Zml4dHVyZQ==" } }] }], generationConfig: { maxOutputTokens: 37 } };
    const result = await new VertexExecutor().execute({ model: "gemini-2.5-flash", body: payload, stream,
      credentials, proxyOptions: relay.proxyOptions, signal: caller.signal });
    expect(result.response.status).toBe(200);
    expect(relay.seen).toHaveLength(1);
    expect(relay.seen[0]).toMatchObject({ target: "https://aiplatform.eu.rep.googleapis.com", apiKey: credentials.apiKey, body: payload });
    const sent = new URL(relay.seen[0].path, relay.seen[0].target);
    expect(sent.pathname).toBe(`/v1/projects/research-project/locations/eu/publishers/google/models/gemini-2.5-flash:${stream ? "streamGenerateContent" : "generateContent"}`);
    expect(sent.searchParams.has("key")).toBe(false);
    expect(JSON.stringify([result.url, result.headers])).not.toContain(credentials.apiKey);
    expect(sent.searchParams.getAll("alt")).toEqual(stream ? ["sse"] : []);
    expect(result.url).toBe(sent.toString());
    expect(network.blocked).toEqual([]);
  });

  it("discovers a partner project and generates on the same resolved strict relay", async () => {
    const relay = await projectRelay();
    const credentials = { apiKey: "probe+key&key=second#fragment" };
    const result = await execute(credentials, relay.proxyOptions);
    expect(await result.response.json()).toEqual({ id: "fixture-result" });
    expect(relay.seen).toHaveLength(2);
    expect(relay.seen[0]).toEqual({ target: "https://aiplatform.googleapis.com",
      path: "/v1/publishers/google/models/__probe__:generateContent",
      apiKey: credentials.apiKey, authorization: undefined, body: {} });
    expect(relay.seen[1]).toEqual({ target: "https://aiplatform.googleapis.com",
      path: "/v1/projects/123456789012/locations/global/endpoints/openapi/chat/completions",
      apiKey: credentials.apiKey, authorization: undefined, body: { ...body, model: "qwen/fixture-model", stream: false } });
    expect(credentials.providerSpecificData?.projectId).toBeUndefined();
    expect(network.blocked).toEqual([]);
  });

  it("preserves an explicit partner location, namespaced model and provider response without reusing a case-folded key", async () => {
    const seen = [];
    const payload = { id: "native-job", model: "served-model", choices: [{ index: 0, message: { content: "answer" } }],
      usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 }, provider_metadata: { selected: false } };
    const { url } = await listen(async (request, response) => {
      const entry = await capture(request);
      seen.push(entry);
      if (entry.path.includes("/__probe__:")) return probeResponse(response, entry.apiKey === "CaseKey" ? "upper-project" : "lower-project");
      response.writeHead(200, { "Content-Type": "application/json", "x-request-id": "provider-request" });
      response.end(JSON.stringify(payload));
    });
    const incoming = Object.freeze({ ...body, model: "vx/other-model", stream: true, api_key: "untrusted-key", providerSpecificData: { private: true } });
    for (const [apiKey, project] of [["CaseKey", "upper-project"], ["casekey", "lower-project"]]) {
      const result = await execute({ apiKey, providerSpecificData: { location: "europe-west4" } },
        { strictProxy: true, vercelRelayUrl: url }, { body: incoming });
      expect(seen.at(-1)).toMatchObject({ apiKey, target: "https://europe-west4-aiplatform.googleapis.com",
        path: `/v1/projects/${project}/locations/europe-west4/endpoints/openapi/chat/completions`,
        body: { ...body, model: "qwen/fixture-model", stream: false } });
      expect(seen.at(-1).body).not.toHaveProperty("api_key");
      expect(seen.at(-1).body).not.toHaveProperty("providerSpecificData");
      expect(result.response.headers.get("x-request-id")).toBe("provider-request");
      expect(await result.response.json()).toEqual(payload);
    }
    expect(seen.filter(entry => entry.path.includes("/__probe__:")).map(entry => entry.apiKey)).toEqual(["CaseKey", "casekey"]);
  });

  it("shares only the pending discovery, keeps surviving callers and sends one generation per live request", async () => {
    let start;
    let release;
    const started = new Promise(resolve => { start = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const seen = [];
    const { url } = await listen(async (request, response) => {
      const entry = await capture(request);
      seen.push(entry);
      if (entry.path.includes("/__probe__:")) {
        start();
        await gate;
        probeResponse(response);
      } else response.end(JSON.stringify({ id: entry.body.messages[0].content }));
    });
    const credentials = Object.freeze({ apiKey: "parallel-discovery" });
    const policy = { strictProxy: true, vercelRelayUrl: url };
    const caller = new AbortController();
    const reason = new Error("leaving discovery");
    const abandoned = execute(credentials, policy, { signal: caller.signal }).catch(error => error);
    const surviving = ["first", "second"].map(content =>
      execute(credentials, policy, { body: { messages: [{ role: "user", content }] } }));
    await started;
    caller.abort(reason);
    expect(await within(abandoned)).toBe(reason);
    release();
    const results = await Promise.all(surviving);
    expect(await Promise.all(results.map(result => result.response.json()))).toEqual([{ id: "first" }, { id: "second" }]);
    expect(seen.filter(entry => entry.path.includes("/__probe__:"))).toHaveLength(1);
    expect(seen).toHaveLength(3);
  });

  it("does not dispatch a paid request when the attempt window expires during project discovery", async () => {
    let expired = false;
    const seen = [];
    const { url } = await listen(async (request, response) => {
      seen.push(await capture(request));
      expired = true;
      probeResponse(response);
    });
    await expect(execute({ apiKey: "deadline-before-paid-post" }, { strictProxy: true, vercelRelayUrl: url },
      { attemptBudget: { expired: () => expired } })).rejects.toBeInstanceOf(AttemptWindowExpired);
    expect(seen).toHaveLength(1);
    expect(seen[0].path).toContain("/__probe__:");
  });

  it("checks the live wrapped history when top-level contents are null and preserves signed native data", async () => {
    const relay = await projectRelay();
    const credentials = Object.freeze({ apiKey: "native-vertex" });
    const signature = Buffer.from("opaque synthetic data").toString("base64");
    const model = "gemini-3.8-flash";
    const request = {
      contents: [
        { role: "user", parts: [{ text: "lookup" }] },
        { role: "model", parts: [{ functionCall: null, function_call: { id: "native", name: "lookup", args: { city: "New York" } } }] },
        { role: "user", parts: [{ functionResponse: null, function_response: { id: "native", name: "lookup",
          response: { result: false, original: { function_call: { id: "literal" } } } } }, { text: "explain" }] },
      ],
      generation_config: { max_output_tokens: 29 }, labels: { batch: "example" },
    };
    const input = { model: "caller-route", contents: null, stream: false, request };
    const dispatch = () => new VertexExecutor().execute({ model, body: input, stream: false, credentials, proxyOptions: relay.proxyOptions });
    await expect(dispatch()).rejects.toMatchObject({ code: "missing_thought_signature", param: "request.contents[1].parts[0].thoughtSignature" });
    expect(relay.seen).toEqual([]);
    request.contents[1].parts[0].thought_signature = signature;
    const before = structuredClone(input);
    const result = await dispatch();
    expect(await result.response.json()).toEqual({ id: "fixture-result" });
    expect(relay.seen[0].body).toEqual({
      contents: [
        request.contents[0],
        { role: "model", parts: [{ thoughtSignature: signature, functionCall: request.contents[1].parts[0].function_call }] },
        { role: "user", parts: [{ text: "explain" }, { functionResponse: request.contents[2].parts[0].function_response }] },
      ],
      generationConfig: { maxOutputTokens: 29 }, labels: request.labels,
    });
    expect(input).toEqual(before);
  });

  it("keeps native Gemini thought Parts and provider-specific function controls across the Vertex request boundary", async () => {
    const relay = await projectRelay();
    const model = "gemini-3.8-flash";
    const signature = value => Buffer.from(`synthetic ${value}`).toString("base64");
    const toolConfig = { functionCallingConfig: { mode: "AUTO", streamFunctionCallArguments: true } };
    const tools = [{ functionDeclarations: [{ name: "lookup", description: "Find a record",
      parametersJsonSchema: { type: "object" }, responseJsonSchema: { type: "object", properties: { found: { type: "boolean" } } } }] }];
    const data = { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" };
    const input = {
      tools, toolConfig, labels: { purpose: "fixture", key: "data" }, generationConfig: { maxOutputTokens: 82 },
      key: "untrusted-key", accessToken: "not-a-provider-token", providerSpecificData: { apiKey: "foreign" },
      contents: [
        { role: "user", parts: [{ text: "lookup" }] },
        { role: "model", parts: [
          { thought: true, text: "inspect the record", thoughtSignature: signature("reason") },
          { functionCall: { id: "original-call", name: "lookup", args: {} }, thoughtSignature: signature("lookup") },
          { text: "", thoughtSignature: signature("tail") },
        ] },
        { role: "user", parts: [{ functionResponse: { id: "original-call", name: "lookup",
          response: { result: [data], found: false, meta: { function_call: { id: "literal" } } },
          parts: [{ inlineData: { mimeType: "image/png", data: "AQID" }, thoughtSignature: signature("image") }] } }] },
      ],
    };
    const before = structuredClone(input);
    const credentials = { apiKey: "native-preservation" };
    const translated = translateRequest(FORMATS.GEMINI, FORMATS.VERTEX, model, input, true, credentials, "vertex");
    const result = await new VertexExecutor().execute({ model, body: translated, stream: true, credentials, proxyOptions: relay.proxyOptions });
    await result.response.json();
    const wire = relay.seen[0].body;
    expect(wire).toMatchObject({ labels: input.labels, toolConfig, tools, generationConfig: input.generationConfig });
    expect(wire).not.toHaveProperty("key");
    expect(wire).not.toHaveProperty("accessToken");
    expect(wire).not.toHaveProperty("providerSpecificData");
    expect(wire.contents[1]).toEqual(input.contents[1]);
    expect(wire.contents[2].parts[0].inlineData.data).toBe(data.data);
    expect(wire.contents[2].parts[1].functionResponse).toEqual({
      ...input.contents[2].parts[0].functionResponse,
      response: { found: false, result: "", meta: { function_call: { id: "literal" } } },
    });
    expect(input).toEqual(before);
    delete input.contents[1].parts[1].thoughtSignature;
    expect(() => translateRequest(FORMATS.GEMINI, FORMATS.VERTEX, model, input, true, credentials, "vertex"))
      .toThrow(expect.objectContaining({ code: "missing_thought_signature" }));
  });

  it("removes only translated OpenAI Responses identifiers, not id fields inside arguments, results or schemas", async () => {
    const relay = await projectRelay();
    const model = "gemini-2.5-flash";
    const parameters = { type: "object", properties: { id: { type: "string" } } };
    const source = { tools: [{ type: "function", name: "lookup", parameters }], input: [
      { role: "developer", content: "Reply briefly." }, { role: "user", content: "Read" },
      { type: "function_call", call_id: "foreign-call", name: "lookup", arguments: '{"id":"record-id"}' },
      { type: "function_call_output", call_id: "foreign-call", output: '{"id":"record-id","found":false}' },
    ] };
    const credentials = { apiKey: "responses-fixture" };
    const translated = translateRequest(FORMATS.OPENAI_RESPONSES, FORMATS.VERTEX, model, source, false, credentials, "vertex");
    const result = await new VertexExecutor().execute({ model, body: translated, stream: false, credentials, proxyOptions: relay.proxyOptions });
    await result.response.json();
    const wire = relay.seen[0].body;
    expect(wire.systemInstruction.parts).toEqual([{ text: "Reply briefly." }]);
    expect(wire.tools[0].functionDeclarations[0].parametersJsonSchema).toEqual(parameters);
    expect(wire.contents[1].parts).toEqual([{ functionCall: { name: "lookup", args: { id: "record-id" } } }]);
    expect(wire.contents[2].parts).toEqual([{ functionResponse: { name: "lookup", response: { id: "record-id", found: false } } }]);
  });

  it("replays the original signed Vertex call through Chat with real arguments, suffix controls and no synthetic IDs", async () => {
    const relay = await projectRelay();
    const signature = Buffer.from("opaque provider call history").toString("base64");
    const frame = { candidates: [{ content: { role: "model", parts: [{ thoughtSignature: signature, functionCall: {
      id: "native-id", name: "lookup", args: { city: "Tokyo", metric: false }, partialArgs: null, willContinue: null,
    } }] }, finishReason: "STOP" }] };
    const chunks = translateResponse(FORMATS.VERTEX, FORMATS.OPENAI, frame);
    const [call] = chunks.flatMap(chunk => chunk.choices[0].delta.tool_calls ?? []);
    expect(splitToolCallId(call.id)).toEqual({ rawId: "native-id", thoughtSignature: signature });
    expect(JSON.parse(call.function.arguments)).toEqual({ city: "Tokyo", metric: false });
    const model = "gemini-4-argon(high)";
    const input = { messages: [
      { role: "developer", content: "Use concise replies." }, { role: "user", content: "lookup" },
      { role: "assistant", tool_calls: [call] }, { role: "tool", tool_call_id: call.id, content: "found" },
      { role: "user", content: "explain" },
    ], max_tokens: 1500 };
    const credentials = { apiKey: "signed-history-key", providerSpecificData: { projectId: "explicit-project" } };
    const translated = translateRequest(FORMATS.OPENAI, FORMATS.VERTEX, model, input, true, credentials, "vertex");
    const result = await new VertexExecutor().execute({ model, body: translated, stream: true, credentials, proxyOptions: relay.proxyOptions });
    await result.response.json();
    expect(relay.seen[0].path).toBe("/v1/projects/explicit-project/locations/global/publishers/google/models/gemini-4-argon:streamGenerateContent?alt=sse");
    const wire = relay.seen[0].body;
    expect(wire).not.toHaveProperty("model");
    expect(wire.systemInstruction.parts).toEqual([{ text: "Use concise replies." }]);
    expect(wire.generationConfig.maxOutputTokens).toBe(1500);
    expect(wire.generationConfig.thinkingConfig.thinkingLevel.toLowerCase()).toBe("high");
    expect(wire.contents[1].parts).toEqual([{ thoughtSignature: signature, functionCall: { name: "lookup", args: { city: "Tokyo", metric: false } } }]);
    expect(wire.contents[2].parts).toEqual([{ text: "explain" }, { functionResponse: { name: "lookup", response: { result: "found" } } }]);
  });

  it("uses credential transport metadata when no already-resolved options are supplied", async () => {
    const relay = await projectRelay();
    const result = await execute({ apiKey: "metadata-probe-key", providerSpecificData: relay.proxyOptions });
    expect(result.response.status).toBe(200);
    expect(relay.seen).toHaveLength(2);
    expect(network.blocked).toEqual([]);
  });

  it("does not reuse inferred projects across relay policies or store them as explicit configuration", async () => {
    const first = await projectRelay("first-project");
    const second = await projectRelay("second-project");
    const credentials = { apiKey: "policy-isolation-key" };
    await execute(credentials, first.proxyOptions);
    await execute(credentials, first.proxyOptions);
    const result = await execute(credentials, second.proxyOptions);
    expect(first.seen.map(entry => entry.path.includes("/__probe__:"))).toEqual([true, false, false]);
    expect(second.seen.map(entry => entry.path.includes("/__probe__:"))).toEqual([true, false]);
    expect(new URL(result.url).pathname).toBe("/v1/projects/second-project/locations/global/endpoints/openapi/chat/completions");
    expect(credentials.providerSpecificData?.projectId).toBeUndefined();
  });

  it("does not use a warm non-strict cache to bypass a missing strict proxy", async () => {
    const relay = await projectRelay();
    const apiKey = "cache-must-not-bypass-strict-secret";
    await execute({ apiKey }, { ...relay.proxyOptions, strictProxy: false });
    const error = await execute({ apiKey }, { strictProxy: true }).catch(error => error);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).not.toContain(apiKey);
    expect(network.blocked).toEqual([]);
  });

  it.each(["connection", "environment"])("never falls back to direct after a non-strict %s proxy fails", async (kind) => {
    // The original-fetch seam rejects the resolved proxy dispatcher before it
    // can open a socket. A second call via the default agent is a direct leak.
    const url = "http://127.0.0.1:9";
    const apiKey = `failed-${kind}-proxy-secret-key`;
    const proxyOptions = kind === "connection" ? { connectionProxyEnabled: true, connectionProxyUrl: url, strictProxy: false } : null;
    if (kind === "environment") vi.stubEnv("HTTPS_PROXY", url);
    const error = await execute({ apiKey }, proxyOptions).catch(error => error);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).not.toContain(apiKey);
    expect(network.blocked).toHaveLength(1);
    expect(network.rejectedDispatchers[0]).toBeTruthy();
    expect(network.rejectedDispatchers[0]).not.toBe(await getDefaultAgent());
  });

  it("rejects malformed configuration before either OAuth refresh or project discovery", async () => {
    const relay = await projectRelay();
    const adc = JSON.stringify({ type: "authorized_user", client_id: "bad-route-client", client_secret: "fixture-secret", refresh_token: "fixture-refresh", quota_project_id: "bad/project" });
    await expect(new VertexExecutor().execute({ model: "gemini-2.5-flash", body: {}, stream: false,
      credentials: { apiKey: adc }, proxyOptions: relay.proxyOptions })).rejects.toThrow(/project/i);
    expect(relay.seen).toEqual([]);
    expect(network.blocked).toEqual([]);
  });

  it("does not probe an OAuth-only partner connection with no configured project", async () => {
    const relay = await projectRelay();
    await expect(execute({ accessToken: "fixture-token" }, relay.proxyOptions)).rejects.toThrow(/project/i);
    expect(relay.seen).toEqual([]);
    expect(network.blocked).toEqual([]);
  });

  it("cancels configured raw-key generation with the original caller reason", async () => {
    let notify;
    const started = new Promise(resolve => { notify = resolve; });
    const seen = [];
    const { url } = await listen(async (request, _response) => { seen.push(await capture(request)); notify(); });
    const caller = new AbortController();
    const reason = new Error("caller stopped configured generation");
    const pending = new VertexExecutor().execute({ model: "gemini-2.5-flash", body: { contents: [] }, stream: false,
      credentials: { apiKey: "cancel-generation-key", providerSpecificData: { projectId: "research-project", location: "eu" } },
      proxyOptions: { strictProxy: true, vercelRelayUrl: url }, signal: caller.signal });
    const outcome = pending.then(() => "unexpected success", error => error);
    await started;
    caller.abort(reason);
    expect(await within(outcome)).toBe(reason);
    expect(seen).toHaveLength(1);
    expect(seen[0].apiKey).toBe("cancel-generation-key");
    expect(seen[0].path).toBe("/v1/projects/research-project/locations/eu/publishers/google/models/gemini-2.5-flash:generateContent");
    expect(network.blocked).toEqual([]);
  });

  it("refreshes ADC credentials and dispatches using the same strict caller relay", async () => {
    const seen = [];
    const { url } = await listen(async (request, response) => {
      let text = "";
      for await (const chunk of request) text += chunk;
      seen.push({ target: request.headers["x-relay-target"], path: request.headers["x-relay-path"], auth: request.headers.authorization,
        body: request.headers["content-type"].includes("json") ? JSON.parse(text) : Object.fromEntries(new URLSearchParams(text)) });
      response.setHeader("Content-Type", "application/json");
      response.end(seen.length === 1 ? '{"access_token":"fresh-adc-fixture","expires_in":3600}' : '{"id":"adc-result"}');
    });
    const credentials = Object.freeze({ apiKey: JSON.stringify({ type: "authorized_user", client_id: "adc-proxy-client", client_secret: "adc-fixture-secret",
      refresh_token: "adc-fixture-refresh", quota_project_id: "adc-project", token_uri: "https://not-google.invalid/token" }) });
    const result = await new VertexExecutor().execute({ model: "gemini-2.5-flash", body: { contents: [] }, stream: false,
      credentials, proxyOptions: { strictProxy: true, vercelRelayUrl: url } });
    expect(await result.response.json()).toEqual({ id: "adc-result" });
    expect(seen).toEqual([
      { target: "https://oauth2.googleapis.com", path: "/token", auth: undefined,
        body: { grant_type: "refresh_token", client_id: "adc-proxy-client", client_secret: "adc-fixture-secret", refresh_token: "adc-fixture-refresh" } },
      { target: "https://us-central1-aiplatform.googleapis.com", path: "/v1/projects/adc-project/locations/us-central1/publishers/google/models/gemini-2.5-flash:generateContent",
        auth: "Bearer fresh-adc-fixture", body: { contents: [] } },
    ]);
    expect(network.blocked).toEqual([]);
  });

  it.each(["execute", "refreshCredentials"])("mints SA credentials through the resolved strict relay in %s", async (method) => {
    const seen = [];
    const { url } = await listen(async (request, response) => {
      let text = "";
      for await (const chunk of request) text += chunk;
      seen.push({ target: request.headers["x-relay-target"], path: request.headers["x-relay-path"], auth: request.headers.authorization,
        body: request.headers["content-type"].includes("json") ? JSON.parse(text) : Object.fromEntries(new URLSearchParams(text)) });
      response.setHeader("Content-Type", "application/json");
      response.end(seen.length === 1 ? '{"access_token":"fresh-sa-fixture","expires_in":3600}' : '{"id":"sa-result"}');
    });
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
    const credentials = Object.freeze({ apiKey: JSON.stringify({ type: "service_account", client_email: `${method}@fixture.invalid`,
      private_key: privateKey, project_id: "sa-project", token_uri: "https://not-google.invalid/token" }) });
    const executor = new VertexExecutor();
    const proxyOptions = { strictProxy: true, vercelRelayUrl: url };
    const result = method === "execute"
      ? await executor.execute({ model: "gemini-2.5-flash", body: { contents: [] }, stream: false, credentials, proxyOptions })
      : await executor.refreshCredentials(credentials, undefined, proxyOptions);
    expect(method === "execute" ? (await result.response.json()).id : result?.accessToken).toBe(method === "execute" ? "sa-result" : "fresh-sa-fixture");
    expect(seen[0]).toMatchObject({ target: "https://oauth2.googleapis.com", path: "/token",
      body: { grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: expect.any(String) } });
    if (method === "execute") expect(seen[1]).toMatchObject({ target: "https://us-central1-aiplatform.googleapis.com",
      path: "/v1/projects/sa-project/locations/us-central1/publishers/google/models/gemini-2.5-flash:generateContent", auth: "Bearer fresh-sa-fixture" });
    expect(network.blocked).toEqual([]);
  });

  it("rejects caller cancellation before reactive credential refresh", async () => {
    const caller = new AbortController();
    const reason = new Error("caller stopped before refresh");
    caller.abort(reason);
    await expect(new VertexExecutor().refreshCredentials({ apiKey: "fixture-key" }, undefined, null, caller.signal)).rejects.toBe(reason);
    expect(network.blocked).toEqual([]);
  });

  it.each(["ADC execution", "SA execution", "SA reactive refresh"])("cancels an in-flight %s through the compatible optional refresh signal", async (kind) => {
    let notify;
    const started = new Promise(resolve => { notify = resolve; });
    let requests = 0;
    const { url } = await listen(async (request, _response) => {
      for await (const _chunk of request) { /* drain the token request */ }
      requests++;
      notify();
    });
    let apiKey;
    if (kind === "ADC execution") {
      apiKey = JSON.stringify({ type: "authorized_user", client_id: "adc-cancel-client", client_secret: "fixture-secret",
        refresh_token: "adc-cancel-refresh", quota_project_id: "adc-project" });
    } else {
      const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
      apiKey = JSON.stringify({ type: "service_account", client_email: `${kind.replaceAll(" ", "-")}@cancel-fixture.invalid`, private_key: privateKey, project_id: "sa-project" });
    }
    const executor = new VertexExecutor();
    const caller = new AbortController();
    const reason = new Error(`caller stopped ${kind}`);
    const proxyOptions = { strictProxy: true, vercelRelayUrl: url };
    const pending = kind === "SA reactive refresh"
      ? executor.refreshCredentials({ apiKey }, undefined, proxyOptions, caller.signal)
      : executor.execute({ model: "gemini-2.5-flash", body: { contents: [] }, stream: false, credentials: { apiKey }, proxyOptions, signal: caller.signal });
    const outcome = pending.then(() => "unexpected success", error => error);
    await started;
    caller.abort(reason);
    expect(await within(outcome)).toBe(reason);
    expect(requests).toBe(1);
    expect(network.blocked).toEqual([]);
  });

  it.each(["probe", "generation"])("never forwards credentialed %s requests to a redirect target", async (phase) => {
    let redirected = 0;
    const target = await listen((_request, response) => { redirected++; probeResponse(response); });
    const relay = await listen(async (request, response) => { await capture(request); response.writeHead(302, { Location: target.url }); response.end(); });
    const credentials = { apiKey: `redirect-${phase}-secret`, ...(phase === "generation" ? { providerSpecificData: { projectId: "research-project" } } : {}) };
    const error = await execute(credentials, { strictProxy: true, vercelRelayUrl: relay.url }).catch(error => error);
    expect(error).toBeInstanceOf(Error);
    expect(redirected).toBe(0);
    expect(error.message).not.toContain(`redirect-${phase}-secret`);
  });
});

describe("Vertex project discovery cancellation and untrusted responses", () => {
  it("does not dial for a caller already aborted with an ordinary Error", async () => {
    const relay = await projectRelay();
    const caller = new AbortController();
    const reason = new Error("caller stopped before discovery");
    caller.abort(reason);
    await expect(execute({ apiKey: "preabort-key" }, relay.proxyOptions, { signal: caller.signal })).rejects.toBe(reason);
    expect(relay.seen).toEqual([]);
    expect(network.blocked).toEqual([]);
  });

  it.each(["headers", "body"])("cancels while probe %s are pending and never dispatches generation", async (phase) => {
    let notify;
    let requests = 0;
    const started = new Promise(resolve => { notify = resolve; });
    const { url } = await listen(async (request, response) => {
      await capture(request);
      requests++;
      if (phase === "body") { response.writeHead(404, { "Content-Type": "application/json" }); response.write('{"error":{"message":"projects/123456789012/'); }
      notify("started");
    });
    const caller = new AbortController();
    const reason = new Error(`caller stopped during ${phase}`);
    const pending = execute({ apiKey: `cancel-${phase}-key` }, { strictProxy: true, vercelRelayUrl: url }, { signal: caller.signal });
    const outcome = pending.then(() => "unexpected success", error => error);
    expect(await within(Promise.race([started, outcome]))).toBe("started");
    caller.abort(reason);
    expect(await within(outcome)).toBe(reason);
    expect(requests).toBe(1);
    expect(network.blocked).toEqual([]);
  });

  it.each(["headers", "body"])("enforces a discovery deadline while %s are pending", async (phase) => {
    let notify;
    let requests = 0;
    const started = new Promise(resolve => { notify = resolve; });
    const { url } = await listen(async (request, response) => {
      await capture(request);
      requests++;
      if (phase === "body") { response.writeHead(404, { "Content-Type": "application/json" }); response.write('{"error":{"message":"projects/123456789012/'); }
      notify("started");
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const outcome = execute({ apiKey: `deadline-${phase}-secret` }, { strictProxy: true, vercelRelayUrl: url })
      .then(() => "unexpected success", error => error);
    expect(await Promise.race([started, outcome])).toBe("started");
    await vi.advanceTimersByTimeAsync(10_001);
    vi.useRealTimers();
    const error = await within(outcome);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(/timed out|deadline/i);
    expect(error.message).not.toContain(`deadline-${phase}-secret`);
    expect(requests).toBe(1);
    expect(network.blocked).toEqual([]);
  });

  it.each([401, 403, 429, 500])("does not infer a project from a denial/failure (HTTP %s) or cache it", async (status) => {
    const seen = [];
    const { url } = await listen(async (request, response) => { seen.push(await capture(request)); probeResponse(response, "123456789012", status); });
    for (let attempt = 0; attempt < 2; attempt++) {
      const error = await execute({ apiKey: `denial-${status}-secret` }, { strictProxy: true, vercelRelayUrl: url }).catch(error => error);
      expect(error).toBeInstanceOf(Error);
      expect(error.message).not.toContain(`denial-${status}-secret`);
    }
    expect(seen.map(entry => entry.path.includes("/__probe__:"))).toEqual([true, true]);
  });

  it.each(["bad?key=secret", "..", "123456%2Fmalformed"])("rejects an unsafe inferred project without a generation request (%s)", async (project) => {
    let requests = 0;
    const { url } = await listen(async (request, response) => { await capture(request); requests++; probeResponse(response, project); });
    const error = await execute({ apiKey: "malformed-probe-secret" }, { strictProxy: true, vercelRelayUrl: url }).catch(error => error);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).not.toContain(project);
    expect(requests).toBe(1);
    expect(network.blocked).toEqual([]);
  });

  it("does not promote malformed or unrelated 404 metadata into a project, even on a repeated key", async () => {
    const resource = "projects/research-project/locations/global/publishers/google/models/__probe__";
    const message = `Publisher Model \`${resource}\` was not found`;
    const valid = { error: { code: 404, status: "NOT_FOUND", message } };
    const malformed = [
      { error: { code: 403, message } },
      { error: { status: "PERMISSION_DENIED", message } },
      { error: { message: `Echo: ${message}` } },
      { error: { message: message.replace("__probe__", "different-model") } },
      { error: { message: message.replace("global", "invalid-region1") } },
      { error: { message: message.replace("`projects/", "projects/") } },
      { error: { message: `${message}, alternative projects/unrelated-project/` } },
      { error: { message: message.replace("research-project", "echo-probe-key") } },
      [valid, valid],
    ];
    const replies = [
      ...malformed.map(data => ({ data: JSON.stringify(data) })),
      { type: "text/html", data: JSON.stringify(valid) },
      { range: "bytes 0-100/200", data: JSON.stringify(valid) },
      { data: Buffer.concat([Buffer.from('{"ignored":"'), Buffer.from([0xff]), Buffer.from(`",${JSON.stringify(valid).slice(1)}`)]) },
    ];
    const seen = [];
    const { url } = await listen(async (request, response) => {
      const entry = await capture(request);
      seen.push(entry);
      if (!entry.path.includes("/__probe__:")) return response.end('{"ok":true}');
      const reply = replies[seen.length - 1] ?? { data: JSON.stringify([valid]) };
      response.writeHead(404, { "Content-Type": reply.type || "application/json", ...(reply.range && { "Content-Range": reply.range }) });
      response.end(reply.data);
    });
    const dispatch = () => execute({ apiKey: "echo-probe-key" }, { strictProxy: true, vercelRelayUrl: url });
    for (let i = 0; i < replies.length; i++) {
      await expect(dispatch()).rejects.toThrow(/project|discovery/i);
      expect(seen.at(-1).path).toContain("/__probe__:");
    }
    expect(await (await dispatch()).response.json()).toEqual({ ok: true });
    expect(seen.at(-1).path).toBe("/v1/projects/research-project/locations/global/endpoints/openapi/chat/completions");
    expect(seen).toHaveLength(replies.length + 2);
  });

  it("never caches an inferred project containing trailing line breaks", async () => {
    let requests = 0;
    const { url } = await listen(async (request, response) => { await capture(request); requests++; probeResponse(response, "research-project\n"); });
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(execute({ apiKey: "newline-probe-key" }, { strictProxy: true, vercelRelayUrl: url })).rejects.toThrow(/project/i);
    }
    expect(requests).toBe(2);
  });

  it("bounds a chunked project-error body instead of consuming or trusting unlimited JSON", async () => {
    let requests = 0;
    const { url } = await listen(async (request, response) => {
      await capture(request);
      requests++;
      response.writeHead(404, { "Content-Type": "application/json" });
      response.write('{"error":{"message":"projects/123456789012/');
      response.end(`${"x".repeat(64 * 1024)}"}}`);
    });
    await expect(execute({ apiKey: "oversize-probe-key" }, { strictProxy: true, vercelRelayUrl: url })).rejects.toThrow(/project|discovery/i);
    expect(requests).toBe(1);
  });

  it("expires cached project discoveries within six minutes", async () => {
    const relay = await projectRelay();
    await execute({ apiKey: "expiry-probe-key" }, relay.proxyOptions);
    await execute({ apiKey: "expiry-probe-key" }, relay.proxyOptions);
    expect(relay.seen.filter(entry => entry.path.includes("/__probe__:"))).toHaveLength(1);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6 * 60 * 1000);
    await execute({ apiKey: "expiry-probe-key" }, relay.proxyOptions);
    expect(relay.seen.filter(entry => entry.path.includes("/__probe__:"))).toHaveLength(2);
  });

  it("bounds the project cache rather than retaining every raw API-key discovery", async () => {
    const relay = await projectRelay();
    await execute({ apiKey: "bounded-cache-first-key" }, relay.proxyOptions);
    for (let index = 0; index < 256; index++) await execute({ apiKey: `bounded-cache-key-${index}` }, relay.proxyOptions);
    const previous = relay.seen.length;
    await execute({ apiKey: "bounded-cache-first-key" }, relay.proxyOptions);
    expect(relay.seen.slice(previous).map(entry => entry.path.includes("/__probe__:"))).toEqual([true, false]);
  }, 15000);
});
