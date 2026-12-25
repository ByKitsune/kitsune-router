import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const globals = ["_dbAdapter", "_pendingRequests", "_lastErrorProvider", "_statsEmitter", "_pendingTimers", "_recentRing", "_connectionMapCache", "_statsEmitTimers", "_requestFailureCounts"];
const events = ["beforeExit", "exit", "SIGINT", "SIGTERM"];
let directory, previousGlobals, previousListeners, api, db;

beforeEach(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "kitsune-deep-db-node-"));
  previousGlobals = new Map(globals.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  previousListeners = new Map(events.map(event => [event, process.rawListeners(event)]));
  for (const key of globals) delete globalThis[key];
  vi.stubEnv("HOME", directory);
  vi.stubEnv("DATA_DIR", directory);
  vi.stubEnv("KITSUNE_ROUTER_MIGRATION", "skip");
  vi.resetModules();
  api = await import("@/lib/db/index.js");
  db = await (await import("@/lib/db/driver.js")).getAdapter();
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const timer of Object.values(globalThis._pendingTimers || {})) clearTimeout(timer);
  for (const timer of Object.values(globalThis._statsEmitTimers || {})) clearTimeout(timer);
  await globalThis._dbAdapter?.instance?.close();
  for (const event of events) {
    for (const listener of process.rawListeners(event)) {
      if (!previousListeners.get(event).includes(listener)) process.removeListener(event, listener);
    }
  }
  for (const [key, descriptor] of previousGlobals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
  vi.unstubAllEnvs();
  vi.resetModules();
  fs.rmSync(directory, { recursive: true, force: true });
});

async function node(id = "openai-compatible-chat-owned", prefix = "owned", type = "openai-compatible") {
  return api.createProviderNode({ id, prefix, type, name: id, apiType: "chat", baseUrl: "https://example.invalid/v1" });
}

async function connection(provider, name = "Synthetic") {
  const result = await api.createProviderConnection({ provider, authType: "apikey", name, apiKey: "synthetic-key" });
  await api.updateProviderConnection(result.id, { lastUsedAt: "2026-11-17T12:00:00.000Z", consecutiveUseCount: 1 });
  return result;
}

