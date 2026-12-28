import { beforeEach, describe, expect, it, vi } from "vitest";
import { FORMATS as F } from "open-sse/translator/formats.js";
import { handleNonStreamingResponse } from "open-sse/handlers/chatCore/nonStreamingHandler.js";
import { handleForcedSSEToJson } from "open-sse/handlers/chatCore/sseToJsonHandler.js";
import { inspectStreamStart } from "open-sse/handlers/chatCore/streamPreflight.js";
import { createSSEStream } from "open-sse/utils/stream.js";
import { inspectDiagnostic } from "@/app/api/translator/send/diagnosticResponse.js";
import { enqueueRequestUsage } from "@/lib/usageDb.js";

vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestDetail: async () => {},
  enqueueRequestUsage: vi.fn(async row => ({ accepted: true, eventId: row.eventId })),
}));

const receipt = { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18, prompt_tokens_details: { cached_tokens: 4 } };
const meta = { id: "chatcmpl-owned", model: "cline-pass/deepseek-v4.1-flash" };
const content = "stored summary";
const reasoning = "public summary of reasoning";
const reply = { ...meta, object: "chat.completion", usage: receipt,
  choices: [{ index: 0, message: { role: "assistant", content, reasoning }, finish_reason: "stop" }] };
const wrap = data => ({ success: true, private_envelope: "do not echo", data });
const delta = (value, finish_reason = null) => wrap({ ...meta, object: "chat.completion.chunk",
  choices: [{ index: 0, delta: value, finish_reason }] });
const frames = [delta({ role: "assistant" }), delta({ reasoning }), delta({ content }), delta({}, "stop"), wrap({ choices: [], usage: receipt })];
function upstream(rows) {
  const wire = rows.map(row => `data: ${JSON.stringify(row)}\r\n\r\n`).join("") + "data: [DONE]\r\n\r\n";
  const chunks = new TextEncoder().encode(wire);
  let offset = 0;
  return new Response(new ReadableStream({ pull(controller) {
    if (offset >= chunks.length) return controller.close();
    controller.enqueue(chunks.subarray(offset, offset += 17));
  } }), { headers: { "content-type": "text/event-stream" } });
}
async function buffered(provider, sourceFormat, response, forced = false) {
  return (forced ? handleForcedSSEToJson : handleNonStreamingResponse)({
    provider, targetFormat: F.OPENAI, sourceFormat, providerResponse: response, model: meta.model,
    body: { model: meta.model, messages: [] }, stream: false, requestStartTime: Date.now(),
    appendLog() {}, trackDone() {}, reqLogger: { logProviderResponse() {}, logConvertedResponse() {} },
  });
}
async function live(provider, sourceFormat, rows) {
  const finish = vi.fn();
  const transform = createSSEStream({ provider, targetFormat: F.OPENAI, sourceFormat, model: meta.model,
    mode: sourceFormat === F.OPENAI ? "passthrough" : "translate", onStreamComplete: finish });
  const wire = await new Response(upstream(rows).body.pipeThrough(transform)).text();
  expect(finish).toHaveBeenCalledOnce();
  return { wire, usage: finish.mock.calls[0][1], result: finish.mock.calls[0][3] };
}
beforeEach(() => vi.clearAllMocks());

