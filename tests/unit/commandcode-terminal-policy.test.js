import { beforeEach, describe, expect, it, vi } from "vitest";
import { CommandCodeExecutor, inspectAndWrapCommandCodeResponse } from "../../open-sse/executors/commandcode.js";
import { parseUpstreamError } from "../../open-sse/utils/error.js";
import { retryVetoed } from "../../open-sse/config/accountTransport.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { parseSSEToOpenAIResponse } from "../../open-sse/handlers/chatCore/sseToJsonHandler.js";
import { extractResponseError } from "../../open-sse/translator/concerns/responseError.js";
import { commandCodeToOpenAIResponse } from "../../open-sse/translator/response/commandcode-to-openai.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { initState, translateRequest, translateResponse } from "../../open-sse/translator/index.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
beforeEach(() => proxyAwareFetch.mockReset());
const model = "deepseek/deepseek-v4-pro";
const usage = { inputTokens: 9, outputTokens: 2, totalTokens: 11, inputTokenDetails: { cacheReadTokens: 4 } };
const measured = { prompt_tokens: 9, completion_tokens: 2, total_tokens: 11, prompt_tokens_details: { cached_tokens: 4 } };
const unavailable = { type: "server_error", code: "service_unavailable", statusCode: 503, isRetryable: true, message: "Unavailable" };
const text = { type: "text-delta", text: "partial" };
const finish = { type: "finish", finishReason: "stop" };
const packet = (...frames) => frames.map(frame => typeof frame === "string" ? frame : JSON.stringify(frame)).join("\n") + "\n";
const records = text => text.split("\n\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
const command = new CommandCodeExecutor();
async function dispatch(upstream, options = {}) {
  proxyAwareFetch.mockResolvedValueOnce(upstream);
  const result = await command.execute({ model, body: { params: { messages: [] } }, credentials: { apiKey: "fixture" }, stream: true, ...options });
  expect(proxyAwareFetch).toHaveBeenCalledOnce();
  return result;
}

async function execute(upstream, options) {
  return (await dispatch(upstream, options)).response;
}

describe("CommandCode authoritative failures before and after stream commitment", () => {
  it("allows fallback on the complete legacy service denial but not on a partial or contradicted rejection", async () => {
    const event = { type: "error", error: { type: "server_error", statusCode: 503, isRetryable: true,
      message: "Service temporarily unavailable. Please try again shortly." } };
    const wire = packet({ type: "start" }, event);
    const accepted = await inspectAndWrapCommandCodeResponse(new Response(wire), model);
    expect(accepted.status).toBe(503);
    expect(retryVetoed(accepted)).toBe(false);
    for (const raw of [new Response(wire, { headers: { "content-length": "99999" } }),
      new Response(wire + packet(text)), new Response(wire + "{partial")]) {
      const denied = await inspectAndWrapCommandCodeResponse(raw, model);
      expect(denied.status).toBe(503);
      expect(retryVetoed(denied)).toBe(true);
    }
  });

  it("observes a separately fragmented usage trailer before deciding that a service rejection is unmetered", async () => {
    const encoder = new TextEncoder();
    const response = await execute(new Response(new ReadableStream({ start(controller) {
      controller.enqueue(encoder.encode(packet({ type: "error", error: unavailable })));
      controller.enqueue(encoder.encode(packet({ type: "finish", totalUsage: usage })));
      controller.close();
    } })));
    expect(response.status).toBe(503);
    expect(retryVetoed(response)).toBe(true);
    expect((await response.json()).usage).toEqual(measured);
  });

  it.each([
    ["combined header", {}, { "x-should-retry": "true, FALSE" }],
    ["negative native hint", { error: { ...unavailable, isRetryable: false } }],
    ["explicit envelope veto", { should_retry: false }],
    ["nested replay veto", { error: { ...unavailable, noReplay: true } }],
    ["accepted work", { choices: [{ message: { content: "not public" } }] }],
    ["unclassified disconnect", { error: { message: "Network connection lost." } }],
    ["ambiguous retryable disconnect", { error: { type: "server_error", statusCode: 503, message: "Network connection lost.", isRetryable: true } }],
    ["unusable usage", { totalUsage: { inputTokens: -1 } }],
    ["nonretryable earlier metadata", {}, {}, { type: "start", retryable: false }],
  ])("does not resubmit after %s", async (_name, patch, headers, first) => {
    const response = await execute(new Response(packet(first ?? { type: "start" }, { type: "error", error: unavailable, ...patch }), { headers }));
    expect(response.status).toBe(503);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.text()).not.toContain("not public");
  });

  it.each([200, 503])("conserves nested native usage in an HTTP %i rejection and honors Retry-After", async status => {
    const error = { type: "error", error: { ...unavailable, totalUsage: usage } };
    const { response, skipAccountRetry } = await dispatch(new Response(packet(error), { status, headers: { "content-type": "application/json", "retry-after": "120" } }));
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("120");
    expect(skipAccountRetry).toBe(true);
    // A deadline defers the raw HTTP rejection without reading it. Core's
    // accounting pass then establishes the terminal veto from the receipt.
    const observed = vi.fn();
    const parsed = await parseUpstreamError(response, command, observed);
    expect(parsed.statusCode).toBe(503);
    expect(retryVetoed(response)).toBe(true);
    expect(observed).toHaveBeenCalledOnce();
    expect(observed.mock.calls[0][0].usage).toMatchObject(measured);
  });

  it("vetoes a metered HTTP rejection before a status retry when no deadline defers inspection", async () => {
    const response = await execute(Response.json({ type: "error", error: { ...unavailable, totalUsage: usage } }, { status: 503 }));
    expect(retryVetoed(response)).toBe(true);
    expect((await response.json()).error.totalUsage).toEqual(usage);
  });

  it("defers an unmetered HTTP rejection without turning its deadline into a blanket replay veto", async () => {
    const deadline = new Date(Date.now() + 120_000).toUTCString();
    const { response, skipAccountRetry } = await dispatch(Response.json({ type: "error", error: unavailable },
      { status: 503, headers: { "retry-after": deadline } }));
    expect(skipAccountRetry).toBe(true);
    const parsed = await parseUpstreamError(response, command);
    expect(parsed.resetsAtMs).toBe(Date.parse(deadline));
    expect(retryVetoed(response)).toBe(false);
  });

  it.each([
    ["account_suspended", 403, "upstream_account_restricted"],
    ["content_policy_violation", 400, "content_policy_violation"],
  ])("retains typed %s evidence but not diagnostic data", async (code, status, publicCode) => {
    const failure = { type: "error", error: { code, statusCode: 403, message: "private diagnostic", details: "private details" }, usage };
    const response = await execute(new Response(packet(failure), { headers: { "retry-after": "45" } }));
    expect(response.status).toBe(status);
    if (status === 400) expect(response.headers.has("retry-after")).toBe(false);
    expect(retryVetoed(response)).toBe(true);
    let observed;
    const diagnostic = await parseUpstreamError(response, command, body => { observed = body; });
    expect(observed.usage).toMatchObject(measured);
    expect(diagnostic.noReplay).toBe(true);
    expect(diagnostic.code).toBe(publicCode);
    expect(diagnostic.providerAccessFailure).toBe(code === "account_suspended" ? code : undefined);
    expect(JSON.stringify(diagnostic)).not.toContain("private");
  });

  it("never reinterprets error-like tool input as a denial, but preserves an actual late restriction", async () => {
    const tool = { type: "tool-call", toolCallId: "probe", toolName: "inspect", input: { error: { code: "account_suspended" } } };
    const failure = { type: "error", error: { code: "credential_revoked", statusCode: 401, message: "private diagnostic" }, totalUsage: usage };
    const response = await execute(new Response(packet(tool, failure, finish)));
    const wire = await response.text();
    expect(wire).not.toContain("private");
    const frames = records(wire);
    expect(frames[0].choices[0].delta.tool_calls[0].function.arguments).toContain("account_suspended");
    expect(extractResponseError(frames[1], "commandcode").error.providerAccessFailure).toBe("credential_revoked");
    expect(frames[1].usage).toEqual(measured);
    expect(frames.filter(frame => frame.choices?.[0].finish_reason)).toEqual([]);
  });

  it.each(["", "{truncated", "data: [DONE]", { type: "abort", reason: "private" }, { type: "finish", finishReason: "error" }])(
    "does not synthesize successful completion after %j", async terminal => {
      const response = await execute(new Response(packet(text, { type: "finish-step", usage }, terminal)));
      const wire = await response.text();
      expect(wire).not.toMatch(/private|finish_reason":"stop"/);
      expect(retryVetoed(response)).toBe(true);
      expect(records(wire).at(-1)).toMatchObject({ error: { statusCode: 502 }, usage: measured });
      expect(parseSSEToOpenAIResponse(wire, model)).toMatchObject({ error: { code: "stream_disconnected" } });
    });

  it.each(["", "{truncated", "data: [DONE]", { type: "abort" }])("rejects an incomplete preamble %j without a new POST", async terminal => {
    const response = await execute(new Response(packet({ type: "start-step" }, terminal)));
    expect(response.status).toBe(502);
    expect(retryVetoed(response)).toBe(true);
  });

  it("releases measured step usage to accounting even when the next upstream read never completes", async () => {
    const cancel = vi.fn();
    const source = new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode(packet(text, { type: "finish-step", usage })));
    }, cancel }, { highWaterMark: 0 });
    const response = await execute(new Response(source));
    const reader = response.body.getReader();
    await reader.read();
    const { value } = await reader.read();
    expect(records(new TextDecoder().decode(value))).toEqual([expect.objectContaining({ choices: [], usage: measured })]);
    await reader.cancel("finished");
    expect(cancel).toHaveBeenCalledExactlyOnceWith("finished");
  });

  it("stops reading on finish without waiting for an open connection or replaying a duplicate finish", async () => {
    const cancel = vi.fn(() => new Promise(() => {}));
    const source = new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode(packet(text, finish, finish, { type: "text-delta", text: "trailing" })));
    }, cancel }, { highWaterMark: 0 });
    const response = await execute(new Response(source));
    const wire = await response.text();
    expect(wire.match(/data: \[DONE\]/g)).toHaveLength(1);
    expect(wire.match(/"finish_reason":"stop"/g)).toHaveLength(1);
    expect(wire).not.toContain("trailing");
    expect(source.locked).toBe(false);
    expect(cancel).toHaveBeenCalledOnce();
  });
});