describe("compatible-node deletion owns one atomic database change", () => {
  it("removes only its own connections/runtime/custom models and invalidates already-warm views", async () => {
    const target = await node();
    const other = await node(`${target.id}-other`, "other");
    const first = await connection(target.id, "one");
    await connection(target.id, "two");
    const untouched = await connection(other.id);
    for (const id of ["model", "model|with|separators"]) await api.addCustomModel({ providerAlias: target.id, id, caps: { vision: true } });
    await api.addCustomModel({ providerAlias: other.id, id: "model" });
    await api.addCustomModel({ providerAlias: "openai", id: "native-declaration" });
    await api.setModelAlias("operator-alias", `${target.id}/model`);
    const combo = await api.createCombo({ name: "operator-combo", models: [`${target.id}/model`, `${other.id}/model`] });
    await api.saveRequestUsage({ provider: target.id, model: "model", connectionId: first.id, tokens: { prompt_tokens: 7 }, eventId: "synthetic-retained-usage" });
    const { getCachedModelsResponse } = await import("@/lib/modelsResponseCache.js");
    const load = vi.fn(() => api.getCustomModels());
    expect(await getCachedModelsResponse(load)).toHaveLength(4);
    await api.getProviderConnections({ provider: target.id });
    const otherConnections = await api.getProviderConnections({ provider: other.id });
    const lateWrite = await api.getProviderConnectionById(first.id);
    expect(await api.deleteProviderNode(target.id)).toMatchObject({ id: target.id });
    expect(await api.getProviderNodeById(target.id)).toBeNull();
    expect(await api.getProviderConnections({ provider: target.id })).toEqual([]);
    expect(db.all("SELECT * FROM connectionRuntime WHERE provider=?", [target.id])).toEqual([]);
    expect(await api.getProviderConnections({ provider: other.id })).toBe(otherConnections);
    expect(await api.getProviderConnectionById(untouched.id)).not.toBeNull();
    expect((await api.getCustomModels()).map(row => row.providerAlias).sort()).toEqual(["openai", other.id].sort());
    expect(await getCachedModelsResponse(load)).toHaveLength(2);
    expect(load).toHaveBeenCalledTimes(2);
    expect(await api.getModelAliases()).toMatchObject({ "operator-alias": `${target.id}/model` });
    expect((await api.getComboById(combo.id)).models).toEqual([`${target.id}/model`, `${other.id}/model`]);
    expect((await api.getUsageHistory({ provider: target.id }))).toHaveLength(1);
    expect(await api.updateProviderConnection(first.id, { apiKey: "synthetic-late" }, { expected: lateWrite._writeFence })).toBeNull();
    expect(await api.getProviderConnectionById(first.id)).toBeNull();
  });

  it("rolls all dependent deletion and cache revisions back when deleting the node fails", async () => {
    const target = await node();
    const account = await connection(target.id);
    await api.addCustomModel({ providerAlias: target.id, id: "model" });
    const warm = await api.getProviderConnections({ provider: target.id });
    const { readScopeRevision } = await import("@/lib/db/helpers/scopedCache.js");
    const scopes = ["nodes", "connections", "customModels", "connectionRuntime"];
    const revision = readScopeRevision(db, scopes);
    db.exec("CREATE TRIGGER synthetic_refuse_node BEFORE DELETE ON providerNodes BEGIN SELECT RAISE(ABORT, 'synthetic node constraint'); END");
    await expect(api.deleteProviderNode(target.id)).rejects.toThrow("synthetic node constraint");
    expect(await api.getProviderNodeById(target.id)).not.toBeNull();
    expect(await api.getProviderConnections({ provider: target.id })).toBe(warm);
    expect(await api.getProviderConnectionById(account.id)).not.toBeNull();
    expect((await api.getCustomModels())).toHaveLength(1);
    expect(db.get("SELECT COUNT(*) AS n FROM connectionRuntime WHERE provider=?", [target.id]).n).toBe(1);
    expect(readScopeRevision(db, scopes)).toBe(revision);
  });

  it("does not delete a different provider's declarations when legacy prefixes are shared or name a built-in provider", async () => {
    const target = await node("custom-embedding-owned", "openai", "custom-embedding");
    await node("openai-compatible-chat-other", "openai");
    await api.addCustomModel({ providerAlias: target.id, id: "owned" });
    await api.addCustomModel({ providerAlias: "openai", id: "native" });
    const native = await connection("openai");
    await api.deleteProviderNode(target.id);
    expect(await api.getCustomModels()).toEqual([{ providerAlias: "openai", id: "native", type: "llm", name: "native" }]);
    expect(await api.getProviderConnectionById(native.id)).not.toBeNull();
  });

  it("removes a uniquely owned custom-embedding prefix but retains prefix-similar declarations", async () => {
    const target = await node("custom-embedding-owned", "synthetic-embedding", "custom-embedding");
    await api.addCustomModel({ providerAlias: target.prefix, id: "vector", type: "embedding" });
    await api.addCustomModel({ providerAlias: `${target.prefix}-other`, id: "vector", type: "embedding" });
    await api.deleteProviderNode(target.id);
    expect((await api.getCustomModels()).map(row => row.providerAlias)).toEqual([`${target.prefix}-other`]);
  });

  it("deletes exact public and stable declarations, exclusions and node settings without disturbing sibling policy", async () => {
    const target = await node("anthropic-compatible-chat-owned", "Team", "anthropic-compatible");
    const sibling = await node("anthropic-compatible-chat-owned-extra", "team", "anthropic-compatible");
    for (const owner of [target.id, target.prefix, sibling.id, sibling.prefix, `${target.prefix}|other`]) {
      await api.addCustomModel({ providerAlias: owner, id: "ns/model|v2", caps: { vision: true } });
      await api.disableModels(owner, ["blocked"]);
    }
    const policy = { [target.id]: { mode: "auto" }, [sibling.id]: { mode: "keep" } };
    await api.updateSettings({ providerThinking: policy, providerServiceTier: policy, providerStrategies: policy });
    await api.getSettings();
    await api.getCustomModels();
    db.exec("CREATE TRIGGER fail_last BEFORE DELETE ON providerNodes BEGIN SELECT RAISE(ABORT, 'owner still in use'); END");
    await expect(api.deleteProviderNode(target.id)).rejects.toThrow("owner still in use");
    expect((await api.getCustomModels()).map(row => row.providerAlias)).toContain(target.prefix);
    expect(await api.getDisabledModels()).toMatchObject({ [target.id]: ["blocked"], [target.prefix]: ["blocked"] });
    expect((await api.getSettings()).providerStrategies).toEqual(policy);
    db.exec("DROP TRIGGER fail_last");
    await api.deleteProviderNode(target.id);
    const retained = [sibling.id, sibling.prefix, `${target.prefix}|other`].sort();
    expect((await api.getCustomModels()).map(row => row.providerAlias).sort()).toEqual(retained);
    expect(Object.keys(await api.getDisabledModels()).sort()).toEqual(retained);
    const settings = await api.getSettings();
    for (const key of ["providerThinking", "providerServiceTier", "providerStrategies"]) {
      expect(settings[key]).toEqual({ [sibling.id]: { mode: "keep" } });
    }
  });

  it("never adopts a native ID, shared prefix, orphan account label or reserved declaration during cleanup", async () => {
    const native = await connection("openai");
    const imported = await node("openai", "native-collision");
    const shared = await node("openai-compatible-chat-first", "shared");
    await node("anthropic-compatible-second", "shared", "anthropic-compatible");
    const orphan = await node("custom-embedding-orphan", "also-in-use", "custom-embedding");
    await api.createProviderConnection({ provider: "orphan-account", authType: "apikey", name: "Orphan", isActive: false,
      providerSpecificData: { prefix: orphan.prefix } });
    for (const owner of [imported.id, shared.prefix, orphan.prefix]) {
      await api.addCustomModel({ providerAlias: owner, id: "retained" });
      await api.disableModels(owner, ["retained"]);
    }
    for (const target of [imported, shared, orphan]) await api.deleteProviderNode(target.id);
    expect(await api.getProviderConnectionById(native.id)).toMatchObject({ provider: "openai" });
    expect((await api.getCustomModels()).map(row => row.providerAlias).sort()).toEqual(["also-in-use", "openai", "shared"]);
    expect(Object.keys(await api.getDisabledModels()).sort()).toEqual(["also-in-use", "openai", "shared"]);
  });

  it("returns null for a missing node without deleting dangling or unrelated stored records", async () => {
    const provider = "openai-compatible-chat-missing";
    const account = await connection(provider);
    await api.addCustomModel({ providerAlias: provider, id: "retained-in-export" });
    expect(await api.deleteProviderNode(provider)).toBeNull();
    expect(await api.getProviderConnectionById(account.id)).not.toBeNull();
    expect((await api.exportDb()).customModels).toHaveLength(1);
  });
});

