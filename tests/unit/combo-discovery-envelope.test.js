import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const network = vi.hoisted(() => vi.fn());
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: network, getEnvProxyUrl: () => null }));
vi.mock("@/dashboardGuard", () => ({ hasValidCliToken: async () => true, isAuthenticated: async () => false }));
let root, db, list, lookup, reference, discover, declared;
const request = path => new Request(`http://localhost${path}`);
const detail = id => lookup(request(`/v1/models/${id}`), { params: { model: id.split("/") } });
const info = (id, kind = "llm") => reference(request(`/v1/models/info?${new URLSearchParams({ id, kind })}`));
const account = (provider, extra = {}) => db.createProviderConnection({ provider, authType: "apikey", name: provider, ...extra });
const combo = (name, models, kind) => db.createCombo({ name, models, kind });
const save = (providerAlias, id, caps, type) => db.addCustomModel({ providerAlias, id, caps, type });
async function rows(handler = list) {
  const response = await handler(request(handler === list ? "/v1/models" : "/api/combos/discovery"));
  expect(response.status).toBe(200);
  return new Map((await response.json()).data.map(row => [row.id, row]));
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "kitsune-combo-envelope-"));
  vi.stubEnv("HOME", root);
  vi.stubEnv("DATA_DIR", join(root, "data"));
  vi.stubEnv("KITSUNE_ROUTER_MIGRATION", "skip");
  vi.stubEnv("MODEL_CATALOG_SYNC", "off");
  vi.stubGlobal("_dbAdapter", undefined);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected direct network request"); }));
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  ({ GET: list } = await import("@/app/api/v1/models/route.js"));
  ({ GET: lookup } = await import("@/app/api/v1/models/[...model]/route.js"));
  ({ GET: reference } = await import("@/app/api/v1/models/info/route.js"));
  ({ GET: discover } = await import("@/app/api/combos/discovery/route.js"));
  ({ getDeclaredModelCaps: declared } = await import("open-sse/providers/declaredCaps.js"));
});
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-26T00:00:00Z"));
  network.mockReset().mockRejectedValue(new Error("Unexpected catalog request"));
});
afterEach(async () => {
  await db.closeDb();
  await rm(join(root, "data"), { recursive: true, force: true });
  vi.restoreAllMocks();
  expect(fetch).not.toHaveBeenCalled();
});
afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
  await rm(root, { recursive: true, force: true });
});

