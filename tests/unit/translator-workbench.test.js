import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/translator/translate/route.js";

const store = vi.hoisted(() => ({
  getProviderConnections: vi.fn(), getProviderNodes: vi.fn(), getModelAliases: vi.fn(), getComboByName: vi.fn(),
  getDeclaredModelCaps: vi.fn(),
}));
vi.mock("@/lib/localDb.js", () => store);
vi.mock("@/lib/db/index.js", () => store);
vi.mock("open-sse/providers/declaredCaps.js", () => store);

const post = (step, body) => POST(new Request("http://localhost/api/translator/translate", {
  method: "POST", body: JSON.stringify({ step, body }),
}));
const messages = [{ role: "user", content: "Synthetic prompt" }];
const completion = { model: "fixture", choices: [{ index: 0, message: { role: "assistant", content: "A reply" }, finish_reason: "stop" }] };
const delta = (content, finish_reason = null, index = 0) => ({ choices: [{ index, delta: { content }, finish_reason }] });
const data = chunk => `data: ${JSON.stringify(chunk)}\r\n\r\n`;
const done = "data: [DONE]\r\n\r\n";

async function preview(step, body) {
  const response = await post(step, body);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.status).toBe(200);
  const value = await response.json();
  expect(value.success).toBe(true);
  return value.result;
}

beforeEach(() => {
  vi.stubEnv("KITSUNE_OFFICIAL_AGENT_ONLY", "0");
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected network call"); }));
  vi.resetAllMocks();
  store.getModelAliases.mockResolvedValue({});
  store.getProviderNodes.mockResolvedValue([]);
  store.getProviderConnections.mockResolvedValue([{
    isActive: true, apiKey: "private-key", accessToken: "private-access", copilotToken: "private-copilot",
    refreshToken: "private-refresh", projectId: "private-project",
    providerSpecificData: { baseUrl: "https://account:private-password@host.invalid/private-path?key=private-query",
      headers: { "X-Extra": "private-header", Accept: "private-accept" } },
  }]);
});

