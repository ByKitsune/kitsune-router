import { describe, expect, it, vi } from "vitest";
import { handleComboChat, peekStreamForContent } from "open-sse/services/combo.js";

function sse(text) {
  return new Response(text, { headers: { "Content-Type": "text/event-stream" } });
}

describe("combo empty stream fallback (#3463)", () => {
  it("tries the next model after a fast empty SSE response", async () => {
    const calls = [];
    const result = await handleComboChat({
      body: { model: "combo", stream: true },
      models: ["first/model", "second/model"],
      comboStrategy: "fallback",
      log: { info() {}, warn() {} },
      handleSingleModel: async (_body, model) => {
        calls.push(model);
        return model.startsWith("first") ? sse("data: [DONE]\n\n") : sse("data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\ndata: [DONE]\n\n");
      },
    });

    expect(calls).toEqual(["first/model", "second/model"]);
    expect(result.ok).toBe(true);
  });

  it("advances past a vision-capability 400 to the next combo model (#22558)", async () => {
    const calls = [];
    const result = await handleComboChat({
      body: { model: "combo", stream: true },
      models: ["textonly/model", "vision/model"],
      comboStrategy: "fallback",
      log: { info() {}, warn() {} },
      handleSingleModel: async (_body, model) => {
        calls.push(model);
        if (model.startsWith("textonly")) {
          return new Response(JSON.stringify({ error: { message: "This model does not support image input." } }), {
            status: 400, headers: { "Content-Type": "application/json" },
          });
        }
        return sse('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n');
      },
    });

    expect(calls).toEqual(["textonly/model", "vision/model"]);
    expect(result.ok).toBe(true);
  });

  it("inspects each JSON frame once and recognizes an empty explicit stop", async () => {
    const frames = [
      JSON.stringify({ type: "response.created", response: { id: "fixture" } }),
      JSON.stringify({ choices: [{ delta: { role: "assistant" } }] }),
      JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }),
    ];
    const parse = vi.spyOn(JSON, "parse");
    try {
      const wire = frames.map(frame => `data: ${frame}\n\n`).join("");
      const peek = await peekStreamForContent(sse(wire));
      expect(peek.hasContent).toBe(false);
      expect(parse.mock.calls.filter(([raw]) => frames.includes(raw)).map(([raw]) => raw)).toEqual(frames);
    } finally {
      parse.mockRestore();
    }
  });
});
