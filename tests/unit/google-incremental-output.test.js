import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FORMATS as F } from "open-sse/translator/formats.js";
import { splitToolCallId } from "open-sse/translator/concerns/thoughtSignature.js";
import { createSSEStream } from "open-sse/utils/stream.js";
import { handleNonStreamingResponse } from "open-sse/handlers/chatCore/nonStreamingHandler.js";
import { handleForcedSSEToJson } from "open-sse/handlers/chatCore/sseToJsonHandler.js";
import { enqueueRequestUsage } from "@/lib/usageDb.js";

vi.mock("@/lib/usageDb.js", () => ({
  enqueueRequestUsage: vi.fn(async entry => ({ accepted: true, eventId: entry.eventId })),
  saveRequestDetail: async () => {}, appendRequestLog: async () => {}, trackPendingRequest() {},
}));
const offline = vi.fn(() => { throw new Error("Unexpected network request"); });
beforeEach(() => { vi.clearAllMocks(); vi.stubGlobal("fetch", offline); });
afterEach(() => { expect(offline).not.toHaveBeenCalled(); vi.unstubAllGlobals(); });

const usageMetadata = { promptTokenCount: 40, candidatesTokenCount: 6, thoughtsTokenCount: 2, totalTokenCount: 48 };
const usage = { prompt_tokens: 40, completion_tokens: 8, total_tokens: 48 };
const signed = Buffer.from("local opaque call proof").toString("base64");
const other = Buffer.from("unrelated opaque proof").toString("base64");
const frame = value => `data: ${JSON.stringify(value)}\r\n\r\n`;
const sse = records => new Response(records.map(frame).join("") + "data: [DONE]\r\n\r\n", { headers: { "content-type": "text/event-stream" } });
const parse = wire => wire.split(/\r?\n/).filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
const candidate = (parts, extra) => ({ content: { role: "model", parts }, ...extra });
const google = (parts, extra) => ({ candidates: [candidate(parts, extra)] });
const finish = (parts = [], finishReason = "STOP") => ({ ...google(parts, { finishReason }), usageMetadata });
const call = (functionCall, fields) => ({ functionCall, ...fields });
const alias = "route/selected";
const names = new Map([["wire_lookup", "mcp/search"]]);

async function live(records, sourceFormat, targetFormat = F.ANTIGRAVITY) {
  const complete = vi.fn();
  const transform = createSSEStream({ sourceFormat, targetFormat, toolNameMap: names, responseModel: alias,
    provider: targetFormat, onStreamComplete: complete, body: { stream_options: { include_usage: true } } });
  const wire = await new Response(sse(records).body.pipeThrough(transform)).text();
  expect(complete).toHaveBeenCalledOnce();
  const [, tokens, , outcome] = complete.mock.calls[0];
  return { events: parse(wire), wire, tokens, outcome };
}

async function bufferedResponse(mode, records, sourceFormat, targetFormat = F.ANTIGRAVITY) {
  const handle = mode === "forced" ? handleForcedSSEToJson : handleNonStreamingResponse;
  const providerResponse = mode === "json" ? Response.json(records) : sse(records);
  const success = vi.fn();
  const result = await handle({ providerResponse, sourceFormat, targetFormat, provider: targetFormat, model: "fixture",
    toolNameMap: names, body: {}, stream: false, clientRawRequest: { body: { model: alias } }, requestStartTime: Date.now(),
    onRequestSuccess: success, appendLog() {}, reqLogger: { logProviderResponse() {}, logConvertedResponse() {} } });
  expect(success).toHaveBeenCalledTimes(result.success ? 1 : 0);
  return { body: await result.response.json(), code: result.response.status };
}

async function buffered(...args) {
  const result = await bufferedResponse(...args);
  expect(enqueueRequestUsage).toHaveBeenCalledOnce();
  const { tokens, status } = enqueueRequestUsage.mock.calls[0][0];
  return { ...result, tokens, status };
}

