import { describe, expect, it } from "vitest";
import { CodexExecutor } from "../../open-sse/executors/codex.js";
import codex from "../../open-sse/providers/registry/codex.js";
import { CODEX_CLI_VERSION } from "../../open-sse/config/clientVersions.js";
import { CODEX_DEFAULT_INSTRUCTIONS, CODEX_SHORT_INSTRUCTIONS } from "../../open-sse/config/codexInstructions.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { getReviewedModelMetadata } from "../../open-sse/providers/metadata/reviewed.js";
import { getPricingForModel } from "../../open-sse/providers/pricing.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import "../translator/registerAll.js";

describe("Codex CLI protocol and registry alignment", () => {
  it("builds compliant headers with session-id, version, and originator", () => {
    const ex = new CodexExecutor();
    const headers = ex.buildHeaders({
      connectionId: "conn_1",
      providerSpecificData: { chatgptAccountId: "acct_456" },
    }, true, null, null, { prompt_cache_key: "ses_test_123" });

    expect(headers["session-id"]).toBe("ses_test_123");
    expect(headers["version"]).toBe(CODEX_CLI_VERSION);
    expect(headers["originator"]).toBe("codex_cli_rs");
    expect(headers["ChatGPT-Account-ID"]).toBe("acct_456");
  });

  it("includes flagship GPT-6 models in Codex registry", () => {
    const ids = codex.models.map((m) => m.id);
    expect(ids).toContain("gpt-6-astra");
    expect(ids).toContain("gpt-6.1-sol");
    expect(ids).toContain("gpt-6-sol");
    expect(ids).toContain("gpt-6-luna");
    expect(ids).toContain("gpt-image-2");
  });

  it("supports full reasoning effort options including minimal, xhigh, max, and ultra", () => {
    expect(codex.thinkingConfig.options).toEqual(
      expect.arrayContaining(["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"])
    );
  });

  it("preserves explicit assistant phases when replaying native Codex history", () => {
    const executor = new CodexExecutor();
    const model = "gpt-6.2-sol";
    const input = ["commentary", "partial_answer", "final_answer", null].map((phase, index) => ({
      type: "message", role: "assistant", id: `msg_${index}`,
      content: [{ type: "output_text", text: `prior output ${index}` }],
      ...(phase ? { phase } : {}),
    }));

    const wire = executor.transformRequest(model, { model, input }, true, {});
    expect(wire.input.map(item => item.phase)).toEqual(["commentary", "partial_answer", "final_answer", undefined]);
    expect(wire.input.every(item => !Object.hasOwn(item, "id"))).toBe(true);
  });

  it("keeps explicit interleaved Chat tool results without fabricating an earlier reply", () => {
    const model = "gpt-6.2-sol";
    const caller = { model, messages: [
      { role: "user", content: "Call the fixture tool" },
      { role: "assistant", tool_calls: [
        { id: "call_first", type: "function", function: { name: "read_status", arguments: "{}" } },
        { id: "call_second", type: "function", function: { name: "read_count", arguments: "{}" } },
      ] },
      { role: "tool", tool_call_id: "call_second", content: "7" },
      { role: "user", content: "Keep working until it finishes" },
      { role: "tool", tool_call_id: "call_first", content: "ready" },
    ] };
    const converted = translateRequest(FORMATS.OPENAI, FORMATS.OPENAI_RESPONSES, model, caller, true, {}, "codex");
    const wire = new CodexExecutor().transformRequest(model, converted, true, {});
    expect(wire.input.map(item => item.type)).toEqual([
      "message", "function_call", "function_call", "function_call_output", "message", "function_call_output",
    ]);
    expect(wire.input.filter(item => item.type === "function_call_output")).toEqual([
      { type: "function_call_output", call_id: "call_second", output: "7" },
      { type: "function_call_output", call_id: "call_first", output: "ready" },
    ]);
    expect(wire.input[4].content).toEqual([{ type: "input_text", text: "Keep working until it finishes" }]);
  });

  it.each([
    ["gpt-6.2-sol", 500000, { input: 50, cached: 2.5, output: 250 }],
    ["gpt-6.2-astra", 272000, { input: 200, cached: 10, output: 1000 }],
  ])("routes %s through Responses with the Codex effort and credit contract", (model, cliDefaultContext, credits) => {
    const executor = new CodexExecutor();
    const efforts = ["low", "medium", "high", "xhigh", "max"];
    expect(codex.models).toContainEqual(expect.objectContaining({ id: model }));
    expect(executor.buildUrl(model, true)).toBe("https://chatgpt.com/backend-api/codex/responses");
    expect(getCapabilitiesForModel("cx", model)).toMatchObject({
      contextWindow: 1050000, maxInput: 922000, maxOutput: 128000, vision: true, pdf: false,
      thinkingEfforts: efforts, thinkingCanDisable: false,
    });
    const metadata = getReviewedModelMetadata("cx", model);
    expect(metadata.limits).toMatchObject({ cliDefaultContext, cliMaxContext: 872000, cliMinimumVersion: "0.166.0", cliDefaultReasoningEffort: "low", authenticatedRouteVerified: false });
    expect(metadata.limits).toMatchObject({
      scope: "public-model-specification-reference",
      codexDocumentedContextWindow: 1000000,
      tokenLimitsReference: { source: "https://models.dev/api.json", provider: "openai", model },
      apiContextWindow: 1050000, apiMaxInput: 922000, apiMaxOutput: 128000,
    });
    expect(metadata.limits.unverifiedCapabilityFields ?? []).toEqual([]);
    expect(metadata.billing.planPricing).toMatchObject({ ...credits, currency: "credits", separateCacheWriteCharge: false });
    expect(getPricingForModel("cx", model)).toMatchObject({ input: null, output: null, cached: null });

    const wire = executor.transformRequest(model, {
      model, input: "Reply briefly.", prompt_cache_key: "caller-cache-key", prompt_cache_options: { ttl: "30m" },
    }, true, {});
    expect(wire).toMatchObject({
      model, stream: true, store: false, prompt_cache_key: "caller-cache-key", prompt_cache_options: { ttl: "30m" },
      reasoning: { effort: "low" }, include: ["reasoning.encrypted_content"],
    });
    expect(wire.reasoning).not.toHaveProperty("summary");
    expect(executor.transformRequest(model, {
      model, input: "Reply.", reasoning: { effort: "max", summary: "detailed", context: "all_turns" },
    }, true, {}).reasoning).toEqual({ effort: "max", summary: "detailed", context: "all_turns" });
    for (const effort of ["none", "minimal", "ultra"]) {
      expect(() => executor.transformRequest(model, { model, input: "Reply.", reasoning: { effort } }, true, {})).toThrow();
    }
  });

  it("moves caller system instructions into a leading developer item for prefix caching (decolua/9router#6124)", () => {
    const executor = new CodexExecutor();
    const model = "gpt-6.1-sol";
    const systemPrompt = "You are a meticulous agent. ".repeat(50);
    const wire = executor.transformRequest(model, {
      model,
      instructions: systemPrompt,
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "Continue" }] }],
    }, true, {});
    expect(wire.input[0]).toEqual({
      type: "message", role: "developer",
      content: [{ type: "input_text", text: systemPrompt }],
    });
    expect(wire.input[1].role).toBe("user");
    expect(wire.instructions).toBe(CODEX_SHORT_INSTRUCTIONS);
  });

  it("keeps default-instructions and compact shapes unchanged", () => {
    const executor = new CodexExecutor();
    const model = "gpt-6.1-sol";
    const userItem = { type: "message", role: "user", content: [{ type: "input_text", text: "Continue" }] };

    const noCaller = executor.transformRequest(model, { model, input: [structuredClone(userItem)] }, true, {});
    expect(noCaller.instructions).toBe(CODEX_DEFAULT_INSTRUCTIONS);
    expect(noCaller.input).toHaveLength(1);

    const alreadyDefault = executor.transformRequest(model, {
      model, instructions: CODEX_DEFAULT_INSTRUCTIONS, input: [structuredClone(userItem)],
    }, true, {});
    expect(alreadyDefault.instructions).toBe(CODEX_DEFAULT_INSTRUCTIONS);
    expect(alreadyDefault.input).toHaveLength(1);

    const compact = executor.transformRequest(model, {
      model, _compact: true, instructions: "Caller system prompt",
      input: [structuredClone(userItem)],
    }, true, {});
    expect(compact.instructions).toBe("Caller system prompt");
    expect(compact.input).toHaveLength(1);
    expect(compact).not.toHaveProperty("_compact");
  });
});