afterEach(() => {
  expect(store.getProviderConnections).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("credential-independent translator request previews", () => {
  it("extracts a logged endpoint dialect, resolves aliases and retains typed request controls across both hops", async () => {
    store.getModelAliases.mockResolvedValue({ fixture: "openai/gpt-4o" });
    const client = { endpoint: "/v1/messages", headers: { Authorization: "Bearer private-input" },
      body: { model: "fixture", messages, max_tokens: 11, temperature: 0, stream: false } };
    const meta = { sourceFormat: "claude", targetFormat: "openai", provider: "openai", model: "gpt-4o" };
    expect(await preview(1, client)).toEqual(meta);
    const intermediate = await preview(2, client);
    expect(intermediate.meta).toEqual(meta);
    expect(intermediate.body).toMatchObject({ model: "gpt-4o", messages, temperature: 0, stream: false });
    const target = await preview(3, { ...meta, body: intermediate.body });
    expect(target).toEqual({ provider: "openai", model: "gpt-4o", headers: { "Content-Type": "application/json", Accept: "application/json" },
      url: "https://api.openai.com", body: intermediate.body });
    expect(JSON.stringify(target)).not.toMatch(/private-|Bearer/);
  });

  it("previews an opted-in Responses model with the original client format through the Chat pivot", async () => {
    const provider = "openai-compatible-chat-unit";
    store.getProviderNodes.mockResolvedValue([{ id: provider, type: "openai-compatible", prefix: "local-test", apiType: "chat" }]);
    store.getDeclaredModelCaps.mockResolvedValue({ upstreamApi: "match" });
    const meta = await preview(1, { model: "local-test/native", input: "ping" });
    expect(meta).toMatchObject({ sourceFormat: "openai-responses", targetFormat: "openai-responses" });
    const target = await preview(3, { ...meta, body: { messages, stream: false } });
    expect(target.body.input).toContainEqual(expect.objectContaining({ role: "user" }));
    expect(target.body).not.toHaveProperty("messages");
    expect((await preview(1, { model: "local-test/native", messages })).targetFormat).toBe("openai");
  });

  it("uses only a compatible node's current API type, never the stored URL, custom headers or authentication", async () => {
    const provider = "openai-compatible-chat-unit";
    store.getProviderNodes.mockResolvedValue([{ id: provider, type: "openai-compatible", prefix: "local-test", apiType: "responses",
      baseUrl: "https://private-user:private-password@host.invalid/private-path?api_key=private-query",
      headers: { Authorization: "Bearer private-input", "X-Billing": "private-billing", "Content-Type": "private-override" } }]);
    const input = { model: "local-test/test-model", messages, stream: true };
    expect(await preview(1, input)).toEqual({ provider, model: "test-model", sourceFormat: "openai", targetFormat: "openai-responses" });
    const target = await preview(3, { ...input, provider, model: "test-model", project: "private-project",
      accessToken: "private-access", headers: { cookie: "private-cookie" }, url: "https://private.invalid/" });
    expect(target.url).toBeNull();
    expect(target.headers).toEqual({ "Content-Type": "application/json", Accept: "text/event-stream" });
    expect(target.body.input).toEqual(expect.arrayContaining([expect.objectContaining({ role: "user" })]));
    expect(JSON.stringify(target)).not.toMatch(/Bearer|private-|private\.invalid|host\.invalid/);
  });

  it("builds a credential-free Google payload without injecting a project or changing the operator policy", async () => {
    const body = { provider: "gemini-cli", model: "gemini-2.5-flash", stream: false, messages };
    const result = await preview(3, body);
    expect(result.stream).toBe(false);
    expect(result.body).not.toHaveProperty("stream");
    expect(result.body.request.contents[0].parts).toContainEqual({ text: "Synthetic prompt" });
    expect(result.body).not.toHaveProperty("project");
    expect(JSON.stringify(result)).not.toContain("private-");
    vi.stubEnv("KITSUNE_OFFICIAL_AGENT_ONLY", "1");
    vi.stubEnv("KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED", "");
    const denied = await post(3, body);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({ success: false, error: expect.any(String) });
  });

  it("keeps transport-only fields out of flat requests without rewriting nested tool examples", async () => {
    const example = { type: "object", properties: { project: { type: "string" }, headers: { type: "boolean" } } };
    const result = await preview(3, { provider: "openai", model: "gpt-4o", messages, apiKey: "private-input", projectId: "private-project",
      tools: [{ type: "function", function: { name: "example", parameters: example } }], headers: { "X-Extra": "private-header" } });
    expect(result.body.tools[0].function.parameters).toEqual(example);
    expect(result.body).not.toHaveProperty("provider");
    expect(JSON.stringify(result)).not.toContain("private-");
  });

  it("does not publish parse, model store or translator diagnostics on rejected input", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      store.getModelAliases.mockRejectedValue(new Error("private-database-error"));
      const response = await post(1, { model: "alias", messages });
      expect(response.ok).toBe(false);
      expect(await response.text()).not.toContain("private-");
      const malformed = await POST(new Request("http://localhost", { method: "POST", body: '{"private-input":' }));
      expect(malformed.status).toBe(400);
      expect(await malformed.text()).not.toContain("private-");
      expect(log).not.toHaveBeenCalled();
    } finally { log.mockRestore(); }
  });

  it("does not reflect credentials masquerading as routing metadata or finish a cancelled lookup", async () => {
    store.getModelAliases.mockResolvedValue({ unsafe: "openai/https://user:private-password@host.invalid/model?private-query" });
    const denied = await post(1, { model: "unsafe", messages });
    expect(denied.status).toBe(400);
    expect(await denied.text()).not.toContain("private-");

    const controller = new AbortController();
    store.getModelAliases.mockImplementationOnce(async () => {
      controller.abort();
      return { alias: "openai-compatible-chat-unit/model" };
    });
    const cancelled = await POST(new Request("http://localhost", {
      method: "POST", signal: controller.signal, body: JSON.stringify({ step: 1, body: { model: "alias", messages } }),
    }));
    expect(cancelled.status).toBe(499);
    expect(store.getProviderNodes).not.toHaveBeenCalled();
  });

  it("rejects invalid shapes, unsupported routes, combo names and stateful session replay", async () => {
    store.getComboByName.mockResolvedValue({ name: "fixture" });
    for (const [step, body] of [[4, completion], [1, { model: 123 }], [1, { model: "fixture", messages }], [1, { body: false }],
      [2, { model: "openai/m", messages: [], stream: "false" }], [3, { model: "m", provider: "unknown", messages }],
      [3, { model: "m", provider: "kiro", messages }], [3, { provider: "openai", model: "m", body: [] }]]) {
      const response = await post(step, body);
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(await response.json()).toEqual({ success: false, error: expect.any(String) });
    }
  });

  it("enforces a byte limit on streamed JSON without trusting the declared length and cancels unread input", async () => {
    const cancel = vi.fn();
    const chunk = new Uint8Array(64 * 1024).fill(32);
    const body = new ReadableStream({ pull(controller) { controller.enqueue(chunk); }, cancel });
    const response = await POST(new Request("http://localhost", { method: "POST", body, duplex: "half", headers: { "Content-Length": "1" } }));
    expect(response.status).toBe(413);
    expect(cancel).toHaveBeenCalledOnce();
    expect(store.getModelAliases).not.toHaveBeenCalled();
  });
});

