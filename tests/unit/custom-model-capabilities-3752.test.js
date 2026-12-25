import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let dataDir;
let previousDataDir;
let previousListeners;
let previousGlobals;
const shutdownEvents = ["beforeExit", "exit", "SIGINT", "SIGTERM"];
const fixtureGlobals = [
  "_dbAdapter", "_pendingRequests", "_lastErrorProvider", "_statsEmitter",
  "_pendingTimers", "_recentRing", "_connectionMapCache", "_statsEmitTimers",
];
let addCustomModel;
let getCustomModels;
let deleteCustomModel;
let getModels;
let postCustomModel;

beforeEach(async () => {
  previousDataDir = process.env.DATA_DIR;
  previousListeners = new Map(
    shutdownEvents.map((event) => [event, process.rawListeners(event)])
  );
  previousGlobals = new Map(
    fixtureGlobals.map((key) => [key, Object.getOwnPropertyDescriptor(global, key)])
  );
  dataDir = await mkdtemp(join(tmpdir(), "kitsunerouter-custom-model-capabilities-"));
  process.env.DATA_DIR = dataDir;
  vi.resetModules();
  for (const key of fixtureGlobals) delete global[key];
  ({ addCustomModel, getCustomModels, deleteCustomModel } = await import("@/lib/db/repos/aliasRepo.js"));
  ({ GET: getModels } = await import("@/app/api/models/route.js"));
  ({ POST: postCustomModel } = await import("@/app/api/models/custom/route.js"));
});

