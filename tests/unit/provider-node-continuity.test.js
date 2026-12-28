import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";

// The routes, dashboard session, SQLite, model catalog and executor URL builders
// are real. Pause just after the node observation to order a competing writer.
const io = vi.hoisted(() => ({ afterRead: null, network: vi.fn(() => { throw new Error("Unexpected network request"); }) }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.network, getEnvProxyUrl: () => null }));
vi.mock("@/models", async original => {
  const models = await original();
  return { ...models, async getProviderNodeById(...args) {
    const node = await models.getProviderNodeById(...args);
    const action = io.afterRead;
    io.afterRead = null;
    await action?.(node);
    return node;
  } };
});

const globals = ["_dbAdapter", Symbol.for("kitsunerouter.db.lifecycle"), Symbol.for("kitsunerouter.db.importState"),
  "_pendingRequests", "_lastErrorProvider", "_statsEmitter", "_pendingTimers", "_recentRing", "_connectionMapCache",
  "_statsEmitTimers", "_requestFailureCounts"];
const saved = new Map();
let directory, db, session, cookie, nodes, detail, accounts, account, list, getModelInfo, getDeclaredModelCaps, DefaultExecutor, embedding;
const baseUrl = "https://fixture.invalid/gateway//tenant%20A/v2";
const draft = { name: "Lab", prefix: "old-lab", type: "openai-compatible", apiType: "chat", baseUrl };
const request = (path, method, body, signal) => new NextRequest(`http://localhost/api/${path}`, {
  method, signal, headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body),
});
const context = id => ({ params: Promise.resolve({ id }) });
const patch = (id, fields) => detail.PATCH(request(`provider-nodes/${id}`, "PATCH", fields), context(id));
const remove = (id, query = "") => detail.DELETE(request(`provider-nodes/${id}${query}`, "DELETE"), context(id));
const add = (provider, body, signal) => accounts.POST(request("providers", "POST", {
  provider, name: "Seat", apiKey: "synthetic-key", ...body,
}, signal));
async function create(fields = {}) {
  const response = await nodes.POST(request("provider-nodes", "POST", { ...draft, ...fields }));
  expect(response.status).toBe(201);
  return (await response.json()).node;
}
async function connect(provider, body) {
  const response = await add(provider, body);
  expect(response.status).toBe(201);
  const payload = await response.json();
  expect(JSON.stringify(payload)).not.toContain("synthetic-key");
  return payload.connection;
}
async function published(prefix) {
  const response = await list(new Request("http://localhost/v1/models"));
  expect(response.status).toBe(200);
  return (await response.json()).data.filter(row => row.id.startsWith(prefix + "/")).map(row => row.id).sort();
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "kitsune-node-continuity-"));
  for (const key of globals) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    delete globalThis[key];
  }
  vi.stubEnv("HOME", directory);
  vi.stubEnv("DATA_DIR", join(directory, "data"));
  vi.stubEnv("KITSUNE_ROUTER_MIGRATION", "skip");
  vi.stubEnv("MODEL_CATALOG_SYNC", "off");
  vi.stubEnv("JWT_SECRET", "synthetic-node-continuity-session-secret");
  vi.stubGlobal("fetch", io.network);
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  db.configureDbLifecycle();
  session = await import("@/lib/auth/dashboardSession.js");
  nodes = await import("@/app/api/provider-nodes/route.js");
  detail = await import("@/app/api/provider-nodes/[id]/route.js");
  accounts = await import("@/app/api/providers/route.js");
  account = await import("@/app/api/providers/[id]/route.js");
  ({ GET: list } = await import("@/app/api/v1/models/route.js"));
  ({ getModelInfo } = await import("@/sse/services/model.js"));
  ({ getDeclaredModelCaps } = await import("open-sse/providers/declaredCaps.js"));
  ({ DefaultExecutor } = await import("open-sse/executors/default.js"));
  ({ default: embedding } = await import("open-sse/handlers/embeddingProviders/openaiCompatNode.js"));
});
beforeEach(async () => {
  await db.importDb({ settings: {}, providerConnections: [], disabledModels: {} });
  cookie = `auth_token=${await session.createDashboardAuthToken()}`;
});
afterEach(() => {
  io.afterRead = null;
  expect(io.network).not.toHaveBeenCalled();
});
afterAll(async () => {
  await db?.closeDb();
  for (const timer of Object.values(globalThis._pendingTimers || {})) clearTimeout(timer);
  for (const timer of Object.values(globalThis._statsEmitTimers || {})) clearTimeout(timer);
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
  await rm(directory, { recursive: true, force: true });
});

