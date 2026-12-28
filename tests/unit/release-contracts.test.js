import { describe, expect, it } from "vitest";
import published from "../../open-sse/config/clientReleases.json";
import { toOpenAIFinish } from "../../open-sse/translator/concerns/finishReason.js";
import { parseUpstreamError } from "../../open-sse/utils/error.js";
import { UPSTREAM_ACCOUNT_POLICY_DENIED } from "../../open-sse/config/errorConfig.js";

describe("Publisher inventory and response contracts", () => {
  it.each(["gemini-cli", "opencode", "zed", "openclaw"])("links %s to its recorded publisher version", key => {
    expect(published[key].source).toContain(published[key].version);
  });
  it("does not report an unsatisfied structured output as successful",()=>{
    expect(toOpenAIFinish("schema_enforcement_failed","claude")).toBe("schema_enforcement_failed");
    expect(toOpenAIFinish("model_context_window_exceeded","claude")).toBe("length");
  });
  it.each(["antigravity","gemini-cli"])("keeps %s policy denial terminal even with Retry-After",async provider=>{
    const body={error:{code:403,status:"PERMISSION_DENIED",message:"sensitive denial",
      details:[{"@type":"type.googleapis.com/google.rpc.ErrorInfo",reason:"VALIDATION_REQUIRED",domain:"cloudcode-pa.googleapis.com",
        metadata:{validationUrl:"https://example.invalid/private"}}]}};
    const parsed=await parseUpstreamError(Response.json(body,{status:403,headers:{"retry-after":"10"}}),{provider});
    expect(parsed).toMatchObject({statusCode:403,code:UPSTREAM_ACCOUNT_POLICY_DENIED});
    expect(parsed.resetsAtMs).toBeUndefined();
    expect(JSON.stringify(parsed)).not.toMatch(/sensitive|private/);
  });
});

it("scopes Voyage's model header to each wire body", async()=>{
  const {default: adapter}=await import("../../open-sse/handlers/embeddingProviders/openai.js");
  const client=adapter("voyage-ai");
  for (const model of ["voyage-4-large","voyage-code-3"]) {
    const headers=client.buildHeaders({apiKey:"fixture"},{model});
    expect(headers["X-Voyage-Model"]).toBe(client.buildBody(model,{input:"text"}).model);
  }
  expect(()=>client.buildHeaders({apiKey:"fixture"},{model:"broken\nvalue"})).toThrow();
  expect(adapter("openai").buildHeaders({apiKey:"fixture"},{model:"x"})).not.toHaveProperty("X-Voyage-Model");
});
