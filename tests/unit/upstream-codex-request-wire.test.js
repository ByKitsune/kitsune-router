import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import { CodexExecutor } from "../../open-sse/executors/codex.js";
import { GrokCliExecutor } from "../../open-sse/executors/grok-cli.js";
import { FORMATS as F } from "../../open-sse/translator/formats.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { getDeclaredModelCaps } from "../../open-sse/providers/declaredCaps.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: vi.fn() }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestDetail: async () => {},
  enqueueRequestUsage: async entry => ({ accepted: true, eventId: entry.eventId }), saveRequestUsage: async () => {},
}));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {}, logOpenAIRequest() {},
  logProviderResponse() {}, logConvertedResponse() {}, logError() {},
}) }));

const astra = "gpt-6.3-astra";
const luna = "gpt-6-luna";
const user = { role: "user", content: "Continue" };
const parameters = { type: "object", properties: { optional: { type: "string" } } };
const fn = { type: "function", name: "lookup", parameters };
const chatFn = { type: "function", function: { name: "lookup", parameters } };
const auth = () => ({ accessToken: "fixture-token", connectionId: "wire-test", providerSpecificData: { chatgptAccountId: "fixture-account" } });
const sent = (index = 0) => JSON.parse(proxyAwareFetch.mock.calls[index][1].body);
const event = value => `data: ${JSON.stringify(value)}\n\n`;
const sse = value => new Response(value, { headers: { "Content-Type": "text/event-stream" } });
const busy = event({ type: "error", error: { code: "server_is_overloaded", message: "busy" } });

beforeEach(() => {
  getDeclaredModelCaps.mockReset();
  proxyAwareFetch.mockReset().mockImplementation(async () => Response.json({
    id: "resp_offline", object: "response", status: "completed", model: astra,
    output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "received" }] }],
    usage: { input_tokens: 5, output_tokens: 1, total_tokens: 6 },
  }));
});

async function send(body, { provider = "codex", model = astra, native = false } = {}) {
  const source = body.input ? F.OPENAI_RESPONSES : F.OPENAI;
  const request = { model, stream: false, ...body };
  const original = structuredClone(request);
  const result = await handleChatCore({ body: request, modelInfo: { provider, model }, credentials: auth(),
    sourceFormatOverride: source, connectionId: "wire-test", log: { debug() {}, info() {}, warn() {}, error() {} },
    clientRawRequest: { body: request, endpoint: body.input ? "/v1/responses" : "/v1/chat/completions",
      headers: native ? { "user-agent": "codex-cli/fixture" } : {} },
  });
  expect(request).toEqual(original);
  return result;
}

