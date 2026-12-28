import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureExpectedDiagnostics } from "../helpers/expectedDiagnostics.js";

let diagnostics;
beforeEach(() => { diagnostics = captureExpectedDiagnostics(); });
afterEach(() => { diagnostics.verify(); });

// Exercise the public handler, real Copilot executor, account health, combo
// routing and response correlation. Persistence and upstream transport are fake.
const io = vi.hoisted(() => ({
  connections: [], combo: null, transport: vi.fn(), unexpectedNetwork: vi.fn(), unexpectedDb: vi.fn(),
  getProviderConnections: vi.fn(), getProviderConnectionById: vi.fn(), updateProviderConnection: vi.fn(),
  getSettings: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getProviderConnections: io.getProviderConnections, getProviderConnectionById: io.getProviderConnectionById,
  updateProviderConnection: io.updateProviderConnection, getSettings: io.getSettings,
  isApiKeyRequired: settings => settings.requireApiKey === true, validateApiKey: vi.fn(async () => false),
  getProxyPools: vi.fn(async () => []), getModelAliases: vi.fn(async () => ({})),
  getProviderNodes: vi.fn(async () => []), getComboByName: vi.fn(async name => name === io.combo?.name ? io.combo : null),
}));
vi.mock("../../src/lib/db/repos/aliasRepo.js", () => ({ getCustomModels: vi.fn(async () => []) }));
vi.mock("../../src/lib/db/driver.js", () => ({ getAdapter: io.unexpectedDb, getAdapterSync: io.unexpectedDb }));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledByProvider: vi.fn(async () => []) }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: vi.fn(async () => ({})), pickProxyPoolId: vi.fn() }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(), appendRequestLog: vi.fn(async () => {}), saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {}), enqueueRequestUsage: vi.fn(async () => ({ accepted: true })),
}));
vi.mock("@/lib/pxpipe/events.js", () => ({ appendPxpipeEvent: vi.fn() }));
vi.mock("@/lib/pxpipe/loader.js", () => ({ getTransform: vi.fn(async () => null) }));
vi.mock("@/sse/utils/logger.js", () => ({
  debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), nextTag: vi.fn(() => ""),
  tagForSession: vi.fn(() => ""), line: vi.fn(), errorLine: vi.fn(), fmtThink: vi.fn(() => "auto"),
  request: vi.fn(), response: vi.fn(), stream: vi.fn(), maskKey: vi.fn(() => "synthetic"),
}));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest: vi.fn(), logRawRequest: vi.fn(), logTargetRequest: vi.fn(),
  logProviderResponse: vi.fn(), logConvertedResponse: vi.fn(), logError: vi.fn(),
  appendProviderChunk: vi.fn(), appendConvertedChunk: vi.fn(), flush: vi.fn(),
}) }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.transport }));
vi.mock("../../open-sse/executors/index.js", async () => {
  const { GithubExecutor } = await import("../../open-sse/executors/github.js");
  const github = new GithubExecutor();
  return {
    getExecutor: provider => {
      if (provider !== "github") throw new Error(`Unexpected executor ${provider}`);
      return github;
    },
    hasSpecializedExecutor: provider => provider === "github",
  };
});
vi.mock("../../open-sse/translator/concerns/image.js", () => ({
  encodeDataUri: (mimeType, base64) => `data:${mimeType};base64,${base64}`,
  parseDataUri: () => null, fetchImageAsBase64: async () => null,
}));

const { handleChat } = await import("@/sse/handlers/chat.js");
const { clearCopilotModelCache, resolveCopilotModels } = await import("../../open-sse/services/copilotModels.js");

const model = "gpt-5.3-codex";
const capable = "gpt-5.5";
const contextMessage = "Your input exceeds the context window of this model. Please adjust your input and try again.";
const privateHistory = "synthetic private conversation to retain";

function connection(id) {
  return {
    id, provider: "github", authType: "oauth", accessToken: "synthetic-oauth", isActive: true,
    providerSpecificData: { copilotToken: `synthetic-copilot-${id}`, copilotTokenExpiresAt: Math.floor(Date.now() / 1000) + 3600 },
  };
}

