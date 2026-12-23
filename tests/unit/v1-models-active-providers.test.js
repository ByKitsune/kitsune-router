import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Real SQLite repositories, revision fences, catalog parsers and HTTP handlers.
// Only the upstream transport is synthetic; no inference requests are made.
const upstream = vi.hoisted(() => vi.fn());
vi.mock("open-sse/utils/proxyFetch.js", async importOriginal => ({ ...await importOriginal(), proxyAwareFetch: upstream }));

let root, dataDir, db, getAdapter, publicList, lookup, nativeList, nativeLookup, adminList, info;
const free = "oc/deepseek-v4.1-flash-free";
const paid = "gemini/gemini-3.8-flash";
const request = path => new Request(`http://localhost${path}`);
const model = id => lookup(request(`/v1/models/${id}`), { params: Promise.resolve({ model: id.split("/") }) });
const native = id => nativeLookup(request(`/v1beta/models/${id}`), { params: Promise.resolve({ path: id.split("/") }) });
const reference = id => info(request(`/v1/models/info?id=${encodeURIComponent(id)}`));

async function list(kind) {
  const response = kind ? await model(kind) : await publicList(request("/v1/models"));
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.object).toBe("list");
  return body.data;
}

async function nativeNames() {
  const response = await nativeList(request("/v1beta/models"));
  expect(response.status).toBe(200);
  return (await response.json()).models.map(row => row.name);
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "kitsune-model-discovery-"));
  dataDir = join(root, "data");
  vi.stubEnv("HOME", root);
  vi.stubEnv("DATA_DIR", dataDir);
  vi.stubEnv("MODEL_CATALOG_SYNC", "off");
  vi.stubEnv("KITSUNE_ROUTER_MIGRATION", "skip");
  vi.stubGlobal("_dbAdapter", undefined);
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  ({ getAdapter } = await import("@/lib/db/driver.js"));
  ({ GET: publicList } = await import("@/app/api/v1/models/route.js"));
  ({ GET: lookup } = await import("@/app/api/v1/models/[...model]/route.js"));
  ({ GET: nativeList } = await import("@/app/api/v1beta/models/route.js"));
  ({ GET: nativeLookup } = await import("@/app/api/v1beta/models/[...path]/route.js"));
  ({ GET: info } = await import("@/app/api/v1/models/info/route.js"));
  ({ GET: adminList } = await import("@/app/api/models/route.js"));
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected direct network request"); }));
});

beforeEach(async () => {
  await mkdir(dataDir, { recursive: true });
  upstream.mockReset().mockRejectedValue(new Error("Unexpected provider request"));
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-22T00:00:00Z"));
});

afterEach(async () => {
  await db.closeDb();
  await rm(dataDir, { recursive: true, force: true });
  vi.restoreAllMocks();
  expect(fetch).not.toHaveBeenCalled();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
  await rm(root, { recursive: true, force: true });
});

