import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";

vi.mock("../../open-sse/utils/proxyFetch.js", async original => ({ ...await original(), proxyAwareFetch: vi.fn() }));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestDetail: async () => {},
  enqueueRequestUsage: async entry => ({ accepted: true, eventId: entry.eventId }),
}));

const model = "claude-opus-5-5";
const hour = { type: "ephemeral", ttl: "1h" };
const short = { type: "ephemeral" };
const explicit = { mode: "explicit" };
const text = (text, cache_control) => ({ type: "text", text, ...(cache_control && { cache_control }) });
const user = content => ({ role: "user", content });
const assistant = content => ({ role: "assistant", content });
const system = (content, output_config) => ({ role: "system", content, ...(output_config && { output_config }) });
const toolUse = id => ({ type: "tool_use", id, name: "read", input: {} });
const result = (tool_use_id, content, extra) => ({ type: "tool_result", tool_use_id, content, ...extra });
const fn = name => ({ type: "function", name, parameters: { type: "object" } });
const chatCall = id => ({ type: "function", id, function: { name: "read", arguments: "{}" } });
const chatResult = (tool_call_id, content, extra) => ({ role: "tool", tool_call_id, content, ...extra });
const bad = param => expect.objectContaining({ code: "unsupported_parameter", param });
const nativeHeaders = { "user-agent": "claude-cli/fixture" };
const markerCount = body => Number(!!body.cache_control) + [...body.tools ?? [], ...body.system ?? [],
  ...body.messages.flatMap(m => Array.isArray(m.content) ? m.content : [])].filter(part => part.cache_control).length;

beforeEach(() => {
  proxyAwareFetch.mockReset().mockImplementation(async () => Response.json({ id: "msg_fixture", type: "message", role: "assistant",
    content: [text("ok")], stop_reason: "end_turn", usage: { input_tokens: 3, output_tokens: 1 } }));
});

async function dispatch(source, input, { headers = {}, id = model, provider = "anthropic" } = {}) {
  const body = { model: id, stream: false, ...(source === "openai-responses" ? { max_output_tokens: 512 } : { max_tokens: 512 }), ...input };
  const before = structuredClone(body);
  const endpoint = source === "claude" ? "/v1/messages" : source === "openai" ? "/v1/chat/completions" : "/v1/responses";
  const sent = proxyAwareFetch.mock.calls.length;
  const outcome = await handleChatCore({ body, modelInfo: { provider, model: id }, sourceFormatOverride: source,
    credentials: { apiKey: "synthetic-api-key" }, connectionId: "test-request-boundary", clientRawRequest: { endpoint, headers, body } });
  expect(body).toEqual(before);
  expect(outcome.response.status).toBe(200);
  expect(proxyAwareFetch).toHaveBeenCalledTimes(sent + 1);
  return JSON.parse(proxyAwareFetch.mock.calls.at(-1)[1].body);
}

