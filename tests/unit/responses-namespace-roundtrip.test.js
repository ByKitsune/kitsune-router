import { describe, expect, it } from "vitest";
import "../translator/registerAll.js";
import { initState, translateRequest, translateResponse } from "../../open-sse/translator/index.js";
import { translateNonStreamingResponse } from "../../open-sse/handlers/chatCore/nonStreamingHandler.js";
import { restoredCustomNames } from "../../open-sse/translator/concerns/responsesNamespaces.js";

const responses = "openai-responses";
const base = {type:"function", name:"run", parameters:{type:"object",properties:{}}};
const user = {role:"user",content:"please run"};
const custom = {type:"custom", name:"run", format:{type:"text"}};
const group = (name, ...tools) => ({type:"namespace", name, tools});
const source = {tools:[base, group("a",base)], input:[{type:"additional_tools",tools:[group("b",custom)]},user]};
const translate = (body, format = "openai") => translateRequest(responses,format,"fixture",body,false);
const names = out => out.tools.map(t=>t.function.name);
const tool = (name, args) => ({id:"call1",index:0,type:"function",function:{name,arguments:args}});
const json = (out, name, args) => translateNonStreamingResponse({ choices:[{message:{tool_calls:[tool(name,args)]}}] }, "openai", responses,
  restoredCustomNames(out._customToolNames, out._toolNameMap)).output[0];
describe("Responses scoped function and freeform tool round trips", () => {
  it("separates plain and scoped names across initial and incremental declarations", () => {
    const before = structuredClone(source);
    const out = translate(source);
    const [plain,a,b] = names(out);
    expect(new Set([plain,a,b]).size).toBe(3);
    expect(json(out,plain,"{}")).not.toHaveProperty("namespace");
    expect(json(out,a,"{}")).toMatchObject({name:"run",namespace:"a",type:"function_call",call_id:"call1"});
    expect(json(out,b,'{"input":"raw value"}')).toMatchObject({name:"run",namespace:"b",type:"custom_tool_call",input:"raw value"});
    expect(json(translate({input:[user]}),a,"{}")).not.toHaveProperty("namespace");
    expect(source).toEqual(before);
  });
  it("uses safe, stable, collision-free names", () => {
    const body = {input:[user],tools:[group("long.service_name界".repeat(30),base),group("b",custom)]};
    const first = names(translate(body))[0];
    expect(first).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    expect(names(translate(body))[0]).toBe(first);
    const clash = translate({...body,tools:[...body.tools,{...base,name:first}]});
    expect(new Set(names(clash)).size).toBe(3);
    expect(json(clash,first,"{}")).not.toHaveProperty("namespace");
  });
  it("matches explicit choices and old calls despite out-of-order declarations", () => {
    const out = translate({...source,tool_choice:{type:"custom",name:"run",namespace:"b"},input:[
      {type:"custom_tool_call",name:"run",namespace:"b",input:"command",call_id:"call1"},
      {type:"custom_tool_call_output",call_id:"call1",output:"ok"},...source.input]});
    const name = names(out)[2];
    expect(out.messages[0].tool_calls[0].function.name).toBe(name);
    expect(out.messages[1].tool_call_id).toBe("call1");
    expect(out.tool_choice).toMatchObject({type:"function",function:{name}});
  });
  it.each(["openai","claude","gemini"])("rejects invalid scopes locally for %s", format => {
    expect(() => translate({...source, tools:[group("a",base,custom)]},format)).toThrow(expect.objectContaining({code:"unsupported_parameter"}));
    expect(() => translate({...source, tool_choice:{type:"function", name:"run",namespace:"b"}},format)).toThrow(expect.objectContaining({param:"tool_choice"}));
  });
  it.each(["claude","gemini"])("restores %s responses to a custom tool", format => {
    const out = translate({tools:[group("b",custom)],input:[user]},format);
    const name = format === "claude" ? out.tools[0].name : out.tools[0].functionDeclarations[0].name;
    const wire = format === "claude" ? {content:[{type:"tool_use",id:"id",name,input:{input:"abc"}}]}
      : {candidates:[{content:{parts:[{functionCall:{name,id:"id",args:{input:"abc"}}}]}}]};
    const response = translateNonStreamingResponse(wire,format,responses,restoredCustomNames(out._customToolNames,out._toolNameMap));
    expect(response.output[0]).toMatchObject({type:"custom_tool_call",name:"run",namespace:"b",input:"abc"});
  });
  it.each(["function","custom"])("restores fragmented %s envelope in each event", type => {
    const out = translate(source);
    const name = names(out)[type === "function" ? 1:2];
    const raw = JSON.stringify({namespace:"do-not-touch",name});
    const args = type === "function" ? raw : JSON.stringify({input:raw});
    const state = {...initState(responses),toolNameMap:out._toolNameMap,customToolNames:new Set(out._customToolNames)};
    const frames = [tool(name.slice(0,4),""),tool(name.slice(4),args.slice(0,4)),tool("",args.slice(4))]
      .map(t=>({choices:[{delta:{tool_calls:[t]}}]}));
    const events = [...frames,{choices:[{delta:{},finish_reason:"tool_calls"}]},null].flatMap(chunk=>translateResponse("openai",responses,chunk,state));
    const identity = {name:"run",namespace:type === "function" ? "a":"b",call_id:"call1"};
    expect(events.find(e=>e.event==="response.output_item.added").data.item).toMatchObject(identity);
    const completed = events.find(e=>e.event==="response.output_item.done").data.item;
    expect(completed).toMatchObject({...identity,...(type==="function"?{arguments:raw}:{input:raw})});
    expect(events.at(-1).data.response.output).toEqual([completed]);
  });
});
