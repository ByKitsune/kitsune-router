import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MODEL_CATALOG_ERROR_COOLDOWN_MS } from "open-sse/config/modelCatalog.js";

// Real catalogs, SQLite revisions, handler responses and account selection.
// Replace only outbound network and the dashboard session boundary.
const fetchCatalog = vi.hoisted(() => vi.fn());
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: fetchCatalog, getEnvProxyUrl: () => null }));
vi.mock("@/dashboardGuard", () => ({ hasValidCliToken: async () => true, isAuthenticated: async () => false }));
let root, db, list, detail, reference, discover;
const request = (path, signal) => new Request(`http://localhost${path}`, { signal });
const get = id => detail(request(`/v1/models/${id}`), { params: { model: id.split("/") } });
const info = (id, kind = "llm") => reference(request(`/v1/models/info?${new URLSearchParams({ id, kind })}`));
const account = (provider, options = {}) => db.createProviderConnection({ provider, name: "fixture", authType: "apikey", ...options });
const publicRows = async () => {
  const response = await list(request("/v1/models"));
  expect(response.status).toBe(200);
  return (await response.json()).data;
};
const fixtureNow = Date.parse("2026-12-26T00:00:00Z");

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "kitsune-catalog-scope-"));
  vi.stubEnv("HOME", root);
  vi.stubEnv("DATA_DIR", join(root, "data"));
  vi.stubEnv("KITSUNE_ROUTER_MIGRATION", "skip");
  vi.stubEnv("MODEL_CATALOG_SYNC", "off");
  vi.stubGlobal("_dbAdapter", undefined);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected direct fetch"); }));
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  ({ GET: list } = await import("@/app/api/v1/models/route.js"));
  ({ GET: detail } = await import("@/app/api/v1/models/[...model]/route.js"));
  ({ GET: reference } = await import("@/app/api/v1/models/info/route.js"));
  ({ GET: discover } = await import("@/app/api/combos/discovery/route.js"));
});
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(fixtureNow);
  fetchCatalog.mockReset().mockRejectedValue(new Error("Unexpected catalog operation"));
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

describe("portable chat combo facts", () => {
  it("intersects live features and output ceilings across nested, aliased and unlisted seats without identifying them", async () => {
    await account("github", { authType: "oauth", accessToken: "synthetic-copilot" });
    const model = (id, vision, tools, limit) => ({ id, capabilities: { type: "chat",
      supports: { thinking: true, tool_calls: tools, vision },
      limits: { max_context_window_tokens: 65000, max_output_tokens: limit },
    } });
    fetchCatalog.mockResolvedValueOnce(Response.json({ data: [
      model("primary", true, true, 16000), model("private-seat", false, false, 4000), model("disabled", false, false, 1),
    ] }));
    await db.disableModels("github", ["disabled"]);
    await db.addCustomModel({ providerAlias: "gh", id: "private-seat", caps: { unlisted: true } });
    await db.setModelAlias("saved", { provider: "github", model: "private-seat" });
    await db.createCombo({ name: "solo", models: ["gh/primary", "gh/disabled"] });
    await db.createCombo({ name: "nested", models: ["solo", "saved"] });
    await db.createCombo({ name: "cycle", models: ["cycle", "solo"] });
    const rows = await publicRows();
    const solo = rows.find(row => row.id === "solo");
    const nested = rows.find(row => row.id === "nested");
    expect(solo).toMatchObject({ capabilities: { tools: true, vision: true, reasoning: true, maxOutput: 16000 } });
    expect(nested).toMatchObject({ context_length: 65000, max_completion_tokens: 4000,
      capabilities: { tools: false, vision: false, reasoning: true, maxOutput: 4000 } });
    expect(rows.find(row => row.id === "cycle")).not.toHaveProperty("capabilities");
    expect(JSON.stringify(rows)).not.toContain("private-seat");
    expect(await (await get("nested")).json()).toEqual(nested);
    const dashboard = await (await discover(request("/api/combos/discovery"))).json();
    expect(dashboard.data.find(row => row.id === "nested")).toMatchObject({
      max_completion_tokens: 4000, capabilities: { tools: false, vision: false, reasoning: true },
    });
    await db.disableModels("gh", ["private-seat"]);
    expect((await publicRows()).find(row => row.id === "nested")).toMatchObject({
      max_completion_tokens: 16000, capabilities: { tools: true, vision: true, reasoning: true },
    });
    expect(fetchCatalog).toHaveBeenCalledOnce();
  });

  it("does not restore a heuristic window or output after an explicit live unknown", async () => {
    const id = "vendor/deepseek-v4.1-private";
    await account("openai", { apiKey: "synthetic-api" });
    await db.createCombo({ name: "bounded", models: [`openai/${id}`] });
    fetchCatalog.mockResolvedValueOnce(Response.json({ data: [{ id,
      input_modalities: ["text", "image", "video", "pdf"],
      capabilities: { contextWindow: null, maxOutput: null, maxInput: 24000, tools: false, privateField: "hidden-value" },
    }] }));
    const rows = await publicRows();
    const model = rows.find(row => row.id === `openai/${id}`);
    expect(model.capabilities).toMatchObject({ contextWindow: null, maxOutput: null });
    for (const entry of [model, rows.find(row => row.id === "bounded")]) {
      expect(entry).not.toHaveProperty("context_length");
      expect(entry).not.toHaveProperty("max_completion_tokens");
      expect(entry).toMatchObject({ max_input_tokens: 24000, capabilities: { vision: true, videoInput: true, pdf: true, tools: false } });
    }
    expect(JSON.stringify(rows)).not.toContain("hidden-value");
  });
});

