import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getProviderConnections: vi.fn(), getCombos: vi.fn(), getCustomModels: vi.fn(),
  getModelAliases: vi.fn(), getDisabledModels: vi.fn(), getProviderNodes: vi.fn(),
  live: vi.fn(), proxy: vi.fn(),
}));
vi.mock("@/lib/localDb", () => mocks);
vi.mock("@/lib/disabledModelsDb", () => mocks);
vi.mock("@/sse/services/tokenRefresh", () => ({ updateProviderCredentials: vi.fn() }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: mocks.proxy }));
vi.mock("@/shared/utils/providerLiveModels", () => ({ fetchProviderLiveModels: mocks.live }));
vi.mock("open-sse/services/kiroModels.js", () => ({ resolveKiroModels: mocks.live }));
vi.mock("open-sse/services/kimchiModels.js", () => ({ resolveKimchiModels: mocks.live }));
vi.mock("open-sse/services/qoderModels.js", () => ({ resolveQoderModels: mocks.live }));
vi.mock("open-sse/services/copilotModels.js", () => ({ resolveCopilotModels: mocks.live }));
vi.mock("open-sse/services/clinepassModels.js", () => ({ resolveClinepassModels: mocks.live }));
vi.mock("open-sse/services/grokCliModels.js", () => ({ resolveGrokCliModels: mocks.live }));
vi.mock("open-sse/services/cursorModels.js", () => ({ resolveCursorModels: mocks.live }));
vi.mock("open-sse/shared/zedAuth.js", () => ({ resolveZedModels: mocks.live }));
const { buildModelsList } = await import("@/app/api/v1/models/route.js");
const { advanceDbImportGeneration } = await import("@/lib/db/helpers/importGeneration.js");
const { parseModel } = await import("open-sse/services/model.js");
const { PROVIDER_MODELS, PROVIDER_ID_TO_ALIAS, getModelUpstreamId } = await import("open-sse/config/providerModels.js");
const { getReviewedModelMetadata } = await import("open-sse/providers/metadata/reviewed.js");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getProviderConnections.mockResolvedValue([]);
  mocks.getCombos.mockResolvedValue([]);
  mocks.getCustomModels.mockResolvedValue([]);
  mocks.getModelAliases.mockResolvedValue({});
  mocks.getDisabledModels.mockResolvedValue({});
  mocks.getProviderNodes.mockResolvedValue([]);
  mocks.proxy.mockResolvedValue(null);
  mocks.live.mockResolvedValue(null);
});

const connect = (provider, providerSpecificData = {}) => mocks.getProviderConnections.mockResolvedValue([{ provider, isActive: true, providerSpecificData }]);



it("retains custom maxInput independently from total context", async () => {
  connect("codex", { enabledModels: ["gpt-6.1-sol"] });
  mocks.getCustomModels.mockResolvedValue([{ providerAlias: "cx", id: "gpt-6.1-sol", caps: { maxInput: 222222, contextWindow: 333333 } }]);
  const row = (await buildModelsList(["llm"])).find(m => m.id === "cx/gpt-6.1-sol");
  expect(row.capabilities).toMatchObject({ maxInput: 222222, contextWindow: 333333 });
  expect(row.max_input_tokens).toBe(222222);
  expect(row.context_length).toBe(333333);
});
it.each([false, true])("scopes built-in cross-kind declarations (%s)", async reverse => {
  connect("gemini", { enabledModels: ["gemini-2.5-pro"] });
  const custom = [
    { providerAlias: "gemini", id: "gemini-2.5-pro", type: "llm", caps: { contextWindow: 11111 } },
    { providerAlias: "gemini", id: "gemini-2.5-pro", type: "stt", caps: { contextWindow: 22222 } },
  ];
  mocks.getCustomModels.mockResolvedValue(reverse ? custom.reverse() : custom);
  expect((await buildModelsList(["llm"])).find(m => m.id === "gemini/gemini-2.5-pro")?.capabilities.contextWindow).toBe(11111);
  expect((await buildModelsList(["stt"])).find(m => m.id === "gemini/gemini-2.5-pro")?.capabilities.contextWindow).toBe(22222);
});
it("applies custom vision false before vision filtering in the actual kind route", async () => {
  connect("anthropic");
  mocks.getCustomModels.mockResolvedValue([{ providerAlias: "anthropic", id: "claude-sonnet-4-6", caps: { vision: false } }]);
  const { GET } = await import("@/app/api/v1/models/[...model]/route.js");
  const { data } = await (await GET(null, { params: Promise.resolve({ model: ["image-to-text"] }) })).json();
  expect(data.some(m => m.id === "anthropic/claude-sonnet-4-6")).toBe(false);
});
it("preserves noAuth connection prefixes, whitelists, disabled lists and kind filters", async () => {
  const id = PROVIDER_MODELS["edge-tts"][0].id;
  connect("edge-tts", { prefix: "speech", enabledModels: [id] });
  expect((await buildModelsList(["tts"])).filter(m => m.owned_by === "speech").map(m => m.id)).toEqual([`speech/${id}`]);
  expect((await buildModelsList(["llm"])).some(m => m.owned_by === "speech")).toBe(false);
  mocks.getDisabledModels.mockResolvedValue({ "edge-tts": [id] });
  expect((await buildModelsList(["tts"])).some(m => m.owned_by === "speech")).toBe(false);
});

