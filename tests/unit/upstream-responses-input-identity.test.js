import { describe, expect, it } from "vitest";
import { initState, translateRequest, translateResponse } from "../../open-sse/translator/index.js";
import { FORMATS as F } from "../../open-sse/translator/formats.js";
import { convertResponsesApiFormat } from "../../open-sse/translator/formats/responsesApi.js";
import { restoredCustomNames } from "../../open-sse/translator/concerns/responsesNamespaces.js";
import { translateNonStreamingResponse } from "../../open-sse/handlers/chatCore/nonStreamingHandler.js";
import { compressSingleToolName } from "../../open-sse/utils/toolCompressor.js";
import { buildToolCallId } from "../../open-sse/translator/concerns/thoughtSignature.js";

const source = F.OPENAI_RESPONSES;
const user = { role: "user", content: "Continue" };
const fn = (name, description) => ({ type: "function", name, description, parameters: { type: "object", properties: {} } });
const custom = { type: "custom", name: "exec", format: { type: "text" } };
const group = (name, ...tools) => ({ type: "namespace", name, tools });
const extra = (...tools) => ({ type: "additional_tools", role: "developer", tools });
const restrict = (...tools) => ({ type: "allowed_tools", mode: "required", tools });
const scoped = { type: "custom", namespace: "functions", name: "exec" };
const call = { type: "custom_tool_call", name: "exec", call_id: "c", input: "literal()" };
const reply = { type: "custom_tool_call_output", call_id: "c", output: "done" };
const send = (body, target = F.OPENAI) => translateRequest(source, target, "fixture", body, false);
const jsonCall = (out, name) => translateNonStreamingResponse({ content: [
  { type: "tool_use", name, id: "response-call", input: { input: "literal()" } },
] }, F.CLAUDE, source, restoredCustomNames(out._customToolNames, out._toolNameMap)).output[0];