describe("model registration and display scope", () => {
  it.each([false, true])("merges Chat and image-input declarations independent of storage order, preserving a Chat denial (reverse=%s)", async reverse => {
    const id = "local/vendor-model";
    const provider = "openai-compatible-chat-lab";
    await db.createProviderNode({ id: provider, name: "Lab", type: "openai-compatible", prefix: "lab", apiType: "chat", baseUrl: "https://fixture.invalid/v1" });
    await account(provider, { providerSpecificData: { prefix: "lab" } });
    const declarations = [
      { providerAlias: provider, id, type: "llm", caps: { vision: false, maxInput: 7800 } },
      { providerAlias: "lab", id, type: "imageToText", caps: { contextWindow: 9800, maxOutputTokens: 2000 } },
    ];
    for (const declaration of reverse ? declarations.reverse() : declarations) await db.addCustomModel(declaration);
    const expected = { vision: false, contextWindow: 9800, maxInput: 7800, maxOutput: 2000 };
    for (const alias of [provider, "lab"]) expect((await (await info(`${alias}/${id}`)).json()).capabilities).toMatchObject(expected);
    const entry = (await publicRows()).find(row => row.id === `lab/${id}`);
    expect(entry).toMatchObject({ context_length: 9800, max_completion_tokens: 2000, capabilities: expected });
    expect(await (await get(`${provider}/${id}`)).json()).toEqual(entry);
    expect((await info(`lab/${id}`, "imageToText")).status).toBe(404);
    expect((await (await get("image-to-text")).json()).data.some(row => row.id === `lab/${id}`)).toBe(false);
    await db.disableModels("lab", [id]);
    expect((await info(`${provider}/${id}`)).status).toBe(404);
    expect((await get(`lab/${id}`)).status).toBe(404);
    expect(fetchCatalog).not.toHaveBeenCalled();
  });

  it("does not promote a saved Chat audio flag across compatible transports or overwrite its owner", async () => {
    const id = "shared-voice";
    for (const apiType of ["responses", "chat"]) {
      const provider = `openai-compatible-chat-${apiType}`;
      await db.createProviderNode({ id: provider, name: apiType, prefix: `lab-${apiType}`, type: "openai-compatible", apiType, baseUrl: "https://fixture.invalid/v1" });
      await account(provider, { providerSpecificData: { prefix: `lab-${apiType}`, apiType } });
      await db.addCustomModel({ providerAlias: provider, id, caps: { audioInput: true } });
      const row = await (await info(`lab-${apiType}/${id}`)).json();
      expect(row.capabilities.audioInput).toBe(apiType === "chat");
    }
    await db.createCombo({ name: "mixed-wires", models: [`lab-chat/${id}`, `lab-responses/${id}`] });
    const rows = await publicRows();
    expect(rows.find(row => row.id === `lab-chat/${id}`).capabilities.audioInput).toBe(true);
    expect(rows.find(row => row.id === "mixed-wires").capabilities.audioInput).toBe(false);
    expect((await db.getCustomModels()).map(row => row.caps.audioInput)).toEqual([true, true]);
    expect(fetchCatalog).not.toHaveBeenCalled();
  });

  it("keeps an alias-hidden model unlisted under a second owner without hiding its embedding sibling", async () => {
    const id = "vendor/shared";
    await account("github", { providerSpecificData: { enabledModels: [id] } });
    await db.addCustomModel({ providerAlias: "gh", id, caps: { unlisted: true } });
    await db.addCustomModel({ providerAlias: "github", id, caps: { contextWindow: 32000 } });
    await db.addCustomModel({ providerAlias: "github", id, type: "embedding", caps: { maxInput: 1234 } });
    await db.createCombo({ name: "saved-route", models: [`gh/${id}`] });
    const rows = await publicRows();
    expect(rows.some(row => row.id === `gh/${id}`)).toBe(false);
    expect(rows.find(row => row.id === "saved-route").context_length).toBe(32000);
    for (const owner of ["gh", "github"]) expect((await info(`${owner}/${id}`)).status).toBe(404);
    expect((await (await get("embedding")).json()).data).toContainEqual(expect.objectContaining({ id: `gh/${id}` }));
    expect((await info(`gh/${id}`, "embedding")).status).toBe(200);
    expect(fetchCatalog).not.toHaveBeenCalled();
  });

  it("keeps a configured disabled credential-free provider out of both lists and combo facts, not out of stored configuration", async () => {
    const id = "oc/deepseek-v4.1-flash-free";
    await db.createCombo({ name: "free-seat", models: [id] });
    const initial = await publicRows();
    expect(initial.some(row => row.id === id)).toBe(true);
    const free = await account("opencode", { isActive: false });
    const hidden = await publicRows();
    expect(hidden.some(row => row.owned_by === "oc")).toBe(false);
    expect(hidden.find(row => row.id === "free-seat")).not.toHaveProperty("capabilities");
    expect((await get(id)).status).toBe(404);
    await db.updateProviderConnection(free.id, { isActive: true, providerSpecificData: { enabledModels: [id] } });
    expect((await publicRows()).filter(row => row.owned_by === "oc").map(row => row.id)).toEqual([id]);
    expect((await db.getCombos())[0].models).toEqual([id]);
    expect(fetchCatalog).not.toHaveBeenCalled();
  });

  it("retains an exact native NVIDIA namespace and object alias when importing loaded local metadata", async () => {
    const { importCandidates, getProviderCustomModelRows } = await import("@/shared/utils/providerCustomModels.js");
    const { getModelInfo } = await import("@/sse/services/model.js");
    const native = "nvidia/nemotron-3.5-bolt-e4b";
    const opaque = "nvidia/new-selection";
    await account("nvidia", { providerSpecificData: { enabledModels: [native, opaque, "meta/literal"] } });
    await db.addCustomModel({ providerAlias: "nvidia", id: opaque });
    expect((await publicRows()).filter(row => row.owned_by === "nvidia").map(row => row.id))
      .toEqual([`nvidia/${native}`, `nvidia/${opaque}`, "nvidia/meta/literal"]);
    const aliases = getProviderCustomModelRows({ providerAlias: "nvidia", modelAliases: { saved: { provider: "nvidia", model: opaque } } });
    expect(aliases[0].fullModel).toBe(`nvidia/${opaque}`);
    expect(await getModelInfo(aliases[0].fullModel)).toMatchObject({ provider: "nvidia", model: opaque });
    await db.addCustomModel({ providerAlias: "nvidia", id: opaque, caps: { unlisted: true } });
    expect((await info(`nvidia/${opaque}`)).status).toBe(404);
    expect((await info(opaque)).status).toBe(404);
    const candidates = importCandidates([
      { id: opaque, meta: { n_ctx: 128144 }, contextLength: 999999, contextLengthEstimated: true, architecture: { input_modalities: ["text", "image"] } },
      { id: "text-only-vision", input_modalities: ["text"], capabilities: { max_output_tokens: 8192 } },
    ], [], "openai-compatible-chat-fixture", "chat");
    expect(candidates.map(row => row.model.caps)).toEqual([{ vision: true, contextWindow: 128144 }, { vision: false, maxOutput: 8192 }]);
  });
});

