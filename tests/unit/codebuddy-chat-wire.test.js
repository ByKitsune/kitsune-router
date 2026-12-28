import { createServer } from "node:http";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CodeBuddyExecutor } from "open-sse/executors/codebuddy-cn.js";
import { CodeBuddyIntlExecutor } from "open-sse/executors/codebuddy-intl.js";
import { handleStreamingResponse } from "open-sse/handlers/chatCore/streamingHandler.js";
import { handleForcedSSEToJson } from "open-sse/handlers/chatCore/sseToJsonHandler.js";
import { handleNonStreamingResponse } from "open-sse/handlers/chatCore/nonStreamingHandler.js";
import { createStreamController } from "open-sse/utils/streamHandler.js";
import { parseUpstreamError } from "open-sse/utils/error.js";
import { translateRequest } from "open-sse/translator/index.js";
import { FORMATS } from "open-sse/translator/formats.js";

const fixture = vi.hoisted(() => ({ url: "", usage: vi.fn(async entry => ({ eventId: entry.eventId, accepted: true })) }));
vi.mock("@/lib/usageDb.js", () => ({
  appendRequestLog: async () => {}, saveRequestDetail: async () => {}, enqueueRequestUsage: fixture.usage,
}));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: (url, init) => {
  if (!fixture.url || url !== fixture.url) throw new Error("Unexpected non-loopback request");
  return fetch(url, init);
} }));

const model = "glm-5.3";
const encoder = new TextEncoder();
const measured = { prompt_tokens: 12, completion_tokens: 2, total_tokens: 14 };
const chunk = (delta, finish_reason = "", index = 0) => ({ id: "chatcmpl-fixture", choices: [{ index, delta, finish_reason }] });
const frame = value => `data: ${JSON.stringify(value)}\r\n\r\n`;
const done = "data: [DONE]\r\n\r\n";
const providers = [["codebuddy-cn", CodeBuddyExecutor], ["codebuddy-intl", CodeBuddyIntlExecutor]];
let sent;
const server = createServer(async (req, res) => {
  const body = [];
  for await (const bytes of req) body.push(bytes);
  sent = { ...JSON.parse(Buffer.concat(body).toString()), accept: req.headers.accept };
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.write(frame(chunk({ content: "回答" })));
  res.end(frame(chunk({}, "length")) + frame({ choices: [], usage: measured }) + done + done);
});
beforeAll(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  fixture.url = `http://127.0.0.1:${server.address().port}/chat`;
});
afterEach(() => vi.clearAllMocks());
afterAll(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
});

function ctx(provider, response, body = {}) {
  return {
    provider, model, body, providerResponse: response, sourceFormat: FORMATS.OPENAI, targetFormat: FORMATS.OPENAI,
    streamController: createStreamController(), requestStartTime: Date.now(), appendLog() {},
    reqLogger: { logProviderResponse() {}, logConvertedResponse() {} },
  };
}
async function post(Executor, body) {
  const executor = new Executor();
  executor.buildUrl = () => fixture.url;
  return (await executor.execute({ model, body, stream: false, credentials: { accessToken: "fixture" } })).response;
}
function upstream(wire, type = "text/event-stream") {
  const bytes = encoder.encode(wire);
  let n = 0;
  return new Response(new ReadableStream({ pull(controller) {
    if (n === bytes.length) controller.close();
    else controller.enqueue(bytes.subarray(n, ++n));
  } }), { headers: { "content-type": type } });
}
const chunks = text => text.split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));

