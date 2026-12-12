// 9router #4681: the model picker offered providers the runtime refuses to
// serve — providers whose connections were all disabled, and registry-hidden
// no-auth entries. A saved combo member then 404s at dispatch with
// "No active credentials for provider: X".
import { describe, expect, it } from "vitest";
import { filterEnabledConnections, getSavedModelLifecycle, isProviderCatalogModelSelectable, visibleNoAuthProviderIds } from "../../src/shared/utils/modelPickerFilter.js";
import { filterAdvertisedModels } from "../../src/shared/constants/models.js";

describe("model picker provider filtering (#4681)", () => {
  it("drops connections explicitly disabled", () => {
    const connections = [
      { id: "a", provider: "codex", isActive: true },
      { id: "b", provider: "codex", isActive: false },
      { id: "c", provider: "antigravity" },
    ];
    expect(filterEnabledConnections(connections).map((c) => c.id)).toEqual(["a", "c"]);
  });

  it("keeps an errored connection: the router retries before dispatch", () => {
    const connections = [
      { id: "a", provider: "codex", isActive: true, testStatus: "error" },
      { id: "b", provider: "codex", isActive: true, testStatus: "unavailable" },
    ];
    expect(filterEnabledConnections(connections)).toHaveLength(2);
  });

  it("is null-safe", () => {
    expect(filterEnabledConnections(null)).toEqual([]);
    expect(filterEnabledConnections(undefined)).toEqual([]);
    expect(filterEnabledConnections([null, undefined, { isActive: false }])).toEqual([]);
  });

  it("excludes registry-hidden no-auth providers", () => {
    const providers = {
      opencode: { hidden: true },
      "mimo-free": { hidden: true },
      edge: { name: "Edge TTS" },
    };
    expect(visibleNoAuthProviderIds(["opencode", "mimo-free", "edge"], providers)).toEqual(["edge"]);
  });

  it("keeps an unknown id (no registry entry to hide it)", () => {
    expect(visibleNoAuthProviderIds(["mystery"], {})).toEqual(["mystery"]);
  });

  it("is null-safe for the no-auth list", () => {
    expect(visibleNoAuthProviderIds(null, {})).toEqual([]);
    expect(visibleNoAuthProviderIds(["x"], null)).toEqual(["x"]);
  });
});

describe("verified model lifecycle in dashboard choices", () => {
  const now = Date.parse("2026-12-14T00:00:00Z");

  it("filters retired static and live rows, including custom declarations, for their exact provider", () => {
    const rows = [{ id: "gpt-5" }, { id: "gpt-5", isCustom: true }, { id: "gpt-5.4" }];
    expect(filterAdvertisedModels("openai", rows, now)).toEqual([{ id: "gpt-5.4" }]);
    expect(filterAdvertisedModels("openai-compatible-fixture", rows, now)).toEqual(rows);
  });

  it("applies the same lifecycle to live strings, qualified IDs, and alternate row fields", () => {
    expect(isProviderCatalogModelSelectable("openai", "gpt-5", now)).toBe(false);
    expect(isProviderCatalogModelSelectable("openai", { id: "openai/gpt-5" }, now)).toBe(false);
    expect(isProviderCatalogModelSelectable("openai", { model: "gpt-5" }, now)).toBe(false);
    expect(isProviderCatalogModelSelectable("openai-compatible-fixture", "gpt-5", now)).toBe(true);
  });

  it("preserves a deprecated compatibility route for display and keeps the explicit operator declaration selectable", () => {
    const model = { id: "deepseek-v4-flash" };
    expect(filterAdvertisedModels("deepseek", [model], now)).toEqual([]);
    expect(filterAdvertisedModels("deepseek", [{ ...model, isCustom: true }], now)).toEqual([{ ...model, isCustom: true }]);
    expect(getSavedModelLifecycle({ route: "deepseek/deepseek-v4-flash(max)" }, now)).toMatchObject({ status: "deprecated" });
  });

  it("labels saved route retirement phases without applying them across service kinds", () => {
    expect(getSavedModelLifecycle({ route: "openai/gpt-5" }, now)).toMatchObject({ status: "retired", shutdownDate: "2026-12-11" });
    expect(getSavedModelLifecycle({ route: "openai/tts-1", kind: "tts" }, now)).toMatchObject({ status: "scheduled", shutdownDate: "2027-01-06" });
    expect(getSavedModelLifecycle({ route: "openai/tts-1", kind: "llm" }, now)).toBeNull();
    expect(getSavedModelLifecycle({ route: "production-combo" }, now)).toBeNull();
  });
});
