import { beforeEach, describe, expect, it, vi } from "vitest";
import { FORMATS as F } from "../../open-sse/translator/formats.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import { splitToolCallId, validateGoogleThoughtSignatures } from "../../open-sse/translator/concerns/thoughtSignature.js";
import { GOOGLE_MIGRATED_HISTORY_MARKER } from "../../open-sse/config/thoughtSignatures.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { GeminiCLIExecutor } from "../../open-sse/executors/gemini-cli.js";
import { AntigravityExecutor } from "../../open-sse/executors/antigravity.js";

const io = vi.hoisted(() => ({ requests: [] }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: async (_url, init) => {
  io.requests.push(JSON.parse(init.body));
  return Response.json({ candidates: [] });
} }));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({
  createRequestLogger: async () => ({ logRawRequest() {} }),
}));
beforeEach(() => { io.requests = []; });

// Inert fixture bytes, not provider material. Keep the original padding.
const FIRST = "QQ==";
const SECOND = "Qg";
const THIRD = "Qw==";
const MODEL = "gemini-3.8-flash";
const prompt = { role: "user", parts: [{ text: "Find two records" }] };
const call = id => ({ id, name: "Lookup", args: { id } });
const reply = id => ({ id, name: "Lookup", response: { result: id } });
const google = thoughtSignature => ({ google: { thoughtSignature } });
const credentials = () => ({ projectId: "offline-project", accessToken: "offline", apiKey: "offline" });

async function dispatch(executor, body, model = MODEL) {
  const before = structuredClone(body);
  const result = await executor.execute({ body, model, stream: false, credentials: credentials() });
  expect(result.response.status).toBe(200);
  expect(body).toEqual(before);
  expect(io.requests).toHaveLength(1);
  return io.requests[0];
}

describe("Invalid history at the request boundary", () => {
  it("surfaces malformed typed result metadata as a redacted request error before native dispatch", async () => {
    const image = { inline_data: { mime_type: "image/png", data: "AQID" }, thought_signature: "private*value" };
    const body = { stream: false, contents: [prompt,
      { role: "model", parts: [{ functionCall: call("a"), thoughtSignature: FIRST }] },
      { role: "user", parts: [{ functionResponse: { ...reply("a"), response: { output: [image] } } }] },
    ] };
    const before = structuredClone(body);
    const { response } = await handleChatCore({ body, sourceFormatOverride: F.GEMINI,
      modelInfo: { provider: "gemini", model: MODEL }, credentials: credentials() });
    expect(response.status).toBe(400);
    const problem = await response.json();
    expect(problem.error).toMatchObject({ code: "invalid_thought_signature", type: "invalid_request_error" });
    expect(JSON.stringify(problem)).not.toContain("private*value");
    expect(io.requests).toEqual([]);
    expect(body).toEqual(before);
  });

  it.each([
    [{ role: "assistant", tool_calls: [null] }, "messages.tool_calls"],
    [{ role: "user", content: [null] }, "messages.content"],
  ])("rejects null Chat carriers instead of dereferencing them: %#", (message, param) => {
    expect(() => translateRequest(F.OPENAI, F.GEMINI, MODEL, { messages: [message] }))
      .toThrow(expect.objectContaining({ code: "unsupported_parameter", param }));
  });
});

