import { beforeEach, describe, expect, it, vi } from "vitest";
import { FORMATS as F } from "open-sse/translator/formats.js";
import { handleChatCore } from "open-sse/handlers/chatCore.js";
import { handleNonStreamingResponse } from "open-sse/handlers/chatCore/nonStreamingHandler.js";
import { handleForcedSSEToJson } from "open-sse/handlers/chatCore/sseToJsonHandler.js";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { enqueueRequestUsage } from "@/lib/usageDb.js";

vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
vi.mock("open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestDetail: async () => {},
  enqueueRequestUsage: vi.fn(async row => ({ accepted: true, eventId: row.eventId })),
}));

const beta = "dangerous-tool-use-2026-09-03";
const model = "claude-sonnet-5-5";
const tool = { type: "tool_use", id: "toolu_observed", name: "read", input: { path: "fixture" } };
const checks = [{ type: "dangerous_tool_use", classifier_context: { project: "test" } }];
const verdicts = [{ tool_use_id: tool.id, type: "dangerous_tool_use", decision: "deny" }];
const message = { type: "message", role: "assistant", id: "msg_native", model, stop_reason: "tool_use", content: [tool],
  usage: { input_tokens: 4, output_tokens: 9 } };
function asStream(position) {
  const result = { safeguard_results: verdicts };
  const frames = [
    { type: "message_start", message: { ...message, stop_reason: null, content: [], usage: { input_tokens: 4 } } },
    { type: "content_block_start", index: 0, content_block: { ...tool, input: {} } },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(tool.input) } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "tool_use", ...(position === "delta" && result) }, usage: { output_tokens: 9 } },
    ...(position === "receipt" ? [{ type: "message_delta", delta: {}, ...result }] : []),
    { type: "message_stop", ...(position === "stop" && result) },
  ];
  return new Response(frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } });
}

beforeEach(() => { vi.clearAllMocks(); });

describe.each([F.CLAUDE, F.OPENAI])("observed native feature provenance to %s", sourceFormat => {
  it.each([["json", "json"], ["nonstream", "delta"], ["nonstream", "receipt"], ["nonstream", "stop"],
    ["forced", "delta"], ["forced", "receipt"], ["forced", "stop"]])("retains the last provider verdict on %s at %s", async (mode, field) => {
    const providerResponse = mode === "json" ? Response.json({ ...message, safeguard_results: verdicts }) : asStream(field);
    const handler = mode === "forced" ? handleForcedSSEToJson : handleNonStreamingResponse;
    const result = await handler({ targetFormat: F.CLAUDE, sourceFormat, providerResponse, provider: "anthropic", model,
      body: { safeguards: checks }, stream: false, trackDone() {}, appendLog() {}, requestStartTime: Date.now(),
      reqLogger: { logProviderResponse() {}, logConvertedResponse() {} } });
    expect(result.response.status).toBe(200);
    const json = await result.response.json();
    expect(json.safeguard_results).toEqual(verdicts);
    if (sourceFormat === F.CLAUDE) expect(json.content).toContainEqual(tool);
    else expect(json.choices[0].message.tool_calls[0]).toMatchObject({ id: tool.id, function: { name: tool.name } });
    expect(enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "ok",
      tokens: expect.objectContaining({ prompt_tokens: 4, completion_tokens: 9 }) }));
  });
});

it.each([true, false])("sends the supported safeguard pair exactly once to official Messages and never synthesizes a missing result (stream=%s)", async stream => {
  proxyAwareFetch.mockResolvedValueOnce(stream ? asStream("none") : Response.json(message));
  const body = { model, stream, max_tokens: 200, safeguards: checks, messages: [{ role: "user", content: "Review this" }],
    tools: [{ name: "read", input_schema: { type: "object", properties: { path: { type: "string" } } } }] };
  const result = await handleChatCore({ body, modelInfo: { provider: "anthropic", model },
    sourceFormatOverride: F.CLAUDE, credentials: { apiKey: "synthetic" }, clientRawRequest: {
      endpoint: "/v1/messages", body, headers: { "anthropic-beta": `${beta},${beta}`, "user-agent": "claude-code" },
    } });
  expect(result.response.status).toBe(200);
  const wire = await result.response.text();
  expect(wire).toContain(tool.id);
  expect(wire).not.toContain("safeguard_results");
  expect(proxyAwareFetch).toHaveBeenCalledOnce();
  const [url, init] = proxyAwareFetch.mock.calls[0];
  expect(url).toBe("https://api.anthropic.com/v1/messages");
  expect(new Headers(init.headers).get("anthropic-beta").split(",").filter(item => item === beta)).toEqual([beta]);
  expect(JSON.parse(init.body).safeguards).toEqual(checks);
});
