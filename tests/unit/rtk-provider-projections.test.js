import { afterEach, describe, expect, it, vi } from "vitest";
import { translateRequest } from "../../open-sse/translator/index.js";
import { compressMessages } from "../../open-sse/rtk/index.js";
import { compressWithHeadroom } from "../../open-sse/rtk/headroom.js";

const proxy = vi.hoisted(() => vi.fn());
vi.mock("@/shared/utils/ssrfGuard.js", async importOriginal => ({
  ...await importOriginal(), fetchPublic: proxy,
}));

const line = "Resolved output for the long-running operator task";
const log = Array(25).fill(line).join("\n");
const compact = `${line}\n  ... (24 duplicate lines)`;
const options = { enabled: true, url: "https://compressor.invalid" };
const structured = JSON.stringify({ items: [log], result: "data, not a text wrapper" });

afterEach(() => { proxy.mockReset(); });

function compressProxy() {
  proxy.mockImplementation(async (_url, init) => {
    const { messages } = JSON.parse(init.body);
    return Response.json({ messages: messages.map(message => message.role === "tool"
      ? { ...message, content: compact } : message), tokens_before: 250, tokens_after: 50 });
  });
}

function googleBody(envelope) {
  const request = { contents: [
    { role: "model", parts: [{ text: "signature-bound model output", thoughtSignature: "signature" },
      { functionCall: { name: "read", id: "a", args: { file: "a.txt" } } }] },
    { role: "user", parts: [
      { functionResponse: { name: "read", id: "a", response: { result: { output: { content: [
        { type: "text", text: log }, { type: "input_image", image_url: "data:image/png;base64,opaque" },
      ] } }, metadata: { text: log } } } },
      { function_response: { name: "read", id: "b", response: { text: log } } },
      { functionResponse: { name: "read", id: "c", response: { result: structured } } },
      { functionResponse: { name: "read", id: "d", response: { error: { message: "trace" }, output: log } } },
      { functionResponse: { name: "read", id: "e", response: { output: { is_error: true, text: log } } } },
      { functionResponse: { name: "read", id: "f", response: { status: "error", result: log } } },
      { functionResponse: { name: "read", id: "g", response: { result: [{ id: 7, text: log }] } } },
      { functionResponse: { name: "read", id: "h", response: { output: `[tool_error] ${log}` } } },
    ] },
  ], tools: [{ functionDeclarations: [{ name: "read", description: "description" }] }] };
  return envelope ? { request, project: "sample" } : request;
}

function expectedGoogle(body) {
  const expected = structuredClone(body);
  const parts = (expected.request ?? expected).contents[1].parts;
  parts[0].functionResponse.response.result.output.content[0].text = compact;
  parts[1].function_response.response.text = compact;
  return expected;
}

