import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FORMATS as F } from "open-sse/translator/formats.js";
import { initState, translateResponse } from "open-sse/translator/index.js";
import { splitToolCallId } from "open-sse/translator/concerns/thoughtSignature.js";
import { createSSEStream } from "open-sse/utils/stream.js";
import { hasSemanticContent } from "open-sse/utils/streamHelpers.js";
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

const alias = "fixture/alias-high";
const signature = Buffer.from("opaque fixture").toString("base64");
const image = { mime_type: "image/png", data: "iVBORw0KGgo=" };
const when = "2026-01-15T02:17:32.000Z";
const frame = record => `data:${JSON.stringify(record)}\r\n\r\n`;
const sse = records => new Response(records.map(frame).join("") + "data:[DONE]\r\n\r\n", { headers: { "content-type": "text/event-stream" } });
const native = (parts, extra = {}) => ({ candidates: [{ content: { role: "model", parts }, ...extra }] });
const usage = { prompt_tokens: 64, completion_tokens: 8, total_tokens: 72 };
const metadata = { prompt_token_count: 60, cached_content_token_count: 30, tool_use_prompt_token_count: 4 };
const split = [
  { response: { candidates: null, response_id: "fixture-response", model_version: "upstream-model", create_time: when, usage_metadata: metadata },
    ...native([null, { thought: true, text: "" }], { finishReason: "FINISH_REASON_UNSPECIFIED" }) },
  { response: null, error: null, ...native([{ thought_text: "Checking" }, {
    functionCall: null, function_call: { id: "native_one", name: "check", args: null, partial_args: null, willContinue: null },
    extra_content: { google: { thoughtSignature: signature } },
  }]), usageMetadata: { candidatesTokenCount: 2, thoughtsTokenCount: 3 } },
  { response: { candidates: [{ finishReason: "0", finish_reason: "MAX_TOKENS" }], usageMetadata: null,
    cpaUsageMetadata: { promptTokenCount: null, candidates_token_count: 5, thoughtsTokenCount: null, total_token_count: 72 } } },
];

async function live(records, sourceFormat, targetFormat = F.ANTIGRAVITY) {
  const complete = vi.fn();
  const transform = createSSEStream({ sourceFormat, targetFormat, onStreamComplete: complete, responseModel: alias,
    provider: targetFormat, body: { stream_options: { include_usage: true } } });
  const wire = await new Response(sse(records).body.pipeThrough(transform)).text();
  const events = wire.split(/\r?\n/).filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
  expect(complete).toHaveBeenCalledOnce();
  const [, tokens, , outcome] = complete.mock.calls[0];
  return { events, tokens, outcome, wire };
}

async function buffered(mode, payload, client, provider = F.ANTIGRAVITY) {
  const handler = mode === "forced" ? handleForcedSSEToJson : handleNonStreamingResponse;
  const providerResponse = mode === "json" ? Response.json(payload) : sse(payload);
  const success = vi.fn();
  const result = await handler({ providerResponse, sourceFormat: client, targetFormat: provider, provider, body: {},
    model: "upstream-model", requestStartTime: Date.now(), stream: false, onRequestSuccess: success,
    clientRawRequest: { body: { model: alias } }, appendLog() {}, reqLogger: { logProviderResponse() {}, logConvertedResponse() {} } });
  expect(enqueueRequestUsage).toHaveBeenCalledOnce();
  const { tokens, status } = enqueueRequestUsage.mock.calls[0][0];
  expect(success).toHaveBeenCalledTimes(result.success ? 1 : 0);
  return { output: await result.response.json(), http: result.response.status, tokens, status };
}