it("hides dispatch aliases of a disabled model and keeps review-only disables scoped", async () => {
  connect("codex", { enabledModels: ["gpt-6-sol", "gpt-6-sol-review", "gpt-6-luna", "gpt-6-luna-review"] });
  mocks.getDisabledModels.mockResolvedValue({ cx: ["gpt-6-sol(max)", "gpt-6-luna-review"] });
  const rows = await buildModelsList(["llm"]);
  expect(rows.filter(row => row.owned_by === "cx").map(row => row.id)).toEqual(["cx/gpt-6-luna"]);
});


it("does not overlay another provider's custom declaration", async () => {
  connect("anthropic", { enabledModels: ["claude-sonnet-4-6"] });
  mocks.getCustomModels.mockResolvedValue([{ providerAlias: "openrouter", id: "claude-sonnet-4-6", caps: { vision: false, contextWindow: 1 } }]);
  const row = (await buildModelsList(["llm"])).find(m => m.id === "anthropic/claude-sonnet-4-6");
  expect(row.capabilities.vision).toBe(true);
  expect(row.capabilities.contextWindow).not.toBe(1);
});
it.each([{}, { architecture: { input_modalities: ["image"] } }])("merges untyped live media metadata without losing the service floor (%j)", async metadata => {
  mocks.getProviderConnections.mockResolvedValue([{ provider: "fal-ai", apiKey: "fixture" }]);
  mocks.live.mockResolvedValue([{ id: "fal-ai/flux/schnell", ...metadata }]);
  const row = (await buildModelsList(["image"])).find(m => m.id === "fal/fal-ai/flux/schnell");
  expect(row.capabilities.imageOutput).toBe(true);
  if (metadata.architecture) expect(row.capabilities.vision).toBe(true);
  expect((await buildModelsList(["imageToText"])).some(m => m.id === row.id)).toBe(false);
});


it("maps Zed's typed image/thinking/tool booleans without inventing capabilities", async () => {
  mocks.getProviderConnections.mockResolvedValue([{ provider: "zed", accessToken: "zed-fixture" }]);
  mocks.live.mockResolvedValue({ models: [{ id: "claude-sonnet-4-6", supportsImages: false, supportsThinking: false, supportsTools: false }] });
  const row = (await buildModelsList(["llm"])).find(m => m.id === "zd/claude-sonnet-4-6");
  expect(row.capabilities).toMatchObject({ vision: false, reasoning: false, tools: false });
});
it("applies imageToText declarations as chat-input overrides before vision filtering", async () => {
  connect("anthropic");
  mocks.getCustomModels.mockResolvedValue([{ providerAlias: "anthropic", id: "claude-sonnet-4-6", type: "imageToText", caps: { vision: false, contextWindow: 333333 } }]);
  expect((await buildModelsList(["llm"])).find(m => m.id === "anthropic/claude-sonnet-4-6").capabilities).toMatchObject({ vision: false, contextWindow: 333333 });
  expect((await buildModelsList(["imageToText"])).some(m => m.id === "anthropic/claude-sonnet-4-6")).toBe(false);
});

