import { beforeEach, describe, expect, it, vi } from "vitest";
import { CodexExecutor } from "../../open-sse/executors/codex.js";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestDetail: async () => {},
  enqueueRequestUsage: async entry => ({ accepted: true, eventId: entry.eventId }),
}));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {}, logOpenAIRequest() {},
  logProviderResponse() {}, logConvertedResponse() {}, logError() {},
}) }));

const model = "gpt-6.1-sol";
const user = { role: "user", content: "Continue" };
const credentials = { connectionId: "offline", accessToken: "offline" };
const sent = (index = 0) => JSON.parse(proxyAwareFetch.mock.calls[index][1].body);

beforeEach(() => {
  proxyAwareFetch.mockReset().mockImplementation(async () => Response.json({
    id: "resp_offline", object: "response", status: "completed", model,
    output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] }],
    usage: { input_tokens: 5, output_tokens: 1, total_tokens: 6 },
  }));
});

async function dispatch(source, fields, chosen = model) {
  const body = { model: chosen, stream: false, ...fields };
  const original = structuredClone(body);
  const result = await handleChatCore({
    body, modelInfo: { model: chosen, provider: "codex" }, credentials,
    sourceFormatOverride: source, connectionId: credentials.connectionId,
    clientRawRequest: { body, endpoint: "/fixture", headers: source === "openai-responses" ? { "user-agent": "codex-cli/fixture" } : {} },
    log: { debug() {}, info() {}, warn() {}, error() {} },
  });
  expect(body).toEqual(original);
  return result;
}