describe("GenerateContent structured function arguments", () => {
  it("delivers escaped string prefixes before the next Vertex frame and repeats exactly those bytes at done", async () => {
    const events = [];
    const encoder = new TextEncoder(), decoder = new TextDecoder();
    let source;
    const input = new ReadableStream({ start(controller) { source = controller; } });
    const stream = createSSEStream({ targetFormat: F.VERTEX, sourceFormat: F.OPENAI_RESPONSES, toolNameMap: names });
    const reader = input.pipeThrough(stream).getReader();
    const push = value => source.enqueue(encoder.encode(frame(value)));
    const next = async predicate => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) throw new Error("Unexpected end of stream");
        const records = parse(decoder.decode(value));
        events.push(...records);
        const match = records.find(predicate);
        if (match) return match;
      }
    };
    const delta = event => event.type === "response.function_call_arguments.delta";
    try {
      push(google([call({ id: "native", name: "wire_lookup", willContinue: true }, { thought_signature: signed })]));
      const start = await next(event => event.type === "response.output_item.added");
      expect(start.item).toMatchObject({ name: "mcp/search", status: "in_progress", arguments: "" });
      expect(splitToolCallId(start.item.call_id)).toEqual({ rawId: "native", thoughtSignature: signed });
      push(google([{ function_call: { partial_args: [{ json_path: "$.paragraphs[0]", string_value: 'A "quote"\n', will_continue: true }], will_continue: true } }]));
      const first = await next(event => delta(event) && event.delta.includes("quote"));
      expect(first.delta).toContain('A \\"quote\\"\\n');
      push(google([call({ partialArgs: [{ jsonPath: "$.paragraphs[0]", stringValue: "東京\\", willContinue: true }], willContinue: true })]));
      expect((await next(delta)).delta).toBe("東京\\\\");
      expect(events.some(event => event.type.endsWith(".done"))).toBe(false);
      push(google([call({ partialArgs: [{ jsonPath: "$.paragraphs[0]", stringValue: "" }], willContinue: true })]));
      push(finish([call({ partialArgs: [{ jsonPath: "$.paragraphs[]" }], args: { limit: 0, include: false } })]));
      const terminal = await next(event => event.type === "response.completed");
      const assembled = events.filter(delta).map(event => event.delta).join("");
      expect(JSON.parse(assembled)).toEqual({ paragraphs: ['A "quote"\n東京\\'], limit: 0, include: false });
      expect(events.filter(event => event.type === "response.function_call_arguments.done")).toMatchObject([
        { arguments: assembled, output_index: start.output_index, item_id: start.item.id },
      ]);
      expect(terminal.response).toMatchObject({ output: [{ call_id: start.item.call_id, name: "mcp/search", arguments: assembled }],
        usage: { input_tokens: 40, output_tokens: 8, total_tokens: 48, output_tokens_details: { reasoning_tokens: 2 } } });
    } finally { await reader.cancel(); }
  });

  const parallel = [
    google([call({ id: "a", name: "pick", willContinue: true }, { thoughtSignature: signed }),
      call({ id: "b", name: "pick", willContinue: true })]),
    google([call({ id: "b", partialArgs: [{ jsonPath: "$.key", stringValue: "second" }] })]),
    google([call({ id: "a", partialArgs: [
      { jsonPath: "$.rows[0]['long key']", stringValue: "first", willContinue: true },
      { jsonPath: "$.rows[0].ok", boolValue: false, willContinue: true },
      { jsonPath: "$.count", numberValue: 0, willContinue: true },
      { jsonPath: "$.empty", nullValue: "NULL_VALUE", willContinue: true },
    ], willContinue: true })]),
    finish([call({ partialArgs: [{ jsonPath: "$.rows[0]['long key']", stringValue: " item" }, { jsonPath: "$.rows[]" }] })]),
  ];
  const inputs = [{ rows: [{ "long key": "first item", ok: false }], count: 0, empty: null }, { key: "second" }];
  it("keeps same-name parallel openers, interleaved arguments and final Chat reasons independent", async () => {
    const { events, tokens, outcome } = await live(parallel, F.OPENAI);
    expect(outcome.failed).toBe(false);
    expect(tokens).toMatchObject(usage);
    const choices = events.flatMap(event => event.choices);
    const calls = choices.flatMap(choice => choice.delta.tool_calls || []);
    expect(calls.filter(item => item.id).map(item => [item.index, splitToolCallId(item.id)])).toEqual([
      [0, { rawId: "a", thoughtSignature: signed }], [1, { rawId: "b", thoughtSignature: "" }],
    ]);
    for (const index of [0, 1]) {
      const fragments = calls.filter(item => item.index === index);
      expect(fragments.filter(item => item.function.name)).toHaveLength(1);
      expect(JSON.parse(fragments.map(item => item.function.arguments).join(""))).toEqual(inputs[index]);
    }
    expect(choices.filter(choice => choice.finish_reason)).toEqual([{ index: 0, delta: {}, finish_reason: "tool_calls" }]);
    expect(choices.filter(choice => !choice.delta.tool_calls).every(choice => !("tool_calls" in choice.delta))).toBe(true);
  });
  it.each(["json", "sse", "forced"])("preserves opener order and the individual signed parts in native %s", async mode => {
    const { body, code, tokens } = await buffered(mode, parallel, F.GEMINI, F.VERTEX);
    expect(code).toBe(200);
    expect(tokens).toMatchObject(usage);
    expect(body.candidates[0].content.parts).toEqual([
      call({ id: "a", name: "pick", args: inputs[0] }, { thoughtSignature: signed }), call({ id: "b", name: "pick", args: inputs[1] }),
    ]);
  });
  it("retains the first call's position before later text and a faster second call on the Responses aggregate", async () => {
    const records = [parallel[0], google([{ text: "after tools" }]), ...parallel.slice(1)];
    const { body, code } = await buffered("forced", records, F.OPENAI_RESPONSES);
    expect(code).toBe(200);
    expect(body.output.map(item => item.type)).toEqual(["function_call", "function_call", "message"]);
    expect(body.output.slice(0, 2).map(item => JSON.parse(item.arguments))).toEqual(inputs);
    expect(body.output[2].content[0].text).toBe("after tools");
  });
  it("maps repeated names and an anonymous empty terminator to one Messages input stream", async () => {
    const records = [google([call({ name: "pick", id: "first", willContinue: true, partialArgs: [{ jsonPath: "$.x", numberValue: 1 }] })]),
      google([call({ name: "pick", willContinue: true, partialArgs: [{ jsonPath: "$.y", stringValue: "two", willContinue: true }] })]),
      google([call({ willContinue: true, partialArgs: [{ jsonPath: "$.y" }] })]), finish([call({})])];
    const { events } = await live(records, F.CLAUDE);
    expect(events.filter(event => event.content_block?.type === "tool_use")).toMatchObject([{ content_block: { id: "first", name: "pick" } }]);
    const pieces = events.filter(event => event.delta?.type === "input_json_delta").map(event => event.delta.partial_json);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.every(Boolean)).toBe(true);
    expect(JSON.parse(pieces.join(""))).toEqual({ x: 1, y: "two" });
    expect(events.at(-1).type).toBe("message_stop");
  });
  it.each([F.CLAUDE, F.OPENAI_RESPONSES, F.OPENAI])("merges adjacent unnamed Struct fragments and the final signature once on %s", async client => {
    const records = [google([call({ id: "task", name: "wire_lookup", args: { path: "note" } })]), google([call({ args: { line: 3 } })]),
      finish([call({}, { thought_signature: signed })])];
    const { events, outcome } = await live(records, client, F.ANTIGRAVITY);
    expect(outcome.failed).toBe(false);
    const calls = client === F.OPENAI ? events.flatMap(event => event.choices.flatMap(choice => choice.delta.tool_calls || []))
      : client === F.CLAUDE ? events.filter(event => event.content_block?.type === "tool_use").map(e => e.content_block)
        : events.at(-1).response.output;
    expect(calls).toHaveLength(1);
    expect(splitToolCallId(calls[0].call_id || calls[0].id)).toEqual({ rawId: "task", thoughtSignature: signed });
    expect(calls[0].function?.name || calls[0].name).toBe("mcp/search");
    const args = client === F.CLAUDE ? events.map(e => e.delta?.partial_json).join("") : calls[0].arguments || calls[0].function.arguments;
    expect(JSON.parse(args)).toEqual({ path: "note", line: 3 });
  });
  it.each([
    ["orphan", [finish([call({ args: { secretKey: false } })])]],
    ["unknown ID", [parallel[0], finish([call({ id: "missing", partialArgs: [{ jsonPath: "$.secretKey", numberValue: 1 }] })])]],
    ["conflicting value", [google([call({ name: "pick", willContinue: true, partialArgs: [{ jsonPath: "$.secretKey", numberValue: 1 }] })]),
      finish([call({ args: { secretKey: 2 } })])]],
    ["conflicting proof", [finish([call({ id: "a", name: "pick", thoughtSignature: signed }, { thoughtSignature: other })])]],
    ["competing oneofs", [finish([call({ name: "pick" }, { tool_call: { tool_type: "GOOGLE_SEARCH_WEB" }, thoughtSignature: signed })])]],
    ["unfinished string", [google([call({ name: "pick", willContinue: true, partialArgs: [{ jsonPath: "$.x", stringValue: "tok", willContinue: true }] })]),
      finish([call({})])]],
  ])("never completes a malformed call (%s) or loses the measured usage", async (_case, records) => {
    const { events, outcome, tokens } = await live(records, F.OPENAI_RESPONSES);
    expect(outcome).toMatchObject({ failed: true, status: 502 });
    expect(tokens).toMatchObject(usage);
    expect(events.at(-1).response.error.code).toBe("malformed_function_call");
    expect(events.some(event => ["response.completed", "response.output_item.done", "response.function_call_arguments.done"].includes(event.type))).toBe(false);
    expect(JSON.stringify(events.at(-1).response.error)).not.toContain("secretKey");
  });
  it("keeps a truncated JSON prefix incomplete instead of closing it into a successful call", async () => {
    const { events } = await live([google([call({ id: "one", name: "pick", willContinue: true,
      partialArgs: [{ jsonPath: "$.value", stringValue: "partial", willContinue: true }] })]), finish([], "MAX_TOKENS")], F.OPENAI_RESPONSES);
    expect(events.at(-1)).toMatchObject({ type: "response.incomplete", response: { output: [{ type: "function_call", status: "incomplete", arguments: '{"value":"partial' }],
      incomplete_details: { reason: "max_output_tokens" } } });
  });
});