describe("Google generation metadata is scoped to one translated turn", () => {
  it("does not start a Chat answer on a blank prefill or count null metadata as generated output", async () => {
    expect(hasSemanticContent({ error: null, usage_metadata: metadata })).toBe(false);
    expect(hasSemanticContent({ candidates: null, response: native([{ thought_text: "Checking" }]) })).toBe(true);
    expect(hasSemanticContent({ candidates: [{}, ...native([{ inline_data: image }]).candidates] })).toBe(true);
    const state = initState(F.OPENAI);
    const original = structuredClone(split);
    expect(translateResponse(F.ANTIGRAVITY, F.OPENAI, split[0], state)).toEqual([]);
    const chunks = split.slice(1).flatMap(record => translateResponse(F.ANTIGRAVITY, F.OPENAI, record, state));
    expect(chunks[0].choices[0].delta.role).toBe("assistant");
    expect(chunks.every(item => item.id === "chatcmpl-fixture-response" && item.created === Date.parse(when) / 1000)).toBe(true);
    expect(split).toEqual(original);
    const { events, tokens, outcome } = await live(split, F.OPENAI);
    expect(outcome.failed).toBe(false);
    expect(tokens).toMatchObject({ ...usage, cached_tokens: 30, reasoning_tokens: 3 });
    expect(events.every(item => item.model === alias)).toBe(true);
    expect(events.filter(item => item.usage)).toEqual([expect.objectContaining({ usage: { ...usage,
      prompt_tokens_details: { cached_tokens: 30 }, completion_tokens_details: { reasoning_tokens: 3 } } })]);
    expect(events.at(-1).choices[0].finish_reason).toBe("length");
    const calls = events.flatMap(item => item.choices[0].delta.tool_calls || []);
    expect(calls).toHaveLength(1);
    expect(calls[0].function).toEqual({ name: "check", arguments: "{}" });
    expect(splitToolCallId(calls[0].id)).toEqual({ rawId: "native_one", thoughtSignature: signature });
  });

  it("sends known input and cache counts on Messages start without clobbering final usage", async () => {
    const { events, tokens } = await live(split, F.CLAUDE);
    expect(events[0].message).toMatchObject({ id: "fixture-response", model: alias,
      usage: { input_tokens: 34, output_tokens: 0, cache_read_input_tokens: 30 } });
    expect(events.filter(item => item.type === "message_delta")).toMatchObject([
      { delta: { stop_reason: "max_tokens" }, usage: { input_tokens: 34, output_tokens: 8, cache_read_input_tokens: 30 } },
    ]);
    expect(events.at(-1).type).toBe("message_stop");
    expect(tokens).toMatchObject(usage);
  });

  it("keeps the native call identity and actual incomplete outcome on the Responses wire", async () => {
    const { events, tokens } = await live(split, F.OPENAI_RESPONSES);
    const terminal = events.at(-1);
    expect(terminal).toMatchObject({ type: "response.incomplete", response: { id: "resp_fixture-response", model: alias,
      created_at: Date.parse(when) / 1000, incomplete_details: { reason: "max_output_tokens" },
      usage: { input_tokens: 64, output_tokens: 8, total_tokens: 72, output_tokens_details: { reasoning_tokens: 3 } } } });
    const call = terminal.response.output.find(item => item.type === "function_call");
    expect(call).toMatchObject({ arguments: "{}", name: "check", status: "incomplete" });
    expect(splitToolCallId(call.call_id)).toEqual({ rawId: "native_one", thoughtSignature: signature });
    expect(tokens).toMatchObject(usage);
  });

  it("accepts an unwrapped unary response without mistaking snake-case fields for an empty message", async () => {
    const { output, http, tokens } = await buffered("json", {
      response: null, response_id: "fixture-response", model_version: "upstream-model",
      ...native([{ thought: true, text: "" }, { text: "Answer", functionCall: null, inline_data: null }], { finish_reason: "MAX_TOKENS" }),
      usage_metadata: { ...metadata, candidates_token_count: 8 },
    }, F.CLAUDE);
    expect(http).toBe(200);
    expect(output).toMatchObject({ id: "fixture-response", model: alias, stop_reason: "max_tokens",
      content: [{ type: "text", text: "Answer" }], usage: { input_tokens: 34, cache_read_input_tokens: 30, output_tokens: 8 } });
    expect(tokens).toMatchObject(usage);
  });

  it.each(["json", "sse", "forced"])("merges partial counters before pricing and retains signed content through %s", async mode => {
    const { output, tokens, http } = await buffered(mode, split, F.CLAUDE);
    expect(http).toBe(200);
    expect(tokens).toMatchObject({ ...usage, cached_tokens: 30, reasoning_tokens: 3 });
    expect(output).toMatchObject({ model: alias, stop_reason: "max_tokens", content: [
      { type: "thinking", thinking: "Checking" }, { type: "tool_use", name: "check", input: {} },
    ], usage: { input_tokens: 34, output_tokens: 8, cache_read_input_tokens: 30 } });
    expect(splitToolCallId(output.content[1].id).rawId).toBe("native_one");
  });

  it.each(["json", "sse", "forced"])("keeps a measured total without billing an invented input/output split via %s", async mode => {
    const payload = { ...native([{ text: "Answer" }], { finishReason: "STOP" }), usage_metadata: { total_token_count: 72 } };
    const { output, tokens } = await buffered(mode, mode === "json" ? payload : [payload], F.OPENAI);
    expect(output.usage).toMatchObject({ total_tokens: 72 });
    expect(output.usage).not.toHaveProperty("completion_tokens");
    expect(tokens).toMatchObject({ total_tokens: 72, token_counts_partial: true });
    expect(tokens).not.toHaveProperty("prompt_tokens");
    expect(tokens).not.toHaveProperty("completion_tokens");
  });

  it("merges complementary root and envelope counters and preserves a measured zero cost", async () => {
    const payload = { response: { ...native([{ text: "Answer" }], { finish_reason: "STOP" }),
      usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 5, thoughtsTokenCount: 3, totalTokenCount: 58, cost: 0.2 } },
      usageMetadata: { promptTokenCount: 60, candidatesTokenCount: null, cost: 0 }, usage_metadata: { tool_use_prompt_token_count: 4 } };
    const { output, tokens } = await buffered("json", payload, F.OPENAI);
    expect(tokens).toMatchObject({ ...usage, cost: 0 });
    expect(output.usage).toMatchObject({ ...usage, cost: 0 });
  });

  it("derives missing candidate counts once even when a late frame supplies a thought breakdown", async () => {
    const records = [{ ...native([{ text: "Answer" }]), usage_metadata: { ...metadata, total_token_count: 72 } },
      { candidates: [{ finish_reason: "STOP" }], usageMetadata: { thoughtsTokenCount: 3, promptTokenCount: null } }];
    const { events, tokens } = await live(records, F.OPENAI);
    expect(events.at(-1).usage).toMatchObject({ ...usage, completion_tokens_details: { reasoning_tokens: 3 } });
    expect(tokens).toMatchObject({ ...usage, reasoning_tokens: 3 });
  });
});