describe("literal native identifiers and cross-kind seats", () => {
  it("round-trips live NVIDIA chat and embedding IDs verbatim, without projecting a guessed single prefix", async () => {
    const { getModelInfo } = await import("@/sse/services/model.js");
    const { getModelUpstreamId } = await import("open-sse/config/providerModels.js");
    const chat = ["nvidia/nemotron-3.5-bolt-e4b", "nvidia/unregistered-literal", "meta/native-chat"];
    const embedding = "nvidia/nemotron-3.5-embed-8b";
    await account("nvidia", { apiKey: "synthetic-native" });
    fetchCatalog.mockResolvedValueOnce(Response.json({ data: [...chat, embedding].map(id => ({ id })) }));
    const ids = (await publicRows()).map(row => row.id);
    const vectors = (await (await get("embedding")).json()).data.map(row => row.id);
    for (const id of [...chat, embedding]) {
      const full = `nvidia/${id}`;
      expect(id === embedding ? vectors : ids).toContain(full);
      expect(await (await get(full)).json()).toMatchObject({ id: full });
      const parsed = await getModelInfo(full);
      expect(parsed.model).toBe(id);
      expect(getModelUpstreamId(parsed.provider, parsed.model)).toBe(id);
    }
    expect(ids).not.toContain("nvidia/unregistered-literal");
    expect(vectors).not.toContain(embedding);
    expect(fetchCatalog).toHaveBeenCalledOnce();
  });

  it("uses Chat declarations on a cold combo lookup even when an embedding was saved first", async () => {
    const id = "same-id";
    await account("openai", { providerSpecificData: { enabledModels: [id] } });
    await db.addCustomModel({ providerAlias: "openai", type: "embedding", id, caps: { maxInput: 48 } });
    await db.addCustomModel({ providerAlias: "openai", type: "llm", id, caps: { vision: true, maxInput: 96000 } });
    await db.createCombo({ name: "shared-id", models: [`openai/${id}`] });
    const cold = await (await get("shared-id")).json();
    expect(cold).toMatchObject({ max_input_tokens: 96000, capabilities: { vision: true } });
    expect((await publicRows()).find(row => row.id === "shared-id")).toEqual(cold);
    expect(fetchCatalog).not.toHaveBeenCalled();
  });
});