describe("compatible roots and node-owned connection metadata", () => {
  it.each([
    ["openai-compatible", "chat", "/chat//completions", "/chat/completions"],
    ["openai-compatible", "responses", "/responses", "/responses"],
    ["anthropic-compatible", undefined, "/messages", "/messages"],
    ["custom-embedding", undefined, "/embeddings", "/embeddings"],
  ])("keeps the exact tenant root on a %s %s account and rejects stale endpoint echoes", async (type, apiType, suffix, wire) => {
    const node = await create({ type, apiType, baseUrl: `${baseUrl}///${suffix}///` });
    expect(node.baseUrl).toBe(baseUrl);
    const first = await connect(node.id, { providerSpecificData: { baseUrl: "https://ignored.invalid", prefix: "wrong" } });
    expect(first.providerSpecificData).toMatchObject({ baseUrl, prefix: node.prefix });
    const next = "http://device.invalid:11434/tenant";
    expect((await patch(node.id, { prefix: "lab-new", baseUrl: next })).status).toBe(200);
    const result = await account.PUT(request(`providers/${first.id}`, "PUT", {
      providerSpecificData: { ...first.providerSpecificData, note: "operator extension" },
    }), context(first.id));
    expect(result.status).toBe(200);
    const current = await db.getProviderConnectionById(first.id);
    expect(current.providerSpecificData).toMatchObject({ baseUrl: next, prefix: "lab-new", note: "operator extension" });
    const url = type === "custom-embedding" ? embedding.buildUrl("vendor/item", current)
      : new DefaultExecutor(node.id).buildUrl("vendor/item", false, 0, current);
    expect(url).toBe(next + wire);
  });

  it("refuses a missing destination, malformed selections and invalid imported roots without saving a key", async () => {
    for (const invalid of [undefined, `${baseUrl}/bad%EF%BB%BFpath`, `${baseUrl}/chat//completions/responses`]) {
      expect((await nodes.POST(request("provider-nodes", "POST", { ...draft, baseUrl: invalid }))).status).toBe(400);
    }
    const node = await create();
    for (const enabledModels of ["all", [null], [""], ["/model"]]) {
      expect((await add(node.id, { providerSpecificData: { enabledModels } })).status).toBe(400);
    }
    const legacy = await db.createProviderNode({ ...draft, id: "openai-compatible-chat-legacy", prefix: "legacy", baseUrl: `${baseUrl}?token=private` });
    const denied = await add(legacy.id);
    expect(denied.status).toBe(409);
    expect(await denied.text()).not.toContain("private");
    expect(await db.getProviderConnections()).toEqual([]);
  });

  it("uses the effective legacy wire on new accounts and on a sparse edit but never treats an empty patch as repair", async () => {
    const node = await db.createProviderNode({ ...draft, id: "openai-compatible-responses-lab", apiType: undefined, baseUrl: `${baseUrl}/responses/` });
    const stale = await db.createProviderConnection({ provider: node.id, name: "Old", authType: "apikey", apiKey: "old-key",
      providerSpecificData: { apiType: "chat", baseUrl, prefix: node.prefix } });
    expect((await connect(node.id)).providerSpecificData).toMatchObject({ baseUrl, apiType: "responses" });
    for (const fields of [{ updatedAt: node.updatedAt }, { name: "ignored", createdAt: "foreign" }]) {
      expect((await patch(node.id, fields)).status).toBe(400);
    }
    expect((await db.getProviderNodeById(node.id)).baseUrl).toBe(node.baseUrl);
    expect((await patch(node.id, { name: "Repaired" })).status).toBe(200);
    expect(await db.getProviderConnectionById(stale.id)).toMatchObject({ apiKey: "old-key",
      providerSpecificData: { apiType: "responses", baseUrl, nodeName: "Repaired" } });
  });
});

