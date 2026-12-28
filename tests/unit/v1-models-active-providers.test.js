import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Real SQLite repositories, revision fences, catalog parsers and HTTP handlers.
// Only upstream transport and grant exchanges are synthetic; no real provider calls are made.
const upstream = vi.hoisted(() => vi.fn());
const rotate = vi.hoisted(() => vi.fn());
vi.mock("open-sse/services/tokenRefresh.js", async importOriginal => ({
  ...await importOriginal(), refreshKiroToken: rotate, refreshCopilotToken: rotate,
}));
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
  rotate.mockReset().mockRejectedValue(new Error("Unexpected credential exchange"));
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

  it("keeps both discovery protocols in sync as a restricted pool becomes unrestricted and shrinks again", async () => {
    const account = (name, enabledModels, extra) => db.createProviderConnection({
      provider: "gemini", authType: "apikey", name, providerSpecificData: { enabledModels }, ...extra,
    });
    const first = await account("primary", [paid]);
    const second = await account("secondary", ["gemini-4-neon", "gemini-3.8-flash"]);
    const all = await account("unrestricted", [], { isActive: false });
    const selected = async () => (await list()).filter(row => row.owned_by === "gemini").map(row => row.id);
    const ids = [paid, "gemini/gemini-4-neon"];
    expect(await selected()).toEqual(ids);
    const names = await nativeNames();
    expect(names).toEqual(expect.arrayContaining(["models/gemini-4-neon", "models/gemini/gemini-4-neon", `models/${paid}`]));
    expect(names).not.toContain("models/gemini-3.8-flash-tts");
    const { moveProviderConnection } = await import("@/lib/db/repos/connectionsRepo.js");
    await moveProviderConnection(second.id, { provider: "gemini", direction: "up", neighborId: first.id });
    expect(await selected()).toEqual(ids);
    expect(await nativeNames()).toEqual(names);
    await db.updateProviderConnection(all.id, { isActive: true });
    expect(await selected()).toContain("gemini/gemini-2.5-flash-lite");
    expect(await nativeNames()).not.toContain("models/gemini-3.8-flash-tts");
    await db.updateProviderConnection(all.id, { apiKey: "synthetic-unrestricted" });
    expect(await nativeNames()).toContain("models/gemini-3.8-flash-tts");
    await db.addCustomModel({ providerAlias: "gemini", id: "gemini-3.8-flash", caps: { maxInput: 12345, maxOutput: 4096 } });
    expect(await (await native("gemini-3.8-flash")).json()).toMatchObject({ inputTokenLimit: 12345, outputTokenLimit: 4096 });
    await db.updateProviderConnection(all.id, { testStatus: "needs_reauth" });
    await db.deleteProviderConnection(second.id);
    expect(await selected()).toEqual([paid]);
    expect((await native("gemini-4-neon")).status).toBe(404);
    expect((await model("gemini/gemini-4-neon")).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("accepts full list resource names in detail without crossing owners, stale prefixes, or OAuth-only speech", async () => {
    const speech = "gemini-3.8-flash-tts";
    const model = "gemma-4-26b-a4b-it";
    const ids = [speech, model, "gemini-embedding-2", "gemini-3.8-flash-lite-tts",
      "gemini-4-carbon", "gemini-4-hydrogen", "gemini-nano-banana-3"];
    const grant = await db.createProviderConnection({ provider: "gemini", authType: "oauth", name: "grant", accessToken: "synthetic-oauth",
      providerSpecificData: { enabledModels: ids } });
    for (const name of [speech, `gemini/${speech}`, `models/${speech}`, "gemini-embedding-2"]) {
      expect((await native(name)).status).toBe(404);
    }
    await db.updateProviderConnection(grant.id, { isActive: false });
    await db.createProviderConnection({ provider: "gemini", authType: "apikey", name: "unavailable-prefix", apiKey: "synthetic-primary",
      providerSpecificData: { prefix: "primary-key", enabledModels: ids } });
    await db.disableModels("primary-key", ["*"]);
    const current = await db.createProviderConnection({ provider: "gemini", authType: "apikey", name: "allowed", apiKey: "synthetic-secondary",
      providerSpecificData: { prefix: "second-key", enabledModels: ids } });
    const { models } = await (await nativeList(request("/v1beta/models"))).json();
    for (const id of ids) {
      const row = models.find(model => model.name === `models/${id}`);
      expect(row.supportedGenerationMethods).toContain("countTokens");
      expect(await (await native(row.name)).json()).toEqual(row);
      expect(await (await native(`MODELS/gemini/${id}`)).json()).toMatchObject({ ...row, name: `models/gemini/${id}` });
      expect((await native(`models/models/${id}`)).status).toBe(404);
    }
    await db.updateProviderConnection(current.id, { isActive: false });
    expect((await native(`models/${model}`)).status).toBe(404);
    expect((await native(`models/${speech}`)).status).toBe(404);
    expect((await native("models/gemini-embedding-2")).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("lists native tokenizer and embedding methods only for the exact active Gemini API-key selections", async () => {
    const embedding = "gemini-embedding-2";
    const model = "gemini-3.8-flash";
    const methods = async id => (await (await native(id)).json()).supportedGenerationMethods;
    await db.createProviderConnection({ provider: "gemini", name: "not a Developer API key", authType: "oauth",
      accessToken: "synthetic-grant", providerSpecificData: { enabledModels: [model, embedding] } });
    const key = await db.createProviderConnection({ provider: "gemini", name: "key", authType: "apikey", apiKey: "synthetic-key",
      providerSpecificData: { enabledModels: [`gemini/${model}`] } });
    await db.createProviderConnection({ provider: "openai", name: "other", authType: "apikey", apiKey: "synthetic-other" });
    expect(await methods(model)).toContain("countTokens");
    expect(await methods("openai/gpt-5.4")).toEqual(["generateContent", "streamGenerateContent"]);
    expect((await native(embedding)).status).toBe(404);
    await db.updateProviderConnection(key.id, { providerSpecificData: { enabledModels: [embedding] } });
    expect(await methods(model)).not.toContain("countTokens");
    expect(await methods(embedding)).toEqual(["countTokens", "embedContent", "batchEmbedContents"]);
    expect(await nativeNames()).toContain(`models/gemini/${embedding}`);
    expect(upstream).not.toHaveBeenCalled();

    // Exercise real selection + fenced revalidation against exactly the row
    // that justified discovery, not the OAuth sibling.
    await db.updateSettings({ requireApiKey: false, fallbackStrategy: "fill-first" });
    const { POST } = await import("@/app/api/v1beta/models/[...path]/route.js");
    const path = `${embedding}:embedContent`;
    const dispatch = () => POST(new Request(`http://localhost/v1beta/models/${path}`, {
      method: "POST", body: JSON.stringify({ content: { parts: [{ text: "example" }] } }),
    }), { params: { path: [path] } });
    upstream.mockResolvedValueOnce(Response.json({ embedding: { values: [0.1] } }));
    const reply = await dispatch();
    expect(reply.status).toBe(200);
    expect(upstream.mock.calls[0][1].headers["x-goog-api-key"]).toBe("synthetic-key");
    await db.disableModels("gemini", [embedding]);
    expect((await dispatch()).status).toBe(403);
    expect((await native(embedding)).status).toBe(404);
    await db.enableModels("gemini", []);
    await db.updateProviderConnection(key.id, { isActive: false });
    expect((await native(`gemini/${embedding}`)).status).toBe(404);
    expect(upstream).toHaveBeenCalledOnce();
    expect(rotate).not.toHaveBeenCalled();
  });

  it("does not let permanent denials expand or hide a temporarily cooling account's choices", async () => {
    const account = (name, options) => db.createProviderConnection({
      provider: "codex", authType: "oauth", name, accessToken: `proof-${name}`, ...options,
    });
    const connected = await account("cooling", {
      providerSpecificData: { enabledModels: ["cx/gpt-6.1-sol"] }, testStatus: "unavailable",
      rateLimitedUntil: new Date(Date.now() + 90_000).toISOString(), errorCode: 429,
    });
    await account("revoked", { testStatus: "needs_reauth" });
    await account("blocked", { testStatus: "restricted", providerSpecificData: { enabledModels: ["gpt-6-astra"] } });
    await db.addCustomModel({ providerAlias: "cx", id: "not-enabled", caps: { maxOutput: 10 } });
    await db.setModelAlias("saved", { provider: "codex", model: "not-enabled" });
    const selected = async () => (await list()).filter(row => row.owned_by === "cx");
    const rows = await selected();
    expect(rows.map(row => row.id)).toEqual(["cx/gpt-6.1-sol"]);
    expect(rows[0].thinking.levels).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect((await reference("cx/not-enabled")).status).toBe(404);
    expect((await native("cx/gpt-6.1-sol")).status).toBe(200);
    await db.updateProviderConnection(connected.id, { errorCode: 503, modelLock_global: new Date(Date.now() + 60_000).toISOString() });
    expect(await selected()).toEqual(rows);
    await db.updateProviderConnection(connected.id, { testStatus: "needs_reauth" });
    expect(await selected()).toEqual([]);
    expect((await native("cx/gpt-6.1-sol")).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("uses one unrestricted account and only current public metadata for prefixed detail and passive info", async () => {
    const account = (name, options = {}) => db.createProviderConnection({
      provider: "antigravity", authType: "oauth", name, accessToken: `proof-${name}`, ...options,
    });
    await account("selected", { providerSpecificData: { enabledModels: ["ag/approved-only"] } });
    await account("wrong-profile", { accessToken: null, apiKey: "not-an-oauth-proof" });
    const original = await account("original", { providerSpecificData: { enabledModels: [] } });
    await account("replacement");
    const id = "antigravity/tenant/opaque";
    const key = "ag/tenant/opaque";
    const catalog = maxOutputTokens => Response.json({ models: {
      "tenant/opaque": { maxOutputTokens, maxInputTokens: 76000, contextWindow: 90000 },
      "tenant/disabled": { disabled: true }, "not-available": { available: false },
      "tenant/extra": {}, "account-internal": { isInternal: true },
    } });
    const { getCachedModelsResponse } = await import("@/lib/modelsResponseCache.js");
    await getCachedModelsResponse(() => [{ id: key, owned_by: "ag", capabilities: { maxOutput: 444 } }], { access: "admin" });
    expect((await reference(id)).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
    upstream.mockResolvedValueOnce(catalog(8192));
    const rows = (await list()).filter(row => row.owned_by === "ag");
    expect(rows.map(row => row.id)).toEqual(["ag/tenant/extra", key, "ag/approved-only"]);
    expect(await (await model(id)).json()).toEqual(rows[1]);
    for (const route of [id, key]) {
      expect(await (await reference(route)).json()).toMatchObject({ id: route, contextWindow: 90000,
        capabilities: { maxInput: 76000, maxOutput: 8192 } });
    }
    expect(upstream).toHaveBeenCalledOnce();
    await db.deleteProviderConnection(original.id);
    expect((await reference(id)).status).toBe(404);
    upstream.mockResolvedValueOnce(catalog(2048));
    expect((await list()).find(row => row.id === key).max_completion_tokens).toBe(2048);
    expect((await (await reference(key)).json()).capabilities.maxOutput).toBe(2048);
    Date.now.mockReturnValue(Date.now() + 30_001);
    expect((await reference(id)).status).toBe(404);
    expect(upstream.mock.calls.map(([, options]) => options.headers.Authorization)).toEqual([
      "Bearer proof-original", "Bearer proof-replacement",
    ]);
  });

  it("limits a cold model or nested-combo lookup to its own provider, including native percent escapes", async () => {
    await db.createProviderConnection({ provider: "openai", name: "unrelated", authType: "apikey", apiKey: "unrelated" });
    await db.createProviderConnection({ provider: "antigravity", name: "selected", authType: "oauth", accessToken: "selected" });
    await db.setModelAlias("opaque", { provider: "antigravity", model: "vendor/a%2Fb" });
    await db.createCombo({ name: "child", models: ["opaque"] });
    await db.createCombo({ name: "parent", models: ["child"] });
    upstream.mockResolvedValueOnce(Response.json({ models: { "vendor/a%2Fb": { maxOutputTokens: 9234 } } }));
    expect((await model("missing-route")).status).toBe(404);
    expect((await model("disabled-account/missing")).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
    expect(await (await model("antigravity/vendor/a%2Fb")).json()).toMatchObject({ id: "ag/vendor/a%2Fb", max_completion_tokens: 9234 });
    expect(await (await model("parent")).json()).toMatchObject({ max_completion_tokens: 9234, capabilities: { maxOutput: 9234 } });
    expect(upstream.mock.calls.map(([, options]) => options.headers.Authorization)).toEqual(["Bearer selected"]);
  });

  it("resolves explicit passthrough declarations and object alias targets before a public listing without a probe", async () => {
    await db.createProviderConnection({ provider: "kiro", name: "saved", authType: "oauth", accessToken: "kiro-fixture",
      providerSpecificData: { enabledModels: ["kr/pinned"] } });
    await db.setModelAlias("saved-route", { provider: "kiro", model: "private/edition" });
    expect(await (await reference("kr/private/edition")).json()).toMatchObject({ id: "kr/private/edition", kind: "llm" });
    expect((await reference("kr/pinned")).status).toBe(200);
    expect((await reference("kiro/unsaved")).status).toBe(404);
    await db.addCustomModel({ providerAlias: "kiro", id: "private/edition", caps: { maxInput: 89999, maxOutput: 3123 } });
    expect(await (await reference("kr/private/edition")).json()).toMatchObject({
      capabilities: { contextWindow: null, maxInput: 89999, maxOutput: 3123 },
    });
    const rows = await list();
    expect(rows.find(row => row.id === "kr/private/edition")).toMatchObject({ max_input_tokens: 89999, max_completion_tokens: 3123 });
    expect(rows.find(row => row.id === "kr/private/edition")).not.toHaveProperty("context_length");
    expect(upstream).not.toHaveBeenCalled();
  });

  it.each([
    ["github", "gh/gpt-5.6-luna"],
    ["kiro", "kr/auto"],
  ])("uses static fallback instead of exchanging or rewriting %s credentials during public discovery", async (provider, fallback) => {
    const account = await db.createProviderConnection({ provider, name: "test", authType: "oauth",
      accessToken: "provider-proof", refreshToken: "one-use-proof" });
    const before = await db.getProviderConnectionById(account.id);
    upstream.mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect((await list()).map(row => row.id)).toContain(fallback);
    expect(upstream).toHaveBeenCalledOnce();
    expect(rotate).not.toHaveBeenCalled();
    expect(await db.getProviderConnectionById(account.id)).toEqual(before);
  });

  it("projects Copilot account limits, effort levels and explicit denials by kind without exposing private wire metadata", async () => {
    await db.createProviderConnection({ provider: "github", name: "catalog", authType: "oauth", accessToken: "catalog-proof",
      providerSpecificData: { copilotToken: "catalog-service-proof" } });
    upstream.mockResolvedValueOnce(Response.json({ data: [
      {
        id: "gemini-helium", model_picker_enabled: false, policy: { state: "enabled" },
        supported_endpoints: ["/chat/completions"], billing: { restricted_to: ["private-plan"] },
        capabilities: {
          type: "chat", limits: { max_context_window_tokens: 372000, max_prompt_tokens: 296000, max_output_tokens: 64000 },
          supports: { vision: false, tool_calls: false, reasoning_effort: ["low", "high", "xhigh"] },
        },
      },
      { id: "chat-only", capabilities: { type: "chat", supports: { thinking: false }, limits: { max_prompt_tokens: true } } },
      { id: "text-embedding-3-small", capabilities: { type: "embeddings" } },
      { id: "hidden", capabilities: { type: "chat" }, policy: { state: "disabled" } },
      { id: "socket-only", capabilities: { type: "chat" }, supported_endpoints: ["ws:/responses"] },
    ] }));
    const rows = (await list()).filter(row => row.owned_by === "gh");
    expect(rows.map(row => row.id)).toEqual(["gh/gemini-helium", "gh/chat-only"]);
    expect(rows[0]).toMatchObject({
      context_length: 372000, max_input_tokens: 296000, max_completion_tokens: 64000,
      thinking: { levels: ["low", "high", "xhigh"] },
      capabilities: { tools: false, vision: false, reasoning: true, thinkingEffortSupported: true },
    });
    expect(rows[1].capabilities.reasoning).toBe(false);
    expect(rows[1]).not.toHaveProperty("max_input_tokens");
    expect(JSON.stringify(rows)).not.toMatch(/private-plan|catalog-service-proof|supported_endpoints/);
    expect((await list("embedding")).filter(row => row.owned_by === "gh").map(row => row.id)).toEqual(["gh/text-embedding-3-small"]);
    expect(upstream).toHaveBeenCalledOnce();
    expect(rotate).not.toHaveBeenCalled();
  });

  it("respects an empty Copilot policy without hiding a permitted sibling selection or treating picker hints as denials", async () => {
    await db.createProviderConnection({ provider: "github", name: "pinned", authType: "oauth",
      accessToken: "pinned-proof", providerSpecificData: { enabledModels: ["gh/extra"] } });
    const live = await db.createProviderConnection({ provider: "github", name: "live", authType: "oauth", accessToken: "first-proof" });
    const chat = { id: "fixture", model_picker_enabled: false, capabilities: { type: "chat" } };
    const ids = async () => (await list()).filter(row => row.owned_by === "gh").map(row => row.id);
    upstream.mockResolvedValueOnce(Response.json({ data: [{ ...chat, policy: { state: "disabled" } }] }));
    expect(await ids()).toEqual(["gh/extra"]);
    await db.setModelAlias("duplicate", "gh/extra");
    expect(await ids()).toEqual(["gh/extra"]);
    await db.updateProviderConnection(live.id, { accessToken: "next-proof" });
    upstream.mockResolvedValueOnce(Response.json({ data: [{ ...chat, policy: { state: "enabled" } }] }));
    expect(await ids()).toEqual(["gh/fixture", "gh/extra"]);
    await db.updateProviderConnection(live.id, { accessToken: "last-proof" });
    upstream.mockResolvedValueOnce(Response.json({ data: [], partial: true }));
    expect(await ids()).toContain("gh/gpt-5.6-luna");
    expect(upstream.mock.calls.map(([, options]) => options.headers.Authorization)).toEqual([
      "Bearer first-proof", "Bearer next-proof", "Bearer last-proof",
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
