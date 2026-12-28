import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("open-sse/utils/proxyFetch.js", async original => ({ ...await original(),
  proxyAwareFetch: () => { throw new Error("Unexpected provider request"); },
}));

let root, db, list, item;
const request = (method, body, headers) => new Request("http://localhost/api/combos", {
  method, headers: { "Content-Type": "application/json", ...headers }, ...(body && { body: JSON.stringify(body) }),
});

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "kitsune-combo-management-"));
  vi.stubEnv("DATA_DIR", root);
  vi.stubEnv("KITSUNE_ROUTER_MIGRATION", "skip");
  vi.stubEnv("MODEL_CATALOG_SYNC", "off");
  vi.stubGlobal("_dbAdapter", undefined);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected direct request"); }));
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  list = await import("@/app/api/combos/route.js");
  item = await import("@/app/api/combos/[id]/route.js");
});

afterAll(async () => {
  await db?.closeDb();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
  await rm(root, { recursive: true, force: true });
});

describe("combo management writes", () => {
  it("round trips legacy catalog objects, repeated occurrences and manual tiers as strings in exact submitted order", async () => {
    const models = [{ fullModel: "ag/test", name: "Not a route" }, { provider: "kc", id: "vendor/model:free" },
      { id: "cx/example(xhigh)" }, { provider: "ag", model: "test" }, "nested"];
    const created = await list.POST(request("POST", { name: "ordered", models, kind: "llm" }));
    expect(created.status).toBe(201);
    const { id, updatedAt } = await created.json();
    const before = await db.getComboById(id);
    expect(before.models).toEqual(["ag/test", "kc/vendor/model:free", "cx/example(xhigh)", "ag/test", "nested"]);
    const params = { params: { id } };
    for (const bad of [{ provider: "", model: "invalid" }, { id: "unqualified" }, { provider: "ag", model: "" }, "ag/", "ag//model"]) {
      expect((await item.PUT(request("PUT", { models: ["nested", bad] }), params)).status).toBe(400);
      expect(await db.getComboById(id)).toEqual(before);
    }
    const change = request("PUT", { models: [models[4], models[1], models[0], models[3], models[2]] }, {
      "x-kitsune-router-combo-updated-at": encodeURIComponent(updatedAt),
    });
    expect((await item.PUT(change, params)).status).toBe(200);
    expect(await db.getComboById(id)).toMatchObject({ name: "ordered", kind: "llm",
      models: ["nested", "kc/vendor/model:free", "ag/test", "ag/test", "cx/example(xhigh)"] });
  });

  it("does not edit, rename, or delete a route whose reviewed revision is already stale", async () => {
    const combo = await db.createCombo({ name: "changed", models: ["cx/new"] });
    const params = { params: { id: combo.id } };
    const headers = { "x-kitsune-router-combo-updated-at": "previous" };
    for (const result of [await item.PUT(request("PUT", { name: "other", models: ["cx/old"] }, headers), params),
      await item.DELETE(request("DELETE", undefined, headers), params)]) {
      expect(result.status).toBe(409);
      expect(await result.json()).toMatchObject({ code: "COMBO_CHANGED" });
    }
    expect(await db.getComboById(combo.id)).toEqual(combo);
    expect(await db.getComboByName("other")).toBeNull();
  });

  it("accepts exactly one of two simultaneous edits of a single reviewed revision", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const row = await db.createCombo({ name: "race", models: ["first/m"] });
      const params = { params: { id: row.id } };
      const headers = { "x-kitsune-router-combo-updated-at": encodeURIComponent(row.updatedAt) };
      const changes = ["first/winner", "other/winner"];
      const results = await Promise.all(changes.map(model => item.PUT(request("PUT", { models: [model] }, headers), params)));
      expect(results.map(res => res.status).sort()).toEqual([200, 409]);
      const winner = await db.getComboById(row.id);
      expect(winner.models).toEqual([changes[results.findIndex(res => res.ok)]]);
      expect(winner.updatedAt > row.updatedAt).toBe(true);
      await expect(db.deleteCombo(row.id, { expected: row })).rejects.toMatchObject({ code: "COMBO_CHANGED" });
      expect(await db.getComboById(row.id)).toEqual(winner);
    } finally { vi.useRealTimers(); }
  });

  it("invalidates the parent's review when an immediate nested rename changes its membership", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const member = await db.createCombo({ name: "group-1", models: ["alpha/m"] });
      const parent = await db.createCombo({ name: "linked", models: ["group-1", "alpha/m"] });
      await db.updateCombo(member.id, { name: "group-2" });
      await expect(db.updateCombo(parent.id, { models: ["group-1"] }, { expected: parent })).rejects.toMatchObject({ code: "COMBO_CHANGED" });
      expect((await db.getComboById(parent.id)).models).toEqual(["group-2", "alpha/m"]);
    } finally { vi.useRealTimers(); }
  });

  it("rechecks aliases and stored policies before creating each suggested native name", async () => {
    await db.setModelAlias("opus", "cc/saved");
    await db.updateSettings({ comboStrategies: { judge: { judgeModel: "cc/test" } }, comboAttemptBudget: { timed: { maxAttempts: 2 } } });
    for (const name of ["opus", "judge", "timed"]) {
      const result = await list.POST(request("POST", { name, models: ["cc/other"] }, { "x-kitsune-router-combo-preset": "1" }));
      expect(result.status).toBe(409);
      expect(await result.json()).toMatchObject({ code: "COMBO_PRESET_CONFLICT" });
      expect(await db.getComboByName(name)).toBeNull();
    }
    expect(await db.getModelAliases()).toMatchObject({ opus: "cc/saved" });
  });
});