const mixedPart = { text: "Caption", inlineData: null, inline_data: image,
  functionCall: null, function_call: { id: "lookup_1", name: "lookup", args: { inline_data: null, thought_signature: "literal" } } };
const answer = { ...native([mixedPart], { finish_reason: "STOP" }), usage_metadata: { ...metadata, candidates_token_count: 8 } };
const mixed = { content: "Caption", images: [{ index: 0, image_url: { url: `data:image/png;base64,${image.data}` } }],
  tool_calls: [{ id: "lookup_1", function: { name: "lookup", arguments: JSON.stringify(mixedPart.function_call.args) } }] };

describe("native Google parts retain their payload and ordering", () => {
  it("keeps separate real and synthetic tool identities even when two responses share one clock tick", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1700000000000);
    try {
      const raw = native([{ functionCall: { name: "clock", args: {} }, thoughtSignature: signature },
        { function_call: { id: "supplied", name: "clock", args: {} } }], { finishReason: "STOP" });
      raw.usageMetadata = { promptTokenCount: 64, candidatesTokenCount: 8 };
      const { output } = await buffered("json", raw, F.CLAUDE);
      const { events } = await live([raw], F.CLAUDE);
      const ids = events.filter(e => e.content_block?.type === "tool_use").map(e => e.content_block.id);
      expect(ids[1]).toBe("supplied");
      expect(output.content[1].id).toBe("supplied");
      const first = splitToolCallId(output.content[0].id);
      const next = splitToolCallId(ids[0]);
      expect(first.thoughtSignature).toBe(signature);
      expect(next.thoughtSignature).toBe(signature);
      expect(first.rawId).not.toEqual(next.rawId);
    } finally { now.mockRestore(); }
  });

  it("keeps each candidate's text and terminal reason when a later choice is filtered", async () => {
    const payload = { candidates: [
      { index: 0, content: { parts: [{ text: "First" }] }, finishReason: "STOP" },
      { index: 1, content: { parts: [{ text: "Partial" }] }, finish_reason: "IMAGE_SAFETY" },
    ], usage_metadata: { ...metadata, candidates_token_count: 8 } };
    const { output } = await buffered("json", payload, F.OPENAI);
    expect(output.choices).toMatchObject([
      { index: 0, finish_reason: "stop", message: { content: "First" } },
      { index: 1, finish_reason: "content_filter", message: { content: "Partial" } },
    ]);
    const { events, tokens } = await live([payload], F.OPENAI);
    const choices = events.flatMap(event => event.choices);
    expect(choices.filter(choice => choice.finish_reason).map(choice => [choice.index, choice.finish_reason])).toEqual([[0, "stop"], [1, "content_filter"]]);
    expect(events.filter(item => item.usage)).toHaveLength(1);
    expect(tokens).toMatchObject(usage);
  });

  const alternatives = [
    { candidates: [
      { index: 0, content: { parts: [{ text: "First" }] }, finish_reason: "STOP" },
      { index: 1, content: { parts: [{ text: "Second" }] }, finishReason: "FINISH_REASON_UNSPECIFIED" },
    ], usageMetadata: { promptTokenCount: 64, candidatesTokenCount: 1, totalTokenCount: 65 } },
    { response: { candidates: [{ index: 1, content: { parts: [{ text: " answer" }] }, finish_reason: "MAX_TOKENS" }],
      usage_metadata: { prompt_token_count: 64, candidates_token_count: 8, total_token_count: 72 } } },
  ];

  it("does not close a generation or report final usage while an observed sibling is still generating", async () => {
    const { events, tokens, outcome } = await live(alternatives, F.OPENAI);
    const choices = events.flatMap(event => event.choices);
    expect(choices.filter(choice => choice.index === 1).map(choice => choice.delta.content || "").join("")).toBe("Second answer");
    expect(choices.filter(choice => choice.finish_reason).map(choice => [choice.index, choice.finish_reason])).toEqual([[0, "stop"], [1, "length"]]);
    expect(events.filter(event => event.usage).map(event => event.usage)).toEqual([usage]);
    expect(tokens).toMatchObject(usage);
    expect(outcome.failed).toBe(false);
  });

  it.each(["json", "sse", "forced"])("retains both completions in assembled %s after a provisional usage record", async mode => {
    const { output, tokens } = await buffered(mode, alternatives, F.OPENAI);
    expect(output.choices).toMatchObject([
      { index: 0, finish_reason: "stop", message: { content: "First" } },
      { index: 1, finish_reason: "length", message: { content: "Second answer" } },
    ]);
    expect(tokens).toMatchObject(usage);
  });

  it("keeps the primary Messages answer separate but settles with the real final counters", async () => {
    const { events, tokens, wire } = await live(alternatives, F.CLAUDE);
    expect(wire).not.toContain("Second");
    expect(events.filter(event => event.type === "message_delta")).toMatchObject([
      { delta: { stop_reason: "end_turn" }, usage: { input_tokens: 64, output_tokens: 8 } },
    ]);
    expect(tokens).toMatchObject(usage);
  });

  it("does not mark a truncated sibling successful just because an earlier choice completed", async () => {
    const { outcome, tokens, events } = await live([alternatives[0]], F.GEMINI);
    expect(outcome.failed).toBe(true);
    expect(tokens).toMatchObject({ prompt_tokens: 64, completion_tokens: 1 });
    expect(events.at(-1).error.code).toBe(502);
  });

  it("does not skip a function or emit media bytes as prose when the same part carries both", async () => {
    const { events, tokens } = await live([{ response: answer }], F.OPENAI);
    const deltas = events.map(item => item.choices[0].delta);
    expect(Object.assign({}, ...deltas)).toMatchObject(mixed);
    expect(events.at(-1).choices[0].finish_reason).toBe("tool_calls");
    expect(tokens).toMatchObject(usage);
  });

  it.each(["json", "sse", "forced"])("projects every typed field to buffered Chat via %s", async mode => {
    const { output, tokens } = await buffered(mode, mode === "json" ? answer : [answer], F.OPENAI);
    expect(output.choices[0]).toMatchObject({ finish_reason: "tool_calls", message: mixed });
    expect(output.usage).toMatchObject(usage);
    expect(tokens).toMatchObject(usage);
  });

  const media = { file_data: { file_uri: "gs://fixture/recording", mime_type: "audio/wav" } };
  const first = { response: { ...native([{ thought: true, text: "" }, { thought: true, thought_signature: signature }, media],
    { groundingMetadata: null }), model_version: "native", response_id: "generation-id", usage_metadata: metadata }, trace_id: "trace" };
  const second = { response: null, ...native([{ function_call: { id: "provided", name: "read", args: null } }],
    { finish_reason: "STOP" }), usage_metadata: { candidates_token_count: 8 } };
  const preserved = [{ thought: true, thoughtSignature: signature }, { fileData: { fileUri: "gs://fixture/recording", mimeType: "audio/wav" } },
    { functionCall: { id: "provided", name: "read", args: {} } }];
  it.each(["json", "sse", "forced"])("folds wrapped and unwrapped Google frames into one native response via %s", async mode => {
    const { output, tokens } = await buffered(mode, [first, second, { response: { candidates: null, usageMetadata: null } }], F.GEMINI_CLI);
    expect(output).toMatchObject({ trace_id: "trace", response: { responseId: "generation-id", modelVersion: alias,
      candidates: [{ content: { parts: preserved }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 60, toolUsePromptTokenCount: 4, candidatesTokenCount: 8, cachedContentTokenCount: 30 } } });
    expect(tokens).toMatchObject(usage);
  });

  it("retains native file data in a Google-to-Google stream without manufacturing a Chat media payload", async () => {
    const { events, wire, tokens } = await live([first, second], F.GEMINI);
    expect(events.flatMap(event => event.candidates[0].content.parts)).toEqual(preserved);
    expect(events.at(-1)).toMatchObject({ modelVersion: alias, candidates: [{ finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 60, candidatesTokenCount: 8 } });
    expect(tokens).toMatchObject(usage);
    expect(wire).not.toMatch(/\[DONE\]|image_url|trace_id|model_version/);
  });
});