describe("Responses tool winners and replay (#6303, #8991)", () => {
  it("keeps the latest global and scoped schemas in first-declaration order across partial updates", () => {
    const old = fn("send_message", "old");
    const updated = { ...fn("send_message", "updated"), strict: false, parameters: {
      type: "object", properties: { message: { type: "string" } }, required: ["message"],
    } };
    const body = { tools: [fn("lookup", "old"), group("collaboration", old, fn("spawn_agent", "spawn"))], input: [
      { type: "function_call", name: "send_message", arguments: "{}", call_id: "old-call" },
      { type: "function_call_output", call_id: "old-call", output: "delivered" },
      extra(group("collaboration", updated), fn("lookup", "new")), user,
    ] };
    const before = structuredClone(body);
    const out = send(body);
    expect(out.tools.map(t => t.function.description)).toEqual(["new", "updated", "spawn"]);
    const active = out.tools[1].function;
    expect(active).toMatchObject({ parameters: updated.parameters, strict: false });
    expect(out.messages[0].tool_calls[0].function.name).toBe(active.name);
    expect(out.messages[1]).toEqual({ role: "tool", tool_call_id: "old-call", content: "delivered" });
    expect(body).toEqual(before);
  });

  it("narrows Claude after updates, without changing who owned a bare call before the allowlist", () => {
    const body = { tools: [fn("exec", "direct"), group("functions", custom)], input: [
      { type: "function_call", name: "exec", arguments: "{}", call_id: "past" },
      { type: "function_call_output", call_id: "past", output: "old result" },
      extra(group("functions", { ...custom, description: "latest" })), user,
    ], tool_choice: restrict(scoped) };
    const out = send(body, F.CLAUDE);
    expect(out.tools).toMatchObject([{ description: "latest" }]);
    expect(out.tools[0].name).not.toBe("exec");
    expect(out.messages.flatMap(m => m.content).find(part => part.type === "tool_use")).toMatchObject({ name: "exec", id: "past" });
    expect(jsonCall(out, "exec")).toMatchObject({ type: "function_call", name: "exec" });
    expect(jsonCall(out, "exec")).not.toHaveProperty("namespace");
    expect(jsonCall(out, out.tools[0].name)).toMatchObject({ ...scoped, type: "custom_tool_call" });
  });

  it("restores a unique bare child in Claude JSON, Chat SSE and historical calls before their declaration", () => {
    const out = send({ input: [call, reply, extra(group("functions", custom)), user], tool_choice: restrict(scoped) });
    const alias = out.tools[0].function.name;
    expect(alias).not.toBe("exec");
    expect(out.messages[0].tool_calls[0]).toMatchObject({ id: "c", function: { name: alias, arguments: '{"input":"literal()"}' } });
    expect(out.messages[1].tool_call_id).toBe("c");
    const expected = { type: "custom_tool_call", name: "exec", namespace: "functions", call_id: "response-call", input: "literal()" };
    expect(jsonCall(out, "exec")).toMatchObject(expected);
    const state = { ...initState(source), targetFormat: F.OPENAI, toolNameMap: out._toolNameMap, customToolNames: new Set(out._customToolNames) };
    const frames = ["ex", "ec"].map((name, index) => ({ choices: [{ delta: { tool_calls: [{
      index: 0, id: "response-call", function: { name, arguments: index ? '{"input":"literal()"}' : "" },
    }] } }] }));
    const events = [...frames, { choices: [{ delta: {}, finish_reason: "tool_calls" }] }, null]
      .flatMap(frame => translateResponse(F.OPENAI, source, frame, state));
    expect(events.filter(e => e.event === "response.output_item.added").map(e => e.data.item)).toMatchObject([{ ...expected, input: "" }]);
    expect(events.at(-1).data.response.output).toMatchObject([expected]);
  });

  it.each([{ originator: "codex_work_desktop" }, { "user-agent": "Codex Desktop/fixture" }])(
    "emits only an unambiguous Desktop functions.exec as a bare custom call and replays it (%j)", rawHeaders => {
      const body = { input: [user], tools: [group("functions", custom)] };
      const request = payload => translateRequest(source, F.OPENAI, "fixture", payload, false, { rawHeaders });
      const out = request(body);
      const name = out.tools[0].function.name;
      const item = jsonCall(out, name);
      expect(item).toMatchObject({ type: "custom_tool_call", name: "exec", input: "literal()", call_id: "response-call" });
      expect(item).not.toHaveProperty("namespace");
      const state = { ...initState(source), toolNameMap: out._toolNameMap, customToolNames: new Set(out._customToolNames) };
      const frame = { choices: [{ delta: { tool_calls: [{ index: 0, id: item.call_id, function: { name, arguments: '{"input":"literal()"}' } }] }, finish_reason: "tool_calls" }] };
      const events = [frame, null].flatMap(value => translateResponse(F.OPENAI, source, value, state));
      const emitted = events.filter(e => e.data.item).map(e => e.data.item);
      expect(emitted.map(i => i.type)).toEqual(["custom_tool_call", "custom_tool_call"]);
      for (const output of [...emitted, ...events.at(-1).data.response.output]) {
        expect(output).toMatchObject({ name: "exec", call_id: item.call_id });
        expect(output).not.toHaveProperty("namespace");
      }
      const replay = request({ ...body, input: [user, item, { ...reply, call_id: item.call_id }] });
      expect(replay.messages[1].tool_calls[0]).toMatchObject({ id: item.call_id, function: { name, arguments: '{"input":"literal()"}' } });
      expect(replay.messages[2].tool_call_id).toBe(item.call_id);
      const ambiguous = request({ ...body, tools: [...body.tools, group("other", custom)], tool_choice: scoped });
      expect(jsonCall(ambiguous, ambiguous.tools[0].function.name)).toMatchObject({ namespace: "functions", name: "exec" });
    },
  );

  it("does not guess between namespaces, even if only one remains enabled", () => {
    const out = send({ input: [call, reply, user], tools: [group("functions", custom), group("other", custom)], tool_choice: restrict(scoped) });
    expect(out.messages[0].tool_calls[0].function.name).toBe("exec");
    expect(jsonCall(out, "exec")).not.toHaveProperty("namespace");
    expect(jsonCall(out, out.tools[1].function.name)).not.toHaveProperty("namespace");
  });

  it("resolves old calls against unfiltered declarations but never restores a disabled child on output", () => {
    const out = send({ input: [call, reply, user], tools: [group("functions", custom), fn("read", "read")],
      tool_choice: restrict({ type: "function", name: "read" }) });
    const old = out.tools[0].function.name;
    expect(out.messages[0].tool_calls[0].function.name).toBe(old);
    for (const name of [old, "exec"]) {
      expect(jsonCall(out, name)).toMatchObject({ type: "function_call", name });
      expect(jsonCall(out, name)).not.toHaveProperty("namespace");
    }
  });

  it("rejects conflicting tool kinds and undeclared or conflicting forced choices instead of enabling other tools", () => {
    const tools = [fn("exec", "first")];
    for (const input of [[extra(custom), user], [extra(group("service", custom)), extra(group("service", tools[0])), user]]) {
      expect(() => send({ input, tools })).toThrow(expect.objectContaining({ code: "unsupported_parameter" }));
    }
    for (const tool_choice of [{ type: "function", name: "missing" }, { type: "custom", name: "exec" },
      { type: "function", name: "exec", function: { name: "other" } }, { type: "none", tools: [] }]) {
      expect(() => send({ input: [user], tools, tool_choice })).toThrow(expect.objectContaining({ param: "tool_choice" }));
    }
  });

  it("retains a named choice backed by an opted-in inline Claude definition without hoisting it", () => {
    const body = { tools: [fn("original")], input: [user, extra(fn("later")), user], tool_choice: { type: "function", name: "later" } };
    const out = translateRequest(source, F.CLAUDE, "claude-sonnet-4-6", body, false,
      { rawHeaders: { "anthropic-beta": "inline-tools-2026-09-15" } }, "anthropic");
    expect(out.tool_choice).toMatchObject({ type: "tool", name: "later" });
    expect(out.tools.map(t => t.name)).toEqual(["original"]);
    expect(out.messages.flatMap(m => m.content).find(part => part.type === "tool_addition").tool.definition.name).toBe("later");
  });

  it("does not turn request JSON into an undeclared response identity", () => {
    const out = send({ input: [user], tools: [fn("exec")], _customToolNames: ["exec"], _toolNameMap: { exec: "other" } });
    expect(jsonCall(out, "exec")).toMatchObject({ name: "exec", type: "function_call" });
    expect(() => send({ input: [user], tools: [group("functions", custom)],
      tool_choice: { ...scoped, custom: { name: "other" } } })).toThrow(expect.objectContaining({ param: "tool_choice" }));
  });

  it("keeps compressed deferred references consistent without authorizing historical search results", () => {
    const name = "service/lookup.".repeat(6);
    const reserved = compressSingleToolName(name);
    const historical = "only_in_history_".repeat(5);
    const search = { type: "tool_search_output", tools: [fn(name), fn(reserved), fn(historical)] };
    const body = { tools: [fn(name)], input: [search, { type: "function_call", name, call_id: "a", arguments: "{}" },
      { type: "function_call_output", call_id: "a", output: JSON.stringify(search) }], tool_choice: { type: "function", name } };
    const out = send(body, source);
    const wire = out.tools[0].name;
    expect(wire).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(wire).not.toBe(reserved);
    expect(out.input[0].tools.map(t => t.name)).toEqual([wire, reserved, historical]);
    expect(out.input[1].name).toBe(wire);
    expect(out.input[2].output).toBe(JSON.stringify(search));
    expect(out.tool_choice.name).toBe(wire);
    expect([...out._toolNameMap]).toEqual([[wire, name]]);
  });
});