describe.each([["prepared", {}], ["native", nativeHeaders]])("%s Messages continuity", (_name, headers) => {
  const send = (input, id) => dispatch("claude", input, { headers, id });

  it("removes only superseded effort updates, not authored text, metadata or unrelated output configuration", async () => {
    const effort = { effort: "low" };
    const metadata = { user_id: "opaque-client-attribution" };
    const fields = { metadata, output_config: { effort: "medium" }, messages: [user("Start"),
      system([], effort), system("", effort), system(null, effort), { role: "system", output_config: effort },
      system([text("Keep this rule", hour)], effort), system([], { ...effort, other_control: "keep" }),
      system([text("Also keep this")], { ...effort, other_control: "retain" }),
    ] };
    const out = await send(fields, `${model}(high)`);
    expect(out.model).toBe(model);
    expect(out.output_config.effort).toBe("high");
    expect(out.metadata).toEqual(metadata);
    expect(out.messages.slice(1)).toEqual([system([text("Keep this rule", hour)]), system([], { other_control: "keep" }),
      system([text("Also keep this")], { other_control: "retain" })]);
    const plain = await send({ cache_control: short, messages: [user("Start"), system([], effort), system([text("Update")], effort)] });
    expect(plain.messages.slice(1)).toEqual([system([], effort), system([text("Update")], effort)]);
  });

  it("does not restore superseded top-level or per-turn effort when 5.6 represents auto by omission", async () => {
    const format = { type: "json_schema", schema: { type: "object", properties: {}, additionalProperties: false } };
    const out = await send({ output_config: { format, effort: "high" }, messages: [user("Start"), system([], { effort: "max" })] },
      "claude-opus-5-6(auto)");
    expect(out.output_config).toEqual({ format });
    expect(out.thinking.type).toBe("adaptive");
    expect(out.messages.map(msg => msg.role)).toEqual(["user"]);
  });

  it("folds a newly exposed leading effort update without hoisting later instructions or losing the output format", async () => {
    const format = { type: "json_schema", schema: { type: "object", properties: {}, additionalProperties: false } };
    const out = await send({ cache_control: short, output_config: { format }, messages: [assistant([{ type: "thinking", thinking: "broken", signature: "" }]),
      system([], { effort: "low" }), user("Begin"), system([text("New rule")], { effort: "high" })] });
    expect(out.output_config).toEqual({ format, effort: "low" });
    expect(out.messages.map(m => m.role)).toEqual(["user", "system"]);
    expect(out.messages[1]).toEqual(system([text("New rule")], { effort: "high" }));
  });

  it("collects interleaved real receipts exactly once, reports only missing calls as errors and preserves later user context", async () => {
    const signed = { type: "thinking", thinking: "", signature: "original-opaque-signature" };
    const calls = [signed, text("Opening"), { ...toolUse("a"), toolset_name: "local" }, toolUse("b"), text("More"), { ...toolUse("c"), toolset_name: "local" }];
    const receipt = result("b", [text("denied")], { is_error: true });
    const update = system([text("Policy change")]);
    const sent = await send({ cache_control: short, messages: [user("Read"), assistant(calls),
      user([receipt, text("Before")]), update, user([text("After"), result("a", "", { is_error: false })]),
      assistant([toolUse("a")]), user([result("a", { payload: "second batch" })])] });
    expect(sent.messages[1].content).toEqual(calls);
    expect(sent.messages[2].content).toEqual([receipt, result("a", "", { is_error: false, toolset_name: "local" }),
      result("c", expect.stringMatching(/not completed/i), { is_error: true, toolset_name: "local" }), text("Before")]);
    expect(sent.messages.slice(3)).toEqual([update, user([text("After")]), assistant([toolUse("a")]),
      user([result("a", JSON.stringify({ payload: "second batch" }))])]);
  });

  it("places only receipts before the system boundary and closes an interrupted turn before ordinary user text", async () => {
    const update = system([text("After the tool")]);
    const out = await send({ cache_control: short, messages: [user("Run"), assistant([toolUse("a")]), update,
      user([text("After"), result("a", false)]), assistant([toolUse("b")]), user("Cancel")] });
    expect(out.messages.slice(2, 5)).toEqual([user([result("a", "false")]), update, user([text("After")])]);
    expect(out.messages.at(-1)).toEqual(user([result("b", expect.stringMatching(/not completed/i), { is_error: true }), text("Cancel")]));
  });

  it("does not fabricate server results when an answer also has a client call, or discard a signed-only assistant turn", async () => {
    const server = { type: "server_tool_use", id: "srvtoolu_s", name: "web_search", input: {} };
    const completed = { type: "web_search_tool_result", tool_use_id: "srvtoolu_s", content: [] };
    const history = [text("Checking"), server, completed, toolUse("client"), { ...server, id: "srvtoolu_pending" }];
    const mixed = await send({ cache_control: short, messages: [user("Look"), assistant(history)] });
    expect(mixed.messages[1].content).toEqual(history);
    expect(mixed.messages[2]).toEqual(user([result("client", expect.stringMatching(/not completed/i), { is_error: true })]));
    const opaque = { type: "redacted_thinking", data: "original-encrypted-data" };
    const signed = await send({ messages: [user("Go"), assistant([opaque])] });
    expect(signed.messages[1]).toEqual(assistant([opaque]));
    expect(signed.messages[2].content[0].text).toMatch(/continue.*without repeating/i);
  });

  it("accounts for the server thread and the automatic marker while retaining exact native one-hour breakpoints", async () => {
    const fields = { thread: { type: "create" }, tools: [{ name: "read", input_schema: { type: "object" }, cache_control: hour }],
      system: [text("x-anthropic-billing-header: supplied"), text("Policy", hour)],
      messages: [user([text("First", hour)]), assistant([text("Reply", hour)]), user([text("Now")])] };
    const marked = await send(fields);
    expect(markerCount(marked)).toBe(3);
    expect(marked.thread).toEqual(fields.thread);
    expect(marked.system).toEqual(fields.system);
    expect(marked.tools).toEqual(fields.tools);
    expect(marked.messages[1].content).toEqual([text("Reply", hour)]);
    expect(marked.messages[0].content).toEqual([text("First")]);
    const automatic = await send({ ...fields, cache_control: short });
    expect(markerCount(automatic)).toBe(3);
    expect(automatic.cache_control).toEqual(short);
    expect(automatic.messages[1].content).toEqual([text("Reply")]);
    const noThread = await send({ ...fields, thread: null });
    expect(markerCount(noThread)).toBe(4);
  });

  it("leaves the selected prefix and attribution unchanged after a visible answer followed by a tool", async () => {
    const initial = { system: [text("x-anthropic-billing-header: caller-owned"), text("Rules", hour)],
      metadata: { user_id: "client-attribution" }, messages: [user([text("Read it", hour)])] };
    const first = await send(initial);
    const addition = [assistant([text("Opening"), toolUse("a"), text("After the call")]), user([result("a", "value")])];
    const next = await send({ ...initial, messages: [...initial.messages, ...addition] });
    expect(next.metadata).toEqual(first.metadata);
    expect(next.system).toEqual(first.system);
    expect(next.messages).toEqual([...first.messages, ...addition]);
  });

  it("keeps the three-marker limit when all breakpoints are router-owned", async () => {
    const fields = { thread: { type: "create" }, system: [text("Policy")], tools: [fn("read")],
      messages: [user("Read"), assistant([text("Checking"), toolUse("a")]), user([result("a", "done")])] };
    const out = await send(fields);
    expect(markerCount(out)).toBe(3);
    expect(out.messages[1].content[1].cache_control).toEqual(short);
    expect(out.messages[2].content[0]).not.toHaveProperty("cache_control");
  });
});

