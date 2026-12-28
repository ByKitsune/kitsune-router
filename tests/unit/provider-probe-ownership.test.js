import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Exercise the actual credential queue, SQLite write fences and dashboard
// handlers. Only the network and dashboard authentication are synthetic.
const io = vi.hoisted(() => ({ direct: vi.fn(), proxy: vi.fn(), local: vi.fn(), trusted: vi.fn(), envProxy: vi.fn() }));
vi.mock("@/dashboardGuard", () => ({ hasValidCliToken: async () => true, isLocalRequest: io.trusted }));
vi.mock("@/shared/utils/ssrfGuard.js", () => ({ fetchPublic: io.direct, fetchTrustedLocal: io.local }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.proxy, getEnvProxyUrl: io.envProxy }));

const globals = ["_dbAdapter", Symbol.for("kitsunerouter.db.lifecycle"), Symbol.for("kitsunerouter.db.importState"),
  Symbol.for("kitsunerouter.proactiveRefreshTails"), "_pendingRequests", "_lastErrorProvider", "_statsEmitter", "_pendingTimers",
  "_recentRing", "_connectionMapCache", "_statsEmitTimers", "_requestFailureCounts"];
const prior = new Map();
const proxy = { connectionProxyEnabled: true, connectionProxyUrl: "http://proxy.invalid:3128", strictProxy: true };
const sensitive = /fixture-private|appeal\.invalid|fixture-proof|fixture-rotated|proxy\.invalid/;
const success = () => Response.json({ currentTier: { id: "fixture-tier" }, cloudaicompanionProject: "fixture-project" });
const denial = (reason = "TOS_VIOLATION") => ({ code: 403, status: "PERMISSION_DENIED", message: "fixture-private",
  details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", domain: "cloudcode-pa.googleapis.com", reason,
    metadata: { appeal_url: "https://appeal.invalid/fixture-private" } }] });
let root, db, driver, probe, batch;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "kitsune-probes-"));
  for (const key of globals) {
    prior.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    delete globalThis[key];
  }
  vi.stubEnv("HOME", root);
  vi.stubEnv("DATA_DIR", join(root, "state"));
  vi.stubEnv("KITSUNE_OFFICIAL_AGENT_ONLY", "0");
  vi.stubEnv("LOG_LEVEL", "error");
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected global fetch"); }));
  vi.resetModules();
  driver = await import("@/lib/db/driver.js");
  db = await import("@/lib/db/index.js");
  db.configureDbLifecycle();
  probe = (await import("@/app/api/providers/[id]/test/route.js")).POST;
  batch = (await import("@/app/api/providers/test-batch/route.js")).POST;
});

beforeEach(async () => {
  vi.resetAllMocks();
  await db.importDb({ settings: {}, providerConnections: [] });
});

afterAll(async () => {
  await db?.flushUsageQueue({ stop: true });
  await driver?.closeDb();
  for (const timer of Object.values(globalThis._pendingTimers || {})) clearTimeout(timer);
  for (const timer of Object.values(globalThis._statsEmitTimers || {})) clearTimeout(timer);
  for (const [key, descriptor] of prior) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
  await rm(root, { recursive: true, force: true });
});

const add = (name, data = {}) => db.createProviderConnection({ provider: "antigravity", authType: "oauth", name,
  accessToken: `fixture-proof-${name}`, testStatus: "active", expiresAt: "2099-01-01T00:00:00Z", ...data });
const read = id => db.getProviderConnectionById(id);
const run = async (id, signal) => probe(new Request("http://local.test/probe", { method: "POST", signal }), { params: { id } });
const result = async id => (await run(id)).json();