const web = { uri: "https://example.org/source", title: "Source" };
const grounded = [
  { ...native([{ text: "A 東京" }], { grounding_metadata: null }) },
  native([], { groundingMetadata: {} }),
  { response: native([{ text: " result" }], { grounding_metadata: { web_search_queries: ["fixture"],
    grounding_chunks: [{ web }, { web: { uri: "javascript:unsafe()" } }, { web: { uri: "https://name:secret@example.org" } }] } }) },
  { candidates: [{ finish_reason: "STOP", groundingMetadata: { grounding_supports: [
    { segment: { start_index: 2, end_index: 8, text: "東京" }, grounding_chunk_indices: [0, 1, 2, 0] },
    { segment: { startIndex: 3, endIndex: 8 }, groundingChunkIndices: [0] },
  ] } }], usage_metadata: { ...metadata, candidates_token_count: 8 } },
];
const citation = { title: web.title, url: web.uri, start_index: 2, end_index: 4 };

describe("grounded responses", () => {
  it("waits for actual sources and maps only valid attributed UTF-8 segments to Chat", async () => {
    const { events, wire } = await live(grounded, F.OPENAI);
    expect(events.flatMap(item => item.choices[0].delta.annotations || [])).toEqual([{ type: "url_citation", url_citation: citation }]);
    expect(wire).not.toMatch(/javascript:|name:secret/);
  });
  it("emits the Responses annotation before the completed content and repeats it on the same output item", async () => {
    const { events } = await live(grounded, F.OPENAI_RESPONSES);
    const annotation = events.find(item => item.type === "response.output_text.annotation.added");
    const done = events.find(item => item.type === "response.content_part.done");
    expect(annotation).toMatchObject({ item_id: done.item_id, annotation_index: 0, annotation: { type: "url_citation", ...citation } });
    expect(annotation.sequence_number).toBeLessThan(done.sequence_number);
    expect(done.part.annotations).toEqual([annotation.annotation]);
    expect(events.at(-1).response.output[0].content[0]).toEqual(done.part);
  });
  it("attaches citations before a following tool closes the attributed Responses message", async () => {
    const record = native([{ text: "A 東京" }, { functionCall: { name: "lookup", id: "call", args: {} } }], {
      finishReason: "STOP", grounding_metadata: { grounding_chunks: [{ web }], grounding_supports: [
        { segment: { start_index: 2, end_index: 8 }, grounding_chunk_indices: [0] },
      ] },
    });
    const { events } = await live([record], F.OPENAI_RESPONSES);
    expect(events.at(-1).response.output).toMatchObject([
      { type: "message", content: [{ annotations: [{ type: "url_citation", ...citation }] }] },
      { type: "function_call", call_id: "call" },
    ]);
  });
  it.each(["json", "sse", "forced"])("keeps source and support arrays from separate frames on native %s", async mode => {
    const { output } = await buffered(mode, grounded, F.GEMINI);
    const candidate = output.candidates[0];
    expect(candidate.content.parts).toEqual([{ text: "A 東京" }, { text: " result" }]);
    expect(candidate.groundingMetadata.webSearchQueries).toEqual(["fixture"]);
    expect(candidate.groundingMetadata.groundingChunks[0]).toEqual({ web });
    expect(JSON.stringify(candidate)).not.toMatch(/javascript:|name:secret/);
    expect(candidate.groundingMetadata.groundingSupports[0].segment).toMatchObject({ startIndex: 2, endIndex: 8, text: "東京" });
  });
  it.each(["json", "sse", "forced"])("keeps real citations in %s Responses output", async mode => {
    const { output } = await buffered(mode, grounded, F.OPENAI_RESPONSES);
    expect(output.output[0].content[0]).toEqual({ type: "output_text", text: "A 東京 result", annotations: [{ type: "url_citation", ...citation }] });
  });
});

