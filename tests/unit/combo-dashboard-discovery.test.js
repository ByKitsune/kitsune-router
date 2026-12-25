import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";

// Real dashboard sessions, SQLite, parser, public list and cache. Only the
// synthetic provider's transport is replaced; no account is enrolled on read.
const upstream = vi.hoisted(() => vi.fn());
vi.mock("open-sse/utils/proxyFetch.js", async original => ({ ...await original(), proxyAwareFetch: upstream }));
let root, db, discover, publicList, createSession, comboCatalog;
const local = { host: "localhost:20128", "x-kitsune-router-real-ip": "127.0.0.1", "x-kitsune-router-peer-token": "combo-test-peer" };
const request = (headers, signal) => new NextRequest("http://localhost/api/combos/discovery", { headers, signal });
const remote = async () => request({ host: "dashboard.invalid", cookie: `auth_token=${await createSession()}` });

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "kitsune-combo-dashboard-"));
  vi.stubEnv("HOME", root);
  vi.stubEnv("DATA_DIR", join(root, "data"));
  vi.stubEnv("MODEL_CATALOG_SYNC", "off");
  vi.stubEnv("KITSUNE_ROUTER_MIGRATION", "skip");
  vi.stubEnv("KITSUNE_ROUTER_PEER_TOKEN", "combo-test-peer");
  vi.stubEnv("JWT_SECRET", "synthetic-combo-session-not-for-production");
  vi.stubGlobal("_dbAdapter", undefined);
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  ({ GET: discover } = await import("@/app/api/combos/discovery/route.js"));
  ({ GET: publicList } = await import("@/app/api/v1/models/route.js"));
  ({ createDashboardAuthToken: createSession } = await import("@/lib/auth/dashboardSession.js"));
  ({ comboCatalog } = await import("@/app/(dashboard)/dashboard/combos/comboEditor.js"));
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected direct network request"); }));
});
beforeEach(() => {
  upstream.mockReset().mockRejectedValue(new Error("Unexpected provider request"));
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-22T12:00:00Z"));
});
afterEach(async () => {
  await db.closeDb();
  await rm(join(root, "data"), { recursive: true, force: true });
  vi.restoreAllMocks();
  expect(fetch).not.toHaveBeenCalled();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
  await rm(root, { recursive: true, force: true });
});