describe.each(["cline", "clinepass", "openai-compatible-chat-fixture"])("%s success/data envelope", provider => {
  it.each([["json", F.CLAUDE], ["sse", F.CLAUDE], ["forced", F.CLAUDE], ["json", F.OPENAI],
    ["json", F.OPENAI_RESPONSES], ["forced", F.OPENAI_RESPONSES]])("preserves the completion and one receipt for %s to %s", async (kind, format) => {
    const source = kind === "json" ? Response.json(wrap(reply)) : upstream(frames);
    const result = await buffered(provider, format, source, kind === "forced");
    expect(result.response.status).toBe(200);
    const data = await result.response.json();
    expect(JSON.stringify(data)).not.toContain("private_envelope");
    if (format === F.CLAUDE) {
      expect(data.content).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: "thinking", thinking: reasoning }), { type: "text", text: content },
      ]));
      expect(data.usage).toMatchObject({ input_tokens: 8, cache_read_input_tokens: 4, output_tokens: 6 });
    } else if (format === F.OPENAI_RESPONSES) {
      expect(data.output).toContainEqual(expect.objectContaining({ type: "message",
        content: [expect.objectContaining({ text: content })] }));
      expect(data.usage).toMatchObject({ input_tokens: 12, output_tokens: 6 });
    } else expect(data).toMatchObject({ id: meta.id, choices: [{ message: { content } }], usage: receipt });
    expect(enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "ok",
      tokens: expect.objectContaining({ prompt_tokens: 12, completion_tokens: 6, cached_tokens: 4 }) }));
  });

  it.each([F.OPENAI, F.CLAUDE, F.OPENAI_RESPONSES])("keeps split deltas and a late usage observation on %s", async source => {
    const { wire, usage } = await live(provider, source, frames);
    expect(wire).toContain(content);
    expect(wire).toContain(reasoning);
    expect(wire).not.toMatch(/private_envelope|do not echo|stream_disconnected/);
    expect(usage).toMatchObject({ prompt_tokens: 12, completion_tokens: 6 });
    expect(wire).toContain(source === F.CLAUDE ? "message_stop" : source === F.OPENAI_RESPONSES ? "response.completed" : "[DONE]");
  });
});

it("retains a streamed tool's identity and JSON bytes in the original argument object, not as a second envelope", async () => {
  const value = JSON.stringify({ data: { choices: ["user data"] }, success: false });
  const body = [delta({ tool_calls: [{ index: 0, type: "function", id: "call_A", function: { name: "inspect", arguments: value.slice(0, 10) } }] }),
    delta({ tool_calls: [{ index: 0, function: { arguments: value.slice(10) } }] }, "tool_calls"), wrap({ choices: [], usage: receipt })];
  const result = await buffered("cline", F.OPENAI, upstream(body), true);
  expect((await result.response.json()).choices[0].message.tool_calls).toMatchObject([
    { id: "call_A", function: { name: "inspect", arguments: value } },
  ]);
});

it.each([false, true])("an explicit wrapper failure beats nested generated content with no replay (SSE=%s)", async streaming => {
  const body = { success: false, error: { message: "private diagnostic" }, data: reply };
  const source = streaming ? upstream([body]) : Response.json(body);
  const result = await buffered("clinepass", F.CLAUDE, source);
  expect(result.response.status).toBe(502);
  expect(result.response.headers.get("x-should-retry")).toBe("false");
  expect(await result.response.text()).not.toMatch(/private diagnostic|stored summary/);
  expect(enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error",
    tokens: expect.objectContaining({ prompt_tokens: 12, completion_tokens: 6 }) }));
});

it("honors the wrapper's replay veto and does not expose hidden error payloads during preflight", async () => {
  const bad = { success: true, retryable: false, data: { error: { code: "service_unavailable", message: "private error" }, usage: receipt } };
  const result = await inspectStreamStart(upstream([bad]), F.OPENAI, "cline", new AbortController().signal, 1000);
  expect(result.failure.error.noReplay).toBe(true);
  expect(result.measured).toMatchObject({ prompt_tokens: 12, completion_tokens: 6 });
  expect(JSON.stringify(result.failure)).not.toContain("private error");
});

it.each([true, false])("records the wrapped receipt even if a diagnostic cannot be displayed (success=%s)", async success => {
  const onFailure = vi.fn();
  const args = { provider: "cline", model: meta.model, connectionId: "fixture", signal: new AbortController().signal, onFailure };
  const result = await inspectDiagnostic(Response.json({ data: reply, success }), args);
  expect(enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    endpoint: "/api/translator/send", status: success ? "ok" : "error", tokens: expect.objectContaining({ prompt_tokens: 12, completion_tokens: 6 }),
  }));
  if (success) expect((await result.reply.json()).data.choices[0].message.content).toBe(content);
  else {
    expect(onFailure).toHaveBeenCalledOnce();
    expect(result.status).toBe(502);
    expect(result.reply).toBeUndefined();
  }
});

it("rejects an out-of-bounds nested streaming choice instead of trusting a valid wrapper", async () => {
  const { wire, result } = await live("cline", F.OPENAI_RESPONSES,
    [wrap({ choices: [{ index: 2147483647, delta: { content: "invalid output" }, finish_reason: "stop" }] })]);
  expect(result.failed).toBe(true);
  expect(wire).not.toContain("invalid output");
  expect(wire).toContain("response.failed");
});