describe("active account model selections (#6301, #4205)", () => {
  const row = (provider, enabledModels, options = {}) => ({
    provider, accessToken: `proof-${provider}`, providerSpecificData: { enabledModels }, ...options,
  });
  const ids = async alias => (await buildModelsList(["llm"])).filter(m => m.owned_by === alias).map(m => m.id);

  it.each([false, true])("combines restricted accounts without widening a native namespace (reversed=%s)", async reverse => {
    const native = "poolside/laguna-s-2.1";
    const pool = [
      row("poolside", [native, " ps/other ", "poolside/other", 42, null, " "]),
      row("ps", [`ps/${native}`, "poolside/alpha", "second"]),
      row("poolside", [], { isActive: false }),
    ];
    mocks.getProviderConnections.mockResolvedValue(reverse ? pool.reverse() : pool);
    mocks.getDisabledModels.mockResolvedValue({ poolside: ["second"] });
    expect(await ids("ps")).toEqual(["ps/alpha", "ps/other", `ps/${native}`]);
    expect(mocks.live).not.toHaveBeenCalled();
    expect(mocks.proxy).not.toHaveBeenCalled();
  });

  it("does not strip an unlisted operator model's native namespace into a new visible ID", async () => {
    mocks.getProviderConnections.mockResolvedValue([row("nvidia", ["nvidia/private-selector", "nvidia/another"])]);
    mocks.getCustomModels.mockResolvedValue([
      { providerAlias: "nvidia", id: "nvidia/private-selector", caps: { unlisted: true } },
      { providerAlias: "nvidia", id: "nvidia/another" },
    ]);
    expect(await ids("nvidia")).toEqual(["nvidia/nvidia/another"]);
  });

  it("does not let siblings restrict a complete static catalog, or allow malformed entries to open it", async () => {
    const restricted = row("codex", ["gpt-6-luna"]);
    const open = row("codex", [], { accessToken: null });
    mocks.getProviderConnections.mockResolvedValue([open]);
    const unrestricted = await ids("cx");
    expect(unrestricted).toContain("cx/gpt-6.1-sol");
    for (const accounts of [[restricted, open], [open, restricted]]) {
      mocks.getProviderConnections.mockResolvedValue(accounts);
      expect(await ids("cx")).toEqual(unrestricted);
    }
    mocks.getProviderConnections.mockResolvedValue([row("codex", [" ", null, { id: "gpt-6-luna" }, "cx/"])]);
    expect(await ids("cx")).toEqual([]);
    expect(mocks.proxy).not.toHaveBeenCalled();
  });

  it("keeps an explicit Copilot union offline, then admits only the first unrestricted credential and its proxy", async () => {
    const accounts = [
      row("github", ["gh/alpha", "gh/disabled"]), row("github", ["github/beta", "gh/alpha"]),
      row("github", undefined, { isActive: false }),
    ];
    mocks.getDisabledModels.mockResolvedValue({ github: ["disabled", "blocked-live"] });
    mocks.getProviderConnections.mockResolvedValue(accounts);
    expect(await ids("gh")).toEqual(["gh/alpha", "gh/beta"]);
    expect(mocks.live).not.toHaveBeenCalled();
    accounts.push(row("github", [], { accessToken: "preferred", providerSpecificData: { proxyPoolId: "chosen" } }),
      row("github", [], { accessToken: "unrelated" }));
    mocks.proxy.mockResolvedValue({ strictProxy: true, proxyPoolId: "chosen" });
    mocks.live.mockResolvedValue({ models: [{ id: "dynamic" }, { id: "blocked-live" }, { id: "alpha" }] });
    expect(await ids("gh")).toEqual(["gh/dynamic", "gh/alpha", "gh/beta"]);
    expect(mocks.live).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ accessToken: "preferred" }),
      expect.objectContaining({ proxyOptions: { strictProxy: true, proxyPoolId: "chosen" } }));
    expect(mocks.proxy).toHaveBeenCalledExactlyOnceWith({ proxyPoolId: "chosen" });
  });

  it("uses stable node IDs for ambiguous enabled-only compatible accounts and never probes their custom origins", async () => {
    const provider = "openai-compatible-chat-fixture";
    mocks.getProviderNodes.mockResolvedValue([{ id: provider, prefix: "cx" }]);
    mocks.getProviderConnections.mockResolvedValue([
      row(provider, ["vendor/local-model"], { apiKey: "fixture" }),
      row(provider, [`${provider}/other`], { apiKey: "fixture" }),
    ]);
    expect(await ids(provider)).toEqual([`${provider}/other`, `${provider}/vendor/local-model`]);
    expect(await ids("cx")).toEqual([]);
    expect(mocks.proxy).not.toHaveBeenCalled();
  });
});

