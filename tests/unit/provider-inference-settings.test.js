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

describe("account routing controls", () => {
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
