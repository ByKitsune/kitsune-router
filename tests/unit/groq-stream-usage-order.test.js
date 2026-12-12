import { createServer } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Real handleChat, auth, core, translator, executor and SSE engine. Only
// storage, logging and the Groq HTTP edge are replaced. The upstream frames
// are a recorded Groq include_usage stream (openai/gpt-oss-20b, Aug 2026):
// the finish frame carries usage and x_groq.usage, then a usage-only frame.
const fixture = vi.hoisted(() => ({ base: "", requests: [], reply: null }));
const groqConnection = vi.hoisted(() => () => ({
  id: "groq-offline", provider: "groq", apiKey: "offline", authType: "apikey", isActive: true, providerSpecificData: {},
}));
vi.mock("@/lib/localDb", () => ({
  getProviderConnections: async ({ provider } = {}) => provider === "groq" ? [groqConnection()] : [],
  getProviderConnectionById: async id => id === "groq-offline" ? groqConnection() : null,
  updateProviderConnection: async () => null,
  getSettings: async () => ({ requireApiKey: false }),
  isApiKeyRequired: () => false,
  validateApiKey: async () => false,
  getProxyPools: async () => [], getProviderNodes: async () => [],
  getModelAliases: async () => ({}), getComboByName: async () => null,
}));
vi.mock("../../src/lib/db/driver.js", () => ({
  getAdapter: () => { throw new Error("Unexpected database access"); },
  getAdapterSync: () => { throw new Error("Unexpected database access"); },
}));
vi.mock("../../src/lib/db/repos/aliasRepo.js", () => ({ getCustomModels: async () => [] }));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledByProvider: async () => [] }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: async () => ({}), pickProxyPoolId: vi.fn() }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(), appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}), saveRequestUsage: vi.fn(async () => {}),
  enqueueRequestUsage: vi.fn(async entry => ({ accepted: true, eventId: entry.eventId })),
}));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("@/lib/pxpipe/loader.js", () => ({ getTransform: async () => null }));
vi.mock("@/lib/pxpipe/events.js", () => ({ appendPxpipeEvent() {} }));
vi.mock("@/sse/utils/logger.js", () => ({
  debug() {}, info() {}, warn() {}, error() {}, line() {}, errorLine() {},
  nextTag: () => "", tagForSession: () => "", fmtThink: () => "high", maskKey: () => "offline",
}));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {},
  logProviderResponse() {}, logConvertedResponse() {}, logError() {},
}) }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (url, init) => fetch(`${fixture.base}${new URL(url).pathname}`, init),
}));

import { enqueueRequestUsage } from "@/lib/usageDb.js";
import { handleChat } from "../../src/sse/handlers/chat.js";

let server;
beforeAll(async () => {
  server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    fixture.requests.push({ path: request.url, body });
    fixture.reply(body, response);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  fixture.base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
});
beforeEach(() => {
  vi.clearAllMocks();
  fixture.requests = [];
});