describe("Google metadata ownership and citation slots", () => {
  const search = { tool_call: { tool_type: "GOOGLE_SEARCH_WEB", thought_signature: other, args: { thought_signature: "literal" } } };
  const response = { function_response: { name: "native", parts: [{ thought_signature: signed, inline_data: { mime_type: "image/png", data: "AA==" } }],
    response: { thought_signature: "literal" } } };
  const tools = [search, call({ id: "unsigned", name: "list" }, { thought_signature: false }),
    { tool_response: { tool_type: "GOOGLE_SEARCH_WEB", response: { ok: true } }, thought_signature: other },
    call({ id: "signed", name: "list" }, { thoughtSignature: " ", extraContent: { google: { thought_signature: signed } } })];
  it("does not transfer server-side proofs to unsigned calls or inspect application Structs", async () => {
    const { events, tokens } = await live([{ response: { candidates: null }, ...finish(tools) }], F.OPENAI_RESPONSES);
    expect(events.at(-1).response.output.map(item => [splitToolCallId(item.call_id), item.arguments])).toEqual([
      [{ rawId: "unsigned", thoughtSignature: "" }, "{}"], [{ rawId: "signed", thoughtSignature: signed }, "{}"],
    ]);
    expect(tokens).toMatchObject(usage);
    const native = await buffered("json", [google([search, response]), finish()], F.GEMINI);
    expect(native.body.candidates[0].content.parts).toEqual([
      { toolCall: { toolType: "GOOGLE_SEARCH_WEB", args: { thought_signature: "literal" } }, thoughtSignature: other },
      { functionResponse: { name: "native", parts: [{ thoughtSignature: signed, inlineData: { mimeType: "image/png", data: "AA==" } }], response: { thought_signature: "literal" } } },
    ]);
  });
  it.each(["json", "sse", "forced"])("withholds conflicting aliases after accepting their reported tokens on %s", async mode => {
    const raw = finish([{ function_call: { id: "a", name: "lookup" }, functionCall: { id: "b", name: "other" } }]);
    const { body, code, tokens, status } = await buffered(mode, mode === "json" ? raw : [raw], F.GEMINI);
    expect(code).toBe(502);
    expect(status).toBe("error");
    expect(body.error.code).toBe("malformed_function_call");
    expect(tokens).toMatchObject(usage);
  });
  it("keeps root and unwrapped counters after null CPA shells, sorting reversed native candidates by index", async () => {
    const first = { response: { candidates: null, usageMetadata: null, cpa_usage_metadata: { prompt_token_count: 40 } }, cpaUsageMetadata: null,
      candidates: [candidate([{ text: "B" }], { index: 1, finish_reason: "FINISH_REASON_UNSPECIFIED" }), candidate([{ text: "A" }], { index: 0, finish_reason: "0" })] };
    const last = { candidates: [{ index: 0, finish_reason: "STOP" }, { index: 1, finish_reason: "MAX_TOKENS" }],
      cpaUsageMetadata: { candidatesTokenCount: 6, thoughtsTokenCount: 2 }, usageMetadata: null };
    const { body, tokens } = await buffered("json", [first, last, { response: { usageMetadata: null } }], F.GEMINI_CLI);
    expect(body.response.candidates).toMatchObject([{ index: 0, finishReason: "STOP", content: { parts: [{ text: "A" }] } },
      { index: 1, finishReason: "MAX_TOKENS", content: { parts: [{ text: "B" }] } }]);
    expect(tokens).toMatchObject(usage);
    expect(body.response.usageMetadata).toMatchObject({ promptTokenCount: 40, candidatesTokenCount: 6, thoughtsTokenCount: 2 });
    expect(JSON.stringify(body)).not.toMatch(/cpaUsageMetadata|cpa_usage_metadata/);
  });

  it("counts server-side activity as an open sibling but never as a client function or a completed generation", async () => {
    const start = { candidates: [candidate([{ text: "primary" }], { index: 0, finishReason: "STOP" }),
      candidate([search], { index: 1 })], usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 1 } };
    const stop = { candidates: [{ index: 1, content: { role: "", parts: [] }, finish_reason: "MAX_TOKENS" }], usageMetadata };
    const shell = { candidates: [{ index: 1, content: { role: "", parts: [] }, finishReason: "0" }] };
    const { body, tokens } = await buffered("json", [start, stop, shell], F.GEMINI);
    expect(body.candidates[1]).toMatchObject({ finishReason: "MAX_TOKENS", content: { role: "model", parts: [{ toolCall: { toolType: "GOOGLE_SEARCH_WEB" } }] } });
    expect(tokens).toMatchObject(usage);
    const liveResult = await live([start, stop], F.OPENAI_RESPONSES);
    expect(liveResult.tokens).toMatchObject(usage);
    expect(liveResult.events.at(-1).response.output).toMatchObject([{ type: "message", content: [{ text: "primary" }] }]);
    const incomplete = await live([start], F.GEMINI);
    expect(incomplete.outcome.failed).toBe(true);
  });
  it("preserves the charged RPC 429 after a provisional tool in an array batch without publishing success", async () => {
    const quota = { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exhausted",
      details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "QUOTA_EXHAUSTED" }] } };
    const { events, outcome, tokens } = await live([[google([call({ name: "pick", id: "one", willContinue: true })]), finish(), quota]], F.OPENAI_RESPONSES);
    expect(outcome).toMatchObject({ failed: true, status: 429 });
    expect(tokens).toMatchObject(usage);
    expect(events.at(-1).type).toBe("response.failed");
    expect(events.some(event => event.type === "response.completed" || event.type === "response.output_item.done")).toBe(false);
  });
  it("retains real zero output and a cache subset when a safety stop has no generated parts", async () => {
    const initial = { response: { cpa_usage_metadata: { prompt_token_count: 40, cached_content_token_count: 28 } } };
    const stop = { candidates: [{ finish_reason: "SAFETY" }], usageMetadata: { candidatesTokenCount: 0, totalTokenCount: 40 } };
    const { events, tokens } = await live([initial, stop], F.CLAUDE);
    expect(events[0].message.usage).toMatchObject({ input_tokens: 12, cache_read_input_tokens: 28 });
    expect(events.at(-2)).toMatchObject({ type: "message_delta", delta: { stop_reason: "refusal" },
      usage: { output_tokens: 0, input_tokens: 12, cache_read_input_tokens: 28 } });
    expect(events.at(-1).type).toBe("message_stop");
    expect(tokens).toMatchObject({ prompt_tokens: 40, cached_tokens: 28, completion_tokens: 0, total_tokens: 40 });
  });
  it("preserves typed native thought payloads and a cutoff across a trailing empty metadata shell", async () => {
    const records = [
      google([{ thought: true, text: "" }, { thought: true, executable_code: { language: "PYTHON", code: "example" } },
        { thought: true, code_execution_result: { outcome: "OUTCOME_OK", output: "value" }, thought_signature: signed },
        { thought: true, file_data: { file_uri: "gs://fixture/media", mime_type: "audio/wav" } },
        { thought: true, function_call: { name: "look", id: "pending", args: null } }]),
      { candidates: [{ finish_reason: "MAX_TOKENS" }] },
      { candidates: [{ finishReason: "", content: { role: "", parts: [] } }], usageMetadata },
    ];
    const { body, tokens } = await buffered("forced", records, F.GEMINI);
    expect(body.candidates[0]).toMatchObject({ finishReason: "MAX_TOKENS", content: { role: "model", parts: [
      { thought: true, executableCode: { code: "example" } },
      { thought: true, codeExecutionResult: { output: "value" }, thoughtSignature: signed },
      { thought: true, fileData: { fileUri: "gs://fixture/media", mimeType: "audio/wav" } },
      { thought: true, functionCall: { id: "pending", name: "look", args: {} } },
    ] } });
    expect(tokens).toMatchObject(usage);
    const chat = await live([google([{ text: "truncated" }]), ...records.slice(1)], F.OPENAI);
    expect(chat.events.at(-1)).toMatchObject({ choices: [{ finish_reason: "length" }], usage });
  });
  it("does not treat an empty Antigravity response as an assistant message", async () => {
    const { outcome, wire } = await live([], F.OPENAI);
    expect(outcome.failed).toBe(true);
    expect(wire).not.toContain('"finish_reason":"stop"');
    const { body, code } = await bufferedResponse("forced", [], F.CLAUDE);
    expect(code).toBe(502);
    expect(body.error).toBeDefined();
    expect(enqueueRequestUsage).not.toHaveBeenCalled();
  });
  it("never completes a signature-only shell at the sentinel", async () => {
    const { outcome, wire } = await live([{ ...google([{ text: "", thoughtSignature: signed }]), usageMetadata: { promptTokenCount: 40 } }], F.OPENAI_RESPONSES);
    expect(outcome.failed).toBe(true);
    expect(wire).not.toMatch(/response.completed|function_call_arguments|output_item.added/);
  });

  const source = { web: { uri: "https://example.org/one", title: "One" } };
  const wrong = { web: { uri: "https://example.org/two", title: "Two" } };
  const sources = google([], { grounding_metadata: { grounding_chunks: [source, source, wrong, null, { web: { uri: "https://example.org/\u0000path" } }] } });
  const supports = google([], { groundingMetadata: { groundingSupports: [
    { segment: { partIndex: 1, startIndex: 2, endIndex: 8, text: "東京" }, groundingChunkIndices: [1, 3, 4, 9], confidenceScores: [0.9, 0.7, 0.4, 0.1] },
    { segment: { partIndex: 1, startIndex: 3, endIndex: 8 }, groundingChunkIndices: [2] },
    { segment: { partIndex: 1, startIndex: 2, endIndex: 8, text: "different" }, groundingChunkIndices: [2] },
  ] } });
  const text = google([{ thought: true, text: "hidden" }, { text: "A 東京" }], { groundingMetadata: {} });
  const attributed = { start_index: 2, end_index: 4, url: source.web.uri, title: source.web.title };
  it.each([true, false])("resolves original duplicate source slots before a tool closes the Responses message (sources first: %s)", async before => {
    const records = [text, ...(before ? [sources, supports] : [supports, sources]), google([call({ name: "done", willContinue: false })]), finish()];
    const { events, wire } = await live(records, F.OPENAI_RESPONSES);
    const proof = events.filter(event => event.type === "response.output_text.annotation.added");
    expect(proof).toMatchObject([{ annotation: { type: "url_citation", ...attributed } }]);
    expect(proof[0].sequence_number).toBeLessThan(events.find(event => event.type === "response.output_text.done").sequence_number);
    expect(events.at(-1).response.output[1].content[0]).toMatchObject({ text: "A 東京", annotations: [proof[0].annotation] });
    expect(wire).not.toMatch(/example.org\/two|\\u0000path/);
  });
  it("maps explicit part indexes across dropped prefill slots without citing the following text", async () => {
    const record = { ...google([{ thought: true, text: "" }, null, { text: "first" }, { text: "other" }], {
      finishReason: "STOP", groundingMetadata: { groundingChunks: [source, wrong], groundingSupports: [
        { segment: { partIndex: 2, endIndex: 5 }, groundingChunkIndices: [0] },
        { segment: { partIndex: 1, endIndex: 5 }, groundingChunkIndices: [1] },
      ] },
    }), usageMetadata };
    const { body } = await buffered("json", record, F.OPENAI);
    expect(body.choices[0].message).toMatchObject({ content: "firstother", annotations: [{ type: "url_citation",
      url_citation: { start_index: 0, end_index: 5, url: source.web.uri } }] });
  });
  it("keeps scores aligned when a later source set has an out-of-range local index", async () => {
    const added = google([], { groundingMetadata: { groundingChunks: [wrong], groundingSupports: [
      { segment: { startIndex: 0, endIndex: 1 }, groundingChunkIndices: [1, 0], confidenceScores: [0.3, 0.8] },
    ] } });
    const { body } = await buffered("forced", [text, sources, added, finish()], F.GEMINI);
    expect(body.candidates[0].groundingMetadata.groundingSupports).toMatchObject([{ groundingChunkIndices: [1], confidenceScores: [0.8] }]);
  });
});