describe("prefix ownership across model and account views", () => {
  it("persists selections on POST, preserving native, prefixed and disabled routes through a namespace collision", async () => {
    const node = await create();
    const selected = ["team/inner", "old-lab/vendor/selected", "old-lab/native", "old-lab/blocked"];
    const initial = await connect(node.id, { providerSpecificData: { enabledModels: selected } });
    await db.addCustomModel({ providerAlias: node.prefix, id: "old-lab/native", caps: { vision: true } });
    await db.disableModels(node.prefix, ["blocked"]);
    expect(await published(node.prefix)).toEqual(["old-lab/old-lab/native", "old-lab/team/inner", "old-lab/vendor/selected"]);
    expect((await patch(node.id, { prefix: "team" })).status).toBe(200);
    expect(await published("team")).toEqual(["team/old-lab/native", "team/team/inner", "team/vendor/selected"]);
    expect(await getModelInfo("team/team/inner")).toEqual({ provider: node.id, model: "team/inner" });
    expect(await getDeclaredModelCaps(node.id, "old-lab/native")).toMatchObject({ vision: true });
    expect(await db.getDisabledModels()).toEqual({ [node.id]: ["blocked"] });
    const update = await account.PUT(request(`providers/${initial.id}`, "PUT", { providerSpecificData: initial.providerSpecificData }), context(initial.id));
    expect(update.status).toBe(409);
    const replacement = await connect(node.id, { id: initial.id, apiKey: "synthetic-key-replaced" });
    expect(replacement.providerSpecificData.enabledModels).toEqual([`${node.id}/team/inner`, `${node.id}/vendor/selected`, "old-lab/native", `${node.id}/blocked`]);
    expect(await published(node.prefix)).toEqual([]);
  });

  it("reserves account-only legacy labels, moves only owned policy on repair and frees the old label for reuse", async () => {
    const legacy = await db.createProviderNode({ ...draft, id: "openai-compatible-chat-legacy", prefix: undefined });
    await db.createProviderConnection({ provider: legacy.id, name: "Imported", authType: "apikey", isActive: false,
      providerSpecificData: { prefix: "fallback", enabledModels: ["fallback/vendor/reader"] } });
    expect((await nodes.POST(request("provider-nodes", "POST", { ...draft, prefix: "fallback" }))).status).toBe(409);
    await db.addCustomModel({ providerAlias: "fallback", id: "vendor/reader", caps: { vision: true } });
    await db.disableModels("fallback", ["private"]);
    expect((await patch(legacy.id, { prefix: "restored" })).status).toBe(200);
    const next = await create({ prefix: "fallback" });
    expect(await getDeclaredModelCaps(legacy.id, "vendor/reader")).toMatchObject({ vision: true });
    expect(await getDeclaredModelCaps(next.id, "vendor/reader")).toBeUndefined();
    expect(await db.getDisabledModels()).toEqual({ [legacy.id]: ["private"] });
    expect((await db.getProviderConnections({ provider: legacy.id }))[0]).toMatchObject({ isActive: false,
      providerSpecificData: { prefix: "restored", enabledModels: [`${legacy.id}/vendor/reader`] } });
  });

  it("preserves a fallback through rotation, then deletes its owned declarations without blocking re-import on a new ID", async () => {
    const legacy = await db.createProviderNode({ ...draft, id: "openai-compatible-chat-retired", prefix: null });
    const prior = await db.createProviderConnection({ provider: legacy.id, name: "Seat", authType: "apikey", apiKey: "old",
      providerSpecificData: { prefix: "fallback", note: "kept" } });
    await db.addCustomModel({ providerAlias: "fallback", id: "native/model", caps: { vision: false } });
    await db.setModelAlias("operator-choice", `${legacy.id}/native/model`);
    await db.disableModels("fallback", ["native/model"]);
    expect((await patch(legacy.id, { name: "Older label" })).status).toBe(200);
    expect((await connect(legacy.id, { id: prior.id })).providerSpecificData).toMatchObject({ prefix: "fallback", note: "kept" });
    expect((await remove(legacy.id)).status).toBe(200);
    const next = await create({ prefix: "fallback" });
    const active = await connect(next.id);
    const custom = await import("@/app/api/models/custom/route.js");
    const { importRevision } = await (await custom.GET()).json();
    const added = await custom.POST(request("models/custom", "POST", {
      providerAlias: next.id, connectionId: active.id, importRevision,
      models: [{ id: "native/model", architecture: { input_modalities: ["text", "image"] } }],
    }));
    expect(await added.json()).toEqual({ success: true, added: 1 });
    expect(await published("fallback")).toEqual(["fallback/native/model"]);
    expect(await getDeclaredModelCaps(next.id, "native/model")).toMatchObject({ vision: true });
    expect(await db.getModelAliases()).toEqual({ "operator-choice": `${legacy.id}/native/model` });
  });

  it("rejects ambiguous prefix reservations under the writer lock without changing the route", async () => {
    const node = await create();
    for (const prefix of ["ark", "tr", "team/other", "team%2Fother", "custom-embedding-parked", "", null]) {
      await expect(db.updateProviderNode(node.id, { prefix })).rejects.toMatchObject({ code: "PROVIDER_PREFIX_CONFLICT" });
    }
    await expect(db.createProviderNode({ ...node, prefix: "replacement" })).rejects.toMatchObject({ code: "PROVIDER_PREFIX_CONFLICT" });
    expect(await getModelInfo("old-lab/vendor/model")).toEqual({ provider: node.id, model: "vendor/model" });
    expect(await getModelInfo("ark/vendor/model")).toEqual({ provider: "volcengine-ark", model: "vendor/model" });
  });

  it("does not delete another owner's data through an ambiguous imported account label", async () => {
    const legacy = await db.createProviderNode({ ...draft, id: "openai-compatible-chat-legacy", prefix: undefined });
    for (const prefix of ["one", "two"]) {
      await db.createProviderConnection({ provider: legacy.id, name: prefix, authType: "apikey", providerSpecificData: { prefix } });
      await db.disableModels(prefix, ["kept"]);
    }
    expect((await remove(legacy.id)).status).toBe(200);
    expect(await db.getDisabledModels()).toEqual({ one: ["kept"], two: ["kept"] });
  });
});

