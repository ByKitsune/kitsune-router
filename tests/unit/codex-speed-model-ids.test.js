import { describe, expect, it } from "vitest";
import { getProviderModels, getModelUpstreamId } from "../../open-sse/config/providerModels.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { getModelImpliedServiceTier, prepareServiceTierRequest } from "../../open-sse/providers/serviceTiers.js";
import { CodexExecutor } from "../../open-sse/executors/codex.js";
import { parseCodexModels } from "../../open-sse/services/codexModels.js";

// Speed-variant IDs follow the OpenCode/models.dev mode synthesis: the public
// ID selects the tier (`-fast` => priority, `-ultrafast` => ultrafast) while
// the wire model ID stays the base model. Eligibility is inherited from the
// base model, so gpt-6.3-astra-ultrafast is rejected even though the suffix
// is understood.
const FAST_IDS = [
  "gpt-6-astra-fast", "gpt-6.3-astra-fast", "gpt-6.2-sol-fast", "gpt-6.2-astra-fast",
  "gpt-6.1-sol-fast", "gpt-6.1-terra-fast", "gpt-6-sol-fast", "gpt-6-luna-fast",
  "gpt-5.6-sol-fast", "gpt-5.6-terra-fast", "gpt-5.6-luna-fast",
  "gpt-5.5-fast", "gpt-5.4-fast", "gpt-5.4-mini-fast",
];
const ULTRAFAST_IDS = ["gpt-6-astra-ultrafast", "gpt-6.2-sol-ultrafast", "gpt-6.2-astra-ultrafast", "gpt-6.1-sol-ultrafast"];

describe("Codex speed-variant model IDs", () => {
  it("registers Fast and Ultrafast IDs wired to their base upstream models", () => {
    const rows = getProviderModels("cx");
    for (const id of [...FAST_IDS, ...ULTRAFAST_IDS]) {
      const row = rows.find(model => model.id === id);
      expect(row, id).toBeTruthy();
      expect(row.upstreamModelId, id).toBe(id.replace(/-(ultrafast|fast)$/, ""));
      expect(getModelUpstreamId("cx", id)).toBe(row.upstreamModelId);
    }
    expect(rows.some(model => model.id === "gpt-6.3-astra-ultrafast")).toBe(false);
    expect(rows.some(model => model.id === "gpt-5.3-codex-spark-fast")).toBe(false);
  });

  it("inherits base limits and capabilities for speed variants", () => {
    for (const id of ["gpt-6.2-sol-fast", "gpt-6.2-sol-ultrafast", "gpt-6.3-astra-fast"]) {
      expect(getCapabilitiesForModel("codex", id)).toMatchObject({
        contextWindow: 1050000, maxInput: 922000, maxOutput: 128000, vision: true, tools: true, reasoning: true,
      });
    }
  });

  it("derives the implied tier from the ID with explicit requests winning", () => {
    expect(getModelImpliedServiceTier("codex", "gpt-6.2-sol-fast")).toBe("fast");
    expect(getModelImpliedServiceTier("codex", "cx/gpt-6.1-sol-ultrafast(high)")).toBe("ultrafast");
    expect(getModelImpliedServiceTier("codex", "gpt-6.2-sol")).toBeNull();
    expect(getModelImpliedServiceTier("openrouter", "gpt-6.2-sol-fast")).toBeNull();

    expect(prepareServiceTierRequest("codex", "gpt-6.2-sol-fast", {}, null, null)).toMatchObject({
      selection: "fast", wireServiceTier: "priority",
    });
    expect(prepareServiceTierRequest("codex", "gpt-6.2-sol-fast", { service_tier: "default" }, null, null)).toMatchObject({
      selection: "default", wireServiceTier: null,
    });
    expect(prepareServiceTierRequest("codex", "gpt-6.2-sol", {}, "fast", null)).toMatchObject({
      selection: "fast", wireServiceTier: "priority",
    });
    expect(() => prepareServiceTierRequest("codex", "gpt-6.3-astra-ultrafast", {}, null, null))
      .toThrow(/Ultrafast is not supported/);
  });

  it("sends the base model with the implied wire tier from the Codex executor", () => {
    const executor = new CodexExecutor("codex");
    const input = [{ type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] }];
    const fast = executor.transformRequest("gpt-6.2-sol-fast", { model: "gpt-6.2-sol-fast", input: structuredClone(input) }, true, null);
    expect(fast.model).toBe("gpt-6.2-sol");
    expect(fast.service_tier).toBe("priority");

    const ultra = executor.transformRequest("gpt-6.2-sol-ultrafast", { model: "gpt-6.2-sol-ultrafast", input: structuredClone(input) }, true, null);
    expect(ultra.model).toBe("gpt-6.2-sol");
    expect(ultra.service_tier).toBe("ultrafast");

    const explicit = executor.transformRequest("gpt-6.2-sol-fast", { model: "gpt-6.2-sol-fast", input: structuredClone(input), service_tier: "default" }, true, null);
    expect(explicit.service_tier).toBeUndefined();

    expect(() => executor.transformRequest("gpt-6.3-astra-ultrafast", { model: "gpt-6.3-astra-ultrafast", input: structuredClone(input) }, true, null))
      .toThrow(/Ultrafast is not supported/);
  });

  it("synthesizes speed variants in the live account catalog without duplicating native IDs", () => {
    const models = parseCodexModels({ models: [
      { slug: "gpt-6.2-sol", visibility: "list", additional_speed_tiers: ["fast"] },
      { slug: "gpt-6.2-sol-fast", visibility: "list" },
      { slug: "plain-fixture", visibility: "list" },
    ]});
    const ids = models.map(model => model.id);
    expect(ids).toContain("gpt-6.2-sol-ultrafast");
    expect(ids.filter(id => id === "gpt-6.2-sol-fast")).toHaveLength(1);
    expect(models.find(model => model.id === "gpt-6.2-sol-ultrafast")).toMatchObject({ upstreamModelId: "gpt-6.2-sol" });
    expect(ids.some(id => id.startsWith("plain-fixture-"))).toBe(true);
    expect(ids).not.toContain("plain-fixture-fast");
  });
});