describe("Chat to GenerateContent choice and usage boundaries", () => {
  const start = { id: "chatcmpl-gateway", choices: [
    { index: 1, delta: { role: "assistant", content: "second", tool_calls: [{ index: 0, id: "b", function: { name: "beta", arguments: "{" } }] } },
    { index: 0, delta: { role: "assistant", reasoning_content: "plan", content: "first", tool_calls: [{ index: 0, id: "a", function: { name: "alpha", arguments: "{" } }] } },
  ], usage: { prompt_tokens: 40, prompt_tokens_details: { cached_tokens: 10 } } };
  const tail = [
    { choices: [{ index: 1, delta: { tool_calls: [{ index: 0, function: { arguments: '"x":2}' } }] }, finish_reason: "length" }], usage: null },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"x":1}' }, extraContent: { google: { thoughtSignature: signed } } }] } }] },
    { choices: [{ index: 0, delta: { content: [{ type: "thinking", thinking: "later" }, { type: "text", text: "tail" }] }, finish_reason: "tool_calls" }] },
    { choices: [], usage: { completion_tokens_details: { reasoning_tokens: 2 } } },
    { choices: [], usage: { completion_tokens: 8 } },
  ];
  const expected = [
    [{ text: "plan", thought: true }, { text: "first" }, call({ id: "a", name: "alpha", args: { x: 1 } }, { thoughtSignature: signed }), { text: "later", thought: true }, { text: "tail" }],
    [{ text: "second" }, call({ id: "b", name: "beta", args: { x: 2 } })],
  ];
  it.each([F.GEMINI, F.ANTIGRAVITY])("keeps role-bearing and post-tool text in its own indexed stream for %s", async client => {
    const { events, tokens, outcome } = await live([start, ...tail], client, F.OPENAI);
    const frames = events.map(event => event.response || event);
    expect(outcome.failed).toBe(false);
    // The stream callback owns the measured report; only the public Google
    // projection derives a total from the two supplied legs.
    expect(tokens).toMatchObject({ prompt_tokens: 40, completion_tokens: 8, cached_tokens: 10, reasoning_tokens: 2 });
    expect(tokens).not.toHaveProperty("total_tokens");
    expect(frames.every(event => event.responseId === start.id)).toBe(true);
    expect(frames.flatMap(event => event.candidates).filter(c => c.finishReason).map(c => [c.index, c.finishReason])).toEqual([[0, "STOP"], [1, "MAX_TOKENS"]]);
    for (const index of [0, 1]) expect(frames.flatMap(event => event.candidates.filter(c => c.index === index).flatMap(c => c.content.parts))).toEqual(expected[index]);
    expect(frames.filter(event => event.usageMetadata).map(event => event.usageMetadata)).toEqual([{ ...usageMetadata, cachedContentTokenCount: 10 }]);
  });
  it.each(["forced", "sse"])("retains typed content order, split counters and independent same-index tools via %s", async mode => {
    const { body, tokens, code } = await buffered(mode, [start, ...tail], F.GEMINI, F.OPENAI);
    expect(code).toBe(200);
    expect(tokens).toMatchObject(usage);
    expect(body.candidates).toMatchObject([{ index: 0, content: { parts: expected[0] }, finishReason: "STOP" },
      { index: 1, content: { parts: expected[1] }, finishReason: "MAX_TOKENS" }]);
    expect(body.usageMetadata).toEqual({ ...usageMetadata, cachedContentTokenCount: 10 });
  });
  it("keeps the first role-bearing answer and same-frame counts, ignoring null usage shells", async () => {
    const answer = { id: "chatcmpl-single", choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "plan", content: "answer" }, finish_reason: "stop" }],
      usage: { ...usage, completion_tokens_details: { reasoning_tokens: 2 } } };
    const { events, tokens } = await live([{ choices: [], usage: null }, answer], F.GEMINI, F.OPENAI);
    expect(events.flatMap(event => event.candidates[0].content.parts)).toEqual([{ text: "plan", thought: true }, { text: "answer" }]);
    expect(events.at(-1)).toMatchObject({ responseId: answer.id, candidates: [{ finishReason: "STOP" }], usageMetadata });
    expect(tokens).toMatchObject(usage);
  });
  it("projects every unary Chat choice without leaking another candidate's thought or refusal", async () => {
    const { body, tokens } = await buffered("json", { choices: [
      { index: 1, message: { refusal: "declined" }, finish_reason: "content_filter" },
      { index: 0, message: { reasoning_content: "note", content: "reply" }, finish_reason: "stop" },
    ], usage }, F.GEMINI, F.OPENAI);
    expect(body.candidates).toMatchObject([{ index: 0, content: { parts: [{ thought: true, text: "note" }, { text: "reply" }] }, finishReason: "STOP" },
      { index: 1, content: { parts: [{ text: "declined" }] }, finishReason: "SAFETY" }]);
    expect(tokens).toMatchObject(usage);
  });
  it("preserves a visible sibling when an earlier candidate exhausted its budget on thoughts", async () => {
    const { body, tokens, code } = await buffered("json", { choices: [
      { index: 0, message: { reasoning_content: "thought only" }, finish_reason: "length" },
      { index: 1, message: { content: "complete" }, finish_reason: "stop" },
    ], usage }, F.GEMINI, F.OPENAI);
    expect(code).toBe(200);
    expect(body.candidates).toMatchObject([{ index: 0, finishReason: "MAX_TOKENS" },
      { index: 1, finishReason: "STOP", content: { parts: [{ text: "complete" }] } }]);
    expect(tokens).toMatchObject(usage);
  });
  it("rejects two distinct proof fragments instead of replacing the first on the buffered path", async () => {
    const records = [{ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_one", type: "function",
      function: { name: "ping", arguments: "{", extra_content: { google: { thought_signature: signed } } } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: "}" }, thoughtSignature: other }] }, finish_reason: "tool_calls" }], usage }];
    const { body, code, tokens } = await buffered("forced", records, F.GEMINI, F.OPENAI);
    expect(code).toBe(502);
    expect(body.error.code).toBe("malformed_function_call");
    expect(tokens).toMatchObject(usage);
    expect(JSON.stringify(body)).not.toContain(signed);
    const stream = await live(records, F.GEMINI, F.OPENAI);
    expect(stream.outcome.failed).toBe(true);
    expect(stream.wire).not.toContain("functionCall");
  });
  it("ends complete Chat tools on a real sentinel without manufacturing another call or success from empty usage", async () => {
    const record = { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_one", type: "function", function: { name: "ping", arguments: "{}" } }] } }], usage };
    const { events, outcome } = await live([record], F.GEMINI, F.OPENAI);
    expect(outcome.failed).toBe(false);
    expect(events).toMatchObject([{ candidates: [{ finishReason: "STOP", content: { parts: [call({ id: "call_one", name: "ping", args: {} })] } }] }]);
    const empty = await live([{ choices: [], usage }], F.GEMINI, F.OPENAI);
    expect(empty.outcome.failed).toBe(true);
    expect(empty.events.at(-1).error.code).toBe(502);
  });
});