describe.each(providers)("%s loopback Chat", (provider, Executor) => {
  it("preserves long typed agent rules, intervening turns and caller-owned controls (#5777)", async () => {
    const rules = [{ type: "text", text: "You are a coding agent. <Role>Keep this heading</Role>\n" },
      { type: "text", text: "  Instructions from AGENTS.md\n".repeat(100) }];
    const image = { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } };
    const body = Object.freeze({ model, stream: false, reasoning_effort: "high", reasoning_summary: "detailed", max_tokens: 25,
      messages: [
        { role: "developer", content: rules }, { role: "user", content: "first" },
        { role: "assistant", content: "prior" }, { role: "system", content: "  new rule\n" },
        { role: "user", content: [image, { type: "text", text: "second" }] },
      ],
    });
    const saved = structuredClone(body);
    const response = await post(Executor, body);
    const result = await handleStreamingResponse({ ...ctx(provider, response, body), stream: true });
    const text = await result.response.text();
    expect(sent).toMatchObject({ stream: true, accept: "text/event-stream", reasoning_effort: "high", reasoning_summary: "detailed", max_tokens: 25 });
    expect(sent.messages).toEqual([
      { role: "system", content: rules },
      { role: "user", content: provider === "codebuddy-intl" ? [{ type: "text", text: "first" }] : "first" },
      ...saved.messages.slice(2),
    ]);
    expect(body).toEqual(saved);
    expect(chunks(text).flatMap(item => item.choices).map(choice => choice.finish_reason)).toEqual([null, "length"]);
    expect(chunks(text).at(-1).usage).toMatchObject(measured);
    expect(text.match(/data: \[DONE\]/g)).toHaveLength(1);
  });

  it("retains Responses instructions, image input and a small output cap through forced streaming", async () => {
    const input = { model, instructions: "Keep exactly: <Behavior_Instructions>project</Behavior_Instructions>",
      input: [{ role: "user", content: [{ type: "input_text", text: "describe" }, { type: "input_image", image_url: "data:image/png;base64,AA==", detail: "high" }] }],
      max_output_tokens: 7, stream: false };
    const body = translateRequest(FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI, model, input, true, {}, provider);
    const response = await post(Executor, body);
    const result = await handleForcedSSEToJson({ ...ctx(provider, response, body), stream: false });
    expect(sent.messages[0]).toMatchObject({ role: "system", content: input.instructions });
    expect(sent.messages[1].content).toEqual([
      { type: "text", text: "describe" }, { type: "image_url", image_url: { url: "data:image/png;base64,AA==", detail: "high" } },
    ]);
    expect(sent.max_tokens).toBe(7);
    expect(await result.response.json()).toMatchObject({ choices: [{ message: { content: "回答" }, finish_reason: "length" }], usage: measured });
  });

  it("sends equivalent object-valued array item schemas without editing examples, property names or other rules", async () => {
    const parameters = { type: "object", additionalProperties: false, properties: {
      items: { type: "array", items: true, default: [{ items: true }] },
      nested: { anyOf: [{ type: "array", items: false }, { type: "string" }] },
      data: { type: "boolean", examples: [{ items: false }] },
    } };
    const body = { messages: [{ role: "user", content: "go" }],
      tools: [{ type: "function", function: { name: "patch", parameters } }] };
    const before = structuredClone(body);
    const response = await post(Executor, body);
    await response.body.cancel();
    expect(sent.tools[0].function.parameters).toEqual({
      ...parameters, properties: { ...parameters.properties,
        items: { ...parameters.properties.items, items: {} },
        nested: { anyOf: [{ type: "array", items: { not: {} } }, { type: "string" }] },
      },
    });
    expect(body).toEqual(before);
  });

  it("uses the explicitly zoned reset in a typed native msg without promoting quoted examples", async () => {
    const msg = "当前模型超出频率限制，请于 2099-09-28 14:30:00+08:00 后重试";
    const parsed = await parseUpstreamError(Response.json({ error: { code: "6004", msg } }, { status: 400 }), new Executor());
    expect(parsed).toMatchObject({ statusCode: 429, resetsAtMs: Date.parse("2099-09-28T06:30:00Z") });
    const rejected = await parseUpstreamError(Response.json({ code: "invalid_request_error", message: msg }, { status: 400 }), new Executor());
    expect(rejected.statusCode).toBe(400);
  });

  it("reports a typed 6004 deadline without interpreting local dates in the router timezone", async () => {
    const error = async (suffix, headers) => parseUpstreamError(Response.json({ code: 6004,
      message: `当前模型超出频率限制，请于 2099-09-28 14:30:00${suffix} 后重试` }, { status: 400, headers }), new Executor());
    expect(await error("+08:00")).toMatchObject({ statusCode: 429, code: "rate_limit_exceeded", resetsAtMs: Date.parse("2099-09-28T06:30:00Z") });
    expect(await error("")).toMatchObject({ statusCode: 429, resetsAtMs: null });
    expect(await error("+08:00", { "retry-after": "2099-09-28T05:00:00Z" })).toMatchObject({ resetsAtMs: Date.parse("2099-09-28T05:00:00Z") });
  });
});