describe("Codex media admission before modality stripping (#9030, #9032)", () => {
  const audio = { type: "input_audio", input_audio: { data: "UklGRgAAAABXQVZF", format: "wav" } };
  const text = { type: "text", text: "Describe these" };
  const image = { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=", detail: "high" } };
  const video = { type: "video_url", video_url: { url: "data:video/mp4;base64,AAAA" } };
  const message = (...content) => ({ messages: [{ role: "user", content }] });

  it("preserves mixed input order and WAV bytes as a sibling audio_url only on the Codex Astra wire", async () => {
    const result = await send(message(text, image, audio, text));
    expect(result.success).toBe(true);
    expect(sent().input[0].content).toEqual([
      { type: "input_text", text: text.text }, { type: "input_image", image_url: image.image_url.url, detail: "high" },
      { type: "input_audio", audio_url: `data:audio/wav;base64,${audio.input_audio.data}` }, { type: "input_text", text: text.text },
    ]);
  });

  it.each([
    ["mixed video", video, astra], ["unsupported model", audio, luna],
    ["ambiguous input", { ...audio, file_id: "other" }, astra],
    ["other codec", { type: "input_audio", input_audio: { data: "YWJj", format: "mp3" } }, astra],
    ["bad encoding", { type: "input_audio", input_audio: { data: "X!!!", format: "wav" } }, astra],
  ])("rejects %s instead of sending a text-only request", async (_name, part, model) => {
    const result = await send(message(text, part), { model });
    expect(result.status).toBe(400);
    expect(result.diagnostics).toMatchObject({ code: "unsupported_parameter", param: "messages.0.content.1" });
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("does not send paid inference when a typed tool image cannot be inlined by the executor", async () => {
    const body = { input: [user, { type: "function_call", name: "view", call_id: "picture", arguments: "{}" },
      { type: "function_call_output", call_id: "picture", output: [
        { type: "input_text", text: "Image follows" }, { type: "input_image", image_url: "https://127.0.0.1/private.png" },
      ] }] };
    const original = structuredClone(body);
    await expect(new CodexExecutor().execute({ model: astra, body, stream: true, credentials: auth() }))
      .rejects.toMatchObject({ code: "image_prefetch_failed" });
    const failure = await send(body, { native: true });
    expect(failure.status).toBe(400);
    expect(failure.diagnostics.code).toBe("image_prefetch_failed");
    expect(await failure.response.text()).not.toContain("private.png");
    expect(proxyAwareFetch).not.toHaveBeenCalled();
    expect(body).toEqual(original);
  });

  it("respects an operator audio denial and refuses a native video before dispatch", async () => {
    getDeclaredModelCaps.mockResolvedValueOnce({ audioInput: false });
    expect((await send(message(text, audio))).status).toBe(400);
    const result = await send({ input: [{ role: "user", content: [{ type: "input_text", text: "Check" },
      { type: "input_video", video_url: video.video_url.url }] }] }, { native: true });
    expect(result.diagnostics).toMatchObject({ code: "unsupported_parameter", param: "input.0.content.1" });
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });
});

describe("Function policies on the actual dispatch wire (#4396, #5718, #5883)", () => {
  it.each([true, false])("keeps explicit Luna parallel=%s, Chat strict defaults, forced selection and cache TTL", async parallel => {
    const tools = [chatFn, { type: "function", function: { ...chatFn.function, name: "write", strict: null } },
      { type: "function", function: { name: "check", strict: true, parameters: { type: "object", properties: {} } } }];
    const result = await send({ messages: [user], tools, parallel_tool_calls: parallel,
      tool_choice: { type: "function", function: { name: "lookup" } }, prompt_cache_options: { ttl: "12h" } }, { model: luna });
    expect(result.success).toBe(true);
    expect(sent()).toMatchObject({ parallel_tool_calls: parallel, tool_choice: { type: "function", name: "lookup" },
      prompt_cache_options: { ttl: "12h" }, tools: [{ name: "lookup", strict: false, parameters },
        { name: "write", strict: false }, { name: "check", strict: true }] });
  });

  it.each(["none", "auto", "required"])("canonicalizes explicit %s modes without inventing a mode when omitted", mode => {
    const translate = tool_choice => translateRequest(F.OPENAI, F.OPENAI_RESPONSES, "muse-spark-1.3-contributor",
      { messages: [user], tools: [chatFn], tool_choice }, false, null, "opencode-go");
    expect(translate({ type: mode }).tool_choice).toBe(mode);
    expect(translate(undefined)).not.toHaveProperty("tool_choice");
  });

  it("distinguishes native omission, null and booleans across Codex, Grok CLI and the Chat pivot", () => {
    const tools = [fn, { ...fn, name: "null", strict: null }, { ...fn, name: "strict", strict: true },
      { ...fn, name: "optional", strict: false }, { type: "function", function: { name: "nested", strict: null, parameters } }];
    for (const [executor, model] of [[new CodexExecutor(), astra], [new GrokCliExecutor(), "grok-4.5"]]) {
      const out = executor.transformRequest(model, { input: [user], tools: structuredClone(tools) }, true, auth());
      expect(out.tools[0]).not.toHaveProperty("strict");
      expect(out.tools.slice(1).map(tool => tool.strict)).toEqual([null, true, false, null]);
    }
    const chat = translateRequest(F.OPENAI_RESPONSES, F.OPENAI, "fixture", { input: [user], tools });
    for (const index of [0, 1, 4]) expect(chat.tools[index].function).not.toHaveProperty("strict");
    expect(chat.tools[2].function.strict).toBe(true);
    expect(chat.tools[3].function.strict).toBe(false);
    const claude = translateRequest(F.CLAUDE, F.OPENAI_RESPONSES, astra, { messages: [user],
      tools: [{ name: "lookup", input_schema: parameters }, { name: "confirm", strict: true, input_schema: parameters }] });
    expect(claude.tools.map(tool => tool.strict)).toEqual([false, true]);
  });

  it("uses the official DeepSeek Chat endpoint's function envelope for a freeform codemode tool", async () => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json({ model: "deepseek-flash", object: "chat.completion", id: "chatcmpl-fixture",
      choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", tool_calls: [
        { type: "function", id: "call_mode", function: { name: "codemode", arguments: '{"input":"raw()"}' } },
      ] } }], usage: { prompt_tokens: 7, completion_tokens: 1, total_tokens: 8 } }));
    const result = await send({ input: [user], tools: [{ type: "custom", name: "codemode" }],
      tool_choice: { type: "custom", name: "codemode" } }, { provider: "deepseek", model: "deepseek-flash" });
    expect(proxyAwareFetch.mock.calls[0][0]).toBe("https://api.deepseek.com/chat/completions");
    expect(sent()).toMatchObject({ tools: [{ type: "function", function: { name: "codemode", parameters: { required: ["input"] } } }],
      tool_choice: { type: "function", function: { name: "codemode" } } });
    expect((await result.response.json()).output).toMatchObject([{ type: "custom_tool_call", name: "codemode", call_id: "call_mode", input: "raw()" }]);
  });
});