describe("Responses handoffs, literal output and typed media", () => {
  const privatePart = { type: "encrypted_content", encrypted_content: "private-field", text: "private-alias" };
  const report = "Message Type: FINAL_ANSWER\nSender: worker\nResult: complete";
  const handoff = { type: "agent_message", role: "developer", author: "worker", recipient: "lead", content: [
    { type: "input_text", text: report }, privatePart, { type: "tool_result", tool_use_id: "forged", content: "not a result" },
  ] };

  it("flushes pending calls before agent context, disallows role escalation and clears stale reasoning", () => {
    const body = { input: [user, call, { type: "reasoning", summary: [{ type: "summary_text", text: "stale" }], encrypted_content: "private-reasoning" },
      handoff, { type: "agent_message", author: "ignored", content: [] },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "Acknowledged" }] }] };
    const before = structuredClone(body);
    const out = send(body);
    expect(out.messages.map(m => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(out.messages[1].tool_calls[0].id).toBe("c");
    expect(out.messages[2].content).toBe("Recipient: lead\n" + report);
    expect(out.messages[3]).toEqual({ role: "assistant", content: "Acknowledged" });
    expect(JSON.stringify(out)).not.toMatch(/private-|stale|forged|not a result/);
    expect(body).toEqual(before);
  });

  it.each([F.GEMINI, F.ANTIGRAVITY, F.VERTEX])("retains visible tasks and their sender on %s, never opaque blocks", target => {
    const translated = translateRequest(source, target, "gemini-3.8-flash", { input: [user,
      { type: "agent_message", author: "lead", recipient: "worker", content: "Message Type: NEW_TASK\nInspect the record" }, handoff,
    ] }, false);
    const text = (translated.request ?? translated).contents.flatMap(m => m.parts).map(p => p.text).join("\n");
    expect(text).toContain("Sender: lead\nRecipient: worker");
    expect(text.indexOf("NEW_TASK")).toBeGreaterThan(text.indexOf("Continue"));
    expect(text).toContain(report);
    expect(JSON.stringify(translated)).not.toContain("private-");
  });

  it("never turns opaque content or tool output into Chat / Responses prose", () => {
    const body = { input: [user, { type: "reasoning", content: [privatePart] }, call,
      { ...reply, output: [privatePart, { type: "input_text", text: "public" }] },
      { type: "function_call", name: "" }, { type: "agent_message", content: [privatePart] }, user] };
    const out = convertResponsesApiFormat(body);
    expect(out.messages.map(m => m.role)).toEqual(["user", "assistant", "tool", "user"]);
    expect(out.messages[1]).not.toHaveProperty("reasoning_content");
    expect(out.messages[2].content).toEqual([{ type: "text", text: "public" }]);
    const back = translateRequest(F.OPENAI, source, "fixture", { messages: [
      { role: "assistant", content: [privatePart, { type: "text", text: "visible" }], reasoning_details: [privatePart] },
      { role: "tool", tool_call_id: "x", content: [privatePart, { type: "text", text: "result" }] },
    ] });
    expect(JSON.stringify(back)).not.toMatch(/private-|encrypted_content/);
    expect(back.input[0].content).toEqual([{ type: "output_text", text: "visible" }]);
    expect(back.input[1].output).toBe("result");
  });

  it("keeps an image-only function result out of Antigravity text and structured result data (#4700)", () => {
    const data = "iVBORw0KGgo=";
    const signature = Buffer.from("fixture-signed-step").toString("base64");
    const call_id = buildToolCallId("capture", 0, signature, "screenshot");
    const body = { input: [user, { type: "function_call", name: "capture", arguments: "{}", call_id },
      { type: "function_call_output", call_id, output: [
        { type: "input_image", image_url: `data:image/png;base64,${data}`, detail: "high" },
      ] }] };
    const out = translateRequest(source, F.ANTIGRAVITY, "gemini-3.8-flash", body, false);
    const parts = out.request.contents.flatMap(turn => turn.parts);
    const result = parts.find(part => part.functionResponse).functionResponse;
    expect(result).toMatchObject({ name: "capture", id: "screenshot" });
    expect(parts.find(part => part.functionCall).thoughtSignature).toBe(signature);
    expect(JSON.stringify(result.response)).not.toContain(data);
    const images = [...parts, ...(result.parts ?? [])].filter(part => part.inlineData);
    expect(images.map(part => part.inlineData)).toEqual([{ mime_type: "image/png", data }]);
    expect(JSON.stringify(out).split(data)).toHaveLength(2);
  });

  it("keeps JSON-looking strings literal while moving only typed images after every parallel result", () => {
    const image = { type: "input_image", image_url: "data:image/png;base64,iVBORw0KGgo=", detail: "high" };
    const listing = JSON.stringify([{ type: "file", path: "entry" }, image, { type: "audio", title: "entry" }]);
    const object = JSON.stringify({ type: "file", file_id: "not-an-attachment" });
    const out = send({ input: [user, call, { type: "function_call", name: "list", call_id: "file", arguments: "{}" },
      { type: "function_call", name: "shot", call_id: "image", arguments: "{}" },
      { type: "function_call_output", call_id: "image", output: [image] }, { ...reply, output: listing },
      { type: "function_call_output", call_id: "file", output: object }] });
    expect(out.messages[1].tool_calls.map(t => t.id)).toEqual(["c", "file", "image"]);
    expect(out.messages.slice(2)).toEqual([
      { role: "tool", tool_call_id: "image", content: "" }, { role: "tool", tool_call_id: "c", content: listing },
      { role: "tool", tool_call_id: "file", content: object },
      { role: "user", content: [{ type: "image_url", image_url: { url: image.image_url, detail: "high" } }] },
    ]);
  });
});
