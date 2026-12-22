import { describe, expect, it, vi } from "vitest";
import { getCapabilitiesForModel, setCatalogSource } from "../../open-sse/providers/capabilities.js";
import { getReviewedModelMetadata } from "../../open-sse/providers/metadata/reviewed.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { geminiToOpenAIRequest } from "../../open-sse/translator/request/gemini-to-openai.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { createSSEStream } from "../../open-sse/utils/stream.js";

vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(),
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {}),
}));

function frame(delta, finish_reason = null) {
  return `data: ${JSON.stringify({
    id: "chatcmpl-november", object: "chat.completion.chunk", model: "mistral-large-4",
    choices: [{ index: 0, delta, finish_reason }],
  })}\n\n`;
}

async function consume(input, options) {
  const bytes = new TextEncoder().encode(input);
  const upstream = new ReadableStream({
    start(controller) {
      // Split the sentinel and multibyte characters across reads.
      for (let i = 0; i < bytes.length; i += 3) controller.enqueue(bytes.subarray(i, i + 3));
      controller.close();
    },
  });
  const transform = createSSEStream({ targetFormat: FORMATS.OPENAI, ...options });
  return new Response(upstream.pipeThrough(transform)).text();
}

describe("November upstream regressions", () => {
  it.each([
    ["unterminated", "data: [DONE]"],
    ["terminated", "data: [DONE]\n\n"],
    ["implicit after stop", frame({}, "stop")],
  ])("frames one final Chat sentinel for %s input (#5592)", async (_name, end) => {
    const wire = await consume(frame({ content: "OK 🦊" }) + end, {
      mode: "passthrough", provider: "openai", sourceFormat: FORMATS.OPENAI,
    });
    expect(wire).toContain("OK 🦊");
    expect(wire).not.toContain("stream_disconnected");
    expect(wire.split("[DONE]")).toEqual([expect.stringMatching(/data: $/), "\n\n"]);
  });

  it("keeps Mistral thinking, text and tool arguments in separate Claude blocks", async () => {
    const wire = await consume(
      frame({ role: "assistant" }) +
      frame({ content: [
        { type: "thinking", thinking: [{ type: "text", text: "Plan" }], closed: true },
        { type: "text", text: "Next" }, { type: "text", text: " step" },
      ] }) +
      frame({ tool_calls: [{ index: 0, id: "call_1", type: "function",
        function: { name: "lookup", arguments: '{"item":7}' } }] }) +
      frame({}, "tool_calls") + "data: [DONE]\n\n",
      { mode: "translate", provider: "mistral", sourceFormat: FORMATS.CLAUDE },
    );
    const events = wire.split("\n").filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6)));
    const deltas = events.filter(event => event.type === "content_block_delta").map(event => event.delta);
    expect(deltas.filter(d => d.type === "thinking_delta").map(d => d.thinking)).toEqual(["Plan"]);
    expect(deltas.filter(d => d.type === "text_delta").map(d => d.text).join("")).toBe("Next step");
    expect(deltas.filter(d => d.type === "input_json_delta").map(d => d.partial_json).join("")).toBe('{"item":7}');
    expect(events.find(event => event.type === "message_delta").delta.stop_reason).toBe("tool_use");
    expect(events.filter(event => event.type === "message_stop")).toHaveLength(1);
  });

  it("retains verified native Mistral Large 4 limits if a catalog still advertises 256k", () => {
    setCatalogSource({ getModalities: () => null, getLimits: () => ({ contextWindow: 256000 }) });
    try {
      for (const model of ["mistral-large-4", "mistral-large-latest"]) {
        expect(getCapabilitiesForModel("mistral", model)).toMatchObject({
          contextWindow: 1048576, tools: true, vision: true,
        });
      }
      expect(getCapabilitiesForModel("mistral", "mistral-large-2411").contextWindow).toBe(256000);
      expect(getReviewedModelMetadata("mistral", "mistral-large-4-0").limits.providerContextLabel).toBe("1M");
    } finally {
      setCatalogSource(null);
    }
  });

  it("retains parallel Gemini results, new calls and the next turn in order (#2393)", () => {
    const { messages } = geminiToOpenAIRequest("example", { contents: [
      { role: "model", parts: [
        { functionCall: { id: "next-a", name: "lookup", args: { q: "a" } } },
        { functionResponse: { id: "prev-a", name: "read", response: { result: false } } },
        { text: "Continuing" },
        { functionResponse: { id: "prev-b", name: "read", response: { result: 0 } } },
        { functionCall: { id: "next-b", name: "count", args: {} } },
      ] },
      { role: "user", parts: [{ text: "Thanks" }] },
    ] }, true);
    expect(messages.map(m => m.role)).toEqual(["tool", "tool", "assistant", "user"]);
    expect(messages.slice(0, 2).map(m => [m.tool_call_id, JSON.parse(m.content).result]))
      .toEqual([["prev-a", false], ["prev-b", 0]]);
    expect(messages[2].content).toBe("Continuing");
    expect(messages[2].tool_calls.map(c => [c.id, c.function.name, JSON.parse(c.function.arguments)]))
      .toEqual([["next-a", "lookup", { q: "a" }], ["next-b", "count", {}]]);
    expect(messages[3].content).toBe("Thanks");
  });

  it("decodes a negotiated zstd response on the supported Bun transport (#5539)", async () => {
    const payload = { answer: "テスト" };
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch(request) {
        if (!request.headers.get("accept-encoding")?.includes("zstd")) return new Response(null, { status: 406 });
        return new Response(Bun.zstdCompressSync(JSON.stringify(payload)), {
          headers: { "Content-Encoding": "zstd", "Content-Type": "application/json" },
        });
      },
    });
    try {
      const response = await proxyAwareFetch(server.url.href, { headers: { "Accept-Encoding": "gzip, deflate, br, zstd" } });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(payload);
    } finally {
      await server.stop(true);
    }
  });
});