describe("bounded live catalog discovery", () => {
  const turn = () => new Promise(resolve => setImmediate(resolve));
  const account = (provider, options = {}) => ({
    provider, isActive: true, apiKey: `key-${provider}`, providerSpecificData: { proxyPoolId: provider, ...options },
  });

  it("overlaps native and generic catalogs but keeps the first account, collision, alias and combo order", async () => {
    const live = ["kimi", "tokenrouter", "claude", "groq", "openai", "mistral"];
    mocks.getProviderConnections.mockResolvedValue([
      { ...account("kimi"), isActive: false, apiKey: "inactive" },
      account("kimi", { prefix: "shared" }),
      { ...account("kimi"), apiKey: "second" },
      account("openai-compatible-local", { prefix: "node" }),
      account("tokenrouter", { prefix: "shared" }),
      account("deepseek", { enabledModels: ["chosen"] }),
      account("anthropic"),
      account("claude"), account("groq"), account("openai"), account("mistral"),
    ]);
    mocks.getDisabledModels.mockResolvedValue({ anthropic: ["*"] });
    mocks.getCombos.mockResolvedValue([{ name: "combo", models: ["kimi/same"] }]);
    mocks.getCustomModels.mockResolvedValue([
      { providerAlias: "node", id: "custom" },
      { providerAlias: "openai-compatible-local", id: "custom", caps: { contextWindow: 333 } },
    ]);
    mocks.getModelAliases.mockResolvedValue({
      a: "node/first", b: "openai-compatible-local/second", c: "node/third", d: "node/first",
    });
    mocks.proxy.mockImplementation(async ({ proxyPoolId }) => ({ strictProxy: true, proxyPoolId }));
    const gates = new Map(live.map(id => [id, Promise.withResolvers()]));
    const started = [];
    const finished = [];
    let peak = 0;
    mocks.live.mockImplementation(async (provider, key, options) => {
      started.push([provider, key, options.proxyOptions]);
      peak = Math.max(peak, started.length - finished.length);
      await gates.get(provider).promise;
      finished.push(provider);
      if (provider === "claude") throw new Error("synthetic lookup failure");
      if (provider === "kimi" || provider === "tokenrouter") {
        return [{ id: "same", contextWindow: provider === "kimi" ? 111 : 222 }, { id: provider }];
      }
      return [{ id: `live-${provider}` }];
    });
    const building = buildModelsList(["llm"]);
    let rows;
    try {
      await turn();
      expect(started.map(call => call[0])).toEqual(live.slice(0, 4));
      for (const id of ["claude", "groq", "mistral", "openai", "tokenrouter", "kimi"]) {
        gates.get(id).resolve();
        await turn();
      }
      expect(finished).toEqual(["claude", "groq", "mistral", "openai", "tokenrouter", "kimi"]);
    } finally {
      for (const gate of gates.values()) gate.resolve();
      rows = await building;
    }
    expect(peak).toBe(4);
    expect(started).toEqual(live.map(id => [id, `key-${id}`, { strictProxy: true, proxyPoolId: id }]));
    expect(mocks.proxy).toHaveBeenCalledTimes(live.length);
    expect(rows[0]).toMatchObject({ id: "combo", context_length: 111 });
    expect(rows.filter(row => row.id === "shared/same")).toMatchObject([{ context_length: 111 }]);
    expect(rows.find(row => row.id === "node/custom")).toMatchObject({ context_length: 333 });
    const ordered = [
      "shared/kimi", "node/custom", "node/first", "node/second", "node/third", "shared/tokenrouter",
      "ds/chosen", "groq/live-groq", "openai/live-openai", "mistral/live-mistral",
    ];
    expect(rows.map(row => row.id).filter(id => ordered.includes(id))).toEqual(ordered);
    expect(rows.some(row => row.owned_by === "cc")).toBe(true);
    expect(rows.some(row => row.owned_by === "anthropic")).toBe(false);
    expect(await buildModelsList(["llm"])).toEqual(rows);
  });

  it("bounds read-ahead behind a stalled first account and never retries a missing proxy directly", async () => {
    const providers = ["kimi", "tokenrouter", "groq", "openai", "mistral", "cerebras", "xai", "together", "chutes"];
    const gate = Promise.withResolvers();
    const prepared = [];
    mocks.getProviderConnections.mockResolvedValue(providers.map(id => account(id)));
    mocks.proxy.mockImplementation(async ({ proxyPoolId }) => {
      prepared.push(proxyPoolId);
      if (proxyPoolId === "mistral") throw new Error("synthetic unavailable pool");
      return { strictProxy: true, proxyPoolId };
    });
    mocks.live.mockImplementation(async provider => {
      if (provider === "kimi") await gate.promise;
      return [{ id: `from-${provider}` }];
    });
    const building = buildModelsList(["llm"]);
    try {
      await turn();
      expect(prepared).toEqual(providers.slice(0, 8));
    } finally {
      gate.resolve();
    }
    const rows = await building;
    expect(prepared).toEqual(providers);
    expect(mocks.live.mock.calls.map(call => call[0])).toEqual(providers.filter(id => id !== "mistral"));
    expect(rows.some(row => row.owned_by === "mistral")).toBe(true);
    expect(rows.some(row => row.id.endsWith("/from-chutes"))).toBe(true);
  });

  it("shares the probe cap across builders and discards queued credentials after an import", async () => {
    const gate = Promise.withResolvers();
    const started = [];
    mocks.getProviderConnections.mockResolvedValue([account("kimi"), account("claude")]);
    mocks.live.mockImplementation(async (provider, key) => {
      started.push(key);
      await gate.promise;
      return [{ id: `pre-import-${provider}` }];
    });
    const building = Promise.allSettled(Array.from({ length: 17 }, () => buildModelsList(["llm"])));
    try {
      await turn();
      expect(started).toHaveLength(4);
      advanceDbImportGeneration();
      mocks.getProviderConnections.mockResolvedValue([{ ...account("kimi"), apiKey: "replacement" }]);
    } finally {
      gate.resolve();
    }
    const outcomes = await building;
    expect(outcomes.filter(result => result.status === "rejected" && /imported/.test(result.reason.message))).toHaveLength(16);
    expect(outcomes.filter(result => result.status === "rejected" && /capacity/.test(result.reason.message))).toHaveLength(1);
    expect(started).toHaveLength(4);
    mocks.live.mockResolvedValue([{ id: "new-model" }]);
    const fresh = await buildModelsList(["llm"]);
    expect(fresh.some(row => row.id.endsWith("/new-model"))).toBe(true);
    expect(fresh.some(row => row.id.includes("pre-import-"))).toBe(false);
    expect(mocks.live).toHaveBeenLastCalledWith("kimi", "replacement", expect.anything());
  });
});

