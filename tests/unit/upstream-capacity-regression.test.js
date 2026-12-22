import { describe, expect, it } from "vitest";
import "../translator/registerAll.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { stripHistoryForContext, augmentModelsWithCapacityAdapter } from "../../open-sse/services/capacityAdapter.js";

describe("December upstream translation regressions", () => {
  it.each(["DeepSeek V4.1 Flash 1214", "DeepSeek_V4_1_Flash", "DeepSeek-v41-Flash"])("preserves vision for %s", model => {
    const selected = ["Blablador/" + model];
    const capacityAdapter = { vision: { enabled: true, models: ["anthropic/claude-opus-5-5"] } };
    expect(getCapabilitiesForModel("Blablador", model).vision).toBe(true);
    expect(augmentModelsWithCapacityAdapter(selected, ["vision"], { capacityAdapter })).toBe(selected);
  });
  it("does not infer vision for a different model number", () => {
    expect(getCapabilitiesForModel("fixture", "deepseek-v410").vision).not.toBe(true);
  });
  it.each([["openai","max_tokens"],["openai-responses","max_output_tokens"]])("honors the advertised output cap through %s", (format, field) => {
    const translate = (n, maxOutput) => translateRequest("claude", format, "fixture", {
      max_tokens: n, messages:[{role:"user",content:"test"}],
    }, false, null, "fixture", null, [], null, null, { maxOutput });
    expect(translate(128000, 270000)[field]).toBe(128000);
    expect(translate(128000, 70000)[field]).toBe(70000);
    expect(translate(128000, null)[field]).toBe(128000);
    expect(() => translate(0, 70000)).toThrow();
  });

  const user = {role:"user",content:"start"};
  const previous = { role:"assistant",content:"old".repeat(1200) };
  it("preserves an entire long history when the text fits, including large media", () => {
    const body = {messages:[...Array(32).fill([user,{role:"assistant",content:"ok"}]).flat(),
      {role:"user",content:[{type:"image_url",image_url:{url:"data:image/png;base64," + "A".repeat(150000)}}]}]};
    expect(stripHistoryForContext(body, 10000)).toBe(body);
  });
  it.each([
    ["messages", [{role:"assistant",tool_calls:[{id:"a"},{id:"b"}]}, {role:"tool",tool_call_id:"b",content:"two"}, {role:"tool",tool_call_id:"a",content:"one"}]],
    ["messages", [{role:"assistant",content:[{type:"tool_use",id:"a",name:"call",input:{}}]}, {role:"user",content:[{type:"tool_result",tool_use_id:"a",content:"ok"}]}]],
    ["input", [{type:"reasoning",summary:[]},{type:"custom_tool_call",name:"x",call_id:"id",input:"go"}, {type:"custom_tool_call_output",call_id:"id",output:"result"}]],
    ["contents", [{role:"model",parts:[{functionCall:{name:"x",args:{}}}]}, {role:"user",parts:[{functionResponse:{name:"x",response:{ok:true}}}]}]],
  ])("retains the trailing exchange on %s when older messages are dropped", (key, exchange) => {
    const system = {role:"developer",content:"obey"};
    const history = [user,previous,system,...exchange,user];
    const before = structuredClone(history);
    const reduced = stripHistoryForContext({[key]:history}, 400)[key];
    expect(reduced).toEqual([user,system,...exchange,user]);
    expect(history).toEqual(before);
  });
  it("drops both halves of an old call straddling the head boundary", () => {
    const call = {role:"assistant",tool_calls:[{id:"a"}]};
    const output = {role:"tool",tool_call_id:"a",content:"X".repeat(3000)};
    const body = {messages:[...Array(5).fill(user),call,output,previous,user]};
    const result = stripHistoryForContext(body, 400).messages;
    expect(result).not.toContain(call);
    expect(result).not.toContain(output);
    expect(result.at(-1)).toBe(user);
  });
});

it("marks explicit error status on Zed Claude tool results", () => {
  const out = translateRequest("openai","claude","fixture",{ messages:[
    {role:"user",content:"start"},
    {role:"assistant",tool_calls:[{id:"tool_a",type:"function",function:{name:"read",arguments:"{}"}}]},
    {role:"tool",tool_call_id:"tool_a",content:"failed",status:"error"},
  ]},false,null,"zed");
  const result = out.messages.flatMap(m=>m.content).find(block => block?.type==="tool_result");
  expect(result).toMatchObject({is_error:true});
});

it("retains Gemini parallel results and follow-up text across the Chat pivot", () => {
  const calls = ["a", "b"].map(id => ({functionCall:{id,name:"read",args:{id}}}));
  const results = ["b", "a"].map(id => ({functionResponse:{id,name:"read",response:{result:id}}}));
  const out = translateRequest("gemini","openai","fixture",{ contents:[
    {role:"model",parts:calls},
    {role:"user",parts:[...results,{text:"continue"}]},
  ]},false,null,"fixture");
  expect(out.messages.map(m=>m.role)).toEqual(["assistant","tool","tool","user"]);
  const ids = out.messages[0].tool_calls.map(tc => tc.id);
  expect(out.messages.slice(1,3).map(msg=>msg.tool_call_id)).toEqual(ids.reverse());
  expect(out.messages.at(-1).content).toBe("continue");
});