describe("effective chat declarations", () => {
  it.each([false, true])("resolves partial CodeBuddy declarations per region and field, not storage order (reverse=%s)", async reverse => {
    const id = "glm-5.3-flash";
    await account("codebuddy-cn", { providerSpecificData: { enabledModels: [id] } });
    const declarations = [
      ["cbcn", id, { contextWindow: 1000000, maxInput: 940000, vision: true, reasoning: true }],
      ["codebuddy-cn", id, { maxOutput: 24000, vision: false }],
      ["cbai", id, { contextWindow: 300000, maxInput: 120000, vision: true }],
    ];
    for (const declaration of reverse ? declarations.reverse() : declarations) await save(...declaration);
    await db.setModelAlias("short", { provider: "cbcn", model: id });
    await combo("inner", ["short"]);
    await combo("outer", ["inner", `codebuddy-cn/${id}`]);
    const caps = { contextWindow: 1000000, maxInput: 940000, maxOutput: 24000, vision: false, reasoning: true };
    const projected = { context_length: 1000000, max_input_tokens: 940000, max_completion_tokens: 24000, capabilities: caps };
    for (const provider of ["cbcn", "codebuddy-cn"]) {
      expect(await declared(provider, id)).toMatchObject(caps);
      expect(await (await info(`${provider}/${id}`)).json()).toMatchObject(projected);
    }
    expect(await declared("cbai", id)).toMatchObject({ contextWindow: 300000, vision: true });
    expect(await (await info("outer")).json()).toMatchObject({ ...projected, endpoint: "/v1/chat/completions" });
    expect(await (await detail("outer")).json()).toMatchObject(projected);
    const data = await rows();
    for (const name of ["outer", "inner", `cbcn/${id}`]) expect(data.get(name)).toMatchObject(projected);
    expect((await rows(discover)).get("outer")).toMatchObject({ context_length: 1000000, capabilities: { vision: false, reasoning: true } });
    expect(network).not.toHaveBeenCalled();
  });

  it("does not borrow the short sibling's overrides for a literal self-prefixed native registration", async () => {
    const id = "nvidia/vendor/new-selector";
    await account("nvidia", { providerSpecificData: { enabledModels: [id] } });
    await save("nvidia", "vendor/new-selector", { contextWindow: 40000, vision: true });
    await save("nvidia", id);
    await combo("native", [`nvidia/${id}`]);
    expect(await declared("nvidia", id)).toBeUndefined();
    expect(await declared("nvidia", "vendor/new-selector")).toMatchObject({ contextWindow: 40000, vision: true });
    const data = await rows();
    expect(data.get(`nvidia/${id}`)).not.toHaveProperty("context_length");
    expect(data.get("native")).not.toHaveProperty("context_length");
    expect(network).not.toHaveBeenCalled();
  });

  it.each([false, true])("combines only an owned node prefix and applies the Chat wire after merging image input (reverse=%s)", async reverse => {
    const provider = "openai-compatible-responses-pool";
    const id = "pool/vendor/opaque(high)";
    await db.createProviderNode({ id: provider, prefix: "pool", type: "openai-compatible", apiType: "responses", name: "Pool" });
    await account(provider, { providerSpecificData: { prefix: "pool" } });
    const declarations = [
      ["pool", id, { unlisted: true, contextWindow: 82000, vision: true, upstreamApi: "responses" }],
      [provider, id, { vision: false, maxOutput: 4600, upstreamApi: "chat" }],
      ["pool", id, { maxInput: 64000, audioInput: true, upstreamApi: "responses" }, "imageToText"],
    ];
    for (const declaration of reverse ? declarations.reverse() : declarations) await save(...declaration);
    await db.setModelAlias("saved", `pool/${id}[1m]`);
    await combo("nested", ["saved"]);
    const expected = { vision: false, audioInput: true, contextWindow: 82000, maxInput: 64000, maxOutput: 4600 };
    expect(await declared(provider, id)).toMatchObject({ ...expected, upstreamApi: "chat" });
    const { resolveModelCapabilities } = await import("@/sse/services/model.js");
    const ranked = await resolveModelCapabilities(["nested"], new Set(["audioInput"]));
    expect(ranked.get("nested")).toMatchObject(expected);
    expect(await declared(provider, "vendor/opaque(high)")).toBeUndefined();
    const data = await rows();
    expect([...data.keys()].filter(key => key.startsWith("pool/"))).toEqual([]);
    expect(data.get("nested").capabilities).toMatchObject(expected);
    expect((await info(`${provider}/${id}`)).status).toBe(404);
    expect((await detail(`pool/${id}`)).status).toBe(404);
    expect((await rows(discover)).get("nested").capabilities.audioInput).toBe(true);
    await db.addCustomModel({ providerAlias: provider, id, resetCaps: ["upstreamApi"] });
    const reset = await declared(provider, id);
    expect(reset).toMatchObject({ ...expected, audioInput: false });
    expect(reset).not.toHaveProperty("upstreamApi");
    expect((await rows()).get("nested").capabilities.audioInput).toBe(false);
    await db.createProviderNode({ id: "openai-compatible-chat-other", prefix: "pool", type: "openai-compatible", name: "Other" });
    expect(await declared(provider, id)).toEqual({ vision: false, maxOutput: 4600 });
    expect(await declared("openai-compatible-chat-other", id)).toBeUndefined();
    expect(network).not.toHaveBeenCalled();
  });
});