describe("catalog discovery identity", () => {
  it.each([
    ["poolside", "poolside/laguna-s-2.1", "llm"],
    ["nvidia", "nvidia/nemotron-3-ultra-550b-a55b", "llm"],
    ["fal-ai", "fal-ai/flux/schnell", "image"],
  ])("preserves %s native namespace through discovery, parsing and upstream lookup", async (provider, id, kind) => {
    const alias = PROVIDER_ID_TO_ALIAS[provider] || provider;
    const outputAlias = provider === "fal-ai" ? "fal" : provider === "poolside" ? "ps" : alias;
    expect(PROVIDER_MODELS[alias].some(m => m.id === id)).toBe(true);
    for (const enabledModels of [undefined, [id], [`${alias}/${id}`]]) {
      connect(provider, { enabledModels });
      const listed = await buildModelsList([kind]);
      const entry = listed.find(m => m.id === `${outputAlias}/${id}`);
      expect(entry).toBeDefined();
      const parsed = parseModel(entry.id);
      expect(parsed.model).toBe(id);
      expect(getModelUpstreamId(alias, parsed.model)).toBe(id);
    }
  });
  it("strips an actual configured routing prefix without altering vendor namespaces", async () => {
    connect("poolside", { prefix: "mine", enabledModels: ["mine/poolside/laguna-s-2.1"] });
    expect((await buildModelsList(["llm"])).some(m => m.id === "mine/poolside/laguna-s-2.1")).toBe(true);
  });
});


