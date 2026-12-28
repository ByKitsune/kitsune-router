import { describe, expect, it } from "vitest";
import {
  addPiModels, manualPiConfig, piModel, piSettingsPatch,
} from "@/app/(dashboard)/dashboard/cli-tools/components/piModels.js";

const selectable = { providerId: "vendor", id: "family/visible", value: "team/family/visible",
  caps: { contextWindow: 131072, maxOutput: 32768, vision: true, reasoning: true, thinkingEfforts: ["low", "high", "max"] } };

describe("Pi model inventory and direct-provider configuration", () => {
  it("keeps the literal route, independent ceilings and exact available levels rather than assuming medium and xhigh", () => {
    const result = piModel(selectable);
    expect(result).toEqual({ id: "team/family/visible", contextWindow: 131072, maxTokens: 32768, input: ["text", "image"],
      reasoning: true, thinkingLevelMap: { off: null, minimal: null, low: "low", medium: null, high: "high", xhigh: null, max: "max" } });
    const wire = JSON.parse(manualPiConfig("http://127.0.0.1:20128/v1", [result])).providers.kitsunerouter;
    expect(wire).toMatchObject({ apiKey: "$KITSUNE_ROUTER_API_KEY", authHeader: true, api: "openai-completions", models: [result] });
    expect(wire.models[0]).not.toHaveProperty("cost");
  });

  it("does not manufacture additional effort levels or map a combo to the first provider with that bare ID", () => {
    expect(piModel({ id: "codex", value: "codex" })).toEqual({ id: "codex" });
    const row = piModel({ ...selectable, caps: { contextWindow: null, maxOutput: 0, vision: false, reasoning: false } });
    expect(row).toEqual({ id: selectable.value, input: ["text"], reasoning: false });
    const caps = { ...selectable.caps, thinkingEfforts: ["none", "minimal", "xhigh"] };
    expect(piModel({ ...selectable, caps }).thinkingLevelMap).toMatchObject({ off: "none", minimal: "minimal", xhigh: "xhigh", high: null });
    expect(piModel({ ...selectable, caps: { ...caps, thinkingCanDisable: false } }).thinkingLevelMap.off).toBeNull();
  });

  it("deduplicates batch additions and restores hand-set settings when a removed row is selected again", () => {
    const existing = Object.freeze({ id: selectable.value, name: "Hand-tuned", contextWindow: 42000, input: ["text"] });
    const saved = new Map([[existing.id, existing], ["old", { id: "old" }]]);
    const selection = [selectable, selectable, { id: "combo", value: "combo" }];
    const next = addPiModels([], selection, saved);
    expect(next).toEqual([existing, { id: "combo" }]);
    expect(piSettingsPatch(next, saved)).toEqual({ models: [existing.id, { id: "combo" }], removeModels: ["old"] });
    expect(piSettingsPatch([{ ...existing, contextWindow: 54000 }], saved).models).toEqual([{ id: existing.id, contextWindow: 54000 }]);
    expect(addPiModels(next, selection, saved)).toBe(next);
  });

  it("rejects an over-limit batch atomically without removing duplicates or the last valid selection", () => {
    const current = Array.from({ length: 4095 }, (_, index) => ({ id: `p/${index}` }));
    const next = addPiModels(current, [selectable, selectable], new Map());
    expect(next.at(-1)).toMatchObject({ id: selectable.value });
    expect(addPiModels(current, [selectable, { value: "p/next" }], new Map())).toBeNull();
    expect(current.at(-1)).toEqual({ id: "p/4094" });
  });
});
