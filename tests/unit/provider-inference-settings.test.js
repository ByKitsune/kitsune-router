import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let directory;
let previousAdapter;
let listeners;
let route;
let db;
let adapter;
const shutdownEvents = ["beforeExit", "exit", "SIGINT", "SIGTERM"];

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "zen-provider-thinking-"));
  vi.stubEnv("DATA_DIR", directory);
  previousAdapter = global._dbAdapter;
  delete global._dbAdapter;
  listeners = new Map(shutdownEvents.map(event => [event, process.rawListeners(event)]));
  vi.resetModules();
  db = await import("../../src/lib/db/index.js");
  adapter = await (await import("../../src/lib/db/driver.js")).getAdapter();
  route = await import("../../src/app/api/settings/route.js");
});

afterEach(async () => {
  await adapter?.close();
  for (const event of shutdownEvents) {
    for (const listener of process.rawListeners(event)) {
      if (!listeners.get(event).includes(listener)) process.removeListener(event, listener);
    }
  }
  if (previousAdapter === undefined) delete global._dbAdapter;
  else global._dbAdapter = previousAdapter;
  vi.unstubAllEnvs();
  vi.resetModules();
  await rm(directory, { recursive: true, force: true });
});

const request = body => new Request("http://localhost/api/settings", {
  method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

function stored() {
  return JSON.parse(adapter.get("SELECT data FROM settings WHERE id = 1")?.data || "{}");
}

describe("scheduled connection pauses (#5359)", () => {
  it("preserves a pause across unrelated writes, validates calendar instants, and resumes without bypassing a disabled account", async () => {
    const { PUT } = await import("@/app/api/providers/[id]/route.js");
    const { id } = await db.createProviderConnection({ provider: "openai", name: "limited", authType: "apikey",
      apiKey: "do-not-echo", isActive: false });
    const save = changes => PUT(request(changes), { params: { id } });
    const instant = "2096-02-29T04:31:00.000Z";
    expect((await save({ pausedUntil: "2096-02-29T10:01:00+05:30" })).status).toBe(200);
    for (const pausedUntil of [0, true, "", "2097-02-29T00:00:00Z", "2098-12-01T09:00:00", "2000-01-01T00:00:00Z"]) {
      expect((await save({ pausedUntil })).status).toBe(400);
    }
    const edit = await save({ name: "updated" });
    expect(await edit.json()).toMatchObject({ connection: { name: "updated", isActive: false, pausedUntil: instant } });
    expect((await save({ pausedUntil: null, expectedPausedUntil: null })).status).toBe(409);
    expect((await db.getProviderConnectionById(id)).pausedUntil).toBe(instant);
    const resumed = await save({ pausedUntil: null, expectedPausedUntil: instant });
    expect(resumed.status).toBe(200);
    expect(await resumed.text()).not.toContain("do-not-echo");
    expect(await db.getProviderConnectionById(id)).toMatchObject({ isActive: false, pausedUntil: null, apiKey: "do-not-echo" });
  });
});

describe("provider thinking settings reach persistence", () => {
  it.each(["high", "off", "none", "auto", "ultra"])("persists %s rather than reporting success while dropping it", async mode => {
    const providerThinking = { antigravity: { mode }, codex: { mode: "medium" } };
    const response = await route.PATCH(request({ providerThinking }));
    expect(response.status).toBe(200);
    expect(stored().providerThinking).toEqual(providerThinking);
    expect((await (await route.GET()).json()).providerThinking).toEqual(providerThinking);
  });

  it.each([null, [], "high", { codex: null }, { codex: { mode: "ultra-fast" } },
    JSON.parse('{"__proto__":{"mode":"high"}}')].map(value => [value]))("rejects malformed thinking settings without changing saved state: %j", async value => {
    await db.updateSettings({ providerThinking: { codex: { mode: "high" } } });
    const before = stored();
    const response = await route.PATCH(request({ providerThinking: value }));
    expect(response.status).toBe(400);
    expect(stored()).toEqual(before);
  });

  it("does not open protected settings to mass assignment alongside the new control", async () => {
    const response = await route.PATCH(request({ providerThinking: { codex: { mode: "high" } },
      requireApiKey: false, requireLogin: false, oidcClientSecret: "must-not-save", outboundProxyUrl: "http://must-not-save" }));
    expect(response.status).toBe(200);
    const saved = await db.getSettings();
    expect(saved.requireApiKey).toBe(true);
    expect(saved.requireLogin).toBe(true);
    expect(saved.oidcClientSecret).not.toBe("must-not-save");
    expect(saved.outboundProxyUrl).not.toBe("http://must-not-save");
    expect(stored().providerThinking).toEqual({ codex: { mode: "high" } });
  });
});

describe("provider speed settings remain independent from reasoning", () => {
  it.each(["auto", "default", "fast", "ultrafast"])("persists processing mode %s without changing thinking", async mode => {
    await db.updateSettings({ providerThinking: { codex: { mode: "high" } } });
    const providerServiceTier = { codex: { mode }, openai: { mode: "default" } };
    const response = await route.PATCH(request({ providerServiceTier }));
    expect(response.status).toBe(200);
    expect(stored().providerServiceTier).toEqual(providerServiceTier);
    expect(stored().providerThinking).toEqual({ codex: { mode: "high" } });
    expect((await (await route.GET()).json()).providerServiceTier).toEqual(providerServiceTier);
  });

  it.each([null, [], "fast", { codex: { mode: "turbo" } }, { codex: { mode: "high" } },
    JSON.parse('{"constructor":{"mode":"fast"}}')].map(value => [value]))("rejects malformed processing modes without changing data: %j", async value => {
    await db.updateSettings({ providerServiceTier: { codex: { mode: "default" } } });
    const before = stored();
    const response = await route.PATCH(request({ providerServiceTier: value }));
    expect(response.status).toBe(400);
    expect(stored()).toEqual(before);
  });
});

describe("token saver workload rules", () => {
  it("persists managed Headroom switches and rejects malformed updates without changing another saver", async () => {
    const flags = { headroomCodeAware: true, headroomKompress: false, rtkEnabled: true };
    expect((await route.PATCH(request(flags))).status).toBe(200);
    expect(stored()).toMatchObject(flags);
    expect((await (await route.GET()).json())).toMatchObject(flags);
    for (const patch of [{ headroomCodeAware: 1 }, { headroomKompress: "false" }, { headroomEnabled: [] },
      { headroomTimeoutMs: 0 }, { headroomTimeoutMs: 120001 }, { headroomTimeoutMs: "250" },
      { pxpipeMinChars: 0 }, { pxpipeMinChars: 1.5 }, { pxpipeEnabled: "false" }]) {
      expect((await route.PATCH(request({ ...patch, rtkEnabled: false }))).status).toBe(400);
    }
    expect(stored()).toMatchObject(flags);
  });

  it("tracks stable combo IDs across rename, removes deleted memberships and refuses stale edits atomically", async () => {
    const first = await db.createCombo({ name: "interactive", models: ["openai/gpt-4o"] });
    const second = await db.createCombo({ name: "api", models: ["openai/gpt-4o"] });
    const media = await db.createCombo({ name: "voice", models: [], kind: "tts" });
    const rule = { name: "structured", comboIds: [first.id, second.id], skip: ["caveman", "pxpipe"] };
    const save = (rules, expected = []) => route.PATCH(request({ comboTokenSaverRules: rules, expectedComboTokenSaverRules: expected }));
    expect((await save([rule])).status).toBe(200);
    expect((await save([])).status).toBe(409);
    expect((await save([{ ...rule, comboIds: [media.id] }], [rule])).status).toBe(409);
    await db.updateCombo(first.id, { name: "renamed" });
    expect((await db.getSettings()).comboTokenSaverRules).toEqual([rule]);
    await db.deleteCombo(first.id);
    const remaining = [{ ...rule, comboIds: [second.id] }];
    expect((await db.getSettings()).comboTokenSaverRules).toEqual(remaining);
    expect((await save([rule], remaining)).status).toBe(409);
    await db.deleteCombo(second.id);
    expect((await db.getSettings()).comboTokenSaverRules).toEqual([]);
  });

  it("rejects invalid, unsupported and ambiguous policies before persisting other settings", async () => {
    const rule = { name: "structured", comboIds: ["one"], skip: ["pxpipe"] };
    const before = stored();
    for (const rules of [null, {}, [rule, rule], [{ ...rule, skip: [] }], [{ ...rule, skip: ["pxpipe", "pxpipe"] }],
      [{ ...rule, skip: ["unknown"] }], [{ ...rule, skip: ["constructor"] }], [{ ...rule, name: "  " }],
      [{ ...rule, comboIds: ["one", "one"] }], [{ ...rule, comboIds: [] }], [{ ...rule, extra: true }]]) {
      const response = await route.PATCH(request({ comboTokenSaverRules: rules, rtkEnabled: false }));
      expect(response.status).toBe(400);
      expect(stored()).toEqual(before);
    }
  });
});

describe("account routing controls", () => {
  it("saves an unchanged name for a numeric combo identity but still rejects a sibling's name (#4714)", async () => {
    const { PUT } = await import("@/app/api/combos/[id]/route.js");
    const row = await db.createCombo({ name: "numeric", models: ["openai/one", "openai/two"] });
    await db.createCombo({ name: "sibling", models: [] });
    adapter.run("UPDATE combos SET id = ? WHERE id = ?", [42, row.id]);
    const update = name => PUT(request({ name, models: ["openai/two", "openai/one"] }), { params: { id: 42 } });
    expect((await update("numeric")).status).toBe(200);
    expect((await update("sibling")).status).toBe(400);
    expect(await db.getComboById("42")).toMatchObject({ name: "numeric", models: ["openai/two", "openai/one"] });
  });
  it("renames nested members and operator settings atomically and refuses deleting a referenced route", async () => {
    const { PUT, DELETE } = await import("@/app/api/combos/[id]/route.js");
    const leaf = await db.createCombo({ name: "leaf", models: ["openai/leaf"] });
    const parent = await db.createCombo({ name: "parent", models: ["leaf", "openai/leaf"] });
    const context = { params: { id: leaf.id } };
    const comboStrategies = { leaf: { fallbackStrategy: "round-robin" }, parent: { judgeModel: "leaf" } };
    const comboAttemptBudget = { leaf: { maxAttempts: 3 } };
    const capacityAdapter = { vision: [{ model: "leaf", enabled: false }], pdf: { enabled: true, models: ["leaf"] } };
    await db.updateSettings({ comboStrategies, comboAttemptBudget, capacityAdapter });
    expect((await PUT(request({ name: "changed" }), context)).status).toBe(200);
    expect((await db.getComboById(parent.id)).models).toEqual(["changed", "openai/leaf"]);
    const after = await db.getSettings();
    expect(after.comboStrategies).toEqual({ changed: comboStrategies.leaf, parent: { judgeModel: "changed" } });
    expect(after.comboAttemptBudget).toEqual({ changed: { maxAttempts: 3 } });
    expect(after.capacityAdapter).toEqual({ vision: [{ model: "changed", enabled: false }], pdf: { enabled: true, models: ["changed"] } });
    for (const stale of [{ comboStrategies: {}, expectedComboStrategies: comboStrategies },
      { capacityAdapter: {}, expectedCapacityAdapter: capacityAdapter },
      { comboAttemptBudget: {}, expectedComboAttemptBudget: comboAttemptBudget }]) {
      expect((await route.PATCH(request(stale))).status).toBe(409);
    }
    expect((await DELETE(null, context)).status).toBe(409);
    expect((await db.getComboById(leaf.id)).name).toBe("changed");
    await db.updateCombo(parent.id, { models: ["openai/leaf"] });
    expect((await DELETE(null, context)).status).toBe(409);
    await db.updateSettings({ capacityAdapter: {}, comboStrategies: { changed: comboStrategies.leaf } });
    expect((await DELETE(null, context)).status).toBe(200);
    expect((await db.getSettings()).comboStrategies).toEqual({});
    expect((await db.getSettings()).comboAttemptBudget).toEqual({});
  });

  it("does not overwrite existing name-scoped rules or mutate a parent on failed rename", async () => {
    const { PUT } = await import("@/app/api/combos/[id]/route.js");
    const { id } = await db.createCombo({ name: "first", models: ["openai/m"] });
    const parent = await db.createCombo({ name: "parent", models: ["first"] });
    await db.updateSettings({ comboAttemptBudget: { after: { retry: false } } });
    const save = name => PUT(request({ name }), { params: { id } });
    for (const name of ["", null, "constructor", "__proto__", ".", "..", 1, "unsafe/name"]) {
      expect((await save(name)).status).toBe(400);
    }
    expect((await save("after")).status).toBe(409);
    expect((await db.getComboById(parent.id)).models).toEqual(["first"]);
    expect((await db.getComboById(id)).name).toBe("first");
    expect((await db.getSettings()).comboAttemptBudget).toEqual({ after: { retry: false } });
  });

  it("persists provider and combo budgets atomically and rejects ambiguous rules", async () => {
    const rules = { providerAttemptBudget: { gemini: { maxAttempts: 3, maxWindowMs: 30_000, retry: false } },
      comboAttemptBudget: { fast: { retry: { 502: { attempts: 0 } } } } };
    expect((await route.PATCH(request(rules))).status).toBe(200);
    expect(stored()).toMatchObject(rules);
    expect(await (await route.GET()).json()).toMatchObject(rules);
    for (const invalid of [[], null, { gemini: {} }, { constructor: { maxAttempts: 1 } }, { gemini: { maxWindowMs: 0 } },
      { gemini: { maxAttempts: 1.5 } }, { gemini: { retry: { 401: { attempts: 0 } } } }, { gemini: { retry: "false" } }]) {
      expect((await route.PATCH(request({ providerAttemptBudget: {}, comboAttemptBudget: invalid }))).status).toBe(400);
      expect(stored()).toMatchObject(rules);
    }
    expect((await route.PATCH(request({ providerAttemptBudget: {} }))).status).toBe(200);
    expect(stored().providerAttemptBudget).toEqual({});
  });
  it("round trips either or both caps through the real DB, preserving credentials and other fields", async () => {
    const api = await import("../../src/app/api/providers/[id]/route.js");
    for (const provider of ["codex", "claude", "openai"]) {
      const { id } = await db.createProviderConnection({ provider, authType: "oauth", accessToken: "secret-fixture", name: "a",
        ...(provider === "openai" ? {} : { quotaCaps: { weekly: 45 } }) });
      if (provider !== "openai") expect((await db.getProviderConnectionById(id)).quotaCaps).toEqual({ weekly: 45 });
      const context = { params: Promise.resolve({ id }) };
      const save = async quotaCaps => (await api.PUT(request({ quotaCaps }), context)).status;
      for (const bad of [{}, { weekly: "80" }, { session: -1 }, { daily: 1 }, { weekly: 101 }, []]) {
        expect(await save(bad)).toBe(400);
      }
      if (provider === "openai") {
        expect(await save({ session: 50 })).toBe(400);
        continue;
      }
      for (const invalid of [false, "true", 1, null]) expect(await save({ requireExtraUsageOff: invalid })).toBe(400);
      const guard = { weekly: 44, requireExtraUsageOff: true };
      expect(await save(guard)).toBe(provider === "claude" ? 200 : 400);
      expect((await db.getProviderConnectionById(id)).quotaCaps).toEqual(provider === "claude" ? guard : { weekly: 45 });
      for (const caps of [{ session: 50 }, { weekly: 50.5, session: 30 }, null]) {
        expect(await save(caps)).toBe(200);
        const result = await (await api.GET(request({}), context)).json();
        expect(result.connection.quotaCaps ?? null).toEqual(caps);
        expect(JSON.stringify(result)).not.toContain("secret-fixture");
        expect((await db.getProviderConnectionById(id)).accessToken).toBe("secret-fixture");
      }
    }
  });
});