afterEach(async () => {
  try {
    for (const timer of Object.values(global._pendingTimers || {})) clearTimeout(timer);
    for (const timer of Object.values(global._statsEmitTimers || {})) clearTimeout(timer);
    global._statsEmitter?.removeAllListeners();
    await global._dbAdapter?.instance?.close();
  } finally {
    for (const event of shutdownEvents) {
      const existing = [...previousListeners.get(event)];
      for (const listener of process.rawListeners(event)) {
        const index = existing.indexOf(listener);
        if (index === -1) process.removeListener(event, listener);
        else existing.splice(index, 1);
      }
    }
    for (const key of fixtureGlobals) {
      const descriptor = previousGlobals.get(key);
      if (descriptor) Object.defineProperty(global, key, descriptor);
      else delete global[key];
    }
    vi.resetModules();
    if (previousDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previousDataDir;
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
    dataDir = undefined;
  }
});

describe("Custom Model Capabilities & Upsert (#3752)", () => {
  const providerAlias = "test-oai-prov";
  const modelId = `test-model-${Date.now()}`;

  beforeEach(async () => {
    await deleteCustomModel({ providerAlias, id: modelId, type: "llm" });
  });

  it("adds a custom model with vision and reasoning capabilities and upserts cleanly", async () => {
    // 1. Initial creation with vision=true, reasoning=false
    const addedFirst = await addCustomModel({
      providerAlias,
      id: modelId,
      type: "llm",
      name: "Test Custom Model",
      caps: { vision: true, reasoning: false },
    });
    expect(addedFirst).toBe(true);

    let allCustom = await getCustomModels();
    let found = allCustom.find((m) => m.providerAlias === providerAlias && m.id === modelId);
    expect(found).toBeDefined();
    expect(found.caps).toEqual({ vision: true, reasoning: false });

    // 2. Upsert: re-adding with updated capabilities reasoning=true updates in-place (returns false as already exists)
    const addedSecond = await addCustomModel({
      providerAlias,
      id: modelId,
      type: "llm",
      caps: { reasoning: true },
    });
    expect(addedSecond).toBe(false);

    allCustom = await getCustomModels();
    const matching = allCustom.filter((m) => m.providerAlias === providerAlias && m.id === modelId);
    expect(matching.length).toBe(1);
    expect(matching[0].caps.reasoning).toBe(true);
    expect(matching[0].caps.vision).toBe(true); // preserved

    // Cleanup
    await deleteCustomModel({ providerAlias, id: modelId, type: "llm" });
  });

  it("POST /api/models/custom sanitizes caps to booleans and upserts", async () => {
    const fakeRequest = {
      json: async () => ({
        providerAlias,
        id: modelId,
        type: "llm",
        caps: { vision: true, reasoning: "not-a-bool", invalidProp: 123 },
      }),
    };

    const res = await postCustomModel(fakeRequest);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);

    const allCustom = await getCustomModels();
    const found = allCustom.find((m) => m.providerAlias === providerAlias && m.id === modelId);
    expect(found).toBeDefined();
    // Only valid boolean keys from CAPACITY_META should be retained
    expect(found.caps).toEqual({ vision: true });
    expect(found.caps.invalidProp).toBeUndefined();

    // Cleanup
    await deleteCustomModel({ providerAlias, id: modelId, type: "llm" });
  });

  it("updates imported chat capabilities independently for each compatible provider (#6244, #6247)", async () => {
    const { getProviderCustomModelRows } = await import("@/shared/utils/providerCustomModels.js");
    const { getDeclaredModelCaps } = await import("../../open-sse/providers/declaredCaps.js");
    const a = "openai-compatible-chat-first";
    const b = "openai-compatible-chat-second";
    const id = "vendor/shared";
    const post = (providerAlias, caps) => postCustomModel({ json: async () => ({ providerAlias, id, type: "llm", caps }) });
    const { createProviderNode } = await import("@/lib/db/repos/nodesRepo.js");
    for (const providerAlias of [a, b]) {
      await createProviderNode({
        id: providerAlias, name: providerAlias, type: "openai-compatible", apiType: "chat",
        prefix: providerAlias, baseUrl: "https://fixture.invalid/v1",
      });
      await addCustomModel({ providerAlias, id, type: "llm" });
    }
    await addCustomModel({ providerAlias: b, id, type: "stt", caps: { audioInput: true } });
    const first = { audioInput: true, vision: false, reasoning: true };
    const second = { audioInput: false, vision: true, reasoning: false };
    expect((await post(a, first)).status).toBe(200);
    expect((await post(b, second)).status).toBe(200);
    const customModels = await getCustomModels();
    for (const [providerAlias, expected] of [[a, first], [b, second]]) {
      const rows = getProviderCustomModelRows({ providerAlias, customModels });
      expect(rows).toHaveLength(1);
      expect(rows[0].caps).toEqual(expected);
      expect(await getDeclaredModelCaps(providerAlias, id)).toEqual(expected);
    }
    await post(a, { audioInput: false });
    await post(b, { audioInput: "true" });
    expect(await getDeclaredModelCaps(a, id)).toEqual({ ...first, audioInput: false });
    expect(await getDeclaredModelCaps(b, id)).toEqual(second);
  });

  it("imports selected models atomically without replacing edits, then clears just the requested overrides", async () => {
    const { createProviderNode } = await import("@/lib/db/repos/nodesRepo.js");
    const { createProviderConnection, updateProviderConnection } = await import("@/lib/db/repos/connectionsRepo.js");
    const { GET, DELETE } = await import("@/app/api/models/custom/route.js");
    const { getDeclaredModelCaps } = await import("../../open-sse/providers/declaredCaps.js");
    const providerAlias = "openai-compatible-chat-catalog";
    const id = "vendor/shared";
    await createProviderNode({
      id: providerAlias, prefix: "local", name: "Catalog", type: "openai-compatible", apiType: "chat", baseUrl: "https://fixture.invalid/v1",
    });
    const connection = await createProviderConnection({ provider: providerAlias, name: "Fixture", authType: "apikey" });
    const { importRevision } = await (await GET()).json();
    const submit = fields => postCustomModel({ json: async () => ({ providerAlias, importRevision, ...fields }) });
    const entries = [
      { id, type: "llm", caps: { audioInput: true, reasoning: true, contextWindow: 1050000, maxInput: 900000, other: "discard" } },
      { id, type: "embedding", caps: { maxInput: 8192 } },
    ];
    const batch = { connectionId: connection.id, models: entries };
    expect((await submit({ ...batch, models: [...entries, { id: "unsupported", type: "stt" }] })).status).toBe(400);
    expect(await getCustomModels()).toEqual([]);
    expect((await submit({ ...batch, connectionId: "unrelated" })).status).toBe(409);
    expect(await (await submit(batch)).json()).toEqual({ success: true, added: 2 });
    expect(await getDeclaredModelCaps(providerAlias, id)).toEqual({ audioInput: true, reasoning: true, contextWindow: 1050000, maxInput: 900000 });
    await submit({ id, name: "My voice", caps: { audioInput: false, unlisted: true, maxOutput: 20000 } });
    expect(await (await submit(batch)).json()).toEqual({ success: true, added: 0 });
    expect((await getDeclaredModelCaps(providerAlias, id)).audioInput).toBe(false);
    await submit({ id, caps: { audioInput: null, contextWindow: null, unlisted: false, maxInput: 880000 } });
    expect(await getDeclaredModelCaps(providerAlias, id)).toEqual({ reasoning: true, maxInput: 880000, maxOutput: 20000 });
    const saved = await getCustomModels();
    expect(saved.find(model => model.type === "llm").name).toBe("My voice");
    expect(saved.find(model => model.type === "embedding").caps).toEqual({ maxInput: 8192 });
    await updateProviderConnection(connection.id, { isActive: false });
    expect((await submit({ ...batch, models: [{ id: "after-disable" }] })).status).toBe(409);
    expect((await submit({ id, importRevision: "stale", caps: { vision: true } })).status).toBe(409);
    const params = new URLSearchParams({ providerAlias, id, type: "embedding", importRevision: "stale" });
    expect((await DELETE(new Request(`http://localhost/api/models/custom?${params}`))).status).toBe(409);
    expect(await getCustomModels()).toEqual(saved);
  });

  it("rejects explicitly disabled input audio before contacting a compatible Chat endpoint (#6244)", async () => {
    const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
    const { getExecutor } = await import("../../open-sse/executors/index.js");
    const provider = "openai-compatible-chat-operator";
    const model = "team-voice-01";
    const { createProviderNode } = await import("@/lib/db/repos/nodesRepo.js");
    await createProviderNode({ id: provider, name: provider, prefix: provider, type: "openai-compatible",
      apiType: "chat", baseUrl: "http://127.0.0.1:1/v1" });
    await postCustomModel({ json: async () => ({ providerAlias: provider, id: model, type: "llm", caps: { audioInput: false } }) });
    const execute = vi.spyOn(getExecutor(provider), "execute").mockRejectedValue(new Error("Unexpected provider call"));
    try {
      const result = await handleChatCore({
        sourceFormatOverride: "openai", modelInfo: { provider, model },
        credentials: { apiKey: "fixture", providerSpecificData: { apiType: "chat", baseUrl: "http://127.0.0.1:1/v1" } },
        body: { model, messages: [{ role: "user", content: [
          { type: "text", text: "fixture" }, { type: "input_audio", input_audio: { data: "UklGRg==", format: "wav" } },
        ] }] },
      });
      expect(result.response.status).toBe(400);
      expect(await result.response.text()).toContain("Audio input is disabled");
      expect(execute).not.toHaveBeenCalled();
    } finally { execute.mockRestore(); }
  });

  it("GET /api/models includes custom models with their custom caps", async () => {
    await addCustomModel({
      providerAlias,
      id: modelId,
      type: "llm",
      name: "My Custom Vision Model",
      caps: { vision: true, reasoning: true },
    });

    const res = await getModels();
    expect(res.status).toBe(200);
    const { models } = await res.json();

    const entry = models.find((m) => m.fullModel === `${providerAlias}/${modelId}`);
    expect(entry).toBeDefined();
    expect(entry.caps.vision).toBe(true);
    expect(entry.caps.reasoning).toBe(true);

    // Cleanup
    await deleteCustomModel({ providerAlias, id: modelId, type: "llm" });
  });
});