it.each([
  [[user([result("orphan", "not a response")])], "messages.0.content.0.tool_use_id"],
  [[assistant([toolUse("a")]), user([result("a", "one"), result("a", "two")])], "messages.1.content.1.tool_use_id"],
  [[assistant([toolUse("a")]), user([{ type: "tool_result", id: "a", content: "wrong field" }])], "messages.1.content.0.tool_use_id"],
  [[assistant([toolUse("a"), toolUse("a")])], "messages.0.content.1"],
  [[assistant([{ ...toolUse("a"), toolset_name: "one" }]), user([result("a", "done", { toolset_name: "two" })])], "messages.1.content.0.toolset_name"],
])("refuses ambiguous native history without erasing user data or manufacturing a match: %j", (messages, param) => {
  const before = structuredClone(messages);
  expect(() => translateRequest("claude", "claude", model, { messages }, false, null, "anthropic")).toThrow(bad(param));
  expect(messages).toEqual(before);
});

it("validates active signatures before an interrupted user turn can hide a missing tool receipt", () => {
  const messages = [user("Read"), assistant([{ type: "thinking", thinking: "lost signature", signature: "" }, toolUse("a")]), user("Cancel")];
  expect(() => translateRequest("claude", "claude", model, { messages }, false, null, "anthropic")).toThrow(
    expect.objectContaining({ code: "invalid_thought_signature", param: "messages.1.content.0.signature" }));
});