describe("offline response previews", () => {
  it("carries typed tool arguments and real usage from JSON Messages through Chat and back", async () => {
    const input = { enabled: false, limit: 0, values: [null, "1"] };
    const message = { id: "preview", type: "message", role: "assistant", model: "fixture", stop_reason: "tool_use",
      usage: { input_tokens: 3, output_tokens: 2 }, content: [{ type: "tool_use", id: "call_A", name: "query", input }] };
    const { body } = await preview(5, { format: "claude", text: JSON.stringify(message) });
    expect(body.choices[0].message.tool_calls[0].function.arguments).toBe(JSON.stringify(input));
    expect(body.usage).toMatchObject({ prompt_tokens: 3, completion_tokens: 2 });
    const result = await preview(6, { format: "claude", text: JSON.stringify(body) });
    expect(result.body).toMatchObject({ type: "message", content: message.content, usage: message.usage, stop_reason: "tool_use" });
  });

  it("turns a captured Cline reply into plain Chat for the next step without unwrapping arbitrary tool fields", async () => {
    const wrap = value => ({ success: true, data: value, private: "not a completion" });
    const ordinary = await preview(5, { format: "openai", text: JSON.stringify(wrap(completion)) });
    expect(ordinary.body).toEqual(completion);
    const wire = data(wrap(delta("text"))) + data(delta("!", "stop")) + data(wrap({ choices: [], usage: { total_tokens: 8 } })) + done;
    const chat = await preview(5, { format: "openai", text: wire });
    expect(chat.text).not.toMatch(/not a completion|success/);
    const client = await preview(6, { format: "claude", text: chat.text });
    expect(client.text).toContain("message_stop");
    expect(client.text).toContain('"text":"text"');
    expect((await post(5, { format: "openai", text: JSON.stringify({ success: false, data: completion }) })).status).toBe(422);
  });

  it("preserves interleaved multi-choice Chat SSE and refuses to conflate choices in single-answer formats", async () => {
    const text = data(delta("B", null, 1)) + data(delta("A", "stop", 0)) + data(delta("!", "stop", 1)) + done;
    expect(await preview(5, { format: "openai", text })).toEqual({ text });
    expect(await preview(6, { format: "openai", text })).toEqual({ text });
    expect((await post(6, { format: "claude", text })).status).toBe(422);
    const unfinished = data(delta("B", null, 1)) + data(delta("A", "stop", 0)) + done;
    expect((await post(5, { format: "openai", text: unfinished })).status).toBe(422);
  });

  it("keeps named events, escaped text and usage trailers across complete SSE conversions", async () => {
    const text = data(delta("δ\nanswer")) + data(delta("!", "stop")) + data({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 2 } }) + done;
    const client = await preview(6, { format: "claude", text });
    expect(client.text).toContain("event: content_block_delta\n");
    expect(client.text).toContain('"output_tokens":2');
    expect(client.text).toContain("event: message_stop\n");
    expect(client.text).not.toContain("[DONE]");
    const chat = await preview(5, { format: "claude", text: client.text });
    expect(chat.text).toContain('"content":"δ\\nanswer"');
    expect(chat.text).toContain('"finish_reason":"stop"');
    expect(chat.text.endsWith("data: [DONE]\n\n")).toBe(true);
  });

  it("maintains tool identity across interleaved deltas and rejects unfinished arguments", async () => {
    const tool = (index, name, args) => data({ choices: [{ index: 0, delta: { tool_calls: [{ index,
      ...(name && { id: `t_${index}`, type: "function" }), function: { name, arguments: args } }] } }] });
    const partial = tool(0, "first", '{"a":') + tool(1, "second", '{"b":') + tool(1, undefined, "false}");
    const end = data({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }) + done;
    expect((await post(6, { format: "openai-responses", text: partial + end })).status).toBe(422);
    const result = await preview(6, { format: "openai-responses", text: partial + tool(0, undefined, "0}") + end });
    const events = result.text.split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
    expect(events.at(-1).response).toMatchObject({ status: "completed", output: [
      { call_id: "t_0", name: "first", arguments: '{"a":0}' }, { call_id: "t_1", name: "second", arguments: '{"b":false}' },
    ] });
    const replay = await preview(5, { format: "openai-responses", text: result.text });
    expect(replay.text).toContain('"finish_reason":"tool_calls"');
  });

  it("translates complete Gemini JSON and SSE without synthesizing a new request", async () => {
    const value = { candidates: [{ index: 0, content: { role: "model", parts: [{ text: "hello" }] }, finishReason: "STOP" }] };
    const { body } = await preview(5, { format: "gemini", text: JSON.stringify(value) });
    expect(body.choices[0].message.content).toBe("hello");
    const result = await preview(5, { format: "gemini", text: data(value) });
    expect(result.text).toContain('"content":"hello"');
    const google = await preview(6, { format: "gemini", text: result.text });
    expect(google.text).toContain('"finishReason":"STOP"');
    expect(google.text).not.toContain("[DONE]");
  });

  it("bounds translated frames even when a small input expands past the response budget", async () => {
    const start = data({ type: "message_start", message: { id: "a".repeat(32 * 1024) } })
      + data({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    const delta = data({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "x" } });
    const text = start + delta.repeat(130) + data({ type: "content_block_stop", index: 0 })
      + data({ type: "message_delta", delta: { stop_reason: "end_turn" } }) + data({ type: "message_stop" });
    const response = await post(5, { format: "claude", text });
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ success: false, error: expect.any(String) });
  });

  it("publishes no plausible completion or raw errors for failed, unsupported and truncated responses", async () => {
    for (const [format, text] of [
      ["openai", data(delta("private-text", "stop"))], ["openai", data(delta("private-text")) + done],
      ["openai", data(delta("private-text", "length")) + done], ["openai", data(delta("private-text", "stop")) + done + data(delta("extra"))],
      ["openai", data({ choices: [{ delta: { content: "private-text" }, finish_reason: "stop", native_finish_reason: "network_error" }] }) + done],
      ["claude", data({ type: "message_start", message: { id: "m" } }) + data({ type: "content_block_start", index: 0, content_block: { type: "text", text: "private-text" } })
        + data({ type: "message_delta", delta: { stop_reason: "end_turn" } }) + data({ type: "message_stop" })],
      ["openai", data(delta("private-text")) + data({ error: { message: "private-upstream" } }) + done],
      ["openai", '{"choices":[{"message":{"content":"private-text"}}]}'], ["openai", '{"private-text":'],
      ["openai-responses", data({ type: "response.incomplete", response: { status: "incomplete" } }) + done],
      ["claude", data({ type: "message_start", message: { id: "m" } }) + data({ type: "message_stop" })],
      ["gemini", data({ candidates: [{ content: { parts: [{ text: "private-text" }] } }] })], ["binary", JSON.stringify(completion)],
    ]) {
      const response = await post(5, { format, text });
      expect(response.status).toBe(422);
      const value = await response.json();
      expect(value).toEqual({ success: false, error: expect.any(String) });
      expect(value.error).not.toContain("private-");
    }
  });
});