describe("catalog live and declared metadata", () => {
  it("publishes API versus CLI provenance and never restores guessed static limits", async () => {
    connect("codex", { enabledModels: ["gpt-6.1-sol"] });
    const sol = (await buildModelsList(["llm"])).find(m => m.id === "cx/gpt-6.1-sol");
    // The CLI ceiling stays recorded, but the published window is the API one:
    // the Codex route used to advertise 872000 while the backend accepted
    // 902,486 input tokens (true ceiling apiMaxInput 922,000).
    expect(sol.metadata.limits).toMatchObject({
      cliMaxContext: 872000, apiContextWindow: 1050000, apiMaxInput: 922000,
    });
    expect(sol.context_length).toBe(1050000);
    // maxOutput is now sourced (models.dev + live gateway), so it is published.
    expect(sol.max_completion_tokens).toBe(128000);
    // A provider whose output limit is genuinely unknown must stay unset — the
    // rule that "unknown is not a guess" still holds.
    connect("grok-cli", { enabledModels: ["grok-build"] });
    const grok = (await buildModelsList(["llm"])).find(m => m.id === "gcli/grok-build");
    expect(grok.capabilities.maxOutput).toBeNull();
    expect(grok).not.toHaveProperty("max_completion_tokens");
  });
  it.each(["qoder", "zed", "grok-cli", "kiro"])("retains %s typed live limits and explicit false", async provider => {
    mocks.getProviderConnections.mockResolvedValue([{ provider, accessToken: "catalog-fixture" }]);
    mocks.live.mockResolvedValue({ models: [{ id: "claude-sonnet-4-6", contextLength: 123456, maxOutputTokens: 12345, supportsTools: false, capabilities: { vision: false } }] });
    const row = (await buildModelsList(["llm"])).find(m => m.id.endsWith("/claude-sonnet-4-6"));
    expect(row).toMatchObject({ context_length: 123456, max_completion_tokens: 12345, capabilities: { vision: false, reasoning: true } });
    if (provider === "zed") expect(row.capabilities.tools).toBe(false);
  });
  it("merges partial live metadata above static capabilities and custom last", async () => {
    mocks.getProviderConnections.mockResolvedValue([{ provider: "anthropic", apiKey: "fixture" }]);
    mocks.live.mockResolvedValue([{ id: "claude-sonnet-4-6", capabilities: { contextWindow: 900000 } }]);
    let row = (await buildModelsList(["llm"])).find(m => m.id === "anthropic/claude-sonnet-4-6");
    expect(row.capabilities).toMatchObject({ contextWindow: 900000, vision: true, reasoning: true });
    mocks.getCustomModels.mockResolvedValue([{ providerAlias: "anthropic", id: "claude-sonnet-4-6", caps: { vision: false, contextWindow: 333333 } }]);
    row = (await buildModelsList(["llm"])).find(m => m.id === "anthropic/claude-sonnet-4-6");
    expect(row.capabilities).toMatchObject({ contextWindow: 333333, vision: false, reasoning: true });
  });
  it.each([false, true])("preserves custom per-kind metadata in either declaration order (%s)", async reverse => {
    connect("gemini");
    const custom = [
      { providerAlias: "gemini", id: "fixture-shared", type: "llm", caps: { vision: false, contextWindow: 11111 } },
      { providerAlias: "gemini", id: "fixture-shared", type: "stt", caps: { vision: true, contextWindow: 22222 } },
    ];
    mocks.getCustomModels.mockResolvedValue(reverse ? custom.reverse() : custom);
    expect((await buildModelsList(["llm"])).find(m => m.id.endsWith("/fixture-shared"))?.capabilities).toMatchObject({ vision: false, contextWindow: 11111 });
    expect((await buildModelsList(["stt"])).find(m => m.id.endsWith("/fixture-shared"))?.capabilities).toMatchObject({ audioInput: true, contextWindow: 22222 });
  });
  it("applies built-in custom overrides only once their provider is connected", async () => {
    mocks.getCustomModels.mockResolvedValue([{ providerAlias: "codex", id: "gpt-6.1-sol", caps: { vision: false, contextWindow: 333333 } }]);
    expect((await buildModelsList(["llm"])).some(m => m.id === "cx/gpt-6.1-sol")).toBe(false);
    connect("codex", { enabledModels: ["gpt-6.1-sol"] });
    expect((await buildModelsList(["llm"])).find(m => m.id === "cx/gpt-6.1-sol")).toMatchObject({ context_length: 333333, capabilities: { vision: false } });
  });
  it("preserves service capability floors under architecture-only live rows", async () => {
    mocks.getProviderConnections.mockResolvedValue([{ provider: "openai", apiKey: "fixture" }]);
    mocks.live.mockResolvedValue([{ id: "gpt-transcribe", kind: "stt", architecture: { input_modalities: ["image"] } }]);
    expect((await buildModelsList(["stt"])).find(m => m.id === "openai/gpt-transcribe")?.capabilities).toMatchObject({ audioInput: true, vision: true });
  });
  it("retains both intentional Gemini chat and STT kinds in a whitelist", async () => {
    // Flash-Lite still has both documented kinds. Prior-use eligibility does
    // not make this deprecated, or establish that this fixture owns access.
    connect("gemini", { enabledModels: ["gemini-2.5-flash-lite"] });
    for (const kind of ["llm", "stt"]) expect((await buildModelsList([kind])).some(m => m.id === "gemini/gemini-2.5-flash-lite")).toBe(true);
  });

  it("retains Flash-Lite's prior-use eligibility across kinds", async () => {
    const model = "gemini-2.5-flash-lite";
    connect("gemini", { enabledModels: [model] });
    for (const kind of ["llm", "stt", "imageToText"]) {
      const row = (await buildModelsList([kind])).find(m => m.id === `gemini/${model}`);
      expect(row, kind).toBeDefined();
      expect(row.metadata?.limits?.routeAvailable).not.toBe(false);
      expect(row.metadata?.limits?.accountEligibility).toBe("prior-use-required");
    }
  });
  it.each([
    ["gemini-2.5-pro", 1.25, 10],
    ["gemini-2.5-flash", 0.3, 2.5],
  ])("hides deprecated %s advertisements while retaining historical metadata", async (model, input, output) => {
    connect("gemini", { enabledModels: [model] });
    for (const kind of ["llm", "stt", "imageToText"]) {
      expect((await buildModelsList([kind])).some(row => row.id === `gemini/${model}`), kind).toBe(false);
    }
    expect(PROVIDER_MODELS.gemini.filter(row => row.id === model)).toHaveLength(2);
    expect(getModelUpstreamId("gemini", model)).toBe(model);
    expect(getReviewedModelMetadata("gemini", model)).toMatchObject({
      capabilities: { audioInput: true, vision: true },
      pricing: { input, output },
      billing: { currency: "USD", unit: "1M tokens" },
      limits: { lifecycleStatus: "deprecated", accountEligibility: "prior-use-required", shutdownDate: "2026-12-01" },
    });
    const metadata = getReviewedModelMetadata("gemini", model);
    expect(metadata.limits.note).toContain("reviewed 2026-11-04");
    expect(metadata.sources).toContain("https://ai.google.dev/gemini-api/docs/deprecations");
  });
  it.each([[[]], [[{ provider: "openai" }]]])("lists noAuth independently of unrelated connections (%j)", async connections => {
    mocks.getProviderConnections.mockResolvedValue(connections);
    const ids = (await buildModelsList(["tts"])).map(m => m.id);
    expect(ids).toContain(`edge-tts/${PROVIDER_MODELS["edge-tts"][0].id}`);
    expect(ids).toContain("coqui/tts_models/en/ljspeech/tacotron2-DDC");
    expect((await buildModelsList(["webSearch"])).some(m => m.id === "searxng/search")).toBe(true);
    mocks.getDisabledModels.mockResolvedValue({ searxng: ["search"], "edge-tts": [PROVIDER_MODELS["edge-tts"][0].id] });
    expect((await buildModelsList(["webSearch"])).some(m => m.id === "searxng/search")).toBe(false);
    expect((await buildModelsList(["tts"])).some(m => m.id === `edge-tts/${PROVIDER_MODELS["edge-tts"][0].id}`)).toBe(false);
  });
});
