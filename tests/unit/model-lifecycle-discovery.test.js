import { afterEach, describe, expect, it, vi } from "vitest";
import { getModelLifecycle, getModelLifecycleRevision, isModelRetired } from "../../open-sse/providers/modelLifecycle.js";

const state = vi.hoisted(() => ({ custom: [], combos: [], aliases: {} }));
vi.mock("@/lib/localDb", () => ({
  getProviderConnections: async () => [{ provider: "openai", isActive: true }], getCombos: async () => state.combos,
  getCustomModels: async () => state.custom, getModelAliases: async () => state.aliases,
}));
vi.mock("@/lib/db/index.js", () => ({
  getProviderConnections: async () => [{ provider: "vertex", isActive: true }],
  getCustomModels: async () => [],
}));
vi.mock("@/lib/db/driver.js", () => {
  const adapter = { all: () => [], close: () => {} };
  return { getAdapter: async () => adapter };
});
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/sse/services/model.js", () => ({ getModelInfo: async () => ({ provider: null }) }));

import { buildModelsList } from "../../src/app/api/v1/models/route.js";
import { GET as modelLookup } from "../../src/app/api/v1/models/[...model]/route.js";
import { GET as modelInfo } from "../../src/app/api/v1/models/info/route.js";
import { geminiModelsResponse } from "../../src/app/api/v1beta/models/catalog.js";
import { getModelsCacheControl } from "../../src/lib/modelsResponseCache.js";

afterEach(() => {
  vi.restoreAllMocks();
  state.custom = [];
  state.combos = [];
  state.aliases = {};
});

describe("scoped model lifecycle discovery", () => {
  it("honors a publisher offset and the conservative date-only boundary", () => {
    const exact = Date.parse("2026-10-21T02:00:00Z");
    expect(getModelLifecycle("xmtp", "mimo-v2.5-pro-claude", exact - 1, "llm")).toMatchObject({
      status: "scheduled", provider: "xiaomi-tokenplan", model: "mimo-v2.5-pro", effectiveAtMs: exact,
    });
    expect(isModelRetired("xmtp", "mimo-v2.5-pro-claude", exact, "llm")).toBe(true);
    expect(isModelRetired("xiaomi-mimo", "mimo-v2.5-asr", exact, "stt")).toBe(false);

    const dateOnly = Date.parse("2026-12-12T12:00:00Z");
    expect(isModelRetired("openai", "gpt-5-2025-08-07", dateOnly - 1, "llm")).toBe(false);
    expect(isModelRetired("openai", "gpt-5-2025-08-07", dateOnly, "llm")).toBe(true);
    expect(getModelLifecycleRevision(dateOnly)).toBe(getModelLifecycleRevision(dateOnly - 1) + 1);
    expect(getModelsCacheControl(dateOnly - 20_000)).toBe("public, max-age=20, stale-while-revalidate=0");
    expect(getModelsCacheControl(dateOnly - 60_000)).toBe("public, max-age=30, stale-while-revalidate=30");
  });

  it("preserves exact kind and provider boundaries and active aliases", () => {
    const now = Date.parse("2027-05-02T00:00:00Z");
    expect(isModelRetired("vertex", "gemini-2.5-pro", now, "llm")).toBe(true);
    expect(isModelRetired("vertex", "gemini-2.5-pro", now, "stt")).toBe(false);
    expect(isModelRetired("gemini", "gemini-2.5-pro", now, "llm")).toBe(false);
    expect(isModelRetired("cx", "gpt-5.3-codex", now, "llm")).toBe(false);
    expect(isModelRetired("openai", "gpt-5.3-codex", now, "llm")).toBe(true);
    expect(isModelRetired("anthropic", "claude-opus-4.5", now, "llm")).toBe(true);
    expect(isModelRetired("claude", "claude-opus-4.5", now, "llm")).toBe(false);
    expect(isModelRetired("xai", "grok-imagine-image-quality", now, "image")).toBe(false);
    expect(isModelRetired("groq", "qwen/qwen3-32b", now, "llm")).toBe(false);
    expect(isModelRetired("openai", "gpt-5.3-codex-unverified", now, "llm")).toBe(false);
  });

  it("rebuilds a warm native discovery catalog across the retirement boundary", async () => {
    const cutoff = Date.parse("2027-01-29T12:00:00Z");
    const now = vi.spyOn(Date, "now").mockReturnValue(cutoff - 1);
    const id = "vertex/gemini-3.7-flash";
    expect((await geminiModelsResponse(id)).status).toBe(200);
    now.mockReturnValue(cutoff);
    expect((await geminiModelsResponse(id)).status).toBe(404);
    const { models } = await (await geminiModelsResponse()).json();
    expect(models.some(row => row.name === `models/${id}`)).toBe(false);
  });

  it("hides retired public IDs, explicit overrides and fully retired combos while preserving stored choices", async () => {
    const cutoff = Date.parse("2027-01-15T12:00:00Z");
    const now = vi.spyOn(Date, "now").mockReturnValue(cutoff - 1);
    state.custom = [{ providerAlias: "openai", id: "gpt-4o", kind: "llm" }];
    state.aliases = { saved: "openai/gpt-4o", legacy: { provider: "openai", model: "gpt-4o" } };
    state.combos = [{ name: "retiring", models: ["saved", "legacy"] }, { name: "mixed", models: ["retiring", "openai/gpt-6.3-astra"] }];
    const lookup = model => modelLookup(null, { params: Promise.resolve({ model: model.split("/") }) });
    const info = () => modelInfo(new Request("http://localhost/v1/models/info?id=openai/gpt-4o"));
    expect((await lookup("openai/gpt-4o")).status).toBe(200);
    expect((await info()).status).toBe(200);
    expect((await lookup("retiring")).status).toBe(200);

    now.mockReturnValue(cutoff);
    expect((await lookup("openai/gpt-4o")).status).toBe(404);
    expect((await info()).status).toBe(404);
    expect((await lookup("retiring")).status).toBe(404);
    expect((await lookup("mixed")).status).toBe(200);
    expect((await buildModelsList(["llm"])).map(row => row.id)).not.toContain("openai/gpt-4o");
    expect(state.custom).toHaveLength(1);
    expect(state.combos).toHaveLength(2);
    expect(state.aliases.saved).toBe("openai/gpt-4o");
  });
});