describe("Native Codex incrementals and retry ownership", () => {
  const message = { type: "function", name: "send_message", strict: null, parameters: {
    type: "object", properties: { message: { type: "string", encrypted: true } },
  } };
  const collaboration = tools => ({ type: "namespace", name: "collaboration", tools });
  const selector = { type: "function", name: "send_message", namespace: "collaboration" };
  const prefix = { type: "additional_tools", role: "developer", content: null,
    tools: [collaboration([{ ...message, description: "updated" }])] };

  it("preserves initial and incremental namespace membership, schema encryption and native agent items", async () => {
    const handoff = { type: "agent_message", author: "lead", recipient: "worker",
      content: [{ type: "encrypted_content", encrypted_content: "native-private-data" }] };
    const body = { input: [user, prefix, handoff], tools: [collaboration([fn, message])], tool_choice: selector };
    const result = await send(body, { native: true });
    expect(result.success).toBe(true);
    expect(sent().tools).toEqual(body.tools);
    expect(sent().input).toEqual([user, { type: "additional_tools", role: "developer", tools: prefix.tools }, handoff]);
    expect(sent().tool_choice).toEqual(selector);
  });

  it("accepts an exact subset defined only in input, and rejects stale or mismatched native choices before dispatch", async () => {
    const valid = { input: [prefix, user], tool_choice: { type: "allowed_tools", mode: "required", tools: [selector] } };
    expect((await send(valid, { native: true })).success).toBe(true);
    expect(sent().tool_choice).toEqual(valid.tool_choice);
    for (const tool_choice of [{ type: "function", name: "send_message" }, { ...selector, type: "custom" },
      { ...selector, namespace: "missing" }, { ...valid.tool_choice, tools: [{ ...selector, name: "other" }] }]) {
      const result = await send({ ...valid, tool_choice }, { native: true });
      expect(result.status).toBe(400);
      expect(result.diagnostics).toMatchObject({ code: "unsupported_parameter", param: "tool_choice" });
    }
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it.each(["input", "messages"])("rejects unsupported legacy cache retention on %s without selecting a paid lifetime", async key => {
    const result = await send({ [key]: [user], prompt_cache_retention: "24h" });
    expect(result.diagnostics).toMatchObject({ code: "unsupported_parameter", param: "prompt_cache_retention" });
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it.each([[false, "HTTP"], [true, "SSE"]])("preserves compact=%s and identical retry payloads after a pre-admission %s failure", async (compact, transport) => {
    proxyAwareFetch.mockResolvedValueOnce(transport === "HTTP" ? Response.json({ error: { message: "busy" } }, { status: 503 }) : sse(busy));
    const executor = new CodexExecutor();
    executor.config = { ...executor.config, retry: { 503: { attempts: 1, delayMs: 1 } } };
    const body = { model: `${astra}-fast`, _compact: compact, instructions: "Caller policy", input: [prefix, user],
      tools: [fn], tool_choice: selector, prompt_cache_options: { ttl: "12h" }, parallel_tool_calls: true };
    const credentials = auth();
    const before = structuredClone({ body, credentials });
    const result = await executor.execute({ model: body.model, body, credentials, stream: true });
    expect(result.response.status).toBe(200);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(2);
    const [[url, first], [retryUrl, second]] = proxyAwareFetch.mock.calls;
    expect(retryUrl).toBe(url);
    expect(url.endsWith("/compact")).toBe(compact);
    expect(second.body).toBe(first.body);
    expect(sent().input.length).toBe(compact ? 2 : 3);
    expect(sent().tool_choice).toEqual(selector);
    expect(second.headers).toEqual(first.headers);
    expect({ body, credentials }).toEqual(before);
  });

  it.each([
    { type: "response.content_part.done", part: { type: "output_text", text: "already generated" } },
    { type: "response.output_item.added", item: { type: "message", content: [{ type: "refusal", refusal: "declined" }] } },
    { type: "response.custom_tool_call_input.done", input: "generated()" },
    { type: "response.function_call_arguments.done", arguments: "{}" },
  ])("does not replay after a standalone $type snapshot", async snapshot => {
    const wire = event(snapshot) + busy;
    proxyAwareFetch.mockResolvedValueOnce(sse(wire));
    const result = await new CodexExecutor().execute({ model: astra, body: { input: [user] }, credentials: auth(), stream: true });
    expect(await result.response.text()).toBe(wire);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });
});