const usage = {
  queue_time: 0.10886435, prompt_tokens: 78, prompt_time: 0.003693734, completion_tokens: 20, completion_time: 0.020459983,
  total_tokens: 98, total_time: 0.024153717, completion_tokens_details: { reasoning_tokens: 10 },
};
const counts = { prompt_tokens: 78, completion_tokens: 20, total_tokens: 98 };
function groqFrames(model, { includeUsage }) {
  const base = { id: "chatcmpl-groq", object: "chat.completion.chunk", created: 1787755209, model, system_fingerprint: "fp_66891002f6" };
  return [
    { ...base, choices: [{ index: 0, delta: { role: "assistant", content: "" }, logprobs: null, finish_reason: null }], x_groq: { id: "req_groq", seed: 94036161 } },
    { ...base, choices: [{ index: 0, delta: { content: "hello" }, logprobs: null, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, logprobs: null, finish_reason: "stop" }], x_groq: { id: "req_groq", usage },
      ...(includeUsage ? { usage } : {}) },
    ...(includeUsage ? [{ ...base, choices: [], usage, service_tier: "on_demand" }] : []),
  ];
}
function replySSE(frames) {
  return (body, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(frames(body).map(frame => `data: ${JSON.stringify(frame)}\n\n`).join("") + "data: [DONE]\n\n");
  };
}
function chat(model, body) {
  return handleChat(new Request("http://localhost/v1/chat/completions", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, max_tokens: 64, messages: [{ role: "user", content: "Reply with exactly one word: hello" }], ...body }),
  }));
}
async function clientFrames(response) {
  const data = (await response.text()).split("\n\n").filter(Boolean).map(frame => frame.replace(/^data: /, ""));
  expect(data.at(-1)).toBe("[DONE]");
  return data.slice(0, -1).map(frame => JSON.parse(frame));
}
function accountedTokens() {
  expect(enqueueRequestUsage).toHaveBeenCalledTimes(1);
  return enqueueRequestUsage.mock.calls[0][0].tokens;
}

describe.each([
  ["groq/openai/gpt-oss-120b", "openai/gpt-oss-120b"],
  ["groq/qwen/qwen3.8-27b", "qwen/qwen3.8-27b"],
])("Groq usage through the router: %s", (model, upstreamModel) => {
  it("streams finish_reason first and the requested usage-only chunk last", async () => {
    fixture.reply = replySSE(body => groqFrames(body.model, { includeUsage: body.stream_options?.include_usage === true }));
    const response = await chat(model, { stream: true, stream_options: { include_usage: true } });
    expect(response.status).toBe(200);
    const frames = await clientFrames(response);
    expect(fixture.requests).toEqual([expect.objectContaining({ path: "/openai/v1/chat/completions",
      body: expect.objectContaining({ model: upstreamModel, stream: true, stream_options: { include_usage: true } }) })]);

    const finish = frames.findIndex(frame => frame.choices?.some(choice => choice.finish_reason === "stop"));
    expect(finish).toBeGreaterThan(0);
    // A client that accepts usage only once every choice finished must see it.
    expect(frames.slice(0, finish).filter(frame => frame.usage)).toEqual([]);
    expect(frames.at(-1)).toMatchObject({ choices: [], usage: counts });
    expect(frames.filter(frame => frame.choices?.length === 0)).toHaveLength(1);
    expect(frames.slice(0, finish).map(frame => frame.choices[0].delta.content).join("")).toBe("hello");
    expect(accountedTokens()).toMatchObject(counts);
  });

  it("accounts Groq x_groq.usage when the client did not request include_usage", async () => {
    fixture.reply = replySSE(body => groqFrames(body.model, { includeUsage: false }));
    const response = await chat(model, { stream: true });
    expect(response.status).toBe(200);
    const frames = await clientFrames(response);
    expect(fixture.requests[0].body.stream_options).toBeUndefined();
    expect(frames.filter(frame => frame.choices?.length === 0)).toEqual([]);
    expect(frames.at(-1).choices[0].finish_reason).toBe("stop");
    expect(accountedTokens()).toMatchObject(counts);
  });

  it("returns upstream usage on a non-streaming completion", async () => {
    fixture.reply = (body, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ id: "chatcmpl-groq", object: "chat.completion", created: 1787755209, model: body.model,
        choices: [{ index: 0, message: { role: "assistant", content: "hello" }, logprobs: null, finish_reason: "stop" }],
        usage, usage_breakdown: null, system_fingerprint: "fp_66891002f6", x_groq: { id: "req_groq" } }));
    };
    const response = await chat(model, { stream: false });
    expect(response.status).toBe(200);
    expect(fixture.requests[0].body).toMatchObject({ model: upstreamModel, stream: false });
    expect(await response.json()).toMatchObject({ choices: [{ message: { content: "hello" }, finish_reason: "stop" }], usage: counts });
    expect(accountedTokens()).toMatchObject(counts);
  });
});