describe("portable combo metadata", () => {
  it("intersects the actual effort choices and budget ranges without exposing private seats or stale sibling fields", async () => {
    await account("openai", { apiKey: "fixture-openai" });
    await save("openai", "private-seat", { unlisted: true });
    await db.setModelAlias("saved", "openai/private-seat");
    await combo("inner", ["saved"]);
    await combo("mixed", ["inner", "openai/wide"]);
    await combo("pinned", ["mixed", "openai/wide(high)"]);
    await combo("partial", ["openai/partial", "mixed"]);
    await combo("legacy", ["unknown-bare", "mixed"]);
    await combo("disjoint", ["mixed", "openai/low-only"]);
    const live = (id, efforts, min, max, more = {}) => ({ id, capabilities: {
      context_length: 120000, max_input_tokens: 110000, max_output_tokens: 10000,
      reasoning: true, tools: true, thinkingEffortSupported: true, thinkingEfforts: efforts,
      thinkingRange: { min, max, internal: "hidden-proof" }, ...more,
    } });
    network.mockResolvedValueOnce(Response.json({ data: [
      live("wide", ["none", "low", "high", "xhigh"], 1024, 8192),
      live("private-seat", ["none", "high", "xhigh", "max"], 2048, 7000, { max_output_tokens: 7400, thinkingCanDisable: false }),
      live("low-only", ["low"], 256, 512),
      { id: "partial", capabilities: { reasoning: true, maxInput: 61000, tools: false } },
    ] }));
    expect((await info("mixed")).status).toBe(200);
    expect(network).not.toHaveBeenCalled();
    const data = await rows();
    const common = { context_length: 120000, max_input_tokens: 110000, max_completion_tokens: 7400,
      thinking: { levels: ["high", "xhigh"] }, supported_reasoning_levels: ["high", "xhigh"],
      capabilities: { reasoning: true, tools: true, thinkingEfforts: ["high", "xhigh"], thinkingRange: { min: 2048, max: 7000 } } };
    expect(data.get("mixed")).toMatchObject(common);
    expect(await (await info("mixed")).json()).toMatchObject(common);
    expect(data.get("pinned").thinking.levels).toEqual(["high"]);
    expect(data.get("partial")).toMatchObject({ max_input_tokens: 61000, capabilities: { tools: false, reasoning: true } });
    for (const id of ["partial", "legacy"]) {
      expect(data.get(id)).not.toHaveProperty("context_length");
      expect(data.get(id)).not.toHaveProperty("max_completion_tokens");
    }
    for (const id of ["partial", "legacy", "disjoint"]) {
      expect(data.get(id)).not.toHaveProperty("thinking");
      expect(data.get(id).capabilities?.thinkingRange).toBeUndefined();
    }
    const view = await rows(discover);
    expect(view.get("mixed").thinking).toEqual(common.thinking);
    for (const catalog of [data, view]) expect(JSON.stringify([...catalog.values()])).not.toMatch(/private-seat|hidden-proof|fixture-openai/);
    expect(network).toHaveBeenCalledOnce();
  });

  it("uses exact Codex effort and review limits, not a CLI default or the name of the containing combo", async () => {
    await account("codex");
    await save("cx", "gpt-6.1-sol-review", { contextWindow: 400000 });
    await db.setModelAlias("review", { provider: "codex", model: "gpt-6.1-sol-review" });
    await combo("codex-tier", ["cx/gpt-6.1-sol(xhigh)"]);
    await combo("tier-and-review", ["codex-tier", "review"]);
    const data = await rows();
    expect(data.get("codex-tier")).toMatchObject({ context_length: 1050000, thinking: { levels: ["xhigh"] } });
    const expected = { context_length: 400000, max_completion_tokens: 128000, thinking: { levels: ["xhigh"] } };
    expect(data.get("tier-and-review")).toMatchObject(expected);
    expect((await rows(discover)).get("tier-and-review")).toMatchObject(expected);
    expect(await (await info("tier-and-review")).json()).toMatchObject(expected);
    expect(network).not.toHaveBeenCalled();
  });

  it("keeps Vertex overrides, disabled branches, manual pauses and non-chat declarations independent of seat order", async () => {
    const id = "gemini-4-carbon";
    await account("vertex", { providerSpecificData: { enabledModels: [id] } });
    await save("vx", id, { contextWindow: 400000, maxInput: 350000 });
    await account("github", { authType: "oauth", accessToken: "fixture-blocked" });
    await db.disableModels("github", ["blocked"]);
    await db.setModelAlias("disabled", "gh/blocked(high)");
    await account("codex", { authType: "oauth", accessToken: "fixture-paused", pausedUntil: "2099-01-01T00:00:00Z" });
    await account("openai", { providerSpecificData: { enabledModels: ["shared"] } });
    await save("openai", "shared", { maxInput: 10 }, "embedding");
    await combo("closed", ["disabled", "cx/gpt-6.1-sol"]);
    await combo("vector", ["openai/shared"], "embedding");
    await combo("selected", ["closed", "vector", "openai/shared", `vertex/${id}`]);
    const expected = { context_length: 400000, max_input_tokens: 350000, max_completion_tokens: 32768 };
    expect(await (await detail("selected")).json()).toMatchObject(expected);
    expect(await (await info("selected")).json()).toMatchObject(expected);
    expect(network).not.toHaveBeenCalled();
    await db.disableModels("gh", ["*"]);
    const data = await rows();
    expect(data.get("selected")).toMatchObject(expected);
    expect(data.get(`vx/${id}`)).toMatchObject(expected);
    expect(data.get("closed")).not.toHaveProperty("capabilities");
    expect(data.has("cx/gpt-6.1-sol")).toBe(false);
    await save("openai", "shared", { contextWindow: 25000, maxInput: 18000, maxOutput: 5000 });
    const direct = await (await detail("openai/shared")).json();
    expect(direct).toMatchObject({ context_length: 25000, max_input_tokens: 18000, max_completion_tokens: 5000 });
    expect((await rows()).get("openai/shared")).toEqual(direct);
    expect((await detail("openai//shared")).status).toBe(404);
    expect(network).not.toHaveBeenCalled();
  });

  it("uses a literal synced free variant's partial facts without assuming a paid sibling's output", async () => {
    const id = "vendor/nemotron-unregistered:free";
    await account("kilocode", { providerSpecificData: { enabledModels: [id] } });
    await combo("free-window", [`kc/${id}`]);
    const { setCatalogSource } = await import("open-sse/providers/capabilities.js");
    setCatalogSource({
      getLimits: (provider, model) => provider === "kilocode" && model === id
        ? { contextWindow: 1000000, maxInput: 910000 } : null,
      getModalities: (provider, model) => provider === "kilocode" && model === id ? { vision: true, private: "omit" } : null,
    });
    try {
      const data = await rows();
      for (const row of [data.get(`kc/${id}`), data.get("free-window"), (await rows(discover)).get("free-window")]) {
        expect(row).toMatchObject({ context_length: 1000000, max_input_tokens: 910000, capabilities: { vision: true } });
        expect(row).not.toHaveProperty("max_completion_tokens");
        expect(row.capabilities).not.toHaveProperty("private");
      }
    } finally {
      setCatalogSource(null);
    }
    expect(network).not.toHaveBeenCalled();
  });

  it("does not borrow a window, output or vision from the leaf name of a private free variant", async () => {
    const provider = "openai-compatible-chat-lab";
    const id = "vendor/ernie-5.5-flash-preview:free";
    await db.createProviderNode({ id: provider, prefix: "lab", type: "openai-compatible", name: "Lab" });
    await account(provider);
    await save(provider, id, { maxInput: 78000, vision: false });
    await combo("a-million", [`lab/${id}`, "lab/unlisted-llama-4"]);
    const data = await rows();
    const direct = data.get(`lab/${id}`);
    expect(direct).toMatchObject({ max_input_tokens: 78000, capabilities: { contextWindow: null, maxOutput: null, vision: false } });
    expect((await (await info(`${provider}/${id}`)).json()).capabilities).toEqual(direct.capabilities);
    for (const row of [direct, data.get("a-million"), (await rows(discover)).get("a-million")]) {
      expect(row).not.toHaveProperty("context_length");
      expect(row).not.toHaveProperty("max_completion_tokens");
    }
    expect(data.get("a-million")).not.toHaveProperty("max_input_tokens");
    expect(network).not.toHaveBeenCalled();
  });
});