describe("CommandCode tool and usage fidelity", () => {
  it("forces the nested NDJSON stream on both translated and native JSON-client requests without changing the caller's cap", async () => {
    const selected = "Qwen/Qwen3.8-27B";
    const request = { messages: [{ role: "user", content: "Hi" }], stream: false, max_completion_tokens: 384000 };
    const translated = translateRequest(FORMATS.OPENAI, FORMATS.COMMANDCODE, selected, request, false, null, "commandcode");
    expect(translated.params).toMatchObject({ stream: true, max_tokens: 32768 });
    const body = { ...translated, params: { ...translated.params, stream: false, max_tokens: 384000 } };
    const response = await execute(new Response(packet(text, finish)), { model: selected, body, stream: false });
    expect(JSON.parse(proxyAwareFetch.mock.calls[0][1].body).params).toMatchObject({ stream: true, model: selected, max_tokens: 32768 });
    expect(body.params).toMatchObject({ stream: false, max_tokens: 384000 });
    expect(request.max_completion_tokens).toBe(384000);
    expect(parseSSEToOpenAIResponse(await response.text(), selected).choices[0].message.content).toBe("partial");
  });

  it("does not reissue a native result that preceded the call snapshot", async () => {
    const response = await execute(new Response(packet({ type: "tool-result", toolCallId: "saved", output: "hidden" },
      { type: "tool-call", toolName: "write", toolCallId: "saved", input: {} }, finish)));
    expect(response.status).toBe(502);
    expect((await response.json()).error.code).toBe("malformed_function_call");
    expect(retryVetoed(response)).toBe(true);
  });

  it.each(["tool-result", "tool-output-available", "tool-output-denied", "tool-execution-denied"])(
    "does not hand back a tool already resolved upstream via %s", async type => {
      const call = { type: "tool-call", toolName: "write", toolCallId: "call-saved", input: { number: 1 } };
      const response = await execute(new Response(packet(call, { type, toolCallId: call.toolCallId, result: "private", usage }, finish)));
      const wire = await response.text();
      expect(wire).not.toMatch(/private|"finish_reason":"tool_calls"/);
      expect(records(wire).at(-1)).toMatchObject({ error: { code: "malformed_function_call" }, usage: measured });
      expect(parseSSEToOpenAIResponse(wire, model).error.code).toBe("malformed_function_call");
    });

  it.each(["network_error", "timeout", "cancelled", "failed", { unified: "error" }, { raw: "unknown" }])(
    "never promotes the failed terminal %j to a successful tool finish", async finishReason => {
      const response = await execute(new Response(packet({ type: "tool-call", toolName: "write", toolCallId: "c1", input: {} },
        { type: "finish", finishReason, usage })));
      const wire = await response.text();
      expect(wire).not.toContain('"finish_reason":"tool_calls"');
      expect(records(wire).at(-1)).toMatchObject({ error: { code: "stream_disconnected" }, usage: measured });
    });

  it("projects a structured AI SDK reason and joins complementary usage without double counting", async () => {
    const response = await execute(new Response(packet(text, { type: "finish", finishReason: { unified: "length", raw: "private" },
      usage, totalUsage: { totalTokens: 11, outputTokenDetails: { reasoningTokens: 1 }, cost: 0 } })));
    const wire = await response.text();
    expect(wire).not.toContain("private");
    expect(records(wire).at(-1)).toMatchObject({
      choices: [{ finish_reason: "length" }],
      usage: { ...measured, completion_tokens_details: { reasoning_tokens: 1 }, cost: 0 },
    });
    expect(records(wire).at(-1).usage).not.toHaveProperty("token_counts_partial");
  });

  it("does not report an obsolete split for a corrected total-only terminal", () => {
    const state = {};
    commandCodeToOpenAIResponse({ type: "finish-step", usage }, state);
    const last = commandCodeToOpenAIResponse({ type: "finish", totalUsage: { totalTokens: 16 } }, state)[0];
    expect(last.usage).toEqual({ total_tokens: 16, token_counts_partial: true });
  });
  it("preserves developer instructions, result names by ID, error status and explicit tool disabling", () => {
    const source = {
      messages: [
        { role: "developer", content: "do not invoke tools" },
        { role: "assistant", reasoning: "prior", tool_calls: ["read", "list"].map(name => ({ id: name + "-id", type: "function", function: { name, arguments: "{}" } })) },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "list-id", content: "denied", status: "error" }] },
        { role: "tool", tool_call_id: "read-id", content: "ok" },
      ],
      tool_choice: "none", tools: [{ type: "function", function: { name: "read" } }],
    };
    const before = structuredClone(source);
    const { params } = translateRequest(FORMATS.OPENAI, FORMATS.COMMANDCODE, model, source, true, null, "commandcode");
    expect(params).not.toHaveProperty("tools");
    expect(params.system).toBe("do not invoke tools");
    expect(params.messages[0].content[0]).toEqual({ type: "reasoning", text: "prior" });
    expect(params.messages.slice(1).map(turn => turn.content[0])).toMatchObject([
      { toolCallId: "list-id", toolName: "list", output: { value: "[tool_error] denied" } },
      { toolCallId: "read-id", toolName: "read", output: { value: "ok" } },
    ]);
    expect(source).toEqual(before);
  });

  it.each(["required", { type: "function", function: { name: "lookup" } }])("does not silently relax a mandatory tool choice %j", tool_choice => {
    const body = { messages: [{ role: "user", content: "lookup" }], tool_choice, tools: [{ type: "function", function: { name: "lookup" } }] };
    expect(() => translateRequest(FORMATS.OPENAI, FORMATS.COMMANDCODE, model, body, true, null, "commandcode"))
      .toThrow(expect.objectContaining({ code: "unsupported_parameter", param: "tool_choice" }));
  });

  it("keeps Responses custom-tool metadata on the gateway side of the new envelope", async () => {
    const source = { input: "go", tools: [{ type: "custom", name: "edit_text", format: { type: "text" } }] };
    const wire = translateRequest(FORMATS.OPENAI_RESPONSES, FORMATS.COMMANDCODE, model, source, true, null, "commandcode");
    expect(wire._customToolNames).toContain("edit_text");
    expect(wire.params.tools[0]).toMatchObject({ name: "edit_text", input_schema: { properties: { input: { type: "string" } } } });
    expect(wire.params).not.toHaveProperty("_customToolNames");
    await (await execute(new Response(packet(finish)), { body: wire })).text();
    expect(JSON.parse(proxyAwareFetch.mock.calls[0][1].body)).not.toHaveProperty("_customToolNames");
  });

  it("keeps parallel argument deltas and a completing snapshot attached to the proper tool with a preexisting Responses ID", () => {
    const state = initState(FORMATS.OPENAI_RESPONSES);
    const id = state.responseId;
    const events = [
      { type: "tool-input-start", id: "a", toolName: "one" },
      { type: "tool-input-start", id: "a", toolName: "one" },
      { type: "tool-input-start", id: "b" },
      { type: "tool-input-delta", id: "a", delta: '{"x":' },
      { type: "tool-input-delta", id: "b", delta: '{"y":' },
      { type: "tool-call", toolCallId: "b", toolName: "two", input: { y: 2 } },
      { type: "tool-call", toolCallId: "a", toolName: "one", input: { x: 1 } },
      { type: "finish", finishReason: "tool-calls" },
    ];
    const frames = events.flatMap(event => translateResponse(FORMATS.COMMANDCODE, FORMATS.OPENAI_RESPONSES, event, state));
    expect(state.responseId).toBe(id);
    const done = frames.filter(frame => frame.event === "response.function_call_arguments.done").map(frame => frame.data.arguments);
    expect(done.sort()).toEqual(['{"x":1}', '{"y":2}']);
    expect(frames.filter(frame => frame.event === "response.output_item.added").map(frame => frame.data.item.call_id)).toEqual(["a", "b"]);
  });

  it.each([[{ type: "finish", finishReason: "tool-calls" }], [{ type: "tool-call", toolCallId: "a", toolName: "other", input: {} }]])(
    "does not complete ambiguous arguments with %j", async terminal => {
      const response = await execute(new Response(packet({ type: "tool-input-start", id: "a", toolName: "one" },
        { type: "tool-input-delta", id: "a", delta: '{"x":' }, terminal, finish)));
      const wire = await response.text();
      expect(records(wire).at(-1).error.code).toBe("malformed_function_call");
      expect(wire).not.toContain('"finish_reason":"tool_calls"');
    });

  it("does not authorize a tool from arguments alone, even when a fragment repeats a name", () => {
    const state = {};
    expect(commandCodeToOpenAIResponse({ type: "tool-input-delta", id: "unopened", toolName: "write_file", delta: "{}" }, state)).toBeNull();
    expect(commandCodeToOpenAIResponse({ type: "finish", finishReason: "tool-calls" }, state)[0].error.code).toBe("malformed_function_call");
  });

  it("preserves an authoritative content filter instead of promoting a partly emitted tool", () => {
    const state = {};
    commandCodeToOpenAIResponse({ type: "tool-input-start", id: "a", toolName: "probe" }, state);
    commandCodeToOpenAIResponse({ type: "finish-step", finishReason: "tool-calls", usage }, state);
    const last = commandCodeToOpenAIResponse({ type: "finish", finishReason: "content-filter" }, state)[0];
    expect(last.choices[0].finish_reason).toBe("content_filter");
    expect(last.usage).toEqual(measured);
  });

  it.each([undefined, {}, { totalTokens: 22 }, { inputTokens: 18, outputTokens: 4, totalTokens: 22 }])(
    "sums separate steps once and preserves corroborated cache details under %j", totalUsage => {
      const state = {};
      for (let step = 0; step < 2; step++) {
        commandCodeToOpenAIResponse({ type: "start-step" }, state);
        commandCodeToOpenAIResponse({ type: "finish-step", finishReason: "stop", usage }, state);
      }
      const last = commandCodeToOpenAIResponse({ type: "finish", totalUsage }, state)[0];
      expect(last.usage).toEqual({ prompt_tokens: 18, completion_tokens: 4, total_tokens: 22, prompt_tokens_details: { cached_tokens: 8 } });
    });

  it("preserves a reported zero charge and sibling token counts independently", () => {
    const result = commandCodeToOpenAIResponse({ type: "finish", totalUsage: { cost: 0 }, usage }, {})[0];
    expect(result.usage).toEqual({ ...measured, cost: 0 });
  });

  it("does not invent components on a cost-bearing total-only report", () => {
    const result = commandCodeToOpenAIResponse({ type: "finish", usage: { totalTokens: "19", cost: 0.02 } }, {})[0];
    expect(result.usage).toEqual({ total_tokens: 19, cost: 0.02, token_counts_partial: true });
  });
});