it("keeps the first Intl message a neutral system turn when none was provided", () => {
  const output = new CodeBuddyIntlExecutor().transformRequest(model, { messages: [{ role: "user", content: "hello" }] });
  expect(output.messages[0].role).toBe("system");
  expect(output.messages[0].content).not.toMatch(/CodeBuddy|official|hello/i);
  expect(output.messages[1].content).toEqual([{ type: "text", text: "hello" }]);
});

it.each([
  ["codebuddy-cn", { code: 11129, msg: "request illegal", displayTips: { en: "11128" } }],
  ["codebuddy-intl", { error: { code: "invalid_parameter", message: "Rejected input '11128'", details: [{ code: 11128 }] } }],
  ["openai", { code: 11128, msg: "request illegal" }],
])("does not promote unrelated %s diagnostics to a channel denial", async (provider, payload) => {
  const error = await parseUpstreamError(Response.json(payload, { status: 400 }), { provider });
  expect(error.statusCode).toBe(400);
  expect(error.code).not.toBe("upstream_request_blocked");
});

it.each(["application/x-ndjson; charset=utf-8", "application/ndjson"])("decodes byte-fragmented %s and the final unterminated record on all response paths", async mime => {
  const first = chunk({ content: "stream 世界" });
  const last = chunk({});
  last.choices[0].native_finish_reason = "length";
  const wire = [first, last, { choices: [], usage: measured }].map(value => JSON.stringify(value)).join("\r\n");
  const live = await handleStreamingResponse(ctx("codebuddy-intl", upstream(wire, mime)));
  const text = await live.response.text();
  expect(chunks(text).flatMap(item => item.choices)).toMatchObject([
    { delta: { content: "stream 世界" }, finish_reason: null }, { finish_reason: "length" },
  ]);
  expect(text.match(/data: \[DONE\]/g)).toHaveLength(1);
  for (const handler of [handleForcedSSEToJson, handleNonStreamingResponse]) {
    const result = await handler(ctx("codebuddy-cn", upstream(wire, mime)));
    expect(await result.response.json()).toMatchObject({ choices: [{ message: { content: "stream 世界" }, finish_reason: "length" }], usage: measured });
  }
});

it.each([["openai", "application/x-ndjson"], ["codebuddy-cn", "application/x-ndjson-junk"], ["codebuddy-intl", "text/plain"]])(
  "does not relax %s content type admission for %s", async (provider, mime) => {
    const result = await handleStreamingResponse(ctx(provider, upstream(JSON.stringify(chunk({ content: "private" }, "stop")), mime)));
    expect(result.response.status).toBe(502);
    expect(await result.response.text()).not.toContain("private");
  });

it("preserves all text on a long, clean DONE-only turn and emits a single finish in both client modes (#4640)", async () => {
  const text = "agent output ".repeat(5000);
  const wire = frame(chunk({ content: text })) + frame(chunk({ role: "assistant", content: "" })) + done + done;
  const response = () => new Response(wire, { headers: { "content-type": "text/event-stream" } });
  const live = await handleStreamingResponse(ctx("codebuddy-cn", response()));
  const emitted = await live.response.text();
  const choices = chunks(emitted).flatMap(item => item.choices);
  expect(choices.map(choice => choice.delta.content || "").join("")).toBe(text);
  expect(choices.filter(choice => choice.finish_reason !== null).map(choice => choice.finish_reason)).toEqual(["stop"]);
  expect(emitted.match(/data: \[DONE\]/g)).toHaveLength(1);
  const buffered = await handleForcedSSEToJson(ctx("codebuddy-intl", response()));
  expect((await buffered.response.json()).choices).toMatchObject([{ finish_reason: "stop", message: { content: text } }]);
});