describe("older orphaned declarations are hidden without deleting operator backup data", () => {
  it("hides a reserved missing-node ID, retains raw/exported state, and shows it again when the node is restored", async () => {
    const providerAlias = "anthropic-compatible-restored";
    await api.addCustomModel({ providerAlias, id: "retained-model", caps: { vision: true } });
    await api.addCustomModel({ providerAlias: "custom-unknown-prefix", id: "other-model" });
    expect((await api.getCustomModels()).map(row => row.id)).toEqual(["other-model"]);
    expect((await api.exportDb()).customModels).toHaveLength(2);
    await node(providerAlias, "restored", "anthropic-compatible");
    expect((await api.getCustomModels()).map(row => row.id).sort()).toEqual(["other-model", "retained-model"]);
  });
});

describe("provider-node DELETE uses the same atomic owner boundary", () => {
  it("invalidates request-path declared capabilities after a successful deletion", async () => {
    const target = await node();
    await connection(target.id);
    await api.addCustomModel({ providerAlias: target.id, id: "model", caps: { vision: true } });
    const { getDeclaredModelCaps } = await import("open-sse/providers/declaredCaps.js");
    expect(await getDeclaredModelCaps(target.id, "model")).toMatchObject({ vision: true });
    const { DELETE } = await import("@/app/api/provider-nodes/[id]/route.js");
    const response = await DELETE(new Request("http://localhost/api/provider-nodes/owned", { method: "DELETE" }), { params: Promise.resolve({ id: target.id }) });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(await getDeclaredModelCaps(target.id, "model")).toBeUndefined();
    expect(await api.getProviderConnections({ provider: target.id })).toEqual([]);
  });

  it("keeps connections and model declarations if the final node delete fails", async () => {
    const target = await node();
    const account = await connection(target.id);
    await api.addCustomModel({ providerAlias: target.id, id: "model" });
    db.exec("CREATE TRIGGER synthetic_refuse_node BEFORE DELETE ON providerNodes BEGIN SELECT RAISE(ABORT, 'synthetic node constraint'); END");
    const { DELETE } = await import("@/app/api/provider-nodes/[id]/route.js");
    const response = await DELETE(new Request("http://localhost/api/provider-nodes/owned", { method: "DELETE" }), { params: Promise.resolve({ id: target.id }) });
    expect(response.status).toBe(500);
    expect(await api.getProviderConnectionById(account.id)).not.toBeNull();
    expect(await api.getCustomModels()).toHaveLength(1);
    expect(await api.getProviderNodeById(target.id)).not.toBeNull();
  });
});