describe("honest tool and safety terminals", () => {
  const streamedCall = [
    native([{ functionCall: { id: "real-id", name: "search", willContinue: true }, thought_signature: signature }]),
    native([{ function_call: { partial_args: [
      { json_path: "$.values[0]", string_value: "hello ", will_continue: true },
      { jsonPath: "$.limit", numberValue: 25, willContinue: true }, { jsonPath: "$.ok", boolValue: false, willContinue: true },
      { jsonPath: "$.unset", nullValue: "NULL_VALUE", willContinue: true },
    ], will_continue: true } }]),
    native([{ functionCall: { partialArgs: [{ jsonPath: "$.values[0]", stringValue: "world" }, { jsonPath: "$.values[]" }] } }]),
    { candidates: [{ finish_reason: "STOP" }], usageMetadata: { promptTokenCount: 64, candidatesTokenCount: 8 } },
  ];
  it("assembles array and scalar partialArgs once without replacing non-string scalars", async () => {
    const { events, outcome } = await live(streamedCall, F.OPENAI_RESPONSES, F.VERTEX);
    expect(outcome.failed).toBe(false);
    const calls = events.at(-1).response.output;
    expect(calls).toHaveLength(1);
    expect(splitToolCallId(calls[0].call_id)).toEqual({ rawId: "real-id", thoughtSignature: signature });
    expect(JSON.parse(calls[0].arguments)).toEqual({ values: ["hello world"], limit: 25, ok: false, unset: null });
  });
  it("never serializes malformed partial input as an executable parameterless call", async () => {
    const invalid = { ...native([{ functionCall: { name: "search", willContinue: true,
      partialArgs: [{ jsonPath: "$.x[1000]", numberValue: 1 }] } }], { finishReason: "STOP" }),
      usageMetadata: { promptTokenCount: 64, candidatesTokenCount: 8 } };
    const { events, outcome, tokens, wire } = await live([invalid], F.OPENAI, F.VERTEX);
    expect(events.at(-1).error.code).toBe("malformed_function_call");
    expect(outcome.failed).toBe(true);
    expect(tokens).toMatchObject(usage);
    expect(wire).not.toMatch(/tool_calls|\$.x/);
  });
  it.each(["json", "sse", "forced"])("fails incomplete argument streams without losing incurred tokens on %s", async mode => {
    const raw = { ...streamedCall[0], usageMetadata: { promptTokenCount: 64, candidatesTokenCount: 8 } };
    raw.candidates = [{ ...raw.candidates[0], finishReason: "STOP" }];
    const { output, tokens, http } = await buffered(mode, mode === "json" ? raw : [raw], F.OPENAI, F.VERTEX);
    expect(http).toBe(502);
    expect(output.error.code).toBe("malformed_function_call");
    expect(tokens).toMatchObject(usage);
  });
  it.each(["json", "sse", "forced"])("does not synthesize a successful stop from a nonterminal %s candidate", async mode => {
    const payload = { ...native([{ text: "partial" }], { finish_reason: "CONTINUATION" }),
      usage_metadata: { ...metadata, candidates_token_count: 8 } };
    const { http, output, tokens } = await buffered(mode, mode === "json" ? payload : [payload], F.OPENAI);
    expect(http).toBe(502);
    expect(output.error).toBeDefined();
    expect(tokens).toMatchObject(usage);
  });
  it.each(["json", "sse", "forced"])("preserves a verified prompt block and its billed trailer in one %s batch", async mode => {
    const batch = [
      { response: { response_id: "r", promptFeedback: { blockReason: 0 },
        prompt_feedback: { block_reason: 1, block_reason_message: "private reason" } } },
      { response: { response_id: "r", usage_metadata: { ...metadata, candidates_token_count: 0 } } },
      { response: { response_id: "foreign", usageMetadata: { promptTokenCount: 999 } } },
    ];
    const { output, http, tokens, status } = await buffered(mode, mode === "json" ? batch : [batch], F.OPENAI);
    expect(http).toBe(400);
    expect(output.error.code).toBe("upstream_request_blocked");
    expect(JSON.stringify(output)).not.toMatch(/private reason|foreign/);
    expect(status).toBe("error");
    expect(tokens).toMatchObject({ prompt_tokens: 64, completion_tokens: 0 });
  });

  it.each([" block_reason_unspecified ", " 0 ", 0])("does not confuse an unassigned prompt enum %j with a denial", async blockReason => {
    const records = [{ promptFeedback: { blockReason } },
      { ...native([{ text: "provider answer" }], { finishReason: "STOP" }), usageMetadata: { promptTokenCount: 64, candidatesTokenCount: 8 } }];
    const { outcome, wire, tokens } = await live(records, F.OPENAI);
    expect(outcome.failed).toBe(false);
    expect(wire).toContain("provider answer");
    expect(tokens).toMatchObject(usage);
  });
  it("does not leak prompt policy details or report a policy refusal as a network disconnect", async () => {
    const blocked = { response: { promptFeedback: null, prompt_feedback: { block_reason: "SAFETY", block_reason_message: "private diagnostic" },
      usage_metadata: { ...metadata, candidates_token_count: 0 } } };
    const { wire, events, outcome, tokens } = await live([blocked], F.OPENAI);
    expect(outcome).toMatchObject({ failed: true, status: 400, requestScoped: true });
    expect(events.at(-1).error.code).toBe("upstream_request_blocked");
    expect(wire).not.toMatch(/private diagnostic|network_error|stream_disconnected/);
    expect(tokens.prompt_tokens).toBe(64);
  });
  it("handles typed provider failures before a same-format passthrough, without treating EOF as success", () => {
    const state = initState(F.GEMINI);
    const failed = { response: { candidates: [{ finish_reason: "MALFORMED_FUNCTION_CALL", finishMessage: "private call" }] } };
    const [only] = translateResponse(F.GEMINI, F.GEMINI, failed, state);
    expect(only.error).toMatchObject({ code: 502, status: "UNAVAILABLE" });
    expect(JSON.stringify(only)).not.toContain("private call");
    expect(translateResponse(F.GEMINI, F.GEMINI, null, state).filter(Boolean)).toEqual([]);
    const [rpc] = translateResponse(F.ANTIGRAVITY, F.GEMINI, { response: { error: { code: 503, status: "UNAVAILABLE", message: "Busy" } } });
    expect(rpc.error.code).toBe(503);
  });
});