describe("provider-native compression", () => {
  it.each(["gemini", "gemini-cli", "vertex", "antigravity"])("compresses only eligible nested %s tool leaves in both adapters", async format => {
    const body = googleBody(["gemini-cli", "antigravity"].includes(format));
    const expected = expectedGoogle(body);
    const native = structuredClone(body);
    const rtk = compressMessages(body, true);
    expect(rtk.hits.map(hit => hit.shape)).toEqual(["gemini-tool-result", "gemini-tool-result"]);
    expect(body).toEqual(expected);
    compressProxy();
    const diagnostics = {};
    const stats = await compressWithHeadroom(native, { ...options, format, diagnostics });
    expect(stats?.tokens_saved).toBe(200);
    expect(JSON.parse(proxy.mock.calls[0][1].body).messages).toEqual([
      { role: "tool", content: log, tool_call_id: "a" }, { role: "tool", content: log, tool_call_id: "b" },
    ]);
    expect(native).toEqual(expected);
    expect(diagnostics.before.toolSchemaBytes).toBe(Buffer.byteLength(JSON.stringify((body.request ?? body).tools)));
    expect(diagnostics.after.toolHistoryBytes).toBeLessThan(diagnostics.before.toolHistoryBytes);
    expect(diagnostics.after.bodyBytes).toBe(Buffer.byteLength(JSON.stringify(native)));
  });

  it.each([["gemini", "gemini"], ["gemini-cli", "gemini-cli"], ["antigravity", "antigravity"]])(
    "compresses real Chat → %s translated tool results without mutating borrowed input", (format, provider) => {
      const source = { messages: [
        { role: "user", content: "check output" },
        { role: "assistant", content: null, tool_calls: [{ type: "function", id: "call_test", function: { name: "read", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "call_test", content: log },
      ] };
      const body = translateRequest("openai", format, "gemini-2.5-flash", source, false, {}, provider);
      const result = (body.request ?? body).contents.flatMap(turn => turn.parts).find(part => part.functionResponse)?.functionResponse;
      expect(result?.response.result).toBe(log);
      const { id, name } = result;
      compressMessages(body, true);
      expect(result).toMatchObject({ id, name, response: { result: compact } });
      expect(source.messages[2].content).toBe(log);
    },
  );

  it("protects the entire tool trace when the translated error marker prefixes only its first part", async () => {
    const body = { messages: [{ role: "tool", tool_call_id: "tool", content: [
      { type: "text", text: "[tool_error] failure" }, { type: "text", text: log },
    ] }] };
    expect(compressMessages(body, true).hits).toEqual([]);
    expect(await compressWithHeadroom(body, { ...options, format: "openai" })).toBeNull();
    expect(proxy).not.toHaveBeenCalled();
    expect(body.messages[0].content[1].text).toBe(log);
  });

  it("bounds Gemini Struct traversal and never mutates inherited keys", async () => {
    const prototype = { text: log };
    let deep = { text: log };
    for (let i = 0; i < 12; i++) deep = { output: deep };
    const body = { contents: [{ parts: [
      { functionResponse: { id: "a", response: Object.create(prototype) } },
      { functionResponse: { id: "b", response: deep } },
    ] }] };
    const before = JSON.stringify(body);
    expect(compressMessages(body, true).hits).toEqual([]);
    expect(await compressWithHeadroom(body, { ...options, format: "gemini" })).toBeNull();
    expect(proxy).not.toHaveBeenCalled();
    expect(JSON.stringify(body)).toBe(before);
    expect(prototype.text).toBe(log);
  });

  it("keeps native CommandCode reasoning, media, tool calls and failed outputs intact", async () => {
    const body = { threadId: "keep", params: { system: "base", messages: [
      { role: "assistant", content: [{ type: "reasoning", text: "private" }, { type: "tool-call", toolCallId: "a", toolName: "read", input: { path: "/file" } }] },
      { role: "tool", content: [
        { type: "tool-result", toolCallId: "a", toolName: "read", output: { type: "text", value: log } },
        { type: "tool-result", toolCallId: "b", toolName: "read", output: { type: "json", value: { text: log } } },
        { type: "tool-result", toolCallId: "c", toolName: "read", output: { type: "error-text", value: log } },
      ] },
      { role: "user", content: [{ type: "image", source: { type: "base64", data: "opaque" } }] },
    ], tools: [{ name: "read", input_schema: { type: "object" } }] } };
    const expected = structuredClone(body);
    expected.params.messages[1].content[0].output.value = compact;
    const rtk = structuredClone(body);
    compressMessages(rtk, true);
    expect(rtk).toEqual(expected);
    compressProxy();
    const diagnostics = {};
    await compressWithHeadroom(body, { ...options, format: "commandcode", diagnostics });
    expect(body).toEqual(expected);
    expect(JSON.parse(proxy.mock.calls[0][1].body).messages).toEqual([
      { role: "system", content: "base" }, { role: "tool", tool_call_id: "a", content: log },
    ]);
    expect(diagnostics.before.toolSchemaBytes).toBe(Buffer.byteLength(JSON.stringify(body.params.tools)));
  });

  it("uses the Codex Responses item contract while keeping encrypted reasoning, JSON and typed media local", async () => {
    const body = { instructions: "operator instructions", input: [
      { type: "reasoning", encrypted_content: "private", summary: [] },
      { type: "custom_tool_call", call_id: "apply", name: "edit", input: "patch" },
      { type: "custom_tool_call_output", call_id: "apply", output: [
        { type: "input_text", text: log }, { type: "input_image", image_url: "opaque" },
      ] },
      { type: "function_call_output", call_id: "json", output: structured },
      { type: "additional_tools", role: "developer", content: "not a message" },
    ] };
    const expected = structuredClone(body);
    expected.input[2].output[0].text = compact;
    compressProxy();
    await compressWithHeadroom(body, { ...options, format: "codex" });
    expect(body).toEqual(expected);
    expect(JSON.parse(proxy.mock.calls[0][1].body).messages).toEqual([{ role: "tool", tool_call_id: "apply", content: log }]);
  });

  it("rejects reordered same-role Parts from a single Responses call without a partial write", async () => {
    const body = { input: [{ type: "function_call_output", call_id: "read", output: [
      { type: "input_text", text: `${log} one` }, { type: "input_text", text: `${log} two` },
    ] }] };
    const before = structuredClone(body);
    proxy.mockImplementation(async (_url, init) => {
      const { messages } = JSON.parse(init.body);
      return Response.json({ messages: messages.map((message, i) => ({ ...message, content: `part ${i}` })).reverse() });
    });
    expect(await compressWithHeadroom(body, { ...options, format: "openai-responses" })).toBeNull();
    expect(body).toEqual(before);
    expect(proxy).toHaveBeenCalledOnce();
  });

  it("does not rewrite a cached Claude identity or project its document and signed thinking", async () => {
    const body = {
      system: [{ type: "text", text: "You are Claude Code, Anthropic's official CLI for Claude.", cache_control: { type: "ephemeral" } }],
      messages: [
        { role: "assistant", content: [{ type: "thinking", thinking: "private", signature: "opaque" }] },
        { role: "user", content: [
          { type: "document", source: { type: "base64", media_type: "application/pdf", data: "encoded" } },
          { type: "tool_result", tool_use_id: "run", content: log },
        ] },
      ],
    };
    const expected = structuredClone(body);
    expected.messages[1].content[1].content = compact;
    compressProxy();
    await compressWithHeadroom(body, { ...options, format: "claude" });
    expect(body).toEqual(expected);
    expect(JSON.parse(proxy.mock.calls[0][1].body).messages).toEqual([{ role: "tool", tool_call_id: "run", content: log }]);
  });
});
