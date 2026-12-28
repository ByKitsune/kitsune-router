import { describe, it, expect } from "vitest";
import { openaiToOllamaRequest } from "../../open-sse/translator/request/openai-to-ollama.js";

function reqWith(args) {
  return {
    messages: [
      {
        role: "assistant",
        content: "",
        tool_calls: [{ id: "c1", type: "function", function: { name: "get_weather", arguments: args } }],
      },
    ],
  };
}

describe("openaiToOllamaRequest - tool_calls arguments parsing", () => {
  it.each(["{invalid json", "[]", "null", 12])("does not invent an empty argument object for malformed history %j", args => {
    expect(() => openaiToOllamaRequest("m", reqWith(args), true))
      .toThrow(expect.objectContaining({ code: "unsupported_parameter", param: "messages" }));
  });

  it("disallows an ambiguous pending call ID and mismatched result names", () => {
    const body = reqWith("{}");
    body.messages[0].tool_calls.push({ id: "c1", function: { name: "different", arguments: "{}" } });
    expect(() => openaiToOllamaRequest("m", body, true)).toThrow(expect.objectContaining({ code: "unsupported_parameter" }));
    body.messages[0].tool_calls.pop();
    body.messages.push({ role: "tool", tool_call_id: "c1", tool_name: "different", content: "done" });
    expect(() => openaiToOllamaRequest("m", body, true)).toThrow(expect.objectContaining({ code: "unsupported_parameter" }));
  });

  it("retains an explicitly supplied native result name in compacted history", () => {
    const body = { messages: [{ role: "tool", tool_call_id: "a", tool_name: "read", content: "" }] };
    expect(openaiToOllamaRequest("m", body, true).messages[0]).toEqual(body.messages[0]);
  });

  it("valid JSON args -> parsed object", () => {
    const out = openaiToOllamaRequest("m", reqWith('{"a":1}'), true);
    expect(out.messages[0].tool_calls[0].function.arguments).toEqual({ a: 1 });
  });
});
