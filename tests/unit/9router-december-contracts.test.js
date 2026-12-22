import { describe, expect, it, vi } from "vitest";
import { createSSEStream } from "../../open-sse/utils/stream.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { normalizeKiroToolSpecs } from "../../open-sse/translator/concerns/kiroConversation.js";

vi.mock("@/lib/usageDb.js", () => ({ trackPendingRequest() {}, appendRequestLog: async () => {} }));

async function replay(events, format = FORMATS.OPENAI, mode = "passthrough") {
  const frames = events.map(row => "data: " + JSON.stringify(row) + "\n\n").join("") + "data: [DONE]\n\ndata: [DONE]\n\n";
  const transform = createSSEStream({ mode, targetFormat: format, sourceFormat: format, model: "fixture", body: {n: 2} });
  return new Response(new Response(frames).body.pipeThrough(transform)).text();
}

describe("9router stream regressions", () => {
  it.each([["stop","tool_calls"],["length","length"],["content_filter","content_filter"]])(
    "keeps a completed tool turn distinct from text (%s)", async (reason, expected) => {
      const raw = await replay([
        {choices: [{index: 0, delta: {content:"working"}}, {index:1, delta:{content:"text"}}]},
        {choices: [{index: 0, delta: {tool_calls:[{index:0,id:"call_0",type:"function",function:{name:"run",arguments:"{"}}]}}]},
        {choices: [{index: 0, delta: {tool_calls:[{index:0,function:{arguments:"}"}}]},finish_reason:reason},
          {index:1,delta:{},finish_reason:"stop"}]},
        {choices: [], usage:{prompt_tokens:7,completion_tokens:2,total_tokens:9}},
      ]);
      const choices = raw.split("\n").filter(line => line.startsWith("data: {"))
        .flatMap(line => JSON.parse(line.slice(6)).choices || []).filter(c => c.finish_reason);
      expect(choices.map(c => [c.index,c.finish_reason])).toEqual([[0,expected],[1,"stop"]]);
      expect(raw.match(/data: \[DONE\]/g)).toHaveLength(1);
      expect(raw).toContain('"total_tokens":9');
    });
  it("does not invent a second failure after response.incomplete (#6134)", async () => {
    const raw = await replay([{ type:"response.incomplete",response:{id:"r",object:"response",status:"incomplete",
      incomplete_details:{reason:"max_output_tokens"},output:[]} }], FORMATS.OPENAI_RESPONSES,"translate");
    expect(raw).toContain('"response.incomplete"');
    expect(raw).not.toContain("response.failed");
    expect(raw).not.toContain("stream_disconnected");
    expect(raw.match(/data: \[DONE\]/g)).toHaveLength(1);
  });
});

it("preserves Kiro property names that are schema keywords at any depth (#6133)", () => {
  const names = ["title","default","additionalProperties","$ref","examples","__proto__","properties"];
  const properties = Object.fromEntries(names.map(name => [name,{type:"string",title:"removed"}]));
  const input_schema = {type:"object", additionalProperties:false, required:names, properties:{
    ...properties, nested:{type:"array",items:{type:"object",properties,additionalProperties:false}},
  }};
  const {specs} = normalizeKiroToolSpecs([{name:"test",input_schema}]);
  const json = specs[0].toolSpecification.inputSchema.json;
  expect(json.required).toEqual(names);
  expect(json).not.toHaveProperty("additionalProperties");
  for (const name of names) {
    expect(json.properties[name]).toEqual({type:"string"});
    expect(json.properties.nested.items.properties[name]).toEqual({type:"string"});
  }
  expect(input_schema.additionalProperties).toBe(false);
});