it("retains a native thread continuation and a leading tool-reference-only result without inventing calls", async () => {
  const reference = result("ref", [{ type: "tool_reference", tool_name: "read" }]);
  for (const fields of [{ messages: [user([reference])] }, { thread: { type: "continue", previous_message_id: "msg_fixture" }, messages: [user([result("a", "value")])] }]) {
    const out = await dispatch("claude", { ...fields, cache_control: short });
    expect(out.messages).toEqual(fields.messages);
  }
});

it("keeps restrictions against prior thread declarations and never resumes a thread on a stateless Chat pivot", async () => {
  const thread = { type: "continue", previous_message_id: "msg_previous" };
  const fields = { thread, messages: [user([result("a", "done")])] };
  for (const tool_choice of [{ type: "none" }, { type: "tool", name: "read", disable_parallel_tool_use: true }]) {
    const out = await dispatch("claude", { ...fields, tool_choice });
    expect(out.thread).toEqual(thread);
    expect(out.tool_choice).toEqual(tool_choice);
    expect(out).not.toHaveProperty("tools");
  }
  expect(() => translateRequest("claude", "openai", "gpt-4o", fields, false, null, "openai")).toThrow(bad("thread.previous_message_id"));
  expect(() => translateRequest("claude", "claude", model, { ...fields, thread: { type: "create" } }, false, null, "anthropic"))
    .toThrow(bad("messages.0.content.0.tool_use_id"));
});

