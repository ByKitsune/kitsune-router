import { describe, expect, it } from "vitest";
import { adapterEntry, comboCatalog, patchAdapter, patchStrategies, readCombos, readComboSettings } from "@/app/(dashboard)/dashboard/combos/comboEditor.js";

const route = (id, limits, capabilities) => ({ id, ...limits, capabilities });
const million = { context_length: 1000000, max_completion_tokens: 200000 };

describe("dashboard routes use the gateway's discovery facts", () => {
  it("keeps exact tier limits, native namespaces and recognized thinking annotations distinct", () => {
    const data = [
      route("ag/gemini-3.8-flash", { context_length: 130000 }),
      route("ag/gemini-3.8-flash-high", { context_length: 62000 }, { vision: true }),
      route("edge/vendor/model", { context_length: 89000 }),
      route("edge/vendor/model(high)", { context_length: 43000 }),
      route("cx/gpt-6.1-sol", { context_length: 1050000 }),
    ];
    const { describe } = comboCatalog({ data, combos: [], providers: [
      { provider: "openai-compatible-test", providerSpecificData: { prefix: "edge" } },
      { provider: "antigravity", providerSpecificData: { enabledModels: ["gemini-3.8-flash-high"] } },
    ] });
    expect(describe("ag/gemini-3.8-flash(high)").caps).toMatchObject({ contextWindow: 62000, vision: true });
    expect(describe("ag/gemini-3.8-flash").status).toBe("inactive");
    expect(describe("openai-compatible-test/vendor/model(high)").caps.contextWindow).toBe(43000);
    expect(describe("edge/vendor/model(medium)[1m]").caps.contextWindow).toBe(89000);
    expect(describe("edge/vendor/model(not-a-tier)").status).toBe("unlisted");
    expect(describe("codex/gpt-6.1-sol(xhigh)").caps.contextWindow).toBe(1050000);
  });

  it("keeps unknown fields unknown even when other members report them, and does not merge separate hard media support", () => {
    const combos = readCombos({ combos: [
      { id: 5, name: "image", models: [{ fullModel: "openai/image-reader" }] },
      { id: 9, name: "constructor", models: ["image", { provider: "openai", model: "audio-reader" }] },
      { id: 10, name: "wider", models: ["constructor", "unknown"] },
    ] });
    const data = [
      route("openai/image-reader", million, { vision: true, audioInput: false, reasoning: true }),
      route("openai/audio-reader", million, { vision: false, audioInput: true }),
      route("image", million), route("constructor", { context_length: 74000 }), route("wider", {}),
    ];
    const { describe } = comboCatalog({ data, combos, aliases: { image: "openai/audio-reader" } });
    expect(describe("constructor")).toMatchObject({ nested: true, combined: false,
      caps: { contextWindow: 74000, vision: true, audioInput: true, reasoning: true } });
    expect(describe("constructor").caps.maxOutput).toBeUndefined();
    expect(describe("wider").caps.contextWindow).toBeUndefined();
    expect(describe("wider").caps.maxInput).toBeUndefined();
    expect(describe("unlisted-glm-5.3-flash")).toEqual({ status: "unlisted" });
  });

  it("does not attribute disabled or paused seat capabilities to a nested parent, including saved aliases and native prefixes", () => {
    const { describe } = comboCatalog({ combos: [{ name: "top", models: ["backup", "old", "off", "llm/good"] }],
      providers: [{ provider: "openai-compatible-1", providerSpecificData: { prefix: "llm" } },
        { provider: "codex", pausedUntil: "2099-01-01T00:00:00Z" }],
      aliases: { backup: { provider: "openai-compatible-1", model: "retired" }, old: "cx/gpt-6-sol", off: "openai/foo(high)[1m]" },
      disabled: { llm: ["retired"], openai: ["foo"] },
      data: [route("top", million), route("llm/good", million, { vision: false }), route("llm/retired", {}, { vision: true }),
        route("cx/gpt-6-sol", {}, { vision: true }), route("openai/foo", {}, { audioInput: true })],
    });
    expect(describe("top")).toMatchObject({ hasDisabled: true, caps: { contextWindow: 1000000 } });
    expect(describe("top").caps.vision).not.toBe(true);
    expect(describe("top").caps.audioInput).not.toBe(true);
    expect(describe("backup").status).toBe("disabled");
    expect(describe("off").status).toBe("disabled");
    expect(describe("old").status).toBe("inactive");
  });

  it("uses the owning node prefix, not an obsolete account prefix, and counts disabled occurrences on manual edits", () => {
    const id = "openai-compatible-chat-local";
    const catalog = comboCatalog({ combos: [], providers: [{ provider: id, providerSpecificData: { prefix: "previous" } }],
      nodes: [{ id, prefix: "local" }], disabled: { local: ["blocked"] }, aliases: { unavailable: `${id}/blocked` },
      data: [route("local/vendor/new", million), route("local/blocked", million)] });
    expect(catalog.describe(`${id}/vendor/new`).caps.contextWindow).toBe(1000000);
    expect(catalog.describe("unavailable").status).toBe("disabled");
    expect(catalog.canSaveMembers(["local/blocked", "local/vendor/new"], ["local/blocked"])).toBe(true);
    expect(catalog.canSaveMembers(["local/blocked", "local/blocked"], ["local/blocked"])).toBe(false);
    expect(catalog.canSaveMembers(["local/blocked", "unavailable"], ["local/blocked"])).toBe(false);
    expect(catalog.canSaveMembers(["local/unpublished", "local/unpublished"])).toBe(true);
    expect(catalog.canSaveMembers(["legacy-bare"], ["legacy-bare"])).toBe(true);
    for (const value of ["previous/vendor/new", "missing/model", "local/", "/missing", "local//missing", "unknown-bare"]) {
      expect(catalog.canSaveMembers([value])).toBe(false);
    }
  });

  it("keeps existing malformed legacy positions repairable instead of erasing a row or rendering an object", () => {
    const [combo] = readCombos({ combos: [{ id: "old", name: "legacy", models: [{ name: "invalid" }, "saved", { id: "valid", provider: "cx" }] }] });
    expect(combo.models).toEqual(["", "saved", "cx/valid"]);
    expect(comboCatalog({ combos: [combo], data: [] }).describe(combo.models[0]).status).toBe("invalid");
  });

  it("rejects alias, judge and indirect draft recursion without mistaking a shared subtree for a cycle", () => {
    const combos = [
      { name: "tier", models: ["openai/a", "openai/b"] },
      { name: "existing", models: ["tier", "openai/c"] },
      { name: "loop", models: ["loop", "tier"] },
    ];
    const settings = { comboStrategy: "fusion", comboStrategies: { tier: { judgeModel: "parent" } } };
    const catalog = comboCatalog({ combos, aliases: { a: "b", b: "a", nested: "existing" }, data: [] });
    expect(catalog.recursive("parent", ["nested"], settings)).toBe(true);
    expect(catalog.recursive("parent", ["a"], settings)).toBe(true);
    expect(catalog.recursive("new-name", ["existing"], settings, "existing")).toBe(true);
    expect(catalog.recursive("parent", ["tier", "existing"], { ...settings, comboStrategy: "fallback" })).toBe(false);
    expect(catalog.describe("loop").status).toBe("recursive");
    expect(catalog.describe("loop").caps.contextWindow).toBeUndefined();
  });
});

