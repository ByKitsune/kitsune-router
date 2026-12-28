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
  it.each(["codex", "openai-responses", "openai-response"])(
    "projects an explicitly enabled %s string without changing the request shape or instructions", async format => {
      const body = { input: log, instructions: "Review only, do not execute." };
      const diagnostics = {};
      proxy.mockResolvedValue(Response.json({ messages: [{ role: "user", content: compact }] }));
      await compressWithHeadroom(body, { ...options, format, compressUserMessages: true, diagnostics });
      expect(body).toEqual({ input: compact, instructions: "Review only, do not execute." });
      expect(diagnostics.after.messageBytes).toBe(Buffer.byteLength(JSON.stringify(compact)));
      expect(diagnostics.after.bodyBytes).toBe(Buffer.byteLength(JSON.stringify(body)));
    },
  );

  it("correlates reused tool IDs in order without forwarding arguments, signatures, instructions or source reads", async () => {
    const call = (name, input) => ({
      role: "assistant", content: null, tool_calls: [
        { type: "function", id: "same", function: { name, arguments: JSON.stringify(input) },
          extra_content: { google: { thought_signature: "private signature" } } },
      ],
    });
    const result = text => ({ role: "tool", tool_call_id: "same", content: [{ type: "text", text }] });
    const source = Array(35).fill("    return expensive_operation()").join("\n");
    const body = { messages: [
      { role: "system", content: "Do not execute." },
      { role: "developer", content: [{ type: "text", text: "Plan only." }] },
      call("Read", { file_path: "project/code.py" }), result(source),
      call("run", { secret: "never forward" }), result(log),
      call("read_file", { path: "project/code.ts" }), result(source),
    ] };
    const expected = structuredClone(body);
    expected.messages[5].content[0].text = compact;
    const local = structuredClone(body);
    expect(compressMessages(local, true).hits).toEqual([{ shape: "openai-tool-array", filter: "dedup-log",
      saved: Buffer.byteLength(log) - Buffer.byteLength(compact) }]);
    expect(local).toEqual(expected);
    compressProxy();
    await compressWithHeadroom(body, { ...options, format: "openai", compressUserMessages: true });
    expect(JSON.parse(proxy.mock.calls[0][1].body).messages).toEqual([
      { role: "tool", tool_call_id: "same", name: "run", content: log },
    ]);
    expect(body).toEqual(expected);
  });

  it("handles typed single-block Claude results and counts mixed tool turns in serialized bytes", async () => {
    const result = { type: "tool_result", tool_use_id: "turn", content: { type: "text", text: log } };
    const body = { messages: [
      { role: "assistant", content: [{ type: "tool_use", id: "turn", name: "run", input: {} }] },
      { role: "user", content: result },
      { role: "user", content: "untouched prompt" },
    ] };
    const diagnostics = {};
    const expected = structuredClone(body);
    expected.messages[1].content.content.text = compact;
    const local = structuredClone(body);
    compressMessages(local, true);
    expect(local).toEqual(expected);
    compressProxy();
    await compressWithHeadroom(body, { ...options, format: "claude", diagnostics });
    expect(body).toEqual(expected);
    expect(diagnostics.after).toEqual({
      bodyBytes: Buffer.byteLength(JSON.stringify(expected)),
      toolHistoryBytes: Buffer.byteLength(JSON.stringify(expected.messages.slice(0, 2))),
      messageBytes: Buffer.byteLength(JSON.stringify(expected.messages)),
      toolSchemaBytes: 2,
    });
  });

  it("compacts pretty tool JSON locally without normalizing duplicate keys, escapes or big integers", async () => {
    const values = String.raw`"quoted \" text  \\ \u263a 界"`;
    const row = `{ "z": 900719925474099312345, "z": 1.00e+7, "value": ${values} }`;
    const dense = `{"z":900719925474099312345,"z":1.00e+7,"value":${values}}`;
    const before = `[\n  ${Array(70).fill(row).join(",\n  ")}\n]`;
    const after = `[${Array(70).fill(dense).join(",")}]`;
    const body = { input: [
      { type: "function_call_output", call_id: "j", output: [{ type: "input_text", text: before }] },
      { type: "function_call_output", call_id: "e", output: `{"status":"failed", "trace": ${before}}` },
      { type: "function_call_output", call_id: "bad", output: before.slice(0, -1) },
    ] };
    const expected = structuredClone(body);
    expected.input[0].output[0].text = after;
    const stats = compressMessages(body, true);
    expect(stats.hits).toEqual([{ shape: "openai-responses-array", filter: "json",
      saved: Buffer.byteLength(before) - Buffer.byteLength(after) }]);
    expect(body).toEqual(expected);
    expect(compressMessages(body, true).hits).toEqual([]);
    expect(await compressWithHeadroom(body, { ...options, format: "codex" })).toBeNull();
    expect(proxy).not.toHaveBeenCalled();
  });

  it("keeps malformed, truncated and marked traces out of both compressors", async () => {
    const body = { input: [
      { type: "function_call_output", output: log },
      { type: "function_call_output", call_id: "empty", output: [null, { type: "input_text", text: log }] },
      { type: "function_call_output", call_id: "bad", output: [
        { type: "input_text", text: 7 }, { type: "input_text", text: log },
      ] },
      { type: "function_call_output", call_id: "trace", output: [
        { type: "input_text", text: "[tool_error]\nfailed" }, { type: "input_text", text: log },
      ] },
      { type: "function_call_output", call_id: "failed", output: log, status: "cancelled" },
      { type: "function_call_output", call_id: "file", output: log, signature: "opaque" },
      { type: "custom_tool_call_output", call_id: "custom", output: log, is_error: "true" },
      { type: "custom_tool_call_output", call_id: "custom2", output: log, success: false },
    ] };
    const before = structuredClone(body);
    expect(compressMessages(body, true).hits).toEqual([]);
    expect(await compressWithHeadroom(body, { ...options, format: "codex" })).toBeNull();
    expect(proxy).not.toHaveBeenCalled();
    expect(body).toEqual(before);
  });

  it("preserves a translated Kiro instruction prefix even when user compression is enabled", async () => {
    const user = {
      content: "<instructions>\nReview, never execute.\n</instructions>\n\n[Context: Current time is now]\n\nPlan it.",
      userInputMessageContext: { toolResults: [{ toolUseId: "ok", status: "success", content: [{ text: log }] }] },
    };
    const body = { conversationState: { currentMessage: { userInputMessage: user } } };
    const before = structuredClone(body);
    compressProxy();
    await compressWithHeadroom(body, { ...options, format: "kiro", compressUserMessages: true });
    expect(JSON.parse(proxy.mock.calls[0][1].body).messages).toEqual([{ role: "tool", tool_call_id: "ok", content: log }]);
    expect(user.content).toBe(before.conversationState.currentMessage.userInputMessage.content);
    expect(user.userInputMessageContext.toolResults[0].content[0].text).toBe(compact);
  });

  it("retains Gemini application records and compresses typed parts, never subfields of an error envelope", async () => {
    const part = { type: "text", text: log };
    const body = { request: { contents: [{ role: "user", parts: [
      { function_response: { id: "1", name: "run", response: { parts: [part] } } },
      { functionResponse: { id: "2", name: "run", response: { result: { record: 7, text: log } } } },
      { functionResponse: { id: "3", name: "run", response: { output: log, result: { is_error: true, text: log } } } },
      { functionResponse: { id: "4", name: "run", response: { result: log }, thoughtSignature: "opaque" } },
      { functionResponse: { id: "5", name: "run", response: { output: log, result: { content: { status: "failed", text: log } } } } },
    ] }] } };
    const expected = structuredClone(body);
    expected.request.contents[0].parts[0].function_response.response.parts[0].text = compact;
    const local = structuredClone(body);
    compressMessages(local, true);
    expect(local).toEqual(expected);
    compressProxy();
    await compressWithHeadroom(body, { ...options, format: "antigravity" });
    expect(body).toEqual(expected);
    expect(JSON.parse(proxy.mock.calls[0][1].body).messages).toEqual([
      { role: "tool", name: "run", tool_call_id: "1", content: log },
    ]);
  });

  it("matches ID-less Google file reads by occurrence through failures and signed calls", async () => {
    const body = { contents: [
      { role: "model", parts: ["first.log", "source.py", "last.log"].map(path => ({
        functionCall: { name: "read_file", args: { path } }, thoughtSignature: "keep",
      })) },
      { role: "user", parts: [
        { functionResponse: { name: "read_file", response: { error: "unavailable", output: log } } },
        { functionResponse: { name: "read_file", response: { output: log } } },
        { functionResponse: { name: "read_file", response: { output: log } } },
      ] },
    ] };
    const expected = structuredClone(body);
    expected.contents[1].parts[2].functionResponse.response.output = compact;
    const local = structuredClone(body);
    compressMessages(local, true);
    expect(local).toEqual(expected);
    compressProxy();
    await compressWithHeadroom(body, { ...options, format: "gemini" });
    expect(body).toEqual(expected);
    expect(JSON.parse(proxy.mock.calls[0][1].body).messages).toEqual([
      { role: "tool", name: "read_file", tool_call_id: "read_file", content: log },
    ]);
  });

  it("retains incomplete Responses results after translation to Claude instead of summarizing their traces", async () => {
    const source = { input: [
      { type: "message", role: "user", content: "Keep the failure details." },
      { type: "function_call", name: "run", call_id: "a", arguments: "{}" },
      { type: "function_call_output", call_id: "a", status: "incomplete", output: log },
    ] };
    const body = translateRequest("openai-responses", "claude", "claude-sonnet-4", source, false, null, "claude");
    const tool = body.messages.flatMap(message => message.content).find(part => part.type === "tool_result");
    expect(tool).toMatchObject({ tool_use_id: "a", is_error: true });
    expect(JSON.stringify(tool.content)).toContain(JSON.stringify(log));
    const before = JSON.stringify(body);
    compressMessages(body, true);
    await compressWithHeadroom(body, { ...options, format: "claude" });
    expect(proxy).not.toHaveBeenCalled();
    expect(JSON.stringify(body)).toBe(before);
  });

  it.each(["openai", "openai-responses"])("keeps the Claude failure marker and trace in the final %s body", async format => {
    const source = { messages: [
      { role: "user", content: "Keep the failure details." },
      { role: "assistant", content: [{ type: "tool_use", id: "a", name: "run", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "a", is_error: true, content: log }] },
    ] };
    const body = translateRequest("claude", format, "gpt-5.4", source, false, null, format === "openai" ? "openai" : "codex");
    const output = format === "openai" ? body.messages.find(item => item.role === "tool")?.content
      : body.input.find(item => item.type === "function_call_output")?.output;
    expect(output).toBe(`[tool_error] ${log}`);
    const before = JSON.stringify(body);
    compressMessages(body, true);
    await compressWithHeadroom(body, { ...options, format });
    expect(proxy).not.toHaveBeenCalled();
    expect(JSON.stringify(body)).toBe(before);
  });

  it("preserves metadata and raw images in translated Ollama history, with only named output projected", async () => {
    const body = { messages: [
      { role: "system", content: "Never execute." },
      { role: "assistant", content: "", tool_calls: [
        { type: "function", id: "lookup", function: { name: "shell", arguments: { cmd: "private" } } },
      ] },
      { role: "tool", tool_call_id: "lookup", tool_name: "shell", content: log },
      { role: "user", content: "", images: ["private image"] },
    ] };
    const expected = structuredClone(body);
    expected.messages[2].content = compact;
    compressProxy();
    await compressWithHeadroom(body, { ...options, format: "ollama" });
    expect(JSON.parse(proxy.mock.calls[0][1].body).messages).toEqual([
      { role: "tool", name: "shell", tool_call_id: "lookup", content: log },
    ]);
    expect(body).toEqual(expected);
  });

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
      { role: "tool", content: log, tool_call_id: "a", name: "read" }, { role: "tool", content: log, tool_call_id: "b", name: "read" },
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
      { role: "tool", tool_call_id: "a", name: "read", content: log },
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
    expect(JSON.parse(proxy.mock.calls[0][1].body).messages).toEqual([{ role: "tool", tool_call_id: "apply", name: "edit", content: log }]);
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