describe("caller-selected breakpoints on the official Claude adapters", () => {
  it.each(["claude-fable-5", "claude-opus-5", "claude-sonnet-4-6", "claude-sonnet-5-5", "claude-haiku-5-5",
    "claude-opus-5-6", "claude-sonnet-5-6"])("keeps the exact cached, partial Responses answer when resuming %s", async id => {
    const input = [user([{ type: "input_text", text: "List three" }]), {
      type: "message", role: "assistant", status: "incomplete", content: [{ type: "output_text", text: "One, two and", cache_control: hour }],
    }];
    const out = await dispatch("openai-responses", { input }, { id });
    expect(out.messages[1]).toEqual(assistant([text("One, two and", hour)]));
    expect(out.messages[2]).toEqual(user([text(expect.stringMatching(/continue.*without repeating/i))]));
    expect(markerCount(out)).toBe(1);
  });

  it.each(["function", "custom"])("attaches a Responses %s output's own marker to its receipt, never an output part", async type => {
    const fields = { tools: [type === "function" ? fn("read") : { type, name: "read" }], input: [user("Read"),
      { type: type === "function" ? "function_call" : "custom_tool_call", name: "read", call_id: "a", ...(type === "function" ? { arguments: "{}" } : { input: "raw" }) },
      { type: type === "function" ? "function_call_output" : "custom_tool_call_output", call_id: "a", status: "incomplete", cache_control: hour,
        output: [{ type: "input_text", text: "partial", cache_control: short, prompt_cache_breakpoint: explicit }] }, user("Finish")] };
    const out = await dispatch("openai-responses", fields);
    expect(markerCount(out)).toBe(1);
    expect(out.messages[2].content).toEqual([result("a", [text("partial")], { is_error: true, cache_control: hour }), text("Finish")]);
  });

  it.each(["openai", "openai-responses"])("maps explicit %s text and image breakpoints once, honoring an explicit duration and disabling defaults", async source => {
    const responses = source === "openai-responses";
    const type = responses ? "input_text" : "text";
    const url = "data:image/png;base64,iVBORw0KGgo=";
    const media = responses ? { type: "input_image", image_url: url } : { type: "image_url", image_url: { url } };
    const fields = { tools: [{ ...fn("read"), cache_control: hour }], prompt_cache_options: explicit, [responses ? "input" : "messages"]: [
      system([{ type, text: "Pinned", cache_control: hour, prompt_cache_breakpoint: explicit }]),
      user([{ type, text: "Question", prompt_cache_breakpoint: explicit }, { ...media, prompt_cache_breakpoint: explicit },
        { type, text: "Not cached", prompt_cache_breakpoint: { mode: "implicit" } }]),
    ] };
    const out = await dispatch(source, fields);
    expect(markerCount(out)).toBe(4);
    expect(out.tools[0].cache_control).toEqual(hour);
    expect(out.system).toEqual([text("Pinned", hour)]);
    expect(out.messages[0].content.map(part => part.cache_control)).toEqual([short, short, undefined]);
    expect(JSON.stringify(out)).not.toMatch(/prompt_cache_breakpoint|prompt_cache_options/);
    const none = await dispatch(source, { tools: [fn("read")], prompt_cache_options: explicit,
      [responses ? "input" : "messages"]: [system("Rules"), user("Ask"), assistant("Reply"), user("Next")] });
    expect(markerCount(none)).toBe(0);
  });

  it("keeps an hour on a specific Chat tool call and does not extend it to subsequent unmarked calls or results", async () => {
    const fields = { tools: [fn("read")], messages: [user("Read"), { role: "assistant", content: "Checking", tool_calls: [
      { ...chatCall("a"), cache_control: hour }, chatCall("b")] }, chatResult("b", "B"), chatResult("a", [text("A", hour)])] };
    for (let attempt = 0; attempt < 2; attempt++) {
      const out = await dispatch("openai", fields, { provider: "claude" });
      expect(out.messages[1].content).toEqual([text("Checking"), { ...toolUse("a"), cache_control: hour }, toolUse("b")]);
      expect(out.messages[2].content[1].content).toEqual([text("A")]);
      expect(markerCount(out)).toBe(1);
    }
  });

  it("keeps opted-in incremental definitions after a media-only turn and out of the initial prefix", async () => {
    const url = "data:image/png;base64,iVBORw0KGgo=";
    const fields = { tools: [fn("original")], tool_choice: { type: "function", name: "read" }, input: [
      user([{ type: "input_image", image_url: url }]),
      { type: "additional_tools", role: "developer", tools: [{ ...fn("read"), cache_control: hour }] },
    ] };
    const out = await dispatch("openai-responses", fields, { headers: { "anthropic-beta": "inline-tools-2026-09-15" } });
    expect(out.tools.map(tool => tool.name)).toEqual(["original"]);
    expect(out.messages[0].content[0].type).toBe("image");
    expect(out.messages[1].content[0]).toMatchObject({ type: "tool_addition", tool: { definition: { name: "read" } }, cache_control: hour });
    expect(out.tool_choice).toEqual({ type: "tool", name: "read" });
    expect(markerCount(out)).toBe(1);
  });

  it("does not cache a previously unmarked tool after allowlist filtering removes the only marked one", async () => {
    const out = await dispatch("openai", { messages: [user("Read")], tools: [fn("read"), { ...fn("write"), cache_control: hour }],
      tool_choice: { type: "allowed_tools", mode: "auto", tools: [fn("read")] } });
    expect(out.tools.map(tool => tool.name)).toEqual(["read"]);
    expect(markerCount(out)).toBe(0);
  });

  it("does not treat nested result content as its own cache or permission directive", async () => {
    const part = { ...text("A", hour), prompt_cache_breakpoint: explicit };
    const body = { messages: [user("Read"), { role: "assistant", tool_calls: [chatCall("a")] }, chatResult("a", [part])] };
    const out = await dispatch("openai", body);
    expect(out.messages[2].content[0]).toEqual(result("a", [text("A")], { cache_control: short, is_error: false }));
    expect(out.messages[1].content[0].cache_control).toEqual(short);
  });

  it("refuses contradictory markers on one physical block and ignores null markers in a selected prefix", async () => {
    const messages = [{ ...user([text("Question", hour)]), cache_control: short }];
    expect(() => translateRequest("openai", "claude", model, { messages }, false, null, "anthropic")).toThrow(bad("messages.0.cache_control"));
    const out = await dispatch("claude", { messages: [user([text("Pinned", short), ...Array.from({ length: 6 }, () => ({ ...text("Later"), cache_control: null }))])] });
    expect(out.messages[0].content[0]).toEqual(text("Pinned", short));
    expect(markerCount(out)).toBe(1);
  });
});

