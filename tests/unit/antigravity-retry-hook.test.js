// Guards D3: antigravity 429/503 retry merged into base via computeRetryDelay hook.
import { describe, it, expect } from "vitest";
import { AntigravityExecutor } from "../../open-sse/executors/antigravity.js";
import { DEFER_RETRY_TO_ROUTER } from "../../open-sse/executors/base.js";
import { MAX_UPSTREAM_ERROR_BYTES } from "../../open-sse/utils/error.js";

const MAX = 10000;
function res(status, headers = {}, body = null) {
  return body == null ? new Response(null, { status, headers }) : Response.json(body, { status, headers });
}

describe("antigravity computeRetryDelay hook (D3)", () => {
  const ag = new AntigravityExecutor();

  it("uses Retry-After header (seconds → ms) when within cap", async () => {
    expect(await ag.computeRetryDelay(res(429, { "retry-after": "5" }), 1)).toBe(5000);
  });

  it("returns the provider response when Retry-After exceeds the in-executor cap", async () => {
    expect(await ag.computeRetryDelay(res(429, { "retry-after": "60" }), 1)).toBe(DEFER_RETRY_TO_ROUTER);
  });

  it("parses retry time from error body when no header", async () => {
    const r = res(429, {}, { error: { message: "quota will reset after 3s" } });
    expect(await ag.computeRetryDelay(r, 1)).toBe(3000);
  });

  it.each([[429, "RESOURCE_EXHAUSTED"], [503, "UNAVAILABLE"]])("honors a typed snake_case delay on HTTP %i before unstructured prose", async (status, reason) => {
    const make = retry_delay => res(status, {}, { error: { code: status, status: reason, message: "quota will reset after 1s", details: [
      { "@type": "type.googleapis.com/google.rpc.RetryInfo", retry_delay },
    ] } });
    const upstream = make("3.500000001s");
    expect(await ag.computeRetryDelay(upstream, 1)).toBe(3501);
    expect((await upstream.json()).error.details[0]).toMatchObject({ retry_delay: "3.500000001s" });
    expect(await ag.computeRetryDelay(make("37s"), 1)).toBe(DEFER_RETRY_TO_ROUTER);
  });

  it("vetoes another same-URL retry when the inspection would exceed its byte budget", async () => {
    const upstream = new Response("x".repeat(MAX_UPSTREAM_ERROR_BYTES + 1), { status: 429 });
    expect(await ag.computeRetryDelay(upstream, 1)).toBe(false);
    expect((await upstream.text()).length).toBe(MAX_UPSTREAM_ERROR_BYTES + 1);
  });

  it("exponential backoff for 429 when no retry info", async () => {
    expect(await ag.computeRetryDelay(res(429), 1)).toBe(Math.min(1000 * 2 ** 1, MAX));
    expect(await ag.computeRetryDelay(res(429), 3)).toBe(Math.min(1000 * 2 ** 3, MAX));
  });

  it("503 without retry info → transient backoff", async () => {
    expect(await ag.computeRetryDelay(res(503), 1)).toBe(2000);
  });

  it("retries Antigravity agent terminated body even when status is not 429", async () => {
    const r = res(500, {}, { error: { message: "Agent execution terminated due to error" } });
    expect(await ag.computeRetryDelay(r, 1)).toBe(2000);
  });

  it("retries high traffic body", async () => {
    const r = res(500, {}, { error: { message: "Our servers are experiencing high traffic" } });
    expect(await ag.computeRetryDelay(r, 2)).toBe(4000);
  });

  it("does not retry non-transient 400 errors", async () => {
    const r = res(400, {}, { error: { message: "Invalid request" } });
    expect(await ag.computeRetryDelay(r, 1)).toBe(false);
  });

  it("deduplicates identical tool declarations", () => {
    const out = ag.transformRequest("claude-opus-4-6-thinking", {
      request: {
        contents: [{ role: "user", parts: [{ text: "hi" }] }],
        tools: [{ functionDeclarations: [
          { name: "read/file", parameters: { type: "object", properties: {} } },
          { name: "read/file", parameters: { type: "object", properties: {} } },
        ] }],
      },
    }, true, { projectId: "project-1", connectionId: "conn-1" });

    expect(out.request.tools[0].functionDeclarations.map(fn => fn.name)).toEqual(["read_file"]);
  });

  it("rejects ambiguous function names and never invents mandatory tool arguments", () => {
    const make = names => ag.transformRequest("claude-opus-4-6-thinking", {
      request:{contents:[{role:"user",parts:[{text:"hi"}]}],tools:[{functionDeclarations:names.map(name=>({name}))}]}
    },true,{projectId:"project-1",connectionId:"conn-1"});
    expect(()=>make(["read/file","read file"])).toThrow("Ambiguous Google function declarations");
    const declarations=make(["now"]).request.tools.flatMap(group=>group.functionDeclarations);
    expect(declarations).toEqual([{name:"now",parameters:{type:"object",properties:{}}}]);
  });

  it("caps oversized output while retaining native request correlation", () => {
    const out = ag.transformRequest("claude-opus-4-6-thinking", {
      request: {
        contents: [
          { role: "user", parts: [{ text: "hi" }] },
          { role: "model", parts: [{ text: "hello" }] },
        ],
        generationConfig: { maxOutputTokens: 90000 },
        sessionId: "-3750763034362895579",
      },
    }, true, { projectId: "project-1", connectionId: "conn-1" });

    expect(out.requestId).toMatch(/^agent\/[0-9a-f-]{36}\/\d{13}\/[0-9a-f-]{36}\/\d+$/);
    expect(out.request.generationConfig.maxOutputTokens).toBe(65536);
  });
});

it("never changes the Code Assist host after a rejection", () => {
  const client=new AntigravityExecutor();
  for (const status of [401,403,429]) expect(client.shouldRetry(status,0)).toBe(false);
});