describe("conditional node and account mutations", () => {
  it.each(["delete", "rename", "route cycle", "import", "abort"])("does not bind a delayed new key after %s", async action => {
    const node = await create();
    const controller = new AbortController();
    io.afterRead = async () => {
      if (action === "delete") await db.deleteProviderNode(node.id);
      if (action === "rename") await db.updateProviderNode(node.id, { prefix: "current" });
      if (action === "route cycle") {
        await db.updateProviderNode(node.id, { apiType: "responses" });
        await db.updateProviderNode(node.id, { apiType: "chat" });
      }
      if (action === "import") await db.importDb(await db.exportDb());
      if (action === "abort") controller.abort();
    };
    const response = await add(node.id, {}, controller.signal);
    expect(response.status).toBe(action === "abort" ? 499 : 409);
    expect(await db.getProviderConnections({ provider: node.id })).toEqual([]);
    if (action === "delete") {
      expect((await add(node.id)).status).toBe(404);
      const detached = await db.createProviderConnection({ provider: node.id, authType: "apikey", name: "Detached",
        providerSpecificData: { prefix: "offline", baseUrl, note: "legacy" } });
      expect((await db.getProviderConnectionById(detached.id)).providerSpecificData).toMatchObject({ prefix: "offline", baseUrl, note: "legacy" });
    }
  });

  it.each([
    ["openai-compatible", "chat"],
    ["anthropic-compatible", undefined],
    ["custom-embedding", undefined],
  ])("allows concurrent distinct %s keys to join the same unchanged node", async (type, apiType) => {
    const node = await create({ type, apiType });
    const keys = await Promise.all(["A", "B"].map(name => connect(node.id, { name, apiKey: `synthetic-key-${name}` })));
    expect(keys[0].id).not.toBe(keys[1].id);
    const pool = await db.getProviderConnections({ provider: node.id });
    expect(pool.map(row => row.apiKey).sort()).toEqual(["synthetic-key-A", "synthetic-key-B"]);
    for (const row of pool) expect(row.providerSpecificData).toMatchObject({ baseUrl, prefix: node.prefix });
  });

  it("keeps the new route and the original key when a name-targeted replacement races a prefix edit", async () => {
    const node = await create();
    const first = await connect(node.id);
    io.afterRead = () => db.updateProviderNode(node.id, { prefix: "current" });
    expect((await add(node.id, { id: first.id, apiKey: "synthetic-key-new" })).status).toBe(409);
    expect(await db.getProviderConnectionById(first.id)).toMatchObject({ apiKey: "synthetic-key", providerSpecificData: { prefix: "current" } });
  });

  it.each(["endpoint", "delete"])("rejects a delayed %s mutation rather than capturing a replacement credential", async action => {
    const node = await create();
    const first = await connect(node.id);
    io.afterRead = () => db.updateProviderConnection(first.id, { apiKey: "replacement", isActive: false });
    const result = action === "delete" ? await remove(node.id) : await patch(node.id, { baseUrl: "https://changed.invalid/v1" });
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ code: "STALE_PROVIDER_NODE" });
    expect(await db.getProviderConnectionById(first.id)).toMatchObject({ apiKey: "replacement", isActive: false, providerSpecificData: { baseUrl } });
    expect(await db.getProviderNodeById(node.id)).toMatchObject(node);
  });

  it("checks the requested delete version and the observed import before cascading, then permits a fresh delete", async () => {
    const node = await create();
    const first = await connect(node.id);
    const current = await db.updateProviderNode(node.id, { name: "Current" });
    expect((await remove(node.id, "?updatedAt=")).status).toBe(400);
    expect((await remove(node.id, `?updatedAt=${node.updatedAt}`)).status).toBe(409);
    io.afterRead = async () => db.importDb(await db.exportDb());
    expect((await remove(node.id)).status).toBe(409);
    expect(await db.getProviderConnectionById(first.id)).toMatchObject({ providerSpecificData: { nodeName: "Current" } });
    expect((await remove(node.id, `?updatedAt=${current.updatedAt}`)).status).toBe(200);
    expect(await db.getProviderConnectionById(first.id)).toBeNull();
  });
});