function request({ endpoint = "/v1/chat/completions", requestedModel = `gh/${model}`, stream = false, signal, extra } = {}) {
  const content = [{ role: "user", content: privateHistory }];
  const body = endpoint === "/v1/responses" ? { input: content } : { messages: content };
  return new Request(`http://localhost:20128${endpoint}`, {
    method: "POST", headers: { "content-type": "application/json" }, signal,
    body: JSON.stringify({ model: requestedModel, stream, ...body, ...extra }),
  });
}

function rejected(error = { message: contextMessage, code: "invalid_request_body" }, extra = {}) {
  return Response.json({ error, ...extra }, { status: 400, headers: { "retry-after": "120", "x-request-id": "upstream_fixture" } });
}

function succeeded() {
  return Response.json({ id: "chatcmpl_fixture", object: "chat.completion", model: capable,
    choices: [{ index: 0, message: { role: "assistant", content: "offline answer" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } });
}

function noHealthWrites() {
  expect(io.updateProviderConnection.mock.calls.filter(([, patch]) =>
    Object.keys(patch).some(key => key.startsWith("modelLock_") || key === "lastError") || patch.testStatus === "unavailable"
  )).toEqual([]);
}

beforeEach(async () => {
  vi.clearAllMocks();
  io.transport.mockReset();
  io.unexpectedNetwork.mockReset().mockImplementation(() => { throw new Error("Unexpected real network"); });
  io.unexpectedDb.mockReset().mockImplementation(() => { throw new Error("Unexpected real database"); });
  vi.stubGlobal("fetch", io.unexpectedNetwork);
  io.connections = [connection("account-a"), connection("account-b")];
  clearCopilotModelCache();
  for (const account of io.connections) {
    io.transport.mockResolvedValueOnce(Response.json({ data: [
      { id: model, capabilities: { type: "chat" }, supported_endpoints: ["/responses"] },
      { id: capable, capabilities: { type: "chat" }, supported_endpoints: ["/chat/completions"] },
      { id: "grok-4.7", capabilities: { type: "chat" }, supported_endpoints: ["/responses"] },
      { id: "fixture-reasoner", supported_endpoints: ["/responses"], capabilities: {
        type: "chat", supports: { tool_calls: false, vision: false, streaming: false, reasoning_effort: ["low", "xhigh"] },
      } },
    ] }));
    await resolveCopilotModels(account, { allowRefresh: false });
  }
  io.transport.mockClear();
  io.combo = null;
  io.getSettings.mockResolvedValue({ requireApiKey: false, fallbackStrategy: "fill-first", quotaAwareSelection: false, comboStrategy: "fallback" });
  io.getProviderConnections.mockImplementation(async ({ provider, isActive } = {}) => io.connections
    .filter(conn => (!provider || conn.provider === provider) && (!isActive || conn.isActive)).map(conn => structuredClone(conn)));
  io.getProviderConnectionById.mockImplementation(async id => {
    const conn = io.connections.find(candidate => candidate.id === id);
    return conn ? structuredClone(conn) : null;
  });
  io.updateProviderConnection.mockImplementation(async (id, patch) => {
    const conn = io.connections.find(candidate => candidate.id === id);
    if (!conn) throw new Error("Unknown synthetic account");
    Object.assign(conn, structuredClone(patch));
    return structuredClone(conn);
  });
});

afterEach(() => {
  try {
    expect(io.unexpectedNetwork).not.toHaveBeenCalled();
    expect(io.unexpectedDb).not.toHaveBeenCalled();
  } finally { clearCopilotModelCache(); vi.unstubAllGlobals(); }
});

describe("Copilot native requests and responses through real routing", () => {
  const native = {
    id: "resp_fixture", object: "response", status: "completed", model,
    output: [{ type: "message", id: "msg_fixture", role: "assistant", status: "completed",
      content: [{ type: "output_text", text: "wire answer", annotations: [] }] }],
    usage: { input_tokens: 11, output_tokens: 2, total_tokens: 13 },
  };

  it("preserves scoped and incremental tool schemas, custom input, selectors and typed outputs on the first Responses call", async () => {
    const parameters = {
      type: "object", properties: { timeout_ms: { type: "number" }, optional: { type: ["string", "null"] } },
      additionalProperties: false, required: ["timeout_ms"],
    };
    const extra = {
      store: false, max_output_tokens: 2400,
      input: [
        { type: "additional_tools", tools: [{ type: "namespace", name: "collaboration", tools: [
          { type: "function", name: "wait_agent", parameters, strict: false },
        ] }] },
        { type: "message", role: "user", content: [{ type: "input_text", text: "inspect" }] },
        { type: "custom_tool_call", name: "edit", call_id: "call_edit", input: "keep\\nthis literal" },
        { type: "custom_tool_call_output", call_id: "call_edit", output: [{ type: "input_text", text: "{\"type\":\"number\"}" }] },
        { type: "reasoning", encrypted_content: "fixture-opaque", summary: [] },
      ],
      tools: [
        { type: "custom", name: "edit", format: { type: "text" } },
        { type: "function", name: "read", strict: true, parameters: {
          type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false,
        } },
        { type: "web_search", external_web_access: false },
      ],
      tool_choice: { type: "custom", name: "edit" },
    };
    io.transport.mockResolvedValueOnce(Response.json(native));
    const response = await handleChat(request({ endpoint: "/v1/responses", requestedModel: "gh/gpt-6.2-astra", extra }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ object: "response", model: "gh/gpt-6.2-astra", output: native.output });
    expect(io.transport).toHaveBeenCalledOnce();
    const [[url, options]] = io.transport.mock.calls;
    expect(url).toBe("https://api.githubcopilot.com/responses");
    expect(options.headers.Accept).toBe("application/json");
    const sent = JSON.parse(options.body);
    expect(sent).toMatchObject({ model: "gpt-6.2-astra", stream: false, tool_choice: extra.tool_choice, max_output_tokens: 2400 });
    expect(sent.tools).toEqual(extra.tools);
    expect(sent.input).toEqual(extra.input);
    expect(sent).not.toHaveProperty("messages");
    noHealthWrites();
  });

  it.each([
    [{ tools: [{ type: "function", name: "read", parameters: { type: "object" } }] }, "tools"],
    [{ input: [{ type: "additional_tools", tools: [{ type: "custom", name: "edit" }] }] }, "input.0.tools"],
    [{ input: [{ role: "user", content: [{ type: "input_image", image_url: "data:image/png;base64,AA==" }] }] }, "input.0.content.0"],
    [{ reasoning: { effort: "high" } }, "reasoning.effort"],
    [{ stream: true }, "stream"],
  ])("rejects explicit live capability mismatches before sending %s", async (extra, param) => {
    const response = await handleChat(request({ endpoint: "/v1/responses", requestedModel: "gh/fixture-reasoner", extra }));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatchObject({ code: "unsupported_parameter", param });
    expect(io.transport).not.toHaveBeenCalled();
    noHealthWrites();
  });

  it("uses a current, exact account effort list without interpreting image-like application data as media", async () => {
    const extra = {
      reasoning: { effort: "xhigh", summary: "detailed" },
      input: [{ role: "user", content: [{ type: "input_text", text: '{"type":"input_image","image_url":"literal"}' }] }],
    };
    io.transport.mockResolvedValueOnce(Response.json(native));
    const response = await handleChat(request({ endpoint: "/v1/responses", requestedModel: "gh/fixture-reasoner", extra }));
    expect(response.status).toBe(200);
    expect(io.transport).toHaveBeenCalledOnce();
    const [[url, init]] = io.transport.mock.calls;
    expect(url).toBe("https://api.githubcopilot.com/responses");
    const sent = JSON.parse(init.body);
    expect(sent).toMatchObject({ model: "fixture-reasoner", ...extra });
    expect(sent).not.toHaveProperty("thinking");
    noHealthWrites();
  });

  it("preserves an integration denial without trying a second endpoint or another account", async () => {
    io.transport.mockImplementation(async () => rejected({
      type: "invalid_request_error", code: "model_not_supported", param: "model", message: "The requested model is not supported.",
    }));
    const response = await handleChat(request({ requestedModel: "gh/gpt-6.2-astra" }));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatchObject({ code: "model_not_supported", param: "model" });
    expect(io.transport.mock.calls.map(([url]) => url)).toEqual(["https://api.githubcopilot.com/chat/completions"]);
    noHealthWrites();
  });

  it("converts native Responses JSON to a Chat answer with usage rather than reading it as empty SSE", async () => {
    io.transport.mockResolvedValueOnce(Response.json(native));
    const response = await handleChat(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      object: "chat.completion", model: `gh/${model}`,
      choices: [{ message: { role: "assistant", content: "wire answer" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 11, completion_tokens: 2, total_tokens: 13 },
    });
    expect(io.transport).toHaveBeenCalledOnce();
    expect(JSON.parse(io.transport.mock.calls[0][1].body)).toMatchObject({ model, stream: false });
    noHealthWrites();
  });

  it.each([false, true])("round-trips scoped Grok function identities from the opener through completion, stream=%s", async stream => {
    const fn = { type: "function", name: "lookup", strict: false, parameters: { type: "object", properties: {} } };
    const tools = [fn, ...["left", "right"].map(name => ({ type: "namespace", name, tools: [fn] }))];
    const target = { endpoint: "/v1/responses", requestedModel: "gh/grok-4.7", stream };
    let wire;
    io.transport.mockImplementationOnce(async (_url, init) => {
      wire = JSON.parse(init.body);
      const items = wire.tools.map(({ name }, index) => ({
        type: "function_call", id: `fc_${index}`, name, call_id: `call_${index}`, arguments: "{}", status: "completed",
      }));
      const name = wire.tools[1].name;
      const response = { ...native, output: [
        ...items, { type: "web_search_call", id: "ws_3", name, status: "completed" },
        { ...items[1], id: "fc_4", call_id: "call_4", namespace: "foreign" },
      ] };
      if (!stream) return Response.json(response);
      const frames = [
        { type: "response.created", response: { ...native, status: "in_progress", output: [] } },
        { type: "response.output_item.added", output_index: 1, item: { ...items[1], status: "in_progress", arguments: "" } },
        { type: "response.function_call_arguments.delta", output_index: 1, item_id: "fc_1", delta: "{}" },
        { type: "response.function_call_arguments.done", output_index: 1, item_id: "fc_1", name, arguments: "{}" },
        { type: "response.output_item.done", output_index: 1, item: items[1] },
        { type: "response.completed", response },
      ];
      return new Response(frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(""),
        { headers: { "content-type": "text/event-stream" } });
    });
    const response = await handleChat(request({ ...target, extra: { tools } }));
    expect(response.status).toBe(200);
    const aliased = wire.tools[1].name;
    expect(new Set(wire.tools.map(tool => tool.name)).size).toBe(3);
    expect(wire.tools.every(tool => tool.type === "function")).toBe(true);
    let completion;
    if (stream) {
      const events = (await response.text()).split(/\r?\n/).filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
      for (const type of ["response.output_item.added", "response.output_item.done"]) {
        expect(events.find(event => event.type === type).item).toMatchObject({
          type: "function_call", call_id: "call_1", name: fn.name, namespace: "left",
        });
      }
      expect(events.find(event => event.type === "response.function_call_arguments.done")).toMatchObject({
        item_id: "fc_1", name: fn.name, namespace: "left", arguments: "{}",
      });
      completion = events.find(event => event.type === "response.completed").response;
    } else completion = await response.json();
    expect(completion.usage).toMatchObject(native.usage);
    expect(completion.output.map(({ type, name, namespace }) => [type, name, namespace])).toEqual([
      ["function_call", fn.name, undefined], ["function_call", fn.name, "left"], ["function_call", fn.name, "right"],
      ["web_search_call", aliased, undefined], ["function_call", aliased, "foreign"],
    ]);
    // A caller may use yesterday's generated spelling as a literal global name.
    io.transport.mockResolvedValueOnce(Response.json({ ...native, output: [{
      type: "function_call", call_id: "new_call", name: aliased, arguments: "{}", status: "completed",
    }] }));
    const next = await handleChat(request({ ...target, stream: false, extra: { tools: [{ ...fn, name: aliased }] } }));
    const [literal] = (await next.json()).output;
    expect(literal.name).toBe(aliased);
    expect(literal).not.toHaveProperty("namespace");
    expect(io.transport).toHaveBeenCalledTimes(2);
    noHealthWrites();
  });

  it("preserves genuine Responses SSE events and terminal metadata", async () => {
    const frames = [
      { type: "response.created", response: { ...native, status: "in_progress", output: [] } },
      { type: "response.output_text.delta", output_index: 0, content_index: 0, item_id: "msg_fixture", delta: "wire answer" },
      { type: "response.completed", response: native },
    ];
    io.transport.mockResolvedValueOnce(new Response(frames.map(event =>
      `event: ${event.type}\r\ndata: ${JSON.stringify(event)}\r\n\r\n`).join(""), { headers: { "content-type": "text/event-stream" } }));
    const response = await handleChat(request({ endpoint: "/v1/responses", stream: true }));
    expect(response.status).toBe(200);
    const events = (await response.text()).split(/\r?\n/).filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
    expect(events.filter(frame => frame.type === "response.output_text.delta")).toMatchObject([{ delta: "wire answer" }]);
    expect(events.filter(frame => frame.type === "response.completed")).toMatchObject([{
      response: { id: native.id, output: native.output, usage: native.usage },
    }]);
    expect(io.transport).toHaveBeenCalledOnce();
    noHealthWrites();
  });
});

describe("Copilot context overflow through real routing", () => {
  it.each([
    ["/v1/chat/completions", false], ["/v1/chat/completions", true],
    ["/v1/responses", false], ["/v1/responses", true],
  ])("returns the structured terminal HTTP error for %s stream=%s without rotating or locking accounts", async (endpoint, stream) => {
    io.transport.mockImplementation(async () => rejected({ message: contextMessage, code: "invalid_request_body", debug: "private-field" }, { debug: "private-outer" }));
    const response = await handleChat(request({ endpoint, stream }), null, "req_client_fixture");
    expect(response.status).toBe(400);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("retry-after")).toBeNull();
    const body = await response.json();
    expect(body.error).toMatchObject({ message: contextMessage, type: "invalid_request_error", code: "context_length_exceeded", request_id: "req_client_fixture" });
    expect(JSON.stringify(body)).not.toMatch(/private-field|private-outer|synthetic-oauth|synthetic-copilot|synthetic private conversation/);
    expect(io.transport).toHaveBeenCalledTimes(1);
    expect(io.transport.mock.calls[0][0]).toBe("https://api.githubcopilot.com/responses");
    noHealthWrites();
  });

  it("leaves the same account available for a later valid request", async () => {
    io.transport.mockResolvedValueOnce(rejected());
    await handleChat(request());
    // Return an unrelated request error so this control does not depend on a
    // successful upstream stream or mutate health on success.
    io.transport.mockResolvedValueOnce(rejected({ message: "Invalid parameter temperature", code: "invalid_parameter", param: "temperature" }));
    const response = await handleChat(request());
    expect((await response.json()).error).toMatchObject({ code: "invalid_parameter", param: "temperature" });
    expect(io.transport).toHaveBeenCalledTimes(2);
    expect(io.getProviderConnectionById.mock.calls.every(([id]) => id === "account-a")).toBe(true);
    noHealthWrites();
  });

  it.each(["/v1/chat/completions", "/v1/responses"])("tries a larger-capable combo member for %s without altering history or account health", async endpoint => {
    io.combo = { name: "large-context-combo", models: [`gh/${model}`, `gh/${capable}`] };
    io.transport.mockImplementation(async (_url, init) => JSON.parse(init.body).model === model ? rejected() : succeeded());
    const response = await handleChat(request({ endpoint, requestedModel: io.combo.name }));
    expect(response.status).toBe(200);
    expect(JSON.stringify(await response.json())).toContain("offline answer");
    expect(io.transport).toHaveBeenCalledTimes(2);
    expect(io.transport.mock.calls.map(([, init]) => JSON.parse(init.body).model)).toEqual([model, capable]);
    for (const [, init] of io.transport.mock.calls) expect(init.body).toContain(privateHistory);
    noHealthWrites();
  });

  it.each([
    { message: "prompt is too long: 233153 tokens > 200000 maximum", type: "invalid_request_error" },
    { message: "the request exceeds the available context size" },
    { message: "Input token exceed the limit", type: "invalid_request_error", code: "quota_limit_reached" },
  ])("advances past an exact context rejection without retrying the same model or changing account health: $message", async error => {
    io.combo = { name: "native-limits", models: [`gh/${model}`, `gh/${capable}`] };
    io.transport.mockImplementation(async (_url, init) => JSON.parse(init.body).model === model ? rejected(error) : succeeded());
    const response = await handleChat(request({ requestedModel: io.combo.name }));
    expect(response.status).toBe(200);
    expect((await response.json()).choices[0].message.content).toBe("offline answer");
    expect(io.transport.mock.calls.map(([, init]) => JSON.parse(init.body).model)).toEqual([model, capable]);
    for (const [, init] of io.transport.mock.calls) expect(init.body).toContain(privateHistory);
    noHealthWrites();
  });

  it("treats incurred work as authoritative even on an otherwise eligible overflow", async () => {
    io.combo = { name: "metered-overflow", models: [`gh/${model}`, `gh/${capable}`] };
    io.transport.mockImplementation(async () => rejected({
      type: "invalid_request_error", message: "prompt is too long: 233153 tokens > 200000 maximum",
    }, { usage: { cost: 0.02 } }));
    const response = await handleChat(request({ requestedModel: io.combo.name }));
    expect(response.status).toBe(400);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(io.transport).toHaveBeenCalledOnce();
    noHealthWrites();
  });

  it("retains the final structured context error when all configured combo models reject it", async () => {
    io.combo = { name: "all-too-small", models: [`gh/${model}`, `gh/${capable}`] };
    io.transport.mockImplementation(async () => rejected());
    const response = await handleChat(request({ requestedModel: io.combo.name }));
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("context_length_exceeded");
    expect(io.transport).toHaveBeenCalledTimes(2);
    noHealthWrites();
  });

  it("still falls back across fake accounts for a genuine typed quota error", async () => {
    diagnostics.expectError("❌ github [429]: [429]: Quota exceeded (rate_limit_exceeded)");
    diagnostics.expectError("❌ github [429]: [429]: Quota exceeded (rate_limit_exceeded)");
    io.transport.mockImplementation(async () => Response.json({ error: {
      message: "Quota exceeded", type: "rate_limit_error", code: "rate_limit_exceeded",
    } }, { status: 429, headers: { "retry-after": "30" } }));
    const response = await handleChat(request());
    expect(response.status).toBe(429);
    expect((await response.json()).error.code).toBe("rate_limit_exceeded");
    expect(io.transport.mock.calls.map(([, init]) => init.headers.Authorization)).toEqual([
      "Bearer synthetic-copilot-account-a", "Bearer synthetic-copilot-account-b",
    ]);
    // These are in-memory fake records only; the real DB and network are guarded.
    expect(io.updateProviderConnection).toHaveBeenCalledTimes(2);
    expect(io.connections.every(conn => conn.testStatus === "unavailable")).toBe(true);
  });

  it.each([
    ["/v1/chat/completions", `Invalid parameter value: "${contextMessage} quota exhausted; retry in 6 hours"`],
    ["/v1/responses", `Invalid parameter value: "${contextMessage} quota exhausted; retry in 6 hours"`],
    ["/v1/chat/completions", `Bad input: "${contextMessage} quota exhausted; retry in 6 hours; debug: private"`],
    ["/v1/responses", `Bad input: "${contextMessage} quota exhausted; retry in 6 hours; debug: private"`],
    ["/v1/responses", `Bad input: "${contextMessage} quota exhausted; retry in 6 hours; ${"x".repeat(700)}"`],
  ])("preserves unrelated validation and quoted malicious text in a %s combo", async (endpoint, message) => {
    io.combo = { name: "validation-combo", models: [`gh/${model}`, `gh/${capable}`] };
    io.transport.mockImplementation(async () => rejected({ message, code: "invalid_request_body" }));
    const response = await handleChat(request({ endpoint, requestedModel: io.combo.name }));
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error.code).toBe("invalid_request_body");
    expect(JSON.stringify(body)).not.toContain("debug: private");
    expect(response.headers.get("retry-after")).toBeNull();
    expect(io.transport).toHaveBeenCalledTimes(1);
    noHealthWrites();
  });

  it("keeps caller abort terminal while reading a partial error, without trying another model or account", async () => {
    io.combo = { name: "abort-combo", models: [`gh/${model}`, `gh/${capable}`] };
    let reading;
    const started = new Promise(resolve => { reading = resolve; });
    const cancel = vi.fn();
    io.transport.mockImplementation(async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('{"error":{"message":"')); },
      pull() { reading(); }, cancel,
    }, { highWaterMark: 0 }), { status: 400 }));
    const abort = new AbortController();
    const pending = handleChat(request({ endpoint: "/v1/responses", requestedModel: io.combo.name, stream: true, signal: abort.signal }));
    await started;
    abort.abort(new Error("synthetic caller left"));
    const response = await pending;
    expect(response.status).toBe(499);
    expect(io.transport).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
    noHealthWrites();
  });
});
