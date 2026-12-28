import { describe, expect, it } from "vitest";
import { normalizeClaudePassthrough, prepareClaudeRequest } from "../../open-sse/translator/formats/claude.js";
import { defaultClaudeToolType } from "../../open-sse/translator/concerns/toolCall.js";

const continuationPattern = /continue.*without repeating/i;

function translated(messages, headers = null) {
  return prepareClaudeRequest({
    model: "claude-sonnet-4-6",
    messages: structuredClone(messages),
  }, "anthropic", headers);
}

function passthrough(messages, headers = null) {
  return normalizeClaudePassthrough({
    model: "claude-sonnet-4-6",
    messages: structuredClone(messages),
  }, "claude-sonnet-4-6", headers);
}

describe.each([
  ["translated Claude target", translated],
  ["native Claude passthrough", passthrough],
])("assistant prefill policy — %s", (_name, run) => {
  it("turns trailing assistant text into a continuation turn", () => {
    const out = run([
      { role: "user", content: "Start" },
      { role: "assistant", content: [{ type: "text", text: "Partial answer" }] },
    ]);

    expect(out.messages.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
    expect(JSON.stringify(out.messages.at(-1).content)).toMatch(continuationPattern);
  });

  it("drops an empty trailing assistant", () => {
    const out = run([
      { role: "user", content: "Start" },
      { role: "assistant", content: [] },
    ]);

    expect(out.messages).toHaveLength(1);
    expect(out.messages[0].role).toBe("user");
  });

  it("completes trailing tool_use with an error tool_result", () => {
    const out = run([
      { role: "user", content: "Start" },
      { role: "assistant", content: [{ type: "tool_use", id: "tool-1", name: "lookup", input: {} }] },
    ]);

    expect(out.messages.at(-1)).toMatchObject({
      role: "user",
      content: [{
        type: "tool_result",
        tool_use_id: "tool-1",
        is_error: true,
        content: expect.stringMatching(/not completed/i),
      }],
    });
  });

  it("keeps final user unchanged", () => {
    const out = run([{ role: "user", content: "Start" }]);

    expect(out.messages).toHaveLength(1);
    expect(out.messages[0].role).toBe("user");
  });

  it("preserves assistant prefill when explicitly requested", () => {
    const out = run([
      { role: "user", content: "Start" },
      { role: "assistant", content: "Partial answer" },
    ], { "x-kitsune-router-assistant-prefill": "preserve" });

    expect(out.messages).toHaveLength(2);
    expect(out.messages.at(-1).role).toBe("assistant");
    expect(JSON.stringify(out.messages.at(-1))).toContain("Partial answer");
  });
});

describe("defaultClaudeToolType", () => {
  it("defaults missing tool type to custom", () => {
    const tools = [{ name: "search", description: "web search" }];
    const normalized = defaultClaudeToolType(tools);
    expect(normalized[0].type).toBe("custom");
  });

  it.each([null, "", false, 0])("replaces an explicitly unset type %j without changing versioned tools or borrowed data", type => {
    const original = Object.freeze({ type, name: "lookup", input_schema: { type: "object" } });
    const builtIn = Object.freeze({ type: "web_search_20250305", name: "web_search" });
    const out = defaultClaudeToolType(Object.freeze([original, builtIn]));
    expect(out[0]).toEqual({ ...original, type: "custom" });
    expect(out[1]).toBe(builtIn);
    expect(original.type).toBe(type);
  });

  it("keeps explicit tool type intact", () => {
    const tools = [{ type: "web_search_20250101", name: "search" }];
    const normalized = defaultClaudeToolType(tools);
    expect(normalized[0].type).toBe("web_search_20250101");
  });
});
