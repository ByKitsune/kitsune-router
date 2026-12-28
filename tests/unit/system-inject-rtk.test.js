import { describe, it, expect } from "vitest";
import { injectSystemPrompt } from "../../open-sse/rtk/systemInject.js";
import { injectPonytail } from "../../open-sse/rtk/ponytail.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { ROLE } from "../../open-sse/translator/schema/roles.js";

const SEP = "\n\n";
const P1 = "CAVEMAN_TEST_PROMPT_AAA";
const P2 = "PONYTAIL_TEST_PROMPT_BBB";

describe("system-inject chat messages", () => {
  it.each([
    ["openai", { messages: [{ role: "tool", content: [{ type: "image_url", image_url: { url: "image" } }] }] }],
    ["claude", { messages: [{ role: "user", content: [
      { type: "tool_result", tool_use_id: "result", content: [{ type: "document", source: { data: "doc" } }] },
    ] }] }],
    ["codex", { input: [{ type: "function_call_output", output: [{ type: "input_image", image_url: "image" }] }] }],
    ["antigravity", { request: { contents: [{ parts: [{ functionResponse: { response: {
      output: [{ inlineData: { mimeType: "image/png", data: "image" } }],
    } } }] }] } }],
    ["kiro", { conversationState: { currentMessage: { userInputMessage: { content: "look", images: [{ format: "png" }] } } } }],
    ["ollama", { messages: [{ role: "user", content: "look", images: ["image"] }] }],
    ["commandcode", { params: { messages: [{ role: "user", content: [{ type: "image", source: { data: "image" } }] }] } }],
  ])("does not bias %s media grounding with the coding shortcut prompt", (format, body) => {
    const before = structuredClone(body);
    injectPonytail(body, format, "lite");
    expect(body).toEqual(before);
  });

  it("does not mistake JSON tool examples for media or skip the text-only coding prompt", () => {
    const body = { messages: [{ role: "tool", content: JSON.stringify({ type: "image_url", image_url: "literal" }) }],
      tools: [{ function: { parameters: { properties: { image: { type: "string" } } } } }] };
    injectPonytail(body, FORMATS.OPENAI, "lite");
    expect(body.messages[0]).toMatchObject({ role: "system", content: expect.stringContaining("YAGNI") });
  });

  it("appends text block to existing system string with SEP", () => {
    const body = { messages: [{ role: ROLE.SYSTEM, content: "hello" }, { role: ROLE.USER, content: "hi" }] };
    injectSystemPrompt(body, FORMATS.OPENAI, P1);
    expect(body.messages[0].content).toBe(`hello${SEP}${P1}`);
  });

  it("is strictly idempotent — does not duplicate prompt when called twice", () => {
    const body = { messages: [{ role: ROLE.SYSTEM, content: "hello" }, { role: ROLE.USER, content: "hi" }] };
    injectSystemPrompt(body, FORMATS.OPENAI, P1);
    injectSystemPrompt(body, FORMATS.OPENAI, P1);
    expect(body.messages[0].content).toBe(`hello${SEP}${P1}`);
  });

  it("handles Claude array system correctly with cache control", () => {
    const body = {
      system: [
        { type: "text", text: "instruction 1", cache_control: { type: "ephemeral" } },
      ],
    };
    injectSystemPrompt(body, FORMATS.CLAUDE, P1);
    expect(body.system).toHaveLength(2);
    expect(body.system[0].text).toBe(P1);
  });

  it("keeps a single cached Claude Code identity block at system[0]", () => {
    const identity = "You are Claude Code, Anthropic's official CLI for Claude.";
    const body = {
      system: [{ type: "text", text: identity, cache_control: { type: "ephemeral", ttl: "1h" } }],
    };
    injectSystemPrompt(body, FORMATS.CLAUDE, P1);
    expect(body.system).toHaveLength(2);
    expect(body.system[0].text).toBe(identity);
    expect(body.system[1].text).toBe(P1);
    expect(body.system[0].cache_control).toBeDefined();
  });

  it("keeps both prompts after the Claude identity in call order across retries", () => {
    const identity = { type: "text", text: "You are Claude Code, Anthropic's official CLI for Claude.", cache_control: { type: "ephemeral" } };
    const body = { system: [identity] };
    for (const prompt of [P1, P2, P1, P2]) injectSystemPrompt(body, FORMATS.CLAUDE, prompt);
    expect(body.system).toEqual([identity, { type: "text", text: P1 }, { type: "text", text: P2 }]);
  });

  it.each([FORMATS.CODEX, FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI_RESPONSE])(
    "uses only the %s instructions channel without shifting bootstrap, developer or compact items", format => {
      const input = [
        { type: "additional_tools", role: "developer", tools: [] },
        { role: "developer", content: [{ type: "input_text", text: "Plan only." }] },
        { type: "reasoning", encrypted_content: "opaque" },
        { type: "compaction_trigger" },
      ];
      const body = { input: structuredClone(input) };
      for (const prompt of [P1, P2, P1]) injectSystemPrompt(body, format, prompt);
      expect(body).toEqual({ input, instructions: `${P1}${SEP}${P2}` });
    },
  );

  it("uses a Chat text part rather than a Responses input_text part in an existing system array", () => {
    const body = { messages: [{ role: "system", content: [{ type: "text", text: "Plan only." }] }] };
    for (const prompt of [P1, P2, P1]) injectSystemPrompt(body, FORMATS.OPENAI, prompt);
    expect(body.messages[0].content).toEqual(["Plan only.", P1, P2].map(text => ({ type: "text", text })));
  });

  it("does not duplicate a multi-paragraph instruction or mutate string user input", () => {
    const body = { input: "preserve user text" };
    const multi = `${P1}${SEP}paragraph two`;
    for (const prompt of [multi, P2, multi, P2]) injectSystemPrompt(body, FORMATS.OPENAI_RESPONSES, prompt);
    expect(body).toEqual({ input: "preserve user text", instructions: `${multi}${SEP}${P2}` });
  });

  it("respects nested Gemini instruction spelling and never replaces opaque instructions", () => {
    const body = { request: { contents: [], system_instruction: { role: "user", parts: [{ text: "original" }] } } };
    for (let i = 0; i < 2; i++) injectSystemPrompt(body, FORMATS.GEMINI_CLI, P1);
    expect(body).toEqual({ request: { contents: [], system_instruction: {
      role: "user", parts: [{ text: "original" }, { text: P1 }],
    } } });
    const malformed = { systemInstruction: { opaque: "preserve" } };
    injectSystemPrompt(malformed, FORMATS.VERTEX, P1);
    expect(malformed).toEqual({ systemInstruction: { opaque: "preserve" } });
  });

  it("appends CommandCode prompts to params.system rather than creating an unsupported system role", () => {
    const body = { params: { system: "original", messages: [] } };
    for (const prompt of [P1, P2, P1]) injectSystemPrompt(body, FORMATS.COMMANDCODE, prompt);
    expect(body).toEqual({ params: { system: `original${SEP}${P1}${SEP}${P2}`, messages: [] } });
  });

  it("uses Claude top-level system when messages are present", () => {
    const body = {
      system: "base instruction",
      messages: [{ role: ROLE.USER, content: "hi" }],
    };
    injectSystemPrompt(body, FORMATS.CLAUDE, P1);
    expect(body.system).toBe(`base instruction${SEP}${P1}`);
    expect(body.messages).toEqual([{ role: ROLE.USER, content: "hi" }]);
  });

  it("appends Kiro system prompt to user turn and never writes top-level systemPrompt (#3641)", () => {
    const timeCtx = "[Context: Current time is 2026-01-01T00:00:00.000Z]";
    const tail = "user tail content";
    const historyUserContent = `${timeCtx}${SEP}${tail}`;
    const body = {
      conversationState: {
        history: [{ userInputMessage: { content: historyUserContent, modelId: "m" } }, { assistantResponseMessage: { content: "..." } }],
        currentMessage: { userInputMessage: { content: "current " + tail, modelId: "m" } },
      },
    };
    injectSystemPrompt(body, FORMATS.KIRO, P1);
    expect(body.systemPrompt).toBeUndefined();
    expect(body.conversationState.history[0].userInputMessage.content).toBe(`${historyUserContent}${SEP}${P1}`);
    expect(body.conversationState.currentMessage.userInputMessage.content).toBe("current " + tail);

    // Idempotency: second injection does not duplicate
    injectSystemPrompt(body, FORMATS.KIRO, P1);
    expect(body.conversationState.history[0].userInputMessage.content).toBe(`${historyUserContent}${SEP}${P1}`);
  });
});