describe("discovery failures and account changes", () => {
  it("distinguishes an unreachable cold catalog from a definitive miss, honors cooldown, then recovers", async () => {
    await account("openai", { apiKey: "synthetic-api" });
    fetchCatalog.mockResolvedValueOnce(new Response("private-upstream-body", { status: 503 }))
      .mockResolvedValueOnce(Response.json({ data: [{ id: "restored" }] }));
    for (const id of ["restored", "unknown"]) {
      const response = await get(`openai/${id}`);
      expect(response.status).toBe(503);
      expect((await response.json()).error).toMatchObject({ code: "model_discovery_unavailable" });
    }
    expect((await get("openai/gpt-6.1-sol")).status).toBe(200);
    expect(fetchCatalog).toHaveBeenCalledOnce();
    Date.now.mockReturnValue(fixtureNow + MODEL_CATALOG_ERROR_COOLDOWN_MS + 1);
    expect((await get("openai/restored")).status).toBe(200);
    expect((await get("openai/unknown")).status).toBe(404);
    expect(fetchCatalog).toHaveBeenCalledTimes(2);
  });

  it("does not publish a cold detail or a filtered list whose configuration changed while reading", async () => {
    await account("openai", { apiKey: "synthetic-api" });
    fetchCatalog.mockImplementationOnce(async () => {
      await db.disableModels("openai", ["late-model"]);
      return Response.json({ data: [{ id: "late-model" }] });
    });
    expect((await get("openai/late-model")).status).toBe(503);
    expect((await get("openai/late-model")).status).toBe(404);
    expect(fetchCatalog).toHaveBeenCalledOnce();
    const gemini = await account("gemini", { providerSpecificData: { enabledModels: ["gemini-embedding-2"] } });
    await account("github", { authType: "oauth", accessToken: "synthetic-proof" });
    fetchCatalog.mockImplementationOnce(async () => {
      await db.updateProviderConnection(gemini.id, { isActive: false });
      return Response.json({ data: [{ id: "vector", capabilities: { type: "embeddings" } }] });
    });
    expect((await get("embedding")).status).toBe(503);
    const after = (await (await get("embedding")).json()).data;
    expect(after.some(row => row.id === "gemini/gemini-embedding-2")).toBe(false);
    expect(after.some(row => row.id === "gh/vector")).toBe(true);
    expect(fetchCatalog).toHaveBeenCalledTimes(2);
  });

  it("does not transfer the first Qoder account's cached catalog to a different registration using the same proof", async () => {
    const options = { authType: "oauth", accessToken: "synthetic-same", providerSpecificData: { userId: "synthetic-user" } };
    const first = await account("qoder", options);
    fetchCatalog.mockResolvedValueOnce(Response.json({ chat: [{ key: "original", max_output_tokens: 8000, is_vl: true, is_reasoning: false }] }))
      .mockResolvedValueOnce(Response.json({ chat: [{ key: "current", max_output_tokens: 2000, is_vl: false, is_reasoning: true }] }));
    const qoder = async () => (await publicRows()).filter(row => row.owned_by === "qd");
    expect(await qoder()).toMatchObject([{ id: "qd/original", max_completion_tokens: 8000, capabilities: { vision: true, reasoning: false } }]);
    await db.deleteProviderConnection(first.id);
    await account("qoder", options);
    expect(await qoder()).toMatchObject([{ id: "qd/current", max_completion_tokens: 2000, capabilities: { vision: false, reasoning: true } }]);
    expect(fetchCatalog).toHaveBeenCalledTimes(2);
  });

  it("lets a public reader disconnect before the shared catalog finishes without cancelling its sibling", async () => {
    await account("openai", { apiKey: "synthetic-api" });
    const started = Promise.withResolvers();
    const finish = Promise.withResolvers();
    fetchCatalog.mockImplementationOnce(() => { started.resolve(); return finish.promise; });
    const controller = new AbortController();
    const cancelled = list(request("/v1/models", controller.signal));
    await started.promise;
    const remaining = publicRows();
    controller.abort();
    try {
      expect((await cancelled).status).toBe(499);
    } finally {
      finish.resolve(Response.json({ data: [{ id: "sibling" }] }));
    }
    expect((await remaining).some(row => row.id === "openai/sibling")).toBe(true);
    expect(fetchCatalog).toHaveBeenCalledOnce();
  });
});
