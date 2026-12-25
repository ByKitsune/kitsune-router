import { beforeEach, describe, expect, it, vi } from "vitest";
import { FORMATS as F } from "open-sse/translator/formats.js";
import { handleNonStreamingResponse } from "open-sse/handlers/chatCore/nonStreamingHandler.js";
import { handleForcedSSEToJson } from "open-sse/handlers/chatCore/sseToJsonHandler.js";
import { enqueueRequestUsage } from "@/lib/usageDb.js";

vi.mock("@/lib/usageDb.js", () => ({
  enqueueRequestUsage: vi.fn(async entry => ({ accepted: true, eventId: entry.eventId })),
  saveRequestDetail: async () => {}, appendRequestLog: async () => {}, trackPendingRequest() {},
}));

const usageMetadata = { promptTokenCount: 8, candidatesTokenCount: 2, thoughtsTokenCount: 1, totalTokenCount: 11 };
const generated = { candidates: [{ content: { parts: [{ thought: true, text: "Partial thought" }] }, finishReason: "STOP" }], usageMetadata };
const failure = { response: { error: { code: 503, status: "UNAVAILABLE", message: "Upstream is busy.", details: [{ debug: "private-debug" }] } } };
const malformed = { response: { candidates: [{ finishReason: "FINISH_REASON_UNSPECIFIED" },
  { finish_reason: "MALFORMED_FUNCTION_CALL", finishMessage: "untrusted tool input" }] } };

beforeEach(() => vi.clearAllMocks());

describe.each(["json", "sse", "forced"])("Google failures before buffered %s delivery", mode => {
  async function receive(payload, client) {
    const onRequestSuccess = vi.fn();
    const providerResponse = mode === "json" ? Response.json(payload)
      : new Response(`data: ${JSON.stringify(payload)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
    const handler = mode === "forced" ? handleForcedSSEToJson : handleNonStreamingResponse;
    const result = await handler({ provider: "antigravity", model: "fixture", providerResponse,
      sourceFormat: client, targetFormat: F.ANTIGRAVITY, body: {}, stream: false, requestStartTime: Date.now(),
      reqLogger: { logProviderResponse() {}, logConvertedResponse() {} }, appendLog() {}, onRequestSuccess });
    expect(result.success).toBe(false);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(onRequestSuccess).not.toHaveBeenCalled();
    expect(enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      status: "error", tokens: expect.objectContaining({ prompt_tokens: 8, completion_tokens: 3, total_tokens: 11 }),
    }));
    const json = await result.response.json();
    expect(json).not.toHaveProperty("choices");
    expect(json).not.toHaveProperty("output");
    expect(JSON.stringify(json)).not.toMatch(/private-debug|untrusted tool input|Partial thought|late answer|noReplay/);
    return { status: result.response.status, error: json.error };
  }

  it("preserves the HTTP status and incurred usage of a wrapped RPC error", async () => {
    const result = await receive({ response: { ...failure.response, usageMetadata } }, F.CLAUDE);
    expect(result).toMatchObject({ status: 503, error: { message: "Upstream is busy." } });
  });

  it("retains measured counts under the data.response RPC wrapper", async () => {
    const result = await receive({ data: { response: { ...failure.response, usageMetadata } } }, F.OPENAI);
    expect(result.status).toBe(503);
  });

  it("does not replace earlier measured usage with a zero-counter error placeholder", async () => {
    const result = await receive([{ response: generated }, { response: {
      ...failure.response, usage_metadata: { prompt_token_count: 0, candidates_token_count: 0, total_token_count: 0 },
    } }], F.OPENAI);
    expect(result.status).toBe(503);
  });

  it("does not hide an array RPC error behind the first apparently finished candidate", async () => {
    const result = await receive([{ response: generated }, failure, { candidates: [{ content: { parts: [{ text: "late answer" }] } }] }], F.OPENAI_RESPONSES);
    expect(result.status).toBe(503);
  });

  it("leaves an uncharged availability error eligible for the existing routing policy", async () => {
    const providerResponse = mode === "json" ? Response.json(failure)
      : new Response(`data: ${JSON.stringify(failure)}\n\n`, { headers: { "content-type": "text/event-stream" } });
    const handler = mode === "forced" ? handleForcedSSEToJson : handleNonStreamingResponse;
    const result = await handler({ provider: "antigravity", model: "fixture", providerResponse,
      sourceFormat: F.OPENAI, targetFormat: F.ANTIGRAVITY, body: {}, stream: false, requestStartTime: Date.now(),
      reqLogger: { logProviderResponse() {}, logConvertedResponse() {} }, appendLog() {} });
    expect(result.response.status).toBe(503);
    expect(result.response.headers.get("x-should-retry")).toBeNull();
    expect(enqueueRequestUsage).not.toHaveBeenCalled();
  });

  it("does not turn a malformed function-call finish in a later candidate into Chat success", async () => {
    const result = await receive({ data: [{ response: generated }, malformed] }, F.OPENAI);
    expect(result).toMatchObject({ status: 502, error: { code: "malformed_function_call" } });
  });
});