describe("Code Assist saved credentials (#6296)", () => {
  it.each([
    [403, { error: denial() }], [403, denial()], [200, [{ response: { error: denial() } }]],
    [200, { data: [{ error: denial("VALIDATION_REQUIRED") }] }], [200, { error: denial("SECURITY_POLICY_VIOLATED") }],
  ])("persists only the exact credential's safe account-level denial (HTTP %s)", async (status, body) => {
    const target = await add("target");
    const sibling = await add("sibling");
    io.direct.mockResolvedValueOnce(Response.json(body, { status })).mockImplementation(success);
    const response = await batch(new Request("http://local.test/batch", { method: "POST", body: JSON.stringify({ mode: "all" }) }));
    const payload = await response.json();
    expect(payload.summary).toEqual({ total: 2, passed: 1, failed: 1, skipped: 0, inconclusive: 0 });
    expect(payload.results).toMatchObject([
      { connectionId: target.id, valid: false, statusCode: 403, code: "upstream_account_policy_denied" },
      { connectionId: sibling.id, valid: true },
    ]);
    const saved = await read(target.id);
    expect(saved).toMatchObject({ testStatus: "restricted", errorCode: 403 });
    expect((await read(sibling.id)).testStatus).toBe("active");
    expect(JSON.stringify([payload, saved.lastError])).not.toMatch(sensitive);
    expect(await result(target.id)).toMatchObject({ valid: false, statusCode: 403 });
    expect(io.direct).toHaveBeenCalledTimes(2);
  });

  it.each([
    [200, { cloudaicompanionProject: "project-without-tier" }, 503],
    [200, { currentTier: { id: "no_tier" }, cloudaicompanionProject: "fixture" }, 503],
    [200, { currentTier: { id: "unknown" }, cloudaicompanionProject: "fixture" }, 503],
    [200, { error: denial("UNSUPPORTED_CLIENT") }, 403],
    [200, { error: { code: 8, status: "RESOURCE_EXHAUSTED", message: "fixture-private" } }, 429],
    [429, { error: denial() }, 429], [503, { error: denial() }, 503],
  ])("does not turn an inconclusive HTTP %s probe into a valid account or a credential lock", async (status, body, statusCode) => {
    const { id } = await add("uncertain", { testStatus: "unavailable", lastError: "prior diagnostic" });
    io.direct.mockResolvedValue(Response.json(body, { status }));
    const response = await result(id);
    expect(response).toMatchObject({ valid: false, statusCode, inconclusive: true });
    expect(JSON.stringify(response)).not.toMatch(sensitive);
    expect(await read(id)).toMatchObject({ testStatus: "unavailable", lastError: "prior diagnostic" });
  });

  it("does not retry or turn an HTTP 403 into a timeout when optional diagnostics fail during the read", async () => {
    const { id } = await add("forbidden", { refreshToken: "not-used" });
    io.direct.mockResolvedValue(new Response(new ReadableStream({
      start(controller) { controller.error(new DOMException("fixture-private", "TimeoutError")); },
    }), { status: 403 }));
    const report = await result(id);
    expect(report).toMatchObject({ valid: false, statusCode: 403 });
    expect(io.direct).toHaveBeenCalledOnce();
    expect(io.proxy).not.toHaveBeenCalled();
    expect((await read(id)).testStatus).toBe("error");
  });

  it("does not classify a partial or oversized rejection as a provider policy decision", async () => {
    const { id } = await add("rejected");
    const cancel = vi.fn();
    io.direct.mockResolvedValue(new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode(JSON.stringify({ error: denial() }) + " ".repeat(65536)));
    }, cancel }), { status: 403 }));
    const report = await result(id);
    expect(report).toMatchObject({ valid: false, statusCode: 403 });
    expect(report.code).toBeUndefined();
    expect(cancel).toHaveBeenCalledOnce();
    expect((await read(id)).testStatus).toBe("error");
    expect(JSON.stringify(report)).not.toMatch(sensitive);
  });

  it("surfaces the actual permission denial after a single authorized 401 refresh, without losing the grant (#5793)", async () => {
    const { id } = await add("retry", { refreshToken: "fixture-initial-retry", providerSpecificData: proxy });
    io.proxy.mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ access_token: "fixture-rotated", refresh_token: "updated", expires_in: 3600 }))
      .mockResolvedValueOnce(Response.json({ error: denial() }, { status: 403 }));
    const report = await result(id);
    expect(report).toMatchObject({ valid: false, statusCode: 403, code: "upstream_account_policy_denied", refreshed: true });
    expect(io.proxy.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(["/v1internal:loadCodeAssist", "/token", "/v1internal:loadCodeAssist"]);
    expect(await read(id)).toMatchObject({ testStatus: "restricted", refreshToken: "updated", accessToken: "fixture-rotated" });
    expect(JSON.stringify(report)).not.toMatch(sensitive);
  });

  it("proactively refreshes, commits a rotated proof and performs just one entitlement read on the same route", async () => {
    const { id } = await add("expired", { expiresAt: "2000-01-01T00:00:00Z", refreshToken: "fixture-original-google", providerSpecificData: proxy });
    io.proxy.mockResolvedValueOnce(Response.json({ access_token: "fixture-rotated", refresh_token: "next-proof", expires_in: 3600 }))
      .mockResolvedValueOnce(Response.json({ error: denial() }, { status: 403 }));
    const report = await result(id);
    expect(report).toMatchObject({ valid: false, statusCode: 403, refreshed: true });
    expect(io.proxy.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(["/token", "/v1internal:loadCodeAssist"]);
    for (const [, init, policy] of io.proxy.mock.calls) {
      expect(init.redirect).toBe("error");
      expect(policy).toMatchObject(proxy);
    }
    expect(io.proxy.mock.calls[1][1].headers.Authorization).toBe("Bearer fixture-rotated");
    expect(await read(id)).toMatchObject({ accessToken: "fixture-rotated", refreshToken: "next-proof", testStatus: "restricted" });
    expect(JSON.stringify(report)).not.toMatch(sensitive);
    expect(io.direct).not.toHaveBeenCalled();
  });
});

