import { describe, expect, it } from "vitest";
import { applyComboOrder, moveSelection, sameCombo } from "@/app/(dashboard)/dashboard/combos/comboOrder.js";
import { clientComboGroups, comboCatalog, isChatCombo, readCombos, readComboSettings } from "@/app/(dashboard)/dashboard/combos/comboEditor.js";
import { CLI_TOOLS } from "@/shared/constants/cliTools.js";

const row = (id, model) => ({ id, name: `route-${id}`, models: [model] });
const rows = [row(1, "a/one"), row(2, "b/two"), row(3, "a/one"), row(4, "c/three"), row(5, "d/four")];
const ids = list => list.map(item => item.id);

describe("ordered route editing", () => {
  it("moves non-adjacent occurrences together in list order, not click order, at the exact final position", () => {
    const selected = new Set([4, 2]);
    expect(ids(moveSelection(rows, selected, 1))).toEqual([2, 4, 1, 3, 5]);
    expect(ids(moveSelection(rows, selected, 3))).toEqual([1, 3, 2, 4, 5]);
    expect(ids(moveSelection(rows, selected, 4))).toEqual([1, 3, 5, 2, 4]);
    expect(ids(moveSelection(rows, new Set([3]), 1))).toEqual([3, 1, 2, 4, 5]);
    for (const position of [0, 2.5, 5, NaN]) expect(moveSelection(rows, selected, position)).toBe(rows);
    expect(moveSelection(rows, new Set([3, 8]), 1)).toBe(rows);
    expect(ids(rows)).toEqual([1, 2, 3, 4, 5]);
  });

  it("restores a local order by current IDs without reviving missing rows, duplicating rows or trusting stored names", () => {
    const current = [{ ...rows[0], name: "renamed" }, rows[2], rows[3]];
    const result = applyComboOrder(current, JSON.stringify(["4", "4", { id: "1" }, "2", "3"]));
    expect(result).toEqual([rows[3], rows[2], current[0]]);
    for (const invalid of ["not json", "null", "{}", ""]) expect(applyComboOrder(current, invalid)).toBe(current);
    expect(sameCombo(current[0], rows[0])).toBe(false);
    expect(sameCombo({ ...rows[0], models: ["other"] }, rows[0])).toBe(false);
    expect(sameCombo({ ...rows[0], kind: "image" }, rows[0])).toBe(false);
    expect(sameCombo(structuredClone(rows[0]), rows[0])).toBe(true);
    expect(() => readCombos({ combos: [row(5, "a/one"), row("5", "b/two")] })).toThrow("Invalid combo identity");
  });

  it("shows explicit chat and legacy strategy kinds, without moving media combos or changing stored kinds", () => {
    const kinds = [null, "llm", "round-robin", "fallback", "fusion", "capacity", "image", "webFetch", "stt", "tts", "embedding"];
    const records = readCombos({ combos: kinds.map((kind, i) => ({ ...row(i, "a/one"), kind })) });
    expect(records.filter(isChatCombo).map(combo => combo.kind)).toEqual([null, "llm", "round-robin", "fallback", "fusion", "capacity"]);
  });

  it("keeps a literal effort-like suffix when only the outer context marker is a client annotation", () => {
    const catalog = comboCatalog({ combos: [], data: [
      { id: "lab/vendor/a", context_length: 272000 },
      { id: "lab/vendor/a(high)", context_length: 1050000 },
      { id: "lab/vendor/a(low)[1m]", context_length: 64000 },
    ] });
    expect(catalog.describe("lab/vendor/a(high)[1m]").caps.contextWindow).toBe(1050000);
    expect(catalog.describe("lab/vendor/a(medium)[1m]").caps.contextWindow).toBe(272000);
    expect(catalog.describe("lab/vendor/a(low)[1m]").caps.contextWindow).toBe(64000);
  });

  it("keeps reported group capabilities distinct from individual member support and a tier's reported context", () => {
    const combos = [{ name: "base", models: ["cx/example(high)", "cx/wide"] }];
    const data = [
      { id: "base", context_length: 400000, capabilities: { vision: false, tools: true }, thinking: { levels: ["low"] } },
      { id: "cx/example(high)", context_length: 1050000, capabilities: { vision: true }, thinking: { levels: ["low", "high"] } },
      { id: "cx/wide", context_length: 1000000, capabilities: { vision: false } },
    ];
    const catalog = comboCatalog({ combos, data });
    expect(catalog.describe("base")).toMatchObject({ caps: { vision: true, contextWindow: 400000 },
      sharedCaps: { vision: false, tools: true }, levels: ["low"], members: ["cx/example(high)", "cx/wide"] });
    expect(catalog.describe("cx/example(high)")).toMatchObject({ caps: { contextWindow: 1050000 }, levels: ["low", "high"] });
  });
});

describe("client-native name presets", () => {
  const defaults = CLI_TOOLS.claude.defaultModels;
  const target = alias => defaults.find(item => item.alias === alias).defaultValue;
  const discovery = ids => ids.map(id => ({ id, owned_by: id.split("/")[0] }));
  it("offers only exact, advertised shorthand destinations and skips saved names, settings, aliases and disabled seats", () => {
    const data = discovery([target("opus"), target("opus"), target("sonnet"), target("haiku"), "cc/claude-fable-unknown", "cu/composer-test", "cu/hidden", "cu/policy", "cu/used", "cu/vendor/nested"]);
    const records = [{ ...row(7, "openai/whisper"), name: "used", kind: "stt" }];
    const settings = readComboSettings({ comboStrategies: { hidden: { judgeModel: "saved" } }, comboAttemptBudget: { policy: { maxAttempts: 2 } } });
    const catalog = comboCatalog({ combos: [], data, providers: [{ provider: "claude" }, { provider: "cursor" }],
      disabled: { cc: [target("haiku").slice(3)] } });
    const groups = clientComboGroups(records, { sonnet: "existing" }, settings, data, catalog);
    expect([...groups.get("cu").keys()]).toEqual(["composer-test"]);
    const names = groups.get("cc");
    expect(names.get("opus").models).toEqual([target("opus")]);
    expect([...names.keys()]).toEqual([target("opus").slice(3), target("sonnet").slice(3), "claude-fable-unknown", "opus"]);
    expect(names.has("default")).toBe(false);
    expect(names.has("opusplan")).toBe(false);
  });

  it("prefers a native ID to shorthand and does not suggest a disconnected or paused provider from an old catalog", () => {
    const data = discovery([target("opus"), "cc/opus", "cu/absent", "openai/paused"]);
    const catalog = comboCatalog({ combos: [], data, providers: [
      { provider: "claude" }, { provider: "openai", pausedUntil: "2099-01-01T00:00:00Z" },
    ] });
    const groups = clientComboGroups([], {}, readComboSettings({}), data, catalog);
    expect([...groups.keys()]).toEqual(["cc"]);
    expect(groups.get("cc").get("opus").models).toEqual(["cc/opus"]);
  });
});