it("completes only the unfinished choices on a clean sentinel and promptly releases an open source (#4640)", async () => {
  const tool = { index: 0, id: "call-id", type: "function", function: { name: "lookup", arguments: "{\"k\":" } };
  const wire = frame(chunk({ content: "visible" }, "length", 0)) + frame(chunk({ tool_calls: [tool] }, "", 1))
    + frame(chunk({ tool_calls: [{ index: 0, function: { arguments: "123}" } }] }, "", 1)) + frame({ choices: [], usage: measured })
    + done + done + frame(chunk({ content: "after sentinel" }));
  const cancelled = Promise.withResolvers();
  const cancel = vi.fn(() => cancelled.promise);
  const body = new ReadableStream({ start(controller) { controller.enqueue(encoder.encode(wire)); }, cancel });
  try {
    const result = await handleForcedSSEToJson(ctx("codebuddy-cn", new Response(body, { headers: { "content-type": "text/event-stream" } }), { n: 2 }));
    const json = await result.response.json();
    expect(json.choices).toMatchObject([
      { message: { content: "visible" }, finish_reason: "length" },
      { message: { tool_calls: [{ id: "call-id", function: { name: "lookup", arguments: '{"k":123}' } }] }, finish_reason: "tool_calls" },
    ]);
    expect(json.usage).toMatchObject(measured);
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
  } finally { cancelled.resolve(); }
});

it.each([
  ["bare EOF", frame(chunk({ content: "partial" }))],
  ["only metadata", frame(chunk({ role: "assistant", content: "" })) + frame({ choices: [], usage: measured }) + done],
  ["legacy function", frame(chunk({ content: "preamble", function_call: { arguments: "{" } })) + done],
  ["partial tool", frame(chunk({ tool_calls: [{ index: 0, id: "c", function: { name: "lookup", arguments: "{" } }] })) + done],
  ["missing choice", frame(chunk({ content: "first" })) + done, { n: 2 }],
])("does not synthesize buffered success from %s", async (_name, wire, body) => {
  const result = await handleForcedSSEToJson(ctx("codebuddy-cn", upstream(wire), body));
  expect(result.response.status).toBe(502);
  expect((await result.response.json()).error).toBeDefined();
});

it.each(["nested", "choice"])("does not deliver a successful stop after a %s 6004 or drop its receipt", async shape => {
  const error = { code: 6004, msg: "private", usage: measured };
  const failure = shape === "nested" ? { error } : { choices: [{ index: 0, delta: { error } }] };
  const wire = frame(chunk({ content: "partial" }, "stop")) + frame(failure) + done;
  const complete = vi.fn();
  const live = await handleStreamingResponse({ ...ctx("codebuddy-intl", upstream(wire)), onStreamComplete: complete });
  const text = await live.response.text();
  expect(text).not.toMatch(/private|"finish_reason":"stop"/);
  expect(chunks(text).at(-1).error.code).toBe("rate_limit_exceeded");
  expect(complete).toHaveBeenCalledOnce();
  expect(complete.mock.calls[0][1]).toMatchObject(measured);
  expect(complete.mock.calls[0][3]).toMatchObject({ failed: true, status: 429 });
  const result = await handleForcedSSEToJson(ctx("codebuddy-cn", upstream(wire)));
  expect(result.response.status).toBe(429);
  expect(result.response.headers.get("x-should-retry")).toBe("false");
  expect(fixture.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error", tokens: expect.objectContaining(measured) }));
});

it.each(["length", "content_filter"])("does not replace a native %s with a generic successful stop", async native => {
  const record = chunk({ content: "incomplete", tool_calls: [] }, "stop");
  record.choices[0].native_finish_reason = native;
  const wire = frame(record) + done;
  const result = await handleForcedSSEToJson(ctx("codebuddy-cn", upstream(wire)));
  expect((await result.response.json()).choices[0].finish_reason).toBe(native);
});

it("keeps a late channel denial terminal instead of releasing a held finish or dropping incurred usage", async () => {
  const wire = frame(chunk({ content: "partial" }, "stop")) + frame({ code: 11128, msg: "private payload", usage: measured }) + done;
  const complete = vi.fn();
  const live = await handleStreamingResponse({ ...ctx("codebuddy-intl", upstream(wire)), onStreamComplete: complete });
  const text = await live.response.text();
  expect(text).not.toMatch(/private payload|"finish_reason":"stop"/);
  expect(chunks(text).at(-1).error.code).toBe("upstream_request_blocked");
  expect(complete).toHaveBeenCalledOnce();
  expect(complete.mock.calls[0][1]).toMatchObject(measured);
  expect(complete.mock.calls[0][3]).toMatchObject({ failed: true, status: 403, requestScoped: true });
  const buffered = await handleForcedSSEToJson(ctx("codebuddy-cn", upstream(wire)));
  expect(buffered.response.status).toBe(403);
  expect(buffered.response.headers.get("x-should-retry")).toBe("false");
  expect(fixture.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error", tokens: expect.objectContaining(measured) }));
});