describe("Responses provider metadata at the Google boundary", () => {
  const response = { id: "resp_current", previous_response_id: "resp_previous", object: "response", status: "completed",
    created_at: Date.parse(when) / 1000, model: "remote", output: [{ id: "item_current", type: "message", role: "assistant",
      content: [{ type: "output_text", text: "Result" }] }], usage: { input_tokens: 64, output_tokens: 8, total_tokens: 72,
      input_tokens_details: { cached_tokens: 20 }, output_tokens_details: { reasoning_tokens: 3 } } };
  const providerUsage = { promptTokenCount: 64, cachedContentTokenCount: 20, candidatesTokenCount: 5, thoughtsTokenCount: 3, totalTokenCount: 72 };
  const records = value => [{ type: "response.created", response: { ...value, status: "in_progress", output: [], usage: null } },
    { type: "response.output_text.delta", item_id: "item_current", output_index: 0, content_index: 0, delta: "Result" },
    { type: "response.completed", response: value }];

  it.each(["json", "sse", "forced"])("keeps actual provider creation time and response ID through %s", async mode => {
    const { output, tokens } = await buffered(mode, mode === "json" ? response : records(response), F.GEMINI, F.OPENAI_RESPONSES);
    expect(output).toMatchObject({ responseId: "resp_current", createTime: when, modelVersion: alias, usageMetadata: providerUsage });
    expect(tokens).toMatchObject(usage);
  });

  it("applies only the current response's time to every emitted Google frame", async () => {
    const { events, tokens } = await live(records(response), F.GEMINI, F.OPENAI_RESPONSES);
    expect(events.map(event => [event.responseId, event.createTime])).toEqual([["resp_current", when], ["resp_current", when]]);
    expect(events.at(-1).usageMetadata).toEqual(providerUsage);
    expect(tokens).toMatchObject(usage);
    const { wire } = await live(records({ ...response, created_at: undefined }), F.GEMINI, F.OPENAI_RESPONSES);
    expect(wire).not.toMatch(/createTime|resp_previous/);
  });
});

