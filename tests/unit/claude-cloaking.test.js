import { describe, it, expect } from "vitest";
import { translateRequest } from "../../open-sse/translator/index.js";
import { decloakStreamChunk, decloakToolNames } from "../../open-sse/utils/claudeCloaking.js";
import { MAX_TOOL_NAME_LENGTH, compressSingleToolName } from "../../open-sse/utils/toolCompressor.js";

const model = "claude-sonnet-4-6";
const prepare = body => translateRequest("claude", "claude", model, body, false, { accessToken: "sk-ant-oat-fixture" }, "claude");
const definition = name => ({ name, input_schema: { type: "object", properties: {} } });
const call = (id, name) => ({ type: "tool_use", id, name, input: {} });
const start = name => ({ type: "content_block_start", index: 1, content_block: call("toolu_01abc", name) });

describe("Claude OAuth respects client tool identities", () => {
  it("keeps caller tools, historical calls, built-ins and a forced choice exact without adding tools", () => {
    const names = ["mcp_filesystem_read", "mcp__filesystem_read", "mcp", "lookup", "lookup_ide", "x".repeat(MAX_TOOL_NAME_LENGTH)];
    const history = [...names, "historic"].map((name, index) => call(`call_${index}`, name));
    const builtIn = { type: "web_search_20250305", name: "web_search" };
    const serverCall = { type: "server_tool_use", id: "srvtoolu_one", name: "web_search", input: {} };
    const source = {
      model, tools: [...names.map(definition), builtIn], tool_choice: { type: "tool", name: names[0] },
      messages: [
        { role: "user", content: "Check results" },
        { role: "assistant", content: [serverCall, ...history] },
        { role: "user", content: history.map(({ id }) => ({ type: "tool_result", tool_use_id: id, content: id })) },
      ],
    };
    const before = structuredClone(source);
    const wire = prepare(source);
    expect(wire.tools.map(tool => tool.name)).toEqual([...names, builtIn.name]);
    expect(wire.tool_choice).toEqual(source.tool_choice);
    expect(wire.messages[1].content.map(block => block.name)).toEqual([builtIn.name, ...names, "historic"]);
    expect(wire.messages[2].content.map(block => block.tool_use_id)).toEqual(history.map(block => block.id));
    expect(wire._toolNameMap).toBeUndefined();
    expect(source).toEqual(before);
  });

  it("compresses only an overlong name and reserves a historical call's spelling for JSON and SSE", () => {
    const name = "mcp_lookup_record_".repeat(6);
    const reserved = compressSingleToolName(name);
    const source = {
      model, tools: [definition(name), definition("lookup")], tool_choice: { type: "tool", name },
      messages: [{ role: "assistant", content: [call("current", name), call("historical", reserved)] },
        { role: "user", content: ["current", "historical"].map(id => ({ type: "tool_result", tool_use_id: id, content: "OK" })) }],
    };
    const before = structuredClone(source);
    const wire = prepare(source);
    const alias = wire.tools[0].name;
    expect(alias).not.toBe(reserved);
    expect(alias.length).toBeLessThanOrEqual(MAX_TOOL_NAME_LENGTH);
    expect(wire.tool_choice.name).toBe(alias);
    expect(wire.messages[0].content.map(block => block.name)).toEqual([alias, reserved]);
    expect([...wire._toolNameMap]).toEqual([[alias, name]]);
    const response = { content: wire.messages[0].content };
    expect(decloakToolNames(response, wire._toolNameMap).content.map(block => block.name)).toEqual([name, reserved]);
    const event = start(alias);
    expect(decloakStreamChunk(event, wire._toolNameMap).content_block.name).toBe(name);
    expect(event.content_block.name).toBe(alias);
    expect(decloakStreamChunk(start(reserved), wire._toolNameMap).content_block.name).toBe(reserved);
    expect(source).toEqual(before);
  });

  it("never rewrites argument fragments or unrelated events from an alias map", () => {
    const map = new Map([["wireAlias", "original"]]);
    const text = { type: "content_block_start", index: 0, content_block: { type: "text", text: "wireAlias" } };
    const delta = { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"name":"wireAlias"}' } };
    for (const event of [text, delta, start("other"), null]) expect(decloakStreamChunk(event, map)).toBe(event);
    const unrelated = start("wireAlias");
    expect(decloakStreamChunk(unrelated, null)).toBe(unrelated);
  });
});