describe("per-name settings and legacy adapters", () => {
  it("distinguishes explicit fallback from inheritance and retains every other strategy, judge and tuning key", () => {
    const settings = readComboSettings({ comboStrategy: "round-robin", comboStrategies: {
      one: { fallbackStrategy: "fusion", judgeModel: "edge/judge", fusionTuning: { minPanel: 2 }, future: [1, 2] },
      two: { judgeModel: "edge/other" }, untouched: { fallbackStrategy: "round-robin" },
    } });
    const before = structuredClone(settings.comboStrategies);
    const overridden = patchStrategies(settings.comboStrategies, ["one", "two", "__proto__"], { fallbackStrategy: "fallback" });
    expect(overridden.expectedComboStrategies).toEqual(before);
    expect(overridden.comboStrategies.one).toEqual({ ...before.one, fallbackStrategy: "fallback" });
    expect(Object.hasOwn(overridden.comboStrategies, "__proto__")).toBe(true);
    const inherited = patchStrategies(overridden.comboStrategies, ["one", "__proto__"], { fallbackStrategy: "inherit" });
    expect(inherited.comboStrategies.one).toEqual({ judgeModel: "edge/judge", fusionTuning: { minPanel: 2 }, future: [1, 2] });
    expect(Object.hasOwn(inherited.comboStrategies, "__proto__")).toBe(false);
    const reset = patchStrategies(inherited.comboStrategies, ["one"], { judgeModel: "" });
    expect(reset.comboStrategies.one).toEqual({ fusionTuning: { minPanel: 2 }, future: [1, 2] });
    expect(reset.comboStrategies.two).toEqual({ judgeModel: "edge/other", fallbackStrategy: "fallback" });
    expect(reset.comboStrategies.untouched).toEqual(before.untouched);
    expect(settings.comboStrategies).toEqual(before);
  });

  it("retains hidden and disabled adapter rows and turns off an emptied pool rather than injecting a fallback model", () => {
    const legacy = { model: "edge/legacy", enabled: false, owner: "unchanged" };
    const adapter = { vision: [legacy, { model: "edge/chosen", enabled: true }], audioInput: { enabled: true, models: ["edge/chat"], future: 1 },
      pdf: { enabled: true, models: ["edge/doc"] }, unknown: { future: [1] } };
    const snapshot = structuredClone(adapter);
    const patch = patchAdapter(adapter, "vision", { models: [adapterEntry(adapter.vision).models[0]] });
    expect(patch.expectedCapacityAdapter).toEqual(snapshot);
    expect(patch.capacityAdapter).toEqual({ ...snapshot, vision: { enabled: false, roundRobin: false, models: [legacy] } });
    expect(patchAdapter(adapter, "audioInput", { models: [] }).capacityAdapter.audioInput).toEqual({ enabled: false, roundRobin: false, models: [], future: 1 });
    expect(adapter).toEqual(snapshot);
  });
});