describe("Chat responses projected to GenerateContent", () => {
  const first = { id: "chatcmpl-fixture", created: Date.parse(when) / 1000, model: "provider", usage: { prompt_tokens: 64 },
    choices: [{ delta: { content: "One", tool_calls: [{ index: 0, id: "stable", type: "function", function: { name: "read", arguments: "{" } }] } }] };
  const second = { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "}" },
    extra_content: { google: { thoughtSignature: signature } } }] }, finish_reason: "tool_calls" }] };
  const trailer = { choices: [], usage: { completion_tokens: 8, completion_tokens_details: { reasoning_tokens: 3 } } };
  it.each([F.GEMINI, F.GEMINI_CLI, F.VERTEX, F.ANTIGRAVITY])("restores provider tool identity, time and split usage once on %s", async client => {
    const { events, tokens, wire } = await live([first, second, trailer], client, F.OPENAI);
    const frames = events.map(event => event.response || event);
    expect(frames.every(item => item.modelVersion === alias && item.responseId === first.id && item.createTime === when)).toBe(true);
    expect(frames.flatMap(item => item.candidates[0].content.parts)).toEqual([{ text: "One" },
      { functionCall: { id: "stable", name: "read", args: {} }, thoughtSignature: signature }]);
    expect(frames.filter(item => item.candidates[0].finishReason)).toHaveLength(1);
    expect(frames.at(-1).usageMetadata).toEqual({ promptTokenCount: 64, candidatesTokenCount: 5, thoughtsTokenCount: 3, totalTokenCount: 72 });
    expect(tokens).toMatchObject({ prompt_tokens: 64, completion_tokens: 8 });
    expect(wire).not.toContain("[DONE]");
  });
  it("preserves late Chat argument fragments after a preliminary finish with provisional counters", async () => {
    const early = { ...first, choices: [{ ...first.choices[0], finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 64, completion_tokens: 1, total_tokens: 65 } };
    const late = { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"key":true}' } }] } }] };
    const { events, tokens, outcome } = await live([early, late, { choices: [], usage }], F.GEMINI, F.OPENAI);
    expect(outcome.failed).toBe(false);
    expect(events.at(-1).candidates[0]).toMatchObject({ finishReason: "STOP", content: { parts: [
      { functionCall: { id: "stable", name: "read", args: { key: true } } },
    ] } });
    expect(tokens).toMatchObject(usage);
    expect(events.at(-1).usageMetadata.totalTokenCount).toBe(72);
  });
  it.each(["json", "sse", "forced"])("does not repair invalid Chat arguments with an executable empty object via %s", async mode => {
    const call = { id: "unsound", type: "function", function: { name: "lookup", arguments: "{" } };
    const payload = { choices: [{ [mode === "json" ? "message" : "delta"]: { tool_calls: [call] }, finish_reason: "tool_calls" }], usage };
    const { http, output, tokens } = await buffered(mode, mode === "json" ? payload : [payload], F.GEMINI, F.OPENAI);
    expect(http).toBe(502);
    expect(output.error.code).toBe("malformed_function_call");
    expect(tokens).toMatchObject(usage);
  });
});