describe("account-scoped public discovery (#6172, #5997)", () => {
  it("keeps credential-free and virtual web routes without admitting their providers' other models", async () => {
    const rows = await list();
    expect(rows.map(row => row.id)).toContain(free);
    expect(new Set(rows.map(row => row.owned_by))).toEqual(new Set(["oc"]));
    expect((await model(free)).status).toBe(200);
    expect((await model(paid)).status).toBe(404);
    expect((await model("ag/gemini-4-argon")).status).toBe(404);
    expect((await list("image")).some(row => row.owned_by === "gemini")).toBe(false);
    expect((await list("tts")).map(row => row.id)).toContain("edge-tts/en-US-AriaNeural");
    expect((await list("web")).map(row => row.id)).toEqual(expect.arrayContaining([
      "gemini/search", "searxng/search", "jina-reader/search", "jina-reader/fetch",
    ]));
    expect((await model("gemini/search")).status).toBe(200);
    expect(await nativeNames()).toContain(`models/${free}`);
    expect((await native(paid)).status).toBe(404);
    expect((await native("gemini-3.8-flash")).status).toBe(404);

    // Explicit reference metadata and the authenticated dashboard inventory
    // are separate from the list of serving routes.
    expect(await (await reference(paid)).json()).toMatchObject({ id: paid, kind: "llm", metadata: { pricing: { input: 0.75 } } });
    const dashboard = await adminList();
    expect((await dashboard.json()).models.some(row => row.fullModel === paid)).toBe(true);
    await db.disableModels("opencode", ["*"]);
    await db.disableModels("gemini", ["search"]);
    expect(await list()).toEqual([]);
    expect(await nativeNames()).toEqual([]);
    expect((await model("gemini/search")).status).toBe(404);
    expect((await reference(free)).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("invalidates both warmed lists on first activation, disabling and last removal without restoring stale declarations", async () => {
    const declared = "gemini/tenant-model";
    await db.addCustomModel({ providerAlias: "gemini", id: "tenant-model", caps: { contextWindow: 8192 } });
    await db.addCustomModel({ providerAlias: "qoder", id: "other-account-only" });
    await db.setModelAlias("saved", declared);
    await db.setModelAlias("external", "gemini/another-native-id");
    await db.createCombo({ name: "saved-combo", models: ["saved"] });
    const disconnected = async () => {
      const rows = await list();
      expect(rows.some(row => ["gemini", "qd"].includes(row.owned_by))).toBe(false);
      expect(rows.find(row => row.id === "saved-combo")).toEqual({ id: "saved-combo", object: "model", owned_by: "combo" });
      expect((await model(declared)).status).toBe(404);
      expect((await reference(declared)).status).toBe(404);
      expect(await nativeNames()).not.toContain(`models/${paid}`);
      expect((await native("gemini-3.8-flash")).status).toBe(404);
    };
    await disconnected();
    const account = await db.createProviderConnection({ provider: "gemini", authType: "apikey", apiKey: "fixture-only",
      name: "test", isActive: false, providerSpecificData: { enabledModels: [paid, "gemini-3.8-flash-tts"] } });
    await disconnected();
    expect((await model("gemini/search")).status).toBe(404);
    await db.updateProviderConnection(account.id, { isActive: true });
    const connected = await list();
    expect(connected.map(row => row.id)).toEqual(expect.arrayContaining([free, paid, declared, "gemini/another-native-id"]));
    expect(connected.some(row => row.owned_by === "qd")).toBe(false);
    expect(connected.find(row => row.id === "saved-combo")).toMatchObject({ context_length: 8192 });
    expect((await model(declared)).status).toBe(200);
    expect((await reference(declared)).status).toBe(200);
    expect((await model("gemini/gemini-4-neon")).status).toBe(404);
    expect(await nativeNames()).toEqual(expect.arrayContaining([`models/${paid}`, "models/gemini-3.8-flash", "models/gemini-3.8-flash-tts"]));
    expect((await native("gemini-4-neon")).status).toBe(404);
    await db.addCustomModel({ providerAlias: "gemini", id: "gemini-3.8-flash", caps: { unlisted: true } });
    expect((await native(paid)).status).toBe(404);
    expect((await reference(paid)).status).toBe(404);
    await db.deleteCustomModel({ providerAlias: "gemini", id: "gemini-3.8-flash" });
    expect((await native(paid)).status).toBe(200);
    await db.disableModels("gemini", ["gemini-3.8-flash", "tenant-model"]);
    expect((await list()).find(row => row.id === "saved-combo")).not.toHaveProperty("context_length");
    expect((await model(paid)).status).toBe(404);
    expect((await reference(paid)).status).toBe(404);
    expect((await native(paid)).status).toBe(404);
    expect((await native("gemini-3.8-flash")).status).toBe(404);
    expect((await native("gemini-3.8-flash-tts")).status).toBe(200);
    await db.enableModels("gemini", []);
    await db.updateProviderConnection(account.id, { isActive: false });
    await disconnected();
    await db.updateProviderConnection(account.id, { isActive: true });
    expect((await list()).map(row => row.id)).toContain(paid);
    expect((await native(paid)).status).toBe(200);
    await db.deleteProviderConnection(account.id);
    await disconnected();
    expect((await model("gemini/search")).status).toBe(200);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("ignores inactive accounts and distinguishes complete empty from unavailable live metadata", async () => {
    const account = (name, isActive) => db.createProviderConnection({ provider: "antigravity", authType: "oauth",
      name, accessToken: `proof-${name}`, isActive });
    await account("inactive", false);
    const first = await account("first", true);
    const second = await account("second", true);
    await account("third", true);
    const loaded = async () => (await list()).filter(row => row.owned_by === "ag").map(row => row.id);
    upstream.mockResolvedValueOnce(Response.json({ models: { "gemini-4-hydrogen-sonar": { maxInputTokens: 32000 } } }));
    expect(await loaded()).toEqual(["ag/gemini-4-hydrogen-sonar"]);
    await db.updateProviderConnection(first.id, { isActive: false });
    upstream.mockResolvedValueOnce(Response.json({ models: {} }));
    expect(await loaded()).toEqual([]);
    await db.deleteProviderConnection(second.id);
    upstream.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect(await loaded()).toContain("ag/gemini-4-argon");
    expect(upstream.mock.calls.map(([, options]) => options.headers.Authorization)).toEqual([
      "Bearer proof-first", "Bearer proof-second", "Bearer proof-third",
    ]);
  });

  it("does not cache a synthetic empty or full catalog when SQLite cannot read account state", async () => {
    await db.createProviderConnection({ provider: "gemini", authType: "apikey", name: "test", apiKey: "fixture-only",
      providerSpecificData: { enabledModels: [paid] } });
    const adapter = await getAdapter();
    adapter.exec("ALTER TABLE providerConnections RENAME TO unavailableConnections");
    try {
      for (const response of [await publicList(), await model("image"), await model(paid)]) {
        expect(response.status).toBe(500);
        const body = await response.json();
        expect(body.error.code).toBe("model_discovery_unavailable");
        expect(JSON.stringify(body)).not.toMatch(/providerConnections|fixture-only|SQLite/);
      }
      for (const response of [await nativeList(), await native(paid)]) {
        expect(response.status).toBe(503);
        expect(await response.json()).toMatchObject({ error: { code: 503, status: "UNAVAILABLE" } });
      }
    } finally {
      adapter.exec("ALTER TABLE unavailableConnections RENAME TO providerConnections");
    }
    expect((await list()).map(row => row.id)).toContain(paid);
    expect((await native(paid)).status).toBe(200);
    expect(upstream).not.toHaveBeenCalled();
  });
});