describe("combo discovery dashboard boundary", () => {
  it("requires dashboard authority before discovery, even with a warm catalog, and respects trusted local login policy", async () => {
    await db.createProviderConnection({ provider: "gemini-cli", name: "private-account", authType: "oauth", accessToken: "synthetic-local-only" });
    expect((await discover(request(local))).status).toBe(401);
    await db.updateSettings({ requireLogin: false });
    for (const headers of [
      { ...local, "x-kitsune-router-real-ip": "198.51.100.5" },
      { ...local, "x-kitsune-router-via-proxy": "1" },
      { ...local, host: "dashboard.invalid" },
      { ...local, "x-kitsune-router-peer-token": "untrusted" },
    ]) expect((await discover(request(headers))).status).toBe(401);
    const cancelled = AbortSignal.abort(new Error("disconnected"));
    expect((await discover(request(local, cancelled))).ok).toBe(false);
    expect(upstream).not.toHaveBeenCalled();
    upstream.mockResolvedValueOnce(Response.json({ models: { "test-catalog": { maxOutputTokens: 20 } } }));
    const response = await discover(request(local));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.has("access-control-allow-origin")).toBe(false);
    expect((await response.json()).data.some(row => row.id.endsWith("/test-catalog"))).toBe(true);
    expect((await discover(request({ host: "dashboard.invalid" }))).status).toBe(401);
    expect(upstream).toHaveBeenCalledOnce();
  });

  it("releases a cancelled dashboard reader while a sibling finishes the shared public listing", async () => {
    await db.createProviderConnection({ provider: "gemini-cli", name: "shared", authType: "oauth", accessToken: "synthetic-shared-only" });
    const started = Promise.withResolvers();
    const response = Promise.withResolvers();
    upstream.mockImplementationOnce(() => {
      started.resolve();
      return response.promise;
    });
    const controller = new AbortController();
    const caller = await remote();
    const cancelled = discover(request(caller.headers, controller.signal));
    await started.promise;
    const sibling = publicList();
    controller.abort(new Error("synthetic-cancel"));
    try {
      expect((await cancelled).status).toBe(503);
    } finally {
      response.resolve(Response.json({ models: { "shared-model": { maxOutputTokens: 31 } } }));
    }
    expect((await (await sibling).json()).data.some(row => row.id.endsWith("/shared-model") && row.max_completion_tokens === 31)).toBe(true);
    expect(upstream).toHaveBeenCalledOnce();
  });

  it("honors a pinned Copilot account and disabled models without probing the rest of its live catalog", async () => {
    await db.createProviderConnection({ provider: "github", authType: "oauth", name: "pinned", accessToken: "synthetic-only",
      providerSpecificData: { enabledModels: ["gh/selected", "disabled"] } });
    await db.disableModels("github", ["disabled"]);
    await db.setModelAlias("added", "gh/explicit");
    const result = await discover(await remote());
    expect(result.status).toBe(200);
    const rows = (await result.json()).data.filter(row => row.owned_by === "gh");
    expect(rows.map(row => row.id)).toEqual(["gh/selected", "gh/explicit"]);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("uses operator-declared windows for literal Kilo free and GLM seats, but never invents an unknown output cap", async () => {
    const ids = ["baidu/ernie-5.5-flash-preview:free", "zai-org/GLM-5.3-Flash", "labs/synthetic-window:free"];
    await db.createProviderConnection({ provider: "kilocode", authType: "oauth", name: "local-only",
      accessToken: "synthetic-only", providerSpecificData: { enabledModels: ids } });
    for (const id of ids) await db.addCustomModel({ providerAlias: "kc", id, caps: { contextWindow: 1000000 } });
    await db.createCombo({ name: "models", models: ids.map(id => `kc/${id}`) });
    const result = await discover(await remote());
    const { data } = await result.json();
    const catalog = comboCatalog({ combos: await db.getCombos(), data });
    for (const id of ids) expect(catalog.describe(`kilocode/${id}`).caps.contextWindow).toBe(1000000);
    expect(catalog.describe("models").caps.contextWindow).toBe(1000000);
    expect(catalog.describe("models").caps.maxOutput).toBeUndefined();
    expect(upstream).not.toHaveBeenCalled();
  });

  it("projects the same dynamic, nested and restricted limits as public discovery without emitting credentials or enrolling rows", async () => {
    await db.createProviderConnection({ provider: "antigravity", name: "fixture-account-private", authType: "oauth", accessToken: "fixture-token-private" });
    const narrow = "deepseek/deepseek-v4.1-flash";
    await db.createProviderConnection({ provider: "commandcode", name: "synthetic", authType: "apikey", providerSpecificData: { enabledModels: [narrow] } });
    await db.addCustomModel({ providerAlias: "cmc", id: narrow, caps: { maxOutput: 384000, maxInput: 510000 } });
    await db.setModelAlias("preferred", "ag/vendor/dynamic");
    await db.createCombo({ name: "first", models: ["preferred"] });
    await db.createCombo({ name: "outer", models: ["first", `cmc/${narrow}`] });
    const before = await db.getProviderConnections();
    upstream.mockResolvedValueOnce(Response.json({ models: {
      "vendor/dynamic": { contextWindow: 1000000, maxInputTokens: 520000, maxOutputTokens: 380000,
        description: "fixture-description-private", capabilities: { vision: true, connectionProxyUrl: "fixture-proxy-private" } },
      "private-image": { kind: "image" },
    } }));
    const response = await discover(await remote());
    expect(response.status).toBe(200);
    const view = await response.json();
    expect(JSON.stringify(view)).not.toContain("-private");
    const publicData = (await (await publicList()).json()).data;
    for (const name of ["outer", "first", "ag/vendor/dynamic", `cmc/${narrow}`]) {
      const row = view.data.find(item => item.id === name);
      expect(row).toBeDefined();
      expect(publicData.find(item => item.id === name)).toMatchObject({ id: name, context_length: row.context_length,
        max_input_tokens: row.max_input_tokens, max_completion_tokens: row.max_completion_tokens });
    }
    const catalog = comboCatalog({ combos: await db.getCombos(), aliases: await db.getModelAliases(), data: view.data });
    expect(catalog.describe("outer").caps).toMatchObject({ contextWindow: 1000000, maxInput: 510000, maxOutput: 200000, vision: true });
    expect(catalog.describe("preferred").caps).toMatchObject({ maxOutput: 380000, maxInput: 520000, vision: true });
    expect(upstream).toHaveBeenCalledOnce();
    expect(await db.getProviderConnections()).toEqual(before);
    expect((await db.getCustomModels()).map(row => row.id)).toEqual([narrow]);
    await db.disableModels("commandcode", [narrow]);
    const after = (await (await discover(await remote())).json()).data;
    expect(after.find(row => row.id === "outer")).toMatchObject({ max_completion_tokens: 380000, max_input_tokens: 520000 });
    expect(after.find(row => row.id === `cmc/${narrow}`)).toBeUndefined();
  });
});