describe("Google Part ownership at serialization", () => {
  it("retains the exact signed Parts, case-sensitive user data and reverse reply order without stale aliases", async () => {
    const literal = { thought_signature: "application data", function_call: false, extraContent: google(42) };
    const first = { ...call("a"), args: literal };
    const image = { inlineData: { data: "AQID", mimeType: "image/png" } };
    const body = { contents: [prompt, { role: " MoDeL ", parts: [
      { text: "  Original thought  ", thought: true, functionCall: null, tool_call: null, extra_content: google(FIRST) },
      { functionCall: null, function_call: { ...first, thought_signature: SECOND }, thoughtSignature: " ",
        toolResponse: null, functionResponse: null, extraContent: { google: { thoughtSignature: SECOND, trace: "Keep" }, vendor: literal } },
      { text: "", extraContent: { google: { thought_signature: THIRD } } },
      { functionCall: call("b"), toolCall: null, extra_content: { google: { thought_signature: null } } },
    ] }, { role: "UsEr", parts: [
      { functionResponse: null, function_response: { ...reply("b"), response: literal,
        parts: [{ ...image, extra_content: { google: { thought_signature: FIRST } } }] } },
      { functionResponse: reply("a") },
    ] }] };
    const before = structuredClone(body);
    const translated = translateRequest(F.GEMINI, F.GEMINI, MODEL, body, false);
    const wire = await dispatch(new DefaultExecutor("gemini"), translated);
    expect(wire.contents).toEqual([prompt, { role: "model", parts: [
      { text: "  Original thought  ", thought: true, thoughtSignature: FIRST },
      { functionCall: first, thoughtSignature: SECOND, extraContent: { google: { trace: "Keep" }, vendor: literal } },
      { text: "", thoughtSignature: THIRD }, { functionCall: call("b") },
    ] }, { role: "user", parts: [
      { functionResponse: { ...reply("b"), response: literal, parts: [{ ...image, thoughtSignature: FIRST }] } },
      { functionResponse: reply("a") },
    ] }]);
    expect(body).toEqual(before);
  });

  it("preserves provider-managed tool Parts as distinct from client function calls", async () => {
    const tool = { id: "provider", toolType: "search", args: { thought_signature: "example" } };
    const answer = { id: "provider", response: { text: "Result" } };
    const body = { contents: [prompt, { role: "MODEL", parts: [
      { toolCall: null, tool_call: { ...tool, thought_signature: FIRST } },
      { tool_response: answer, extraContent: google(SECOND) },
    ] }, { role: "user", parts: [{ text: "Continue" }] }] };
    const wire = await dispatch(new DefaultExecutor("gemini"), body);
    expect(wire.contents[1]).toEqual({ role: "model", parts: [
      { toolCall: tool, thoughtSignature: FIRST }, { toolResponse: answer, thoughtSignature: SECOND },
    ] });
  });

  it("reads camel-case extra_content carriers on the wrapped Antigravity Messages backend without copying a thought to a call", async () => {
    const request = { contents: [prompt, { role: "MODEL", parts: [
      { thought: true, text: "Consider", extra_content: google(FIRST) },
      { functionCall: call("a"), extra_content: google(SECOND) }, { functionCall: call("b") },
    ] }, { role: "user", parts: [{ functionResponse: reply("a") }, { functionResponse: reply("b") }] }] };
    const wire = await dispatch(new AntigravityExecutor(), { request }, "claude-sonnet-4-6");
    expect(wire.request.contents[1].parts).toEqual([
      { thought: true, text: "Consider", thoughtSignature: FIRST },
      { functionCall: call("a"), thoughtSignature: SECOND }, { functionCall: call("b") },
    ]);
  });

  it("keeps each signed text, image and tool through the public Google to Cloud Code pivot", async () => {
    const body = { contents: [prompt, { role: "model", parts: [
      { text: "Inspect", extraContent: google(FIRST) },
      { inlineData: { data: "AQID", mimeType: "image/png" }, extra_content: google(SECOND) },
      { functionCall: call("a"), extraContent: { google: { thought_signature: THIRD } } },
    ] }, { role: "user", parts: [{ functionResponse: reply("a") }] }] };
    const before = structuredClone(body);
    const translated = translateRequest(F.GEMINI, F.GEMINI_CLI, MODEL, body, false, credentials());
    const wire = await dispatch(new GeminiCLIExecutor(), translated);
    expect(wire.request.contents[1].parts).toEqual([
      { text: "Inspect", thoughtSignature: FIRST },
      { inlineData: { data: "AQID", mime_type: "image/png" }, thoughtSignature: SECOND },
      { functionCall: call("a"), thoughtSignature: THIRD },
    ]);
    expect(body).toEqual(before);
  });

  it("reads both extension spellings on Chat blocks and checks for disagreement with a round-tripped call ID", async () => {
    const native = { contents: [prompt, { role: "model", parts: [{ functionCall: call("a"), extraContent: google(THIRD) }] },
      { role: "user", parts: [{ functionResponse: reply("a") }] }] };
    const chat = translateRequest(F.GEMINI, F.OPENAI, MODEL, native, false);
    const assistant = chat.messages.find(message => message.tool_calls);
    const tool = assistant.tool_calls[0];
    expect(splitToolCallId(tool.id)).toEqual({ rawId: "a", thoughtSignature: THIRD });
    assistant.content = [
      { type: "text", text: "", extraContent: google(FIRST) },
      { type: "image_url", image_url: { url: "data:image/png;base64,AQID" }, extra_content: google(SECOND) },
    ];
    tool.extra_content = { google: { thought_signature: null } };
    tool.extraContent = { google: { thoughtSignature: "", thought_signature: THIRD } };
    const before = structuredClone(chat);
    const translated = translateRequest(F.OPENAI, F.GEMINI, MODEL, chat, false);
    const wire = await dispatch(new DefaultExecutor("gemini"), translated);
    expect(wire.contents[1].parts).toEqual([
      { text: "", thoughtSignature: FIRST }, { inlineData: { data: "AQID", mime_type: "image/png" }, thoughtSignature: SECOND },
      { functionCall: call("a"), thoughtSignature: THIRD },
    ]);
    expect(chat).toEqual(before);
    tool.extraContent = google(FIRST);
    expect(() => translateRequest(F.OPENAI, F.GEMINI, MODEL, chat, false)).toThrow(expect.objectContaining({ code: "invalid_thought_signature" }));
  });
});