describe("provider-node endpoint changes remain atomic across the account pool", () => {
  async function pool() {
    const target = await node();
    const accounts = [];
    for (const name of ["one", "two"]) {
      const account = await api.createProviderConnection({ provider: target.id, authType: "apikey", name, apiKey: `synthetic-${name}`, refreshToken: `synthetic-refresh-${name}`,
        providerSpecificData: { baseUrl: target.baseUrl, prefix: target.prefix, enabledModels: ["retained-model"], connectionProxyEnabled: true, connectionProxyUrl: "http://proxy.invalid:8080" } });
      await api.updateProviderConnection(account.id, { lastUsedAt: "2026-11-17T12:00:00.000Z", consecutiveUseCount: 2 });
      accounts.push(await api.getProviderConnectionById(account.id));
    }
    return { target, accounts };
  }

  const changes = { name: "Renamed", prefix: "renamed", apiType: "responses", baseUrl: "https://new.example.invalid/v1" };

  it("changes routing metadata together while retaining credentials, account policy, runtime data and stale-write fences", async () => {
    const { target, accounts } = await pool();
    const other = await node("openai-compatible-chat-other", "other");
    const unrelated = await connection(other.id);
    const warmOther = await api.getProviderConnections({ provider: other.id });
    await api.updateProviderNode(target.id, changes);
    for (const before of accounts) {
      const after = await api.getProviderConnectionById(before.id);
      expect(after).toMatchObject({ apiKey: before.apiKey, refreshToken: before.refreshToken, lastUsedAt: before.lastUsedAt, consecutiveUseCount: 2,
        providerSpecificData: { baseUrl: changes.baseUrl, prefix: changes.prefix, nodeName: changes.name, apiType: "responses", enabledModels: ["retained-model"], connectionProxyEnabled: true, connectionProxyUrl: "http://proxy.invalid:8080" } });
      await expect(api.updateProviderConnection(before.id, { accessToken: "synthetic-stale-token" }, { expected: before._writeFence })).rejects.toMatchObject({ code: "STALE_CONNECTION_WRITE" });
      const exported = (await api.exportDb()).providerConnections.find(row => row.id === before.id);
      expect(exported.updatedAt).toBe(after.updatedAt);
    }
    expect(await api.getProviderConnections({ provider: other.id })).toBe(warmOther);
    expect(await api.getProviderConnectionById(unrelated.id)).not.toHaveProperty("providerSpecificData.nodeName");
    expect(db.get("SELECT COUNT(*) AS n FROM connectionRuntime WHERE provider=?", [target.id]).n).toBe(2);
  });

  it("rolls the node, first account and warmed views back when updating the second account fails, then succeeds after repair", async () => {
    const { target, accounts } = await pool();
    const warm = await api.getProviderConnections({ provider: target.id });
    db.exec("CREATE TRIGGER synthetic_refuse_endpoint BEFORE UPDATE ON providerConnections WHEN OLD.name='two' BEGIN SELECT RAISE(ABORT, 'synthetic endpoint constraint'); END");
    await expect(api.updateProviderNode(target.id, changes)).rejects.toThrow("synthetic endpoint constraint");
    expect(await api.getProviderNodeById(target.id)).toMatchObject(target);
    expect(await api.getProviderConnections({ provider: target.id })).toBe(warm);
    for (const account of accounts) expect(await api.getProviderConnectionById(account.id)).toMatchObject(account);
    db.exec("DROP TRIGGER synthetic_refuse_endpoint");
    await api.updateProviderNode(target.id, changes);
    expect((await api.getProviderConnections({ provider: target.id })).every(account => account.providerSpecificData.baseUrl === changes.baseUrl)).toBe(true);
  });

  it("propagates a flag-only PATCH to the warm pool and fences stale credentials and account metadata", async () => {
    const { target, accounts } = await pool();
    const update = await import("@/app/api/provider-nodes/[id]/route.js");
    const accountRoute = await import("@/app/api/providers/[id]/route.js");
    const context = { params: Promise.resolve({ id: target.id }) };
    const request = (method, values) => new Request("http://localhost/api/provider-nodes/owned", {
      method, body: JSON.stringify(values),
    });
    const warm = await api.getProviderConnections({ provider: target.id });
    const enabled = await update.PATCH(request("PATCH", { forceStream: true }), context);
    expect(await enabled.json()).toMatchObject({ node: { ...target, updatedAt: expect.any(String), forceStream: true } });
    const active = await api.getProviderConnections({ provider: target.id });
    expect(active).not.toBe(warm);
    for (const before of accounts) {
      expect(active.find(item => item.id === before.id)).toMatchObject({
        apiKey: before.apiKey, refreshToken: before.refreshToken, lastUsedAt: before.lastUsedAt, consecutiveUseCount: 2,
        providerSpecificData: { ...before.providerSpecificData, forceStream: true },
      });
      await expect(api.updateProviderConnection(before.id, { accessToken: "stale" }, { expected: before._writeFence }))
        .rejects.toMatchObject({ code: "STALE_CONNECTION_WRITE" });
    }
    const changed = await accountRoute.PUT(request("PUT", { providerSpecificData: { forceStream: false, enabledModels: ["new"] } }),
      { params: { id: accounts[0].id } });
    expect(await changed.json()).toMatchObject({ connection: { providerSpecificData: { forceStream: true, enabledModels: ["new"] } } });
    const added = await api.createProviderConnection({ provider: target.id, name: "late", authType: "apikey", apiKey: "synthetic-late",
      providerSpecificData: { forceStream: false } });
    expect(added.providerSpecificData.forceStream).toBe(true);
    expect((await update.PUT(request("PUT", changes), context)).status).toBe(200);
    expect((await update.PATCH(request("PATCH", { name: "New label" }), context)).status).toBe(200);
    expect((await api.getProviderNodeById(target.id))).toMatchObject({ forceStream: true, apiType: "responses", name: "New label" });
    expect((await update.PUT(request("PUT", { ...changes, forceStream: false }), context)).status).toBe(200);
    expect((await api.getProviderNodeById(target.id)).forceStream).toBe(false);
    const stored = (await api.exportDb()).providerConnections;
    expect(stored.map(item => item.providerSpecificData.forceStream)).toEqual([false, false, false]);
  });

  it("rolls a flag-only edit and warmed views back if any account rejects the update", async () => {
    const { target } = await pool();
    const warmNode = await api.getProviderNodeById(target.id);
    const warmPool = await api.getProviderConnections({ provider: target.id });
    db.exec("CREATE TRIGGER synthetic_refuse_flag BEFORE UPDATE ON providerConnections WHEN OLD.name='two' BEGIN SELECT RAISE(ABORT, 'synthetic stream constraint'); END");
    await expect(api.updateProviderNode(target.id, { forceStream: true })).rejects.toThrow("synthetic stream constraint");
    expect(await api.getProviderNodeById(target.id)).toBe(warmNode);
    expect(await api.getProviderConnections({ provider: target.id })).toBe(warmPool);
    const stored = await api.exportDb();
    expect(stored.providerNodes[0].forceStream).toBe(false);
    expect(stored.providerConnections.map(item => item.providerSpecificData.forceStream)).toEqual([false, false]);
  });

  it("validates forceStream on POST, PUT and PATCH without partial writes or opt-ins for other node types", async () => {
    const { POST } = await import("@/app/api/provider-nodes/route.js");
    const { PUT, PATCH } = await import("@/app/api/provider-nodes/[id]/route.js");
    const request = (method, body) => new Request("http://localhost/api/provider-nodes", { method, body: JSON.stringify(body) });
    const created = await POST(request("POST", { ...changes, forceStream: true }));
    expect(created.status).toBe(201);
    const target = (await created.json()).node;
    expect(target).toMatchObject({ forceStream: true, apiType: "responses" });
    const checks = [[target, ["true", "false", 1, 0, null, [], {}]]];
    for (const type of ["anthropic-compatible", "custom-embedding"]) {
      checks.push([await node(`${type}-fixture`, type, type), [true, false]]);
    }
    for (const [existing, invalid] of checks) {
      const context = { params: { id: existing.id } };
      for (const forceStream of invalid) {
        const fields = { ...changes, prefix: "invalid-flag", type: existing.type, forceStream };
        expect((await POST(request("POST", fields))).status).toBe(400);
        expect((await PUT(request("PUT", fields), context)).status).toBe(400);
        expect((await PATCH(request("PATCH", { name: "partial", forceStream }), context)).status).toBe(400);
      }
      expect(await api.getProviderNodeById(existing.id)).toMatchObject(existing);
    }
    expect((await PATCH(request("PATCH", {}), { params: { id: target.id } })).status).toBe(400);
    expect(await api.getProviderNodes()).toHaveLength(3);
  });

  it("does not remove the node or its credentials when a PUT body fails validation", async () => {
    const { target, accounts } = await pool();
    const { PUT } = await import("@/app/api/provider-nodes/[id]/route.js");
    const response = await PUT(new Request("http://localhost/api/provider-nodes/owned", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...changes, name: "" }) }), { params: Promise.resolve({ id: target.id }) });
    expect(response.status).toBe(400);
    expect(await api.getProviderNodeById(target.id)).toMatchObject(target);
    expect(await api.getProviderConnectionById(accounts[0].id)).not.toBeNull();
  });

  it("rolls back a prefix migration with the last account, then folds old policy into the ID on success", async () => {
    const { target, accounts } = await pool();
    const first = accounts[0];
    await api.updateProviderConnection(first.id, { isActive: false, providerSpecificData: {
      ...first.providerSpecificData, enabledModels: ["owned/native", "owned/vendor/selected", "owned-other/kept"],
    } });
    for (const owner of [target.id, target.prefix]) {
      await api.addCustomModel({ providerAlias: owner, id: "duplicate", caps: { vision: true } });
      await api.disableModels(owner, ["both", owner]);
    }
    await api.addCustomModel({ providerAlias: target.prefix, id: "owned/native", caps: { vision: true } });
    await api.addCustomModel({ providerAlias: target.prefix, id: "vendor/key|parts", type: "embedding" });
    const { getDeclaredModelCaps } = await import("open-sse/providers/declaredCaps.js");
    expect(await getDeclaredModelCaps(target.prefix, "owned/native")).toMatchObject({ vision: true });
    const warm = await api.getProviderConnections({ provider: target.id });
    db.exec("CREATE TRIGGER fail_last BEFORE UPDATE ON providerConnections WHEN OLD.name='two' BEGIN SELECT RAISE(ABORT, 'last account'); END");
    await expect(api.updateProviderNode(target.id, changes)).rejects.toThrow("last account");
    expect(await api.getProviderConnections({ provider: target.id })).toBe(warm);
    expect(await api.getDisabledModels()).toMatchObject({ [target.prefix]: ["both", target.prefix] });
    expect(await getDeclaredModelCaps(target.prefix, "owned/native")).toMatchObject({ vision: true });
    db.exec("DROP TRIGGER fail_last");
    const { PATCH } = await import("@/app/api/provider-nodes/[id]/route.js");
    const response = await PATCH(new Request("http://localhost/api/provider-nodes/owned", {
      method: "PATCH", body: JSON.stringify({ prefix: changes.prefix }),
    }), { params: { id: target.id } });
    expect(await response.json()).toMatchObject({ node: { prefix: changes.prefix } });
    expect(await api.getDisabledModels()).toEqual({ [target.id]: ["both", target.id, target.prefix] });
    expect((await api.getCustomModels()).map(row => row.id).sort()).toEqual(["duplicate", "owned/native", "vendor/key|parts"]);
    expect(await getDeclaredModelCaps(target.prefix, "owned/native")).toBeUndefined();
    expect(await getDeclaredModelCaps(target.id, "owned/native")).toMatchObject({ vision: true });
    expect(await api.deleteCustomModel({ providerAlias: target.id, id: "vendor/key|parts", type: "embedding" })).toBe(true);
    expect(await api.getProviderConnectionById(first.id)).toMatchObject({
      isActive: false, apiKey: first.apiKey, providerSpecificData: {
        prefix: changes.prefix, connectionProxyEnabled: true, connectionProxyUrl: first.providerSpecificData.connectionProxyUrl,
        enabledModels: ["owned/native", `${target.id}/vendor/selected`, "owned-other/kept"],
      },
    });
    await api.deleteProviderNode(target.id);
    expect((await api.exportDb()).customModels).toEqual([]);
    expect(await api.getDisabledModels()).toEqual({});
  });

  it("does not overwrite differing stable model metadata while migrating its prefix", async () => {
    const { target } = await pool();
    for (const owner of [target.id, target.prefix]) {
      await api.addCustomModel({ providerAlias: owner, id: "reader", caps: { vision: owner === target.id } });
    }
    const before = await api.exportDb();
    const { PATCH } = await import("@/app/api/provider-nodes/[id]/route.js");
    const response = await PATCH(new Request("http://localhost/api/provider-nodes/owned", {
      method: "PATCH", body: JSON.stringify({ prefix: changes.prefix }),
    }), { params: { id: target.id } });
    expect(response.status).toBe(409);
    const after = await api.exportDb();
    expect(after.customModels).toEqual(before.customModels);
    expect(after.providerConnections).toEqual(before.providerConnections);
    expect(after.providerNodes).toEqual(before.providerNodes);
  });

  it("rejects a stale editor, an endpoint/API race and delayed account results across an A-B-A edit", async () => {
    const { target } = await pool();
    const { PATCH } = await import("@/app/api/provider-nodes/[id]/route.js");
    const patch = (body, whileReading) => {
      const request = new Request("http://localhost/api/provider-nodes/owned", { method: "PATCH", body: JSON.stringify(body) });
      const read = request.json.bind(request);
      if (whileReading) vi.spyOn(request, "json").mockImplementation(async () => { await whileReading(); return read(); });
      return PATCH(request, { params: { id: target.id } });
    };
    const concurrent = await patch({ baseUrl: "https://stale.invalid/v1/chat/completions" },
      () => api.updateProviderNode(target.id, { apiType: "responses" }));
    expect(concurrent.status).toBe(409);
    expect(await concurrent.json()).toMatchObject({ code: "STALE_PROVIDER_NODE" });
    expect((await patch({ name: "outdated", updatedAt: target.updatedAt })).status).toBe(409);
    expect((await patch({ name: "merged" }, () => api.updateProviderNode(target.id, { forceStream: true }))).status).toBe(200);
    expect(await api.getProviderNodeById(target.id)).toMatchObject({
      baseUrl: target.baseUrl, name: "merged", apiType: "responses", forceStream: true,
    });
    const before = (await api.getProviderConnections({ provider: target.id }))[0];
    const stale = await api.getProviderConnectionById(before.id);
    expect((await patch({ baseUrl: changes.baseUrl })).status).toBe(200);
    expect((await patch({ baseUrl: target.baseUrl })).status).toBe(200);
    expect((await api.getProviderConnectionById(before.id)).providerSpecificData).toEqual(stale.providerSpecificData);
    await expect(api.updateProviderConnection(before.id, { testStatus: "error" }, { expected: stale._writeFence }))
      .rejects.toMatchObject({ code: "STALE_CONNECTION_WRITE" });
  });

  it("refuses late edits after an identical-looking import changed account ownership", async () => {
    const { target } = await pool();
    const snapshot = await api.exportDb();
    snapshot.providerConnections[0].apiKey = "synthetic-new-registration";
    const { PATCH } = await import("@/app/api/provider-nodes/[id]/route.js");
    const request = new Request("http://localhost/api/provider-nodes/owned", { method: "PATCH" });
    vi.spyOn(request, "json").mockImplementation(async () => {
      await api.importDb(snapshot);
      return { baseUrl: changes.baseUrl };
    });
    expect((await PATCH(request, { params: { id: target.id } })).status).toBe(409);
    expect((await api.getProviderNodeById(target.id)).baseUrl).toBe(target.baseUrl);
    expect((await api.getProviderConnectionById(snapshot.providerConnections[0].id)).apiKey).toBe("synthetic-new-registration");
  });

  it("keeps the API update atomic when a later account update is rejected", async () => {
    const { target, accounts } = await pool();
    db.exec("CREATE TRIGGER synthetic_refuse_endpoint BEFORE UPDATE ON providerConnections WHEN OLD.name='two' BEGIN SELECT RAISE(ABORT, 'synthetic endpoint constraint'); END");
    const { PUT } = await import("@/app/api/provider-nodes/[id]/route.js");
    const response = await PUT(new Request("http://localhost/api/provider-nodes/owned", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(changes) }), { params: Promise.resolve({ id: target.id }) });
    expect(response.status).toBe(500);
    expect(await api.getProviderNodeById(target.id)).toMatchObject(target);
    for (const account of accounts) expect(await api.getProviderConnectionById(account.id)).toMatchObject(account);
  });
});

