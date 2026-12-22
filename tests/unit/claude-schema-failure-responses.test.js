import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(),
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {}),
  enqueueRequestUsage: vi.fn(async () => ({ accepted: true })),
}));

const { FORMATS } = await import("../../open-sse/translator/formats.js");
const { handleNonStreamingResponse, translateNonStreamingResponse } = await import("../../open-sse/handlers/chatCore/nonStreamingHandler.js");
const { handleForcedSSEToJson } = await import("../../open-sse/handlers/chatCore/sseToJsonHandler.js");
const { createSSEStream } = await import("../../open-sse/utils/stream.js");
const { openaiToOpenAIResponsesResponse } = await import("../../open-sse/translator/response/openai-responses.js");
const { enqueueRequestUsage } = await import("@/lib/usageDb.js");

const model = "claude-opus-5-6";
const reason = "schema_enforcement_failed";
const context = { model, sourceFormat: FORMATS.OPENAI_RESPONSES, targetFormat: FORMATS.CLAUDE, provider: "anthropic" };
const usage = { input_tokens: 12, output_tokens: 3 };
const message = {
  type: "message", id: "msg_example", role: "assistant", model, usage,
  content: [{ type: "text", text: "invalid answer" }], stop_reason: reason,
};
const expected = {
  object: "response", status: "failed", error: { code: reason, message: expect.any(String) },
  output: [], usage: { ...usage, total_tokens: 15 },
};

function streamResponse() {
  const events = [
    { type: "message_start", message: { ...message, content: [], stop_reason: null, usage: { input_tokens: 12, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: message.content[0].text } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: reason }, usage: { output_tokens: 3 } },
    { type: "message_stop" },
  ];
  return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } });
}

describe("Claude schema failure on the Responses endpoint", () => {
  it.each(["json", "sse", "forced-sse"])("returns a failed response and accounts for usage via %s", async mode => {
    const onRequestSuccess = vi.fn();
    const handler = mode === "forced-sse" ? handleForcedSSEToJson : handleNonStreamingResponse;
    const result = await handler({
      ...context, providerResponse: mode === "json" ? Response.json(message) : streamResponse(),
      requestStartTime: Date.now(), body: { model }, trackDone() {}, appendLog() {}, onRequestSuccess,
      reqLogger: { logProviderResponse() {}, logConvertedResponse() {} },
    });
    expect(await result.response.json()).toMatchObject(expected);
    expect(onRequestSuccess).not.toHaveBeenCalled();
    expect(enqueueRequestUsage).toHaveBeenLastCalledWith(expect.objectContaining({ status: "error" }));
  });

  it("emits one failed terminal and never declares the invalid answer complete", async () => {
    const onStreamComplete = vi.fn();
    const stream = streamResponse().body.pipeThrough(createSSEStream({ ...context, onStreamComplete }));
    const raw = await new Response(stream).text();
    const events = raw.split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
    expect(events.filter(event => event.type === "response.failed")).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: "response.failed", response: expected });
    expect(raw).not.toContain("response.completed");
    expect(raw).not.toContain("response.output_item.done");
    expect(onStreamComplete).toHaveBeenCalledTimes(1);
    expect(onStreamComplete.mock.calls[0][3].failed).toBe(true);
  });

  it("waits for a usage trailer or EOF without changing failure into completion", () => {
    for (const trailer of [null, { choices: [], usage }]) {
      const state = {};
      const first = openaiToOpenAIResponsesResponse({ choices: [{ delta: { content: "partial" }, finish_reason: reason }] }, state);
      expect(first.some(item => item.event === "response.failed")).toBe(false);
      const final = openaiToOpenAIResponsesResponse(trailer, state);
      expect(final.map(item => item.event)).toEqual(["response.failed"]);
      if (trailer) expect(final[0].data.response).toMatchObject(expected);
      expect(openaiToOpenAIResponsesResponse(null, state)).toEqual([]);
    }
  });

  it.each([["end_turn", "completed"], ["max_tokens", "incomplete"]])("preserves %s", (stop_reason, status) => {
    const result = translateNonStreamingResponse({ ...message, stop_reason }, context.targetFormat, context.sourceFormat);
    expect(result).toMatchObject({ status, error: null });
    expect(result.output).toHaveLength(1);
  });
});