describe("tool selection, status and visible history", () => {
  const chat = body => translateRequest("openai", "claude", model, { messages: [user("Read")], ...body }, false, null, "anthropic");
  it("preserves legacy disable and named selections, rejects conflicting selectors, and never drops historical calls silently", () => {
    const fields = { functions: [{ name: "read", parameters: { type: "object" } }] };
    expect(chat({ ...fields, function_call: "none" }).tool_choice).toEqual({ type: "none" });
    expect(chat({ ...fields, function_call: { name: "read" }, parallel_tool_calls: false }).tool_choice)
      .toEqual({ type: "tool", name: "read", disable_parallel_tool_use: true });
    expect(() => chat({ tools: [fn("read")], function_call: "none", tool_choice: "auto" })).toThrow(bad("function_call"));
    expect(() => chat({ functions: [{ type: "web_search_20250305", name: "web_search" }] })).toThrow(bad("functions.0"));
    expect(() => chat({ messages: [user("Read"), { role: "assistant", function_call: { name: "read", arguments: "{}" } }] }))
      .toThrow(bad("messages.1.function_call"));
  });

  it("keeps a restricted subset and its parallel veto, refusing contradictory or ambiguous allowlists", () => {
    const tools = [fn("read"), fn("other")];
    const choice = { type: "allowed_tools", disable_parallel_tool_use: true, mode: "required", tools: [fn("read")] };
    const out = chat({ tools, tool_choice: choice });
    expect(out.tools.map(t => t.name)).toEqual(["read"]);
    expect(out.tool_choice).toEqual({ type: "any", disable_parallel_tool_use: true });
    for (const fields of [{ tool_choice: choice, parallel_tool_calls: true }, { tool_choice: { ...choice, function: { name: "other" } } },
      { tool_choice: { ...choice, tools: [{ type: "function", function: { namespace: "foreign", name: "read" } }] } }]) {
      expect(() => chat({ tools, ...fields })).toThrow(bad("tool_choice"));
    }
  });

  it("keeps both the allowed set and parallel veto across the Responses pivot without losing a prior excluded receipt", async () => {
    const request = { tools: [fn("read"), fn("write")], input: [user("Continue"),
      { type: "function_call", name: "write", call_id: "old", arguments: "{}" },
      { type: "function_call_output", call_id: "old", output: "denied", is_error: true }] };
    const tool_choice = { type: "allowed_tools", mode: "required", tools: [fn("read")], disable_parallel_tool_use: true };
    const out = await dispatch("openai-responses", { ...request, tool_choice });
    expect(out.tools.map(tool => tool.name)).toEqual(["read"]);
    expect(out.tool_choice).toEqual({ type: "any", disable_parallel_tool_use: true });
    expect(out.messages[2].content[0]).toMatchObject(result("old", "denied", { is_error: true }));
    const disabled = await dispatch("openai-responses", { ...request, tool_choice: { type: "none" } });
    expect(disabled.tool_choice).toEqual({ type: "none" });
  });

  it("never turns a required filtered built-in or a provider-hosted tool into implicit client permission", () => {
    const tools = [{ type: "web_search_20250305", name: "web_search" }];
    const body = { messages: [user("Search")], tools, tool_choice: { type: "tool", name: "web_search" } };
    expect(() => translateRequest("claude", "claude", "model", body, false, null, "anthropic-compatible-fixture")).toThrow(bad("tool_choice"));
    expect(() => translateRequest("claude", "openai", "gpt-4o", body, false, null, "openai")).toThrow(bad("tools.0.type"));
    const disabled = translateRequest("claude", "openai", "gpt-4o", { ...body, tool_choice: { type: "none" } }, false, null, "openai");
    expect(disabled).not.toHaveProperty("tools");
    expect(disabled.tool_choice).toBe("none");
  });

  it.each(["claude-opus-5-6-20261201", "cc/claude-sonnet-5.6-20261201(high)"])("refuses unsupported forced choices before a dated official %s can silently run auto", id => {
    const fields = { tools: [fn("read")], messages: [user("Read")], thinking: { type: "adaptive" } };
    for (const tool_choice of ["required", { type: "function", name: "read" }]) {
      expect(() => translateRequest("openai", "claude", id, { ...fields, tool_choice }, false, null, "anthropic")).toThrow(bad("tool_choice"));
      expect(translateRequest("openai", "claude", id, { ...fields, tool_choice }, false, null, "anthropic-compatible-fixture").tool_choice.type)
        .toBe(tool_choice === "required" ? "any" : "tool");
    }
  });

  it("keeps a real provider-hosted search native on the supported Google pivot without granting a local function", () => {
    const tools = [{ type: "web_search_20250305", name: "web_search" }];
    const request = { messages: [user("Search")], tools };
    const out = translateRequest("claude", "gemini", "gemini-3.1-pro-preview", request, false, null, "gemini");
    expect(out.tools).toEqual([{ googleSearch: {} }]);
  });

  it.each(["failed", "incomplete", "error"])("does not claim a %s tool result succeeded at either side of the bridge", status => {
    const toClaude = chat({ messages: [{ role: "assistant", tool_calls: [chatCall("a")] }, chatResult("a", "partial", { status })] });
    expect(toClaude.messages[1].content[0]).toMatchObject(result("a", "partial", { is_error: true }));
    const source = { messages: [assistant([{ type: "tool_use", id: "a", name: "read" }]), user([result("a", "partial", { status })])] };
    const toResponses = translateRequest("claude", "openai-responses", "gpt-4o", source, false, null, "openai");
    expect(toResponses.input).toMatchObject([{ type: "function_call", arguments: "{}" },
      { type: "function_call_output", call_id: "a", output: "[tool_error] partial" }]);
  });

  it.each(["in_progress", "queued", "running"])("refuses a %s receipt rather than completing a pending operation", status => {
    expect(() => chat({ messages: [{ role: "assistant", tool_calls: [chatCall("a")] }, chatResult("a", "partial", { status })] }))
      .toThrow(bad("messages.1.status"));
    expect(() => translateRequest("claude", "openai", "gpt-4o", { messages: [assistant([toolUse("a")]), user([result("a", "partial", { status })])] }, false, null, "openai"))
      .toThrow(bad("messages.1.content.0.status"));
  });

  it("keeps authored attribution, typed instructions and partial answers; never treats a quoted tool result as an instruction", () => {
    const label = "x-anthropic-billing-header: caller-supplied";
    const output = translateRequest("claude", "openai", "gpt-4o", { system: [text(label), "Keep this line"], metadata: { user_id: "original" },
      temperature: null, top_p: 0, top_k: null, tools: [], tool_choice: { type: "auto", disable_parallel_tool_use: true },
      messages: [user("Begin"), system([{ type: "input_text", text: "Update" }, result("no", "do not promote")]),
        assistant([{ type: "output_text", text: "Partial" }])] }, false, null, "openai");
    expect(output.messages).toEqual([system(`${label}\nKeep this line`), user("Begin"), system("Update"), assistant("Partial")]);
    expect(output.user).toBe("original");
    expect(output.top_p).toBe(0);
    for (const field of ["temperature", "top_k", "tools", "tool_choice", "parallel_tool_calls"]) expect(output).not.toHaveProperty(field);
    expect(() => chat({ messages: [system("Only instructions")] })).toThrow(bad("messages"));
  });

  it("continues visible bare-part history on 5.6 and retains separate typed instructions without accepting hidden-only prefills", () => {
    const send = content => translateRequest("openai", "claude", "claude-opus-5-6", { messages: [system([text("Base"), " ", text("Rules")]),
      user({ type: "input_text", text: "Question" }), assistant(content)] }, false, null, "anthropic");
    const out = send(text("The answer starts"));
    expect(out.system.map(part => part.text)).toEqual(["Base", " ", "Rules"]);
    expect(out.messages.map(m => m.role)).toEqual(["user", "assistant", "user"]);
    expect(out.messages[1].content[0].text).toBe("The answer starts");
    expect(out.messages[2].content[0].text).toMatch(/continue.*without repeating/i);
    expect(() => send({ type: "redacted_thinking", data: "secret" })).toThrow(bad("messages.2.role"));
  });
});