describe("Codex HTTP output budgets", () => {
  const contents = [{ role: "user", parts: [{ text: "Continue" }] }];
  it.each([
    ["openai-responses", { input: [user], max_output_tokens: 32 }, 32],
    ["openai-responses", { input: [user], max_completion_tokens: 37 }, 37],
    ["openai", { messages: [user], max_completion_tokens: 61 }, 61],
    ["openai", { messages: [user], max_tokens: 16, reasoning_effort: "high" }, 16],
    ["claude", { messages: [user], max_tokens: 1000 }, 1000],
    ["gemini", { contents, generationConfig: { maxOutputTokens: 77 } }, 77],
  ])("sends just the requested %s allowance on the Responses wire (%j)", async (source, request, cap) => {
    expect((await dispatch(source, request)).success).toBe(true);
    expect(sent().max_output_tokens).toBe(cap);
    expect(sent()).not.toHaveProperty("max_tokens");
    expect(sent()).not.toHaveProperty("max_completion_tokens");
  });

  it.each([
    ["openai-responses", { input: [user], max_output_tokens: null }],
    ["openai", { messages: [user] }], ["claude", { messages: [user] }], ["gemini", { contents }],
  ])("does not invent a %s generation budget", async (source, request) => {
    expect((await dispatch(source, request)).success).toBe(true);
    expect(sent()).not.toHaveProperty("max_output_tokens");
  });

  it.each([["claude", { messages: [user], max_tokens: 1 }], ["openai-responses", { input: [user], max_output_tokens: 15 }]])(
    "does not widen or discard a sub-minimum %s allowance", async (source, request) => {
      const result = await dispatch(source, request);
      expect(result.status).toBe(400);
      expect(await result.response.json()).toMatchObject({ error: { code: "invalid_output_budget", message: expect.stringContaining("at least 16") } });
      expect(proxyAwareFetch).not.toHaveBeenCalled();
    },
  );

  it("validates direct executor aliases before media retrieval and keeps the supplied field name", async () => {
    const executor = new CodexExecutor();
    const prefetch = vi.spyOn(executor, "prefetchImages");
    for (const [param, value] of [["max_tokens", 1], ["max_completion_tokens", 0], ["max_output_tokens", 32.5]]) {
      await expect(executor.execute({ model, body: { input: [user], [param]: value }, credentials }))
        .rejects.toMatchObject({ code: "invalid_output_budget", param });
    }
    expect(prefetch).not.toHaveBeenCalled();
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("refuses no-generation prewarms and background jobs instead of running an ordinary paid turn", async () => {
    const prewarm = await dispatch("openai-responses", { input: [user], generate: false });
    expect(prewarm.status).toBe(400);
    expect(prewarm.diagnostics).toMatchObject({ code: "invalid_output_budget", param: "generate" });
    const background = await dispatch("openai-responses", { input: [user], background: true });
    expect(background.status).toBe(400);
    expect(background.diagnostics).toMatchObject({ code: "unsupported_parameter", param: "background" });
    expect(proxyAwareFetch).not.toHaveBeenCalled();
    expect((await dispatch("openai-responses", { input: [user], generate: true, background: false })).success).toBe(true);
    expect(sent()).not.toHaveProperty("background");
    expect(sent()).not.toHaveProperty("generate");
  });

  it("will not send an empty generation when the only history is a stored item reference", async () => {
    const result = await dispatch("openai-responses", { input: [{ type: "item_reference", id: "rs_prior" }] });
    expect(result.status).toBe(400);
    expect(result.diagnostics).toMatchObject({ code: "unsupported_parameter", param: "input" });
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("does not drop an unsupported compact tool and summarize a different conversation", async () => {
    const request = { input: [user], _compact: true, tools: [{ type: "web_search" }, { type: "unsupported_operation" }] };
    await expect(new CodexExecutor().execute({ model, credentials, body: request, stream: false }))
      .rejects.toMatchObject({ code: "unsupported_parameter", param: "tools" });
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("keeps the native Astra pair, explicit cache lifetime and generation cap together", async () => {
    const reasoning = { effort: "disabled", context: "all_turns" };
    const request = { input: [user], reasoning, max_output_tokens: 43, prompt_cache_options: { ttl: "12h" } };
    expect((await dispatch("openai-responses", request, "gpt-6.3-astra")).success).toBe(true);
    expect(sent()).toMatchObject(request);
  });
});

describe("Codex request-local identity and replay", () => {
  it("keeps child headers isolated when the caller reuses its parent cache key and the executor", async () => {
    const executor = new CodexExecutor();
    const parent = new Headers({ "X-Session-Id": "parent" });
    const requests = [
      [{ agent_id: "first" }, parent],
      [{ subagent_id: "second" }, parent],
      [undefined, new Headers({ "X-Session-ID": "parent", "X-Agent-Id": "first" })],
      [undefined, { "X-Session-Id": "parent", "X-Claude-Code-Agent-Id": "second" }],
      [undefined, parent],
    ];
    const pending = requests.map(([metadata, rawHeaders], index) => executor.execute({
      model, credentials: { ...credentials, rawHeaders }, stream: true,
      body: { input: [{ ...user, content: String(index) }], prompt_cache_key: "shared-prefix", metadata, service_tier: "default" },
    }));
    parent.set("X-Session-Id", "next-request");
    await Promise.all(pending);
    const sessions = [];
    for (const [, options] of proxyAwareFetch.mock.calls) {
      const headers = new Headers(options.headers);
      const body = JSON.parse(options.body);
      expect(body.prompt_cache_key).toBe("shared-prefix");
      expect(body).not.toHaveProperty("metadata");
      expect(headers.has("x-agent-id")).toBe(false);
      expect(headers.has("x-claude-code-agent-id")).toBe(false);
      expect(headers.get("session_id")).toBe(headers.get("session-id"));
      sessions[Number(body.input[0].content)] = headers.get("session_id");
    }
    expect(sessions[4]).toBe("parent");
    expect(sessions[0]).toBe(sessions[2]);
    expect(sessions[1]).toBe(sessions[3]);
    expect(new Set(sessions).size).toBe(3);
    expect(sessions.join(",")).not.toMatch(/first|second|next-request/);
  });

  it("removes only unsupported replay metadata, preserving status-bearing results and opaque and literal data", async () => {
    const marker = { prompt_cache_breakpoint: { mode: "explicit" } };
    const literal = { ...marker, status: "completed", internal_chat_message_metadata_passthrough: { content_token_count: 3 } };
    const callId = "call_" + "x".repeat(75);
    const body = { input: [
      { role: "system", ...marker, content: [{ type: "input_text", text: "policy", ...marker }] },
      { type: "reasoning", status: "completed", summary: [], encrypted_content: "opaque" },
      { type: "function_call", status: "completed", name: "lookup", arguments: "  ", call_id: callId },
      { type: "function_call_output", call_id: callId, status: "failed", output: [
        { type: "input_text", text: JSON.stringify(literal), ...marker }, literal,
      ] },
      { role: "assistant", status: "completed", phase: "commentary", content: "Ready",
        internal_chat_message_metadata_passthrough: { turn_id: "t", content_token_count: 4 } },
      { type: "function_call", name: "pending", call_id: "wait", arguments: "", status: "in_progress" },
      user,
    ], prompt_cache_options: { ttl: "30m" } };
    const original = structuredClone(body);
    await new CodexExecutor().execute({ model, body, stream: true, credentials });
    const wire = sent();
    expect(wire.input[0]).toEqual({ role: "developer", content: [{ type: "input_text", text: "policy" }] });
    expect(wire.input[1]).toEqual({ type: "reasoning", summary: [], encrypted_content: "opaque" });
    const id = wire.input[2].call_id;
    expect(id.length).toBeLessThanOrEqual(64);
    expect(wire.input[2]).toEqual({ type: "function_call", name: "lookup", call_id: id, arguments: "{}" });
    expect(wire.input[3]).toEqual({ type: "function_call_output", call_id: id, status: "failed",
      output: [{ type: "input_text", text: JSON.stringify(literal) }, literal] });
    expect(wire.input[4]).toEqual({ role: "assistant", phase: "commentary", content: "Ready",
      internal_chat_message_metadata_passthrough: { turn_id: "t" } });
    expect(wire.input[5]).toEqual(original.input[5]);
    expect(wire.prompt_cache_options).toEqual({ ttl: "30m" });
    expect(body).toEqual(original);
  });

  it("lowers out-of-range integer bounds only at schema positions in initial and discovered tools", async () => {
    const large = 2 ** 64;
    const seed = { type: "integer", minimum: 0, maximum: large, examples: [{ maximum: large }] };
    const properties = { seed, normal: { type: "integer", maximum: 2 ** 62 }, scale: { type: "number", maximum: large },
      impossible: { type: "integer", minimum: large }, negative: { type: "integer", exclusiveMinimum: -large, maximum: 0 } };
    const fn = { type: "function", name: "sample", parameters: { type: "object", properties } };
    const body = { tools: [fn], input: [{ type: "additional_tools", role: "developer", tools: [
      { type: "namespace", name: "helper", tools: [fn] },
    ] }, { type: "tool_search_output", tools: [fn] }, user] };
    await new CodexExecutor().execute({ model, body, stream: true, credentials });
    const wire = sent();
    for (const tool of [wire.tools[0], wire.input[0].tools[0].tools[0], wire.input[1].tools[0]]) {
      expect(tool.parameters.properties).toEqual({ ...properties, seed: { type: "integer", minimum: 0, examples: seed.examples },
        negative: { type: "integer", maximum: 0 } });
    }
    expect(seed.maximum).toBe(large);
  });
});