describe("provider node routing prefixes (#6224)", () => {
  function request(prefix, type = "openai-compatible", method = "POST") {
    return new Request("http://localhost/api/provider-nodes", {
      method, body: JSON.stringify({ name: "Local", prefix, type, ...(type === "openai-compatible" && { apiType: "chat" }), baseUrl: "https://example.invalid/v1" }),
    });
  }

  it("protects built-in IDs and aliases and requires a single usable path segment", async () => {
    const { POST } = await import("@/app/api/provider-nodes/route.js");
    for (const prefix of ["tokenrouter", " tr ", "hf", "el", "cc"]) {
      expect((await POST(request(prefix))).status, prefix).toBe(409);
    }
    for (const prefix of [4, "foo/bar", "foo bar", "foo\nbar", "..", "constructor", "toString", "prototype", "__proto__", "foo|bar", "foo%2fbar", "a\u200Bb"]) {
      expect((await POST(request(prefix))).status, prefix).toBe(400);
    }
    expect(await api.getProviderNodes()).toEqual([]);
  });

  it("reserves the prefix transactionally across node types and on concurrent submissions", async () => {
    const { POST } = await import("@/app/api/provider-nodes/route.js");
    const responses = await Promise.all(["openai-compatible", "anthropic-compatible", "custom-embedding"]
      .map(type => POST(request(" beacons ", type))));
    expect(responses.map(response => response.status).sort()).toEqual([201, 409, 409]);
    const nodes = await api.getProviderNodes();
    expect(nodes).toHaveLength(1);
    expect((await POST(request(nodes[0].id))).status).toBe(409);
  });

  it("will not silently adopt unowned saved declarations, exclusions or inactive account prefixes", async () => {
    const { POST } = await import("@/app/api/provider-nodes/route.js");
    await api.addCustomModel({ providerAlias: "old-models", id: "retained" });
    await api.disableModels("old-policy", ["*"]);
    await api.createProviderConnection({ provider: "other-account", name: "Inactive", isActive: false,
      providerSpecificData: { prefix: "old-account" } });
    for (const prefix of ["old-models", "old-policy", "old-account", "openai-compatible-chat-orphan", "custom-embedding-missing"]) {
      expect((await POST(request(prefix))).status, prefix).toBe(409);
    }
    expect((await POST(request("old-models-two"))).status).toBe(201);
  });

  it("does not persist explicit nulls, partially apply invalid edits, or disclose imported headers and URL credentials", async () => {
    const { GET, POST } = await import("@/app/api/provider-nodes/route.js");
    const { PATCH } = await import("@/app/api/provider-nodes/[id]/route.js");
    const target = await node();
    const send = (method, values) => new Request("http://localhost/api/provider-nodes", { method, body: JSON.stringify(values) });
    for (const field of ["name", "prefix", "type", "apiType", "baseUrl", "forceStream"]) {
      expect((await POST(send("POST", { name: "Test", prefix: "other", apiType: "chat", [field]: null }))).status).toBe(400);
      expect((await PATCH(send("PATCH", { name: "not saved", [field]: null }), { params: { id: target.id } })).status).toBe(400);
    }
    for (const fields of [{ headers: { custom: "discard" } }, { type: "anthropic-compatible" }, { updatedAt: null }, { proxyPoolId: null }]) {
      expect((await PATCH(send("PATCH", { name: "not saved", ...fields }), { params: { id: target.id } })).status).toBe(400);
    }
    expect(await api.getProviderNodeById(target.id)).toMatchObject(target);
    db.run("UPDATE providerNodes SET data = ? WHERE id = ?", [JSON.stringify({
      prefix: target.prefix, apiType: "chat", baseUrl: "https://invalid.example/v1?token=private-value",
      apiKey: "private-value", headers: { authorization: "private-value" },
    }), target.id]);
    const response = await GET();
    const { nodes } = await response.json();
    expect(nodes).toMatchObject([{ id: target.id, prefix: target.prefix, baseUrl: "" }]);
    expect(JSON.stringify(nodes)).not.toContain("private-value");
    const edited = await PATCH(send("PATCH", { name: "renamed" }), { params: { id: target.id } });
    expect(edited.status).toBe(400);
    const repaired = await PATCH(send("PATCH", { baseUrl: "https://example.invalid/api/chat/completions/" }), { params: { id: target.id } });
    expect(await repaired.json()).toMatchObject({ node: { name: target.name, baseUrl: "https://example.invalid/api" } });
  });

  it("protects the admin paths from unauthenticated and proxy-spoofed callers even with local login disabled", async () => {
    vi.stubEnv("KITSUNE_ROUTER_PEER_TOKEN", "synthetic-peer-proof");
    await api.updateSettings({ requireLogin: false });
    const { proxy } = await import("@/dashboardGuard");
    const peer = { host: "localhost", "x-kitsune-router-real-ip": "127.0.0.1", "x-kitsune-router-peer-token": "synthetic-peer-proof" };
    for (const pathname of ["/api/provider-nodes", "/api/provider-nodes/validate", "/api/provider-nodes/fixture"]) {
      const guarded = headers => proxy({ headers: new Headers(headers), nextUrl: { pathname } });
      expect((await guarded({ host: "localhost" })).status).toBe(401);
      expect((await guarded({ ...peer, "x-kitsune-router-via-proxy": "1" })).status).toBe(401);
      expect((await guarded(peer)).status).toBe(200);
    }
  });

  it("can repair a legacy collision but cannot reassign it or touch the other node", async () => {
    const { PUT } = await import("@/app/api/provider-nodes/[id]/route.js");
    const legacy = await node("openai-compatible-chat-legacy", "tr");
    await node("openai-compatible-chat-other", "fixtures");
    const rename = prefix => PUT(request(prefix, legacy.type, "PUT"), { params: { id: legacy.id } });
    expect((await rename("fixtures")).status).toBe(409);
    expect((await rename("tokenrouter")).status).toBe(409);
    expect((await api.getProviderNodeById(legacy.id)).prefix).toBe("tr");
    expect((await rename("beacons")).status).toBe(200);
    expect((await rename("beacons")).status).toBe(200);
    expect((await api.getProviderNodeById(legacy.id)).prefix).toBe("beacons");
  });
});
