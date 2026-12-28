import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ getModelAliases: vi.fn(), setModelAlias: vi.fn(), getCustomModels: vi.fn(), getDisabledModels: vi.fn(),
  getProviderConnections: vi.fn(), getProviderNodes: vi.fn() }));
vi.mock("@/models", () => mocks);
vi.mock("@/lib/disabledModelsDb", () => mocks);
const { GET, PUT } = await import("@/app/api/models/route.js");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getModelAliases.mockResolvedValue({});
  mocks.getCustomModels.mockResolvedValue([]);
  mocks.getDisabledModels.mockResolvedValue({});
  mocks.getProviderConnections.mockResolvedValue([]);
  mocks.getProviderNodes.mockResolvedValue([]);
});

describe("dashboard catalog declarations", () => {
  it("exposes scoped evidence and does not revive unsupported registry output caps", async () => {
    const { models } = await (await GET()).json();
    const sol = models.find(m => m.fullModel === "cx/gpt-6.1-sol");
    expect(sol.metadata.limits).toMatchObject({ cliMaxContext: 872000, apiContextWindow: 1050000 });
    expect(sol.metadata.billing.kind).toBe("api-reference");
    const grok = models.find(m => m.model === "grok-build" && m.provider === "gcli");
    expect(grok.caps.maxOutput).toBeNull();
  });
  it.each(["cx", "codex"])("overlays existing built-ins under %s without duplicates", async providerAlias => {
    mocks.getCustomModels.mockResolvedValue([{ providerAlias, id: "gpt-6.1-sol", caps: { vision: false, contextWindow: 333333, maxInput: 222222 } }]);
    const { models } = await (await GET()).json();
    const rows = models.filter(m => ["cx", "codex"].includes(m.provider) && m.model === "gpt-6.1-sol");
    expect(rows).toHaveLength(1);
    expect(rows[0].caps).toMatchObject({ vision: false, contextWindow: 333333, maxInput: 222222 });
  });
  it("keeps disabled custom overrides hidden", async () => {
    mocks.getDisabledModels.mockResolvedValue({ cx: ["gpt-6.1-sol"] });
    mocks.getCustomModels.mockResolvedValue([{ providerAlias: "codex", id: "gpt-6.1-sol", caps: { vision: false } }]);
    expect((await (await GET()).json()).models.some(m => m.model === "gpt-6.1-sol" && ["cx", "codex"].includes(m.provider))).toBe(false);
  });
  it("includes saved chat choices from eligible accounts without importing media, disabled or private account data", async () => {
    const row = (enabledModels, extra) => ({ provider: "commandcode", apiKey: "never-project-this", providerSpecificData: { enabledModels }, ...extra });
    mocks.getProviderConnections.mockResolvedValue([
      row(["cmc/zai-org/GLM-5.4", "cmc/vendor/new", "cmc/vendor/blocked", "vendor/hidden", "vendor/opaque", "text-embedding-7"]),
      row(["commandcode/vendor/second", "vendor/new"]), row(["inactive"], { isActive: false }),
      row(["paused"], { pausedUntil: "2099-01-01T00:00:00Z" }), row(["held"], { testStatus: "restricted" }),
      { provider: "nvidia", providerSpecificData: { enabledModels: ["nvidia/vendor-private", "nvidia/nemotron-3.5-bolt-e4b"] } },
    ]);
    mocks.getCustomModels.mockResolvedValue([
      { providerAlias: "cmc", id: "vendor/opaque", type: "embedding" },
      { providerAlias: "nvidia", id: "nvidia/vendor-private", type: "llm" },
    ]);
    mocks.getDisabledModels.mockResolvedValue({ cmc: ["vendor/blocked"], commandcode: ["vendor/hidden"] });
    const { models } = await (await GET()).json();
    const routes = models.map(m => m.routedModel);
    expect(routes).toContain("cmc/zai-org/GLM-5.4");
    expect(routes).toContain("cmc/vendor/second");
    expect(routes.filter(route => route === "cmc/vendor/new")).toHaveLength(1);
    for (const id of ["inactive", "paused", "held", "vendor/opaque", "vendor/blocked", "vendor/hidden", "text-embedding-7"]) {
      expect(routes).not.toContain(`cmc/${id}`);
    }
    expect(routes).toContain("nvidia/nvidia/vendor-private");
    expect(routes).not.toContain("nvidia/vendor-private");
    expect(routes).not.toContain("nvidia/nemotron-3.5-bolt-e4b");
    expect(JSON.stringify(models)).not.toContain("never-project-this");
  });
  it("resolves compatible prefixes for aliases, limits, typed declarations and vetoes, without borrowing another node's caps", async () => {
    const [local, other, hidden] = ["local", "other", "hidden"].map(prefix => ({
      id: `openai-compatible-chat-${prefix}`, prefix, apiType: "chat",
    }));
    const id = "vendor/literal";
    mocks.getProviderNodes.mockResolvedValue([local, other, hidden]);
    mocks.getModelAliases.mockResolvedValue({ mine: { provider: local.prefix, model: id } });
    mocks.getDisabledModels.mockResolvedValue({ local: ["prefix-blocked"], [local.id]: ["id-blocked"], hidden: ["*"] });
    mocks.getCustomModels.mockResolvedValue([
      { providerAlias: local.prefix, id, type: "imageToText", context_length: 900000, caps: { maxOutput: 12000, audioInput: true } },
      { providerAlias: local.id, id, type: "llm", caps: { vision: false, maxInput: 750000 } },
      { providerAlias: local.id, id, type: "embedding", caps: { maxInput: 100 } },
      { providerAlias: local.id, id: "prefix-blocked" }, { providerAlias: local.prefix, id: "id-blocked" },
      { providerAlias: other.id, id, type: "imageToText", caps: { maxInput: 8192 } }, { providerAlias: hidden.id, id },
    ]);
    const { models } = await (await GET()).json();
    const rows = models.filter(row => row.provider.startsWith("openai-compatible-") || row.provider === "local");
    expect(rows).toHaveLength(2);
    expect(rows.find(row => row.routedModel === `local/${id}`)).toMatchObject({
      fullModel: `${local.id}/${id}`, alias: "mine", caps: { contextWindow: 900000, maxInput: 750000, maxOutput: 12000, vision: false, audioInput: true },
      metadata: { capabilityVerification: { maxInput: { kind: "operator-declared" } } },
    });
    expect(rows.find(row => row.routedModel === `other/${id}`).caps).toMatchObject({ vision: true, maxInput: 8192, maxOutput: null });
  });
  it("does not reuse the disabled literal namespace as a separate bare enabled model", async () => {
    mocks.getProviderConnections.mockResolvedValue([{ provider: "nvidia", providerSpecificData: { enabledModels: ["nvidia/nemotron-3.5-bolt-e4b"] } }]);
    mocks.getDisabledModels.mockResolvedValue({ nvidia: ["nvidia/nemotron-3.5-bolt-e4b"] });
    const { models } = await (await GET()).json();
    expect(models.some(m => m.provider === "nvidia" && m.model.endsWith("nemotron-3.5-bolt-e4b"))).toBe(false);
  });
  it("shows the same context, input and generation limits as the public OpenCode reference without probing an account (#5779)", async () => {
    const { buildStaticModelsList } = await import("@/app/api/v1/models/route.js");
    const id = "oc/deepseek-v4.1-flash-free";
    const listed = (await buildStaticModelsList(["llm"])).find(row => row.id === id);
    expect(listed.context_length).toBeGreaterThan(0);
    expect(listed.max_completion_tokens).toBeGreaterThan(0);
    const dashboard = (await (await GET()).json()).models.find(row => row.routedModel === id);
    expect(dashboard.caps).toMatchObject({
      contextWindow: listed.context_length, maxInput: listed.max_input_tokens ?? null, maxOutput: listed.max_completion_tokens,
    });
  });
  it("reads aliases stored alias -> provider/model", async () => {
    mocks.getModelAliases.mockResolvedValue({ mine: "cx/gpt-6.1-sol" });
    expect((await (await GET()).json()).models.find(m => m.fullModel === "cx/gpt-6.1-sol").alias).toBe("mine");
  });
  it("writes aliases in runtime direction", async () => {
    expect((await PUT({ json: async () => ({ model: "cx/gpt-6.1-sol", alias: "mine" }) })).status).toBe(200);
    expect(mocks.setModelAlias).toHaveBeenCalledWith("mine", "cx/gpt-6.1-sol");
  });
  it("rejects an alias owned by another model", async () => {
    mocks.getModelAliases.mockResolvedValue({ mine: "openai/gpt-4.1" });
    expect((await PUT({ json: async () => ({ model: "cx/gpt-6.1-sol", alias: "mine" }) })).status).toBe(400);
    expect(mocks.setModelAlias).not.toHaveBeenCalled();
  });
});