describe("account-scoped probe health", () => {
  it.each([false, true])("checks and saves keyless Ollama Local at the configured host (explicit empty=%s)", async explicit => {
    const { POST: create } = await import("@/app/api/providers/route.js");
    const { POST: validate } = await import("@/app/api/providers/validate/route.js");
    const baseUrl = "http://localhost:11435/tenant";
    const draft = { provider: "ollama-local", name: "Local", ...(explicit && { apiKey: "" }), providerSpecificData: { baseUrl } };
    const request = () => new Request("http://local.test/providers", { method: "POST", body: JSON.stringify(draft) });
    io.trusted.mockReturnValue(true);
    io.local.mockImplementation(async () => Response.json({ models: [{ name: "fixture:small" }] }));
    expect(await (await validate(request())).json()).toMatchObject({ valid: true, verification: "catalog" });
    const created = await create(request());
    expect(created.status).toBe(201);
    const { connection } = await created.json();
    expect(connection).not.toHaveProperty("apiKey");
    expect(await read(connection.id)).toMatchObject({ apiKey: "", isActive: true, providerSpecificData: { baseUrl } });
    expect(await result(connection.id)).toMatchObject({ valid: true, verification: "catalog" });
    expect(io.local).toHaveBeenCalledTimes(2);
    for (const [url, init] of io.local.mock.calls) {
      expect(url).toBe(`${baseUrl}/api/tags`);
      expect(init.method).toBe("GET");
      expect(new Headers(init.headers).has("authorization")).toBe(false);
    }
    expect(io.direct).not.toHaveBeenCalled();
    expect(io.proxy).not.toHaveBeenCalled();
  });

  it.each(["credential", "newer health", "import"])("rejects an old successful probe after a conflicting %s write", async mode => {
    const { id } = await add("race", { testStatus: "error", lastError: "before" });
    io.direct.mockImplementationOnce(async () => {
      if (mode === "import") await db.importDb({ settings: {}, providerConnections: [await read(id)] });
      else if (mode === "credential") await db.updateProviderConnection(id, { accessToken: "replacement" });
      else await db.updateProviderConnection(id, { testStatus: "unavailable", lastError: "newer", modelLock_other: "2099-01-01T00:00:00Z" });
      return success();
    });
    expect(await result(id)).toMatchObject({ valid: false, statusCode: 409 });
    const saved = await read(id);
    expect(saved.lastError).toBe(mode === "newer health" ? "newer" : "before");
    if (mode === "credential") expect(saved.accessToken).toBe("replacement");
  });

  it.each(["pause", "disable"])("cannot publish a late successful check after an operator %s", async change => {
    const { id } = await add("changed", { testStatus: "error", lastError: "prior" });
    const patch = change === "pause" ? { pausedUntil: "2099-01-01T00:00:00.000Z" } : { isActive: false };
    io.direct.mockImplementationOnce(async () => {
      await db.updateProviderConnection(id, patch);
      return success();
    });
    expect(await result(id)).toMatchObject({ valid: false, inconclusive: true, statusCode: 409 });
    expect(await read(id)).toMatchObject({ ...patch, lastError: "prior", testStatus: "error" });
    expect(await result(id)).toMatchObject({ valid: false, skipped: true, statusCode: 409 });
    expect(io.direct).toHaveBeenCalledOnce();
  });

  it("stops before rotating an expired grant when a pause arrives during a metadata read", async () => {
    const { id } = await add("paused", { refreshToken: "fixture-refresh" });
    io.direct.mockImplementationOnce(async () => {
      await db.updateProviderConnection(id, { pausedUntil: "2099-01-01T00:00:00.000Z" });
      return new Response(null, { status: 401 });
    });
    expect(await result(id)).toMatchObject({ valid: false, statusCode: 409 });
    expect(io.proxy).not.toHaveBeenCalled();
    expect(io.direct).toHaveBeenCalledOnce();
    expect(await read(id)).toMatchObject({ refreshToken: "fixture-refresh", testStatus: "active" });
  });

  it("preserves an existing cooldown on a successful read-only probe (#4250)", async () => {
    const { id } = await add("cooldown");
    const locked = { testStatus: "unavailable", modelLock_one: new Date(Date.now() + 90_000).toISOString(), lastError: "cooldown" };
    await db.updateProviderConnection(id, locked);
    io.direct.mockImplementation(success);
    expect((await result(id)).valid).toBe(true);
    expect(await read(id)).toMatchObject(locked);
  });

  it("releases a hanging body on request abort without writing a credential failure", async () => {
    const { id } = await add("abort");
    const caller = new AbortController();
    const cancel = vi.fn();
    io.direct.mockImplementation(() => new Response(new ReadableStream({
      pull() { caller.abort(new Error("fixture-private")); }, cancel,
    }, { highWaterMark: 0 })));
    expect((await run(id, caller.signal)).status).toBe(499);
    expect(cancel).toHaveBeenCalledOnce();
    expect((await read(id)).testStatus).toBe("active");
  });

  it("binds a real routed model test to the selected account rather than the first eligible sibling (#4492)", async () => {
    const model = "gpt-5.4-mini";
    await db.updateSettings({ requireApiKey: false, fallbackStrategy: "fill-first", quotaAwareSelection: false });
    const first = await db.createProviderConnection({ provider: "openai", authType: "apikey", name: "first",
      apiKey: "fixture-first", testStatus: "active" });
    const target = await db.createProviderConnection({ provider: "openai", authType: "apikey", name: "selected",
      apiKey: "fixture-selected", testStatus: "active", providerSpecificData: { enabledModels: [model] } });
    io.proxy.mockImplementation(async () => Response.json({ object: "chat.completion", id: "fixture-call", model,
      choices: [{ index: 0, message: { role: "assistant", content: "hello" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
    const { POST } = await import("@/app/api/providers/[id]/test-models/route.js");
    const response = await POST(new Request("http://local.test/models", { method: "POST" }), { params: { id: target.id } });
    const body = await response.json();
    expect(body.results).toMatchObject([{ ok: true, modelId: model }]);
    expect(io.proxy).toHaveBeenCalledOnce();
    const [, init] = io.proxy.mock.calls[0];
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer fixture-selected");
    expect(JSON.stringify(body)).not.toMatch(/fixture-selected|fixture-first/);
    expect(await read(first.id)).toMatchObject({ testStatus: "active", apiKey: "fixture-first" });
    await db.flushUsageQueue();
    const rows = (await db.getUsageHistory()).filter(row => row.model === model);
    expect(rows.map(row => row.connectionId)).toEqual([target.id]);
  });

  it("retains a rotated Codex grant even when its workspace-bound verification is temporarily unavailable (#6034)", async () => {
    const { id } = await add("codex", { provider: "codex", refreshToken: "fixture-original-codex", expiresAt: "2000-01-01T00:00:00Z",
      providerSpecificData: { ...proxy, workspaceId: "work-A" } });
    io.proxy.mockResolvedValueOnce(Response.json({ access_token: "fixture-rotated", refresh_token: "next-proof", expires_in: 3600 }))
      .mockResolvedValueOnce(Response.json({ account_id: "work-B", rate_limit: { primary_window: { used_percent: 8 } } }));
    const report = await result(id);
    expect(report).toMatchObject({ valid: false, refreshed: true, inconclusive: true });
    expect(io.proxy).toHaveBeenCalledTimes(2);
    const [url, init] = io.proxy.mock.calls[1];
    expect(new URL(url).pathname).toBe("/backend-api/wham/usage");
    expect(init).toMatchObject({ method: "GET", headers: { Authorization: "Bearer fixture-rotated", "ChatGPT-Account-ID": "work-A" } });
    for (const [, options, route] of io.proxy.mock.calls) {
      expect(options.redirect).toBe("error");
      expect(route).toMatchObject(proxy);
    }
    expect(await read(id)).toMatchObject({ accessToken: "fixture-rotated", refreshToken: "next-proof", testStatus: "active" });
    expect(io.direct).not.toHaveBeenCalled();
    expect(JSON.stringify(report)).not.toMatch(sensitive);
  });
});