describe("History selection and current-turn validation", () => {
  const signed = { role: "MoDel", parts: [{ functionCall: call("a"), extra_content: google(FIRST) }] };
  const unsigned = { role: " MODEL ", parts: [{ text: "check", functionCall: null, thought_signature: FIRST }, { function_call: call("a") }] };
  const result = { role: " USER ", parts: [{ function_response: reply("a") }] };

  it.each([true, false])("selects the only non-null history without retaining an envelope alias (nested=%s)", async nested => {
    const contents = [prompt, signed, result];
    const body = { contents: nested ? null : contents, request: { contents: nested ? contents : null } };
    const wire = await dispatch(new GeminiCLIExecutor(), body);
    expect(wire).not.toHaveProperty("contents");
    expect(wire.request.contents).toEqual([prompt, { role: "model", parts: [{ functionCall: call("a"), thoughtSignature: FIRST }] },
      { role: "user", parts: [{ functionResponse: reply("a") }] }]);
  });

  it("allows an empty user turn before a real response without changing the signed occurrence", async () => {
    const spacer = { role: "user", parts: [] };
    const wire = await dispatch(new GeminiCLIExecutor(), { request: { contents: [prompt, signed, spacer, result] } });
    expect(wire.request.contents).toEqual([prompt,
      { role: "model", parts: [{ functionCall: call("a"), thoughtSignature: FIRST }] },
      spacer, { role: "user", parts: [{ functionResponse: reply("a") }] }]);
  });

  it("keeps an explicitly empty history but rejects competing arrays before either can hide the other", () => {
    const empty = translateRequest(F.GEMINI_CLI, F.GEMINI_CLI, MODEL, { request: { contents: null }, contents: [] });
    expect(empty.request.contents).toEqual([]);
    const body = { contents: [], request: { contents: [signed, result] } };
    const before = structuredClone(body);
    expect(() => translateRequest(F.GEMINI_CLI, F.OPENAI, MODEL, body)).toThrow(expect.objectContaining({ code: "unsupported_parameter", param: "contents" }));
    expect(body).toEqual(before);
  });

  it.each([{ parts: [] }, { parts: null }, { parts: [{}] }, { parts: [{ text: "  " }] }, { parts: [{ text: "", thoughtSignature: SECOND }] },
    { parts: [{ toolCall: null, functionResponse: null }] },
    { parts: [{ text: "tool context" }, { tool_response: { id: "provider" } }] }])("does not reset an unsigned step for a non-prompt user turn: %#", async ({ parts }) => {
    const body = { contents: null, request: { contents: [prompt, unsigned, { role: "user", parts }, result] } };
    const before = structuredClone(body);
    await expect(new GeminiCLIExecutor().execute({ model: MODEL, body, stream: false, credentials: credentials() }))
      .rejects.toMatchObject({ code: "missing_thought_signature", param: "contents[1].parts[1].thoughtSignature" });
    expect(body).toEqual(before);
    expect(io.requests).toEqual([]);
  });

  it.each([{ text: "New question" }, { inline_data: { data: "AQID", mime_type: "image/png" } },
    { file_data: { file_uri: "gs://fixture/document.pdf" } }])("starts a new mixed-case user turn only for a real prompt: %#", part => {
    const next = { role: " uSer ", parts: [part] };
    const contents = [prompt, unsigned, result, next, signed, result];
    const wire = validateGoogleThoughtSignatures(contents, MODEL);
    expect(wire[1].parts[1]).toEqual({ functionCall: call("a") });
    expect(wire[3]).toEqual({ role: "user", parts: [part] });
    expect(wire[4].parts[0].thoughtSignature).toBe(FIRST);
    expect(() => validateGoogleThoughtSignatures([...contents, unsigned], MODEL)).toThrow(
      expect.objectContaining({ code: "missing_thought_signature", param: "contents[6].parts[1].thoughtSignature" }));
  });

  it.each([
    [{ length: 99 }, "contents"], [[null], "contents[0]"], [[{ role: 1 }], "contents[0].role"],
    [[{ parts: {} }], "contents[0].parts"], [[{ parts: [null] }], "contents[0].parts[0]"],
    [[{ parts: [{ function_call: call("a"), function_response: reply("a") }] }], "contents[0].parts[0].functionResponse"],
    [[{ parts: [{ toolCall: {}, tool_call: {} }] }], "contents[0].parts[0].toolCall"],
    [[{ parts: [{ function_call: { name: "  " } }] }], "contents[0].parts[0].functionCall.name"],
    [[{ parts: [{ function_call: { name: "Lookup", args: [] } }] }], "contents[0].parts[0].functionCall.args"],
    [[{ parts: [{ function_response: { id: 42 } }] }], "contents[0].parts[0].functionResponse.id"],
    [[{ parts: [{ extraContent: { google: [] } }] }], "contents[0].parts[0].extraContent.google"],
    [[{ parts: [{ functionResponse: { ...reply("a"), parts: [null] } }] }], "contents[0].parts[0].functionResponse.parts[0]"],
  ])("rejects malformed history at %s without a runtime exception", (contents, param) => {
    const before = structuredClone(contents);
    expect(() => validateGoogleThoughtSignatures(contents, MODEL)).toThrow(expect.objectContaining({ code: "unsupported_parameter", param }));
    expect(contents).toEqual(before);
  });

  it.each([
    { extra_content: google(FIRST), extraContent: google(SECOND) },
    { thought_signature: FIRST, extra_content: { google: { thought_signature: "QQ" } } },
    { thoughtSignature: GOOGLE_MIGRATED_HISTORY_MARKER, extra_content: google(FIRST) },
    { extraContent: google("malformed private bytes") }, { extra_content: google(42) },
    { functionCall: { ...call("a"), extraContent: google(SECOND) }, thoughtSignature: FIRST },
  ])("refuses conflicting or malformed aliases even on an older step: %#", fields => {
    const body = { contents: [prompt, { role: "model", parts: [{ functionCall: call("a"), ...fields }] }, result, prompt] };
    const before = structuredClone(body);
    expect(() => translateRequest(F.GEMINI, F.OPENAI, MODEL, body)).toThrow(expect.objectContaining({
      code: "invalid_thought_signature", message: expect.not.stringContaining("private bytes"),
    }));
    expect(body).toEqual(before);
  });
});
