import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent, Dispatcher1Wrapper } from "undici/index.js";

// Real SQLite repositories, selector, classifier, chat loop and proxy transport.
// Only randomness is controlled; every HTTP response comes from a loopback fixture.
const provider = "opencode";
const model = "noauth-fixture";
const globalKeys = ["_dbAdapter", "_pendingRequests", "_lastErrorProvider", "_statsEmitter", "_pendingTimers", "_recentRing", "_connectionMapCache", "_statsEmitTimers"];
const shutdownEvents = ["beforeExit", "exit", "SIGINT", "SIGTERM"];
let db, adapter, auth, tokens, handleChat, proxyAwareFetch, root;
let previousGlobals, previousListeners, previousFetch;
let servers = [], sockets = new Set(), dispatchers = [];

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "zen-noauth-"));
  await mkdir(join(root, "home"));
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("DATA_DIR", join(root, "data"));
  vi.stubEnv("ENABLE_REQUEST_LOGS", "false");
  vi.stubEnv("OBSERVABILITY_ENABLED", "false");
  vi.stubEnv("REQUIRE_API_KEY", "false");
  vi.stubEnv("LOG_LEVEL", "ERROR");
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "NO_PROXY", "no_proxy"]) vi.stubEnv(key, "");
  previousGlobals = Object.fromEntries(globalKeys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  previousListeners = new Map(shutdownEvents.map(event => [event, process.rawListeners(event)]));
  previousFetch = globalThis.fetch;
  for (const key of globalKeys) delete globalThis[key];
  vi.resetModules();
  db = await import("@/lib/localDb.js");
  adapter = await (await import("@/lib/db/driver.js")).getAdapter();
  auth = await import("@/sse/services/auth.js");
  tokens = await import("@/sse/services/tokenRefresh.js");
  ({ handleChat } = await import("@/sse/handlers/chat.js"));
  ({ proxyAwareFetch } = await import("open-sse/utils/proxyFetch.js"));
});

beforeEach(async () => {
  adapter.run("DELETE FROM _meta WHERE key = ?", ["provider-cooldown:opencode-free"]);
  for (const pool of await db.getProxyPools()) await db.deleteProxyPool(pool.id);
  await db.updateSettings({ providerStrategies: {}, requireApiKey: false, rtkEnabled: false, enableObservability: false });
  vi.spyOn(Math, "random").mockReturnValue(0);
});

afterEach(async () => {
  const closing = servers.map(server => new Promise(resolve => server.close(resolve)));
  for (const socket of sockets) socket.destroy();
  await Promise.all([...closing, ...dispatchers.map(dispatcher => dispatcher.close())]);
  servers = [];
  sockets = new Set();
  dispatchers = [];
  vi.restoreAllMocks();
});

afterAll(async () => {
  for (const timer of Object.values(globalThis._pendingTimers || {})) clearTimeout(timer);
  for (const timer of Object.values(globalThis._statsEmitTimers || {})) clearTimeout(timer);
  await adapter?.close();
  for (const event of shutdownEvents) {
    const existing = previousListeners.get(event);
    for (const listener of process.rawListeners(event)) if (!existing.includes(listener)) process.removeListener(event, listener);
  }
  for (const key of globalKeys) {
    if (previousGlobals[key]) Object.defineProperty(globalThis, key, previousGlobals[key]);
    else delete globalThis[key];
  }
  globalThis.fetch = previousFetch;
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

function track(socket) {
  sockets.add(socket);
  socket.on("error", () => {});
  socket.once("close", () => sockets.delete(socket));
  return socket;
}

async function listen(server) {
  servers.push(server);
  server.on("connection", track);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function pool(id, patch = {}) {
  return db.createProxyPool({ id, name: id, proxyUrl: "http://127.0.0.1:9", ...patch });
}

async function configure(override) {
  await db.updateSettings({ providerStrategies: { [provider]: override } });
}

function request(signal, modelId = model, providerId = provider) {
  return new Request("http://localhost/v1/chat/completions", {
    method: "POST", signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: providerId ? `${providerId}/${modelId}` : modelId, stream: false, messages: [{ role: "user", content: "offline fixture" }] }),
  });
}

async function relayPools(respond) {
  for (const id of ["alpha", "beta"]) {
    const proxyUrl = await listen(createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      respond(id, req, res, JSON.parse(Buffer.concat(chunks).toString()));
    }));
    await pool(id, { type: "vercel", proxyUrl });
  }
  await configure({ rotateStrategy: "random" });
}

describe("no-auth request-local proxy selection", () => {
  it.each(["round-robin", "random"])("exhausts each active usable pool once with %s, even with repeated random picks", async (rotateStrategy) => {
    await pool("alpha");
    await pool("beta");
    await pool("disabled", { isActive: false });
    await pool("blank", { proxyUrl: "  " });
    await configure({ rotateStrategy });
    const excluded = new Set();
    const selected = [];
    for (let i = 0; i < 2; i++) {
      const credentials = await auth.getProviderCredentials(provider, excluded, model);
      expect(credentials.connectionId).toEqual(expect.any(String));
      expect(excluded.has(credentials.connectionId)).toBe(false);
      expect(credentials.providerSpecificData.strictProxy).toBe(true);
      selected.push(credentials.providerSpecificData.connectionProxyPoolId);
      excluded.add(credentials.connectionId);
    }
    expect(selected.sort()).toEqual(["alpha", "beta"]);
    expect(await auth.getProviderCredentials(provider, excluded, model)).toBeNull();
    expect(await auth.getProviderCredentials(provider, excluded, model)).toBeNull();
    expect(await auth.getProviderCredentials(provider, new Set(), model)).not.toBeNull();
  });

  it("accepts a string exclusion and keeps virtual identities provider-scoped across aliases", async () => {
    await pool("alpha");
    await configure({ proxyPoolId: "alpha" });
    await db.updateSettings({ providerStrategies: { [provider]: { proxyPoolId: "alpha" }, "mimo-free": { proxyPoolId: "alpha" } } });
    const first = await auth.getProviderCredentials(provider);
    const alias = await auth.getProviderCredentials("oc");
    const other = await auth.getProviderCredentials("mmf");
    expect(first.connectionId).toEqual(expect.any(String));
    expect(alias.connectionId).toBe(first.connectionId);
    expect(other.connectionId).not.toBe(first.connectionId);
    expect(await auth.getProviderCredentials(provider, first.connectionId)).toBeNull();
  });

  it("does not expand a fixed pool into other configured pools", async () => {
    await pool("alpha");
    await pool("beta");
    await configure({ proxyPoolId: "alpha" });
    const credentials = await auth.getProviderCredentials(provider);
    expect(credentials.providerSpecificData.connectionProxyPoolId).toBe("alpha");
    expect(await auth.getProviderCredentials(provider, new Set([credentials.connectionId]))).toBeNull();
  });

  it.each([
    [{ proxyPoolId: "missing" }, {}],
    [{ proxyPoolId: "alpha" }, { isActive: false }],
    [{ proxyPoolId: "alpha" }, { proxyUrl: "" }],
    [{ proxyPoolId: "alpha" }, { proxyUrl: "  " }],
    [{ rotateStrategy: "random" }, { isActive: false }],
    [{ rotateStrategy: "round-robin" }, { proxyUrl: "" }],
    [{ rotateStrategy: "typo" }, {}],
  ])("fails closed for unusable or invalid configured proxy intent: %j", async (override, patch) => {
    await pool("alpha", patch);
    await configure(override);
    expect(await auth.getProviderCredentials(provider)).toBeNull();
  });

  it.each([{}, { proxyPoolId: "__none__" }])("retains intentional direct routing: %j", async (override) => {
    await pool("unused");
    await configure(override);
    let hits = 0;
    const url = await listen(createServer((_req, res) => { hits++; res.end("direct fixture"); }));
    const credentials = await auth.getProviderCredentials(provider);
    expect(credentials.providerSpecificData).toMatchObject({ connectionProxyEnabled: false, connectionProxyPoolId: null, strictProxy: false });
    const response = await proxyAwareFetch(url, {}, credentials.providerSpecificData);
    expect(await response.text()).toBe("direct fixture");
    expect(hits).toBe(1);
    expect(await auth.markAccountUnavailable(credentials.connectionId, 502, "fetch failed", provider, model)).toEqual({ shouldFallback: false, cooldownMs: 0 });
  });

  it("keeps a request's initial pool budget when configuration changes and never downgrades to direct", async () => {
    await pool("alpha");
    await configure({ rotateStrategy: "random" });
    const excluded = new Set();
    const first = await auth.getProviderCredentials(provider, excluded);
    excluded.add(first.connectionId);
    await pool("added-later");
    expect(await auth.getProviderCredentials(provider, excluded)).toBeNull();
    await configure({});
    expect(await auth.getProviderCredentials(provider, excluded)).toBeNull();
    const nextRequest = await auth.getProviderCredentials(provider, new Set());
    expect(nextRequest.providerSpecificData.connectionProxyPoolId).toBeNull();
  });

  it("honors a pool being disabled during fallback", async () => {
    await pool("alpha");
    await pool("beta");
    await configure({ rotateStrategy: "random" });
    const excluded = new Set();
    const first = await auth.getProviderCredentials(provider, excluded);
    excluded.add(first.connectionId);
    const otherId = first.providerSpecificData.connectionProxyPoolId === "alpha" ? "beta" : "alpha";
    await db.updateProxyPool(otherId, { isActive: false });
    expect(await auth.getProviderCredentials(provider, excluded)).toBeNull();
  });
});

describe("no-auth failure classification and persistence", () => {
  beforeEach(async () => {
    await pool("alpha");
    await configure({ proxyPoolId: "alpha" });
  });

  it.each([500, 502, 503, 504])("permits request-local fallback for a transient %s without storing a cooldown", async (status) => {
    const credentials = await auth.getProviderCredentials(provider);
    expect(await auth.markAccountUnavailable(credentials.connectionId, status, "upstream temporarily unavailable", provider, model))
      .toEqual({ shouldFallback: true, cooldownMs: 0 });
    expect(await db.getProviderConnections()).toEqual([]);
  });

  it.each([
    [400, "invalid body"], [401, "unauthorized"], [402, "payment required"], [403, "IP blocked"],
    [404, "model_not_found"], [429, "rate limit"], [499, "client closed request"],
    [502, "client_aborted"], [502, new DOMException("Cancelled by caller", "AbortError")],
    [503, "quota exceeded"], [500, "prevent abuse"], [500, "oauth_not_allowed"],
    [503, "retry in 60 seconds"], [500, "unsupported model"],
  ])("does not rotate proxies around cancellation, client errors or denials (%s / %s)", async (status, error) => {
    const credentials = await auth.getProviderCredentials(provider);
    expect(await auth.markAccountUnavailable(credentials.connectionId, status, error, provider, model))
      .toEqual({ shouldFallback: false, cooldownMs: 0 });
    expect(await db.getProviderConnections()).toEqual([]);
  });

  it("honors an explicit upstream reset instead of changing proxy identity", async () => {
    const credentials = await auth.getProviderCredentials(provider);
    expect(await auth.markAccountUnavailable(credentials.connectionId, 503, "unavailable", provider, model, Date.now() + 60000))
      .toEqual({ shouldFallback: false, cooldownMs: 0 });
  });

  it("keeps an authenticated OpenCode workspace capped across models until its reported reset", async () => {
    const paid = "opencode-go";
    const connection = await db.createProviderConnection({ provider: paid, authType: "apikey", name: "Go fixture", apiKey: "synthetic-key" });
    try {
      const now = Date.now();
      vi.spyOn(Date, "now").mockReturnValue(now);
      const resetAt = now + 7 * 24 * 60 * 60 * 1000;
      const result = await auth.markAccountUnavailable(connection.id, 429, {
        code: "plan_usage_limit", message: "The weekly plan usage limit was reached.",
      }, paid, "glm-5.3", resetAt);
      expect(result.shouldFallback).toBe(false);
      const saved = await db.getProviderConnectionById(connection.id);
      expect(Date.parse(saved.modelLock___all)).toBe(resetAt);
      expect(saved["modelLock_glm-5.3"]).toBeUndefined();
      expect(await auth.getProviderCredentials(paid, new Set(), "deepseek-v4.1-flash")).toMatchObject({
        allRateLimited: true, retryAfter: saved.modelLock___all, lastErrorCode: 429,
      });
    } finally {
      await db.deleteProviderConnection(connection.id);
    }
  });

  it("success cleanup and credential refresh cannot create a persistent virtual account", async () => {
    const credentials = await auth.getProviderCredentials(provider);
    expect(credentials.connectionId).toEqual(expect.any(String));
    const refreshed = await tokens.checkAndRefreshToken(provider, credentials);
    expect(refreshed.providerSpecificData).toEqual(credentials.providerSpecificData);
    await auth.markAccountUnavailable(credentials.connectionId, 502, "fetch failed", provider, model);
    await auth.clearAccountError(credentials.connectionId, { ...credentials, testStatus: "unavailable", lastError: "fixture", modelLock_mimo: "2099-01-01T00:00:00Z" }, model);
    expect(await tokens.updateProviderCredentials(credentials.connectionId, { accessToken: "synthetic-token", providerSpecificData: credentials.providerSpecificData })).toBe(false);
    expect(await db.getProviderConnections()).toEqual([]);
    expect(await db.getProxyPoolById("alpha")).toMatchObject({ testStatus: "unknown", lastError: null });
  });
});

describe("real no-auth proxy transport", () => {
  it("fails over from a broken CONNECT proxy without silently dialing the direct-egress trap", async () => {
    let directHits = 0, originHits = 0;
    const trapUrl = await listen(createServer((_req, res) => { directHits++; res.writeHead(418); res.end("direct egress"); }));
    const originUrl = await listen(createServer((_req, res) => { originHits++; res.end("proxied fixture"); }));
    const target = new URL(trapUrl);
    target.hostname = "noauth-upstream.invalid";
    const dispatcher = new Dispatcher1Wrapper(new Agent({ connect: { lookup: (_host, options, callback) => callback(null, options.all ? [{ address: "127.0.0.1", family: 4 }] : "127.0.0.1", 4) } }));
    dispatchers.push(dispatcher);
    const connects = [];
    let brokenId;
    for (const id of ["alpha", "beta"]) {
      const server = createServer((_req, res) => { res.writeHead(405); res.end(); });
      server.on("connect", (req, socket, head) => {
        connects.push(id);
        if (req.url !== target.host || id === brokenId) {
          socket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
          return;
        }
        const upstream = track(createConnection({ host: "127.0.0.1", port: Number(new URL(originUrl).port) }));
        socket.once("close", () => upstream.destroy());
        upstream.once("close", () => socket.destroy());
        upstream.once("connect", () => {
          socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          if (head.length) upstream.write(head);
          socket.pipe(upstream).pipe(socket);
        });
      });
      await pool(id, { proxyUrl: await listen(server), strictProxy: false });
    }
    brokenId = (await db.getProxyPools())[0].id;
    await configure({ rotateStrategy: "random" });
    const excluded = new Set();
    const first = await auth.getProviderCredentials(provider, excluded);
    const failure = await proxyAwareFetch(target, { dispatcher, signal: AbortSignal.timeout(2000) }, first.providerSpecificData)
      .then(async response => ({ response: await response.text() }), error => ({ error }));
    expect(directHits).toBe(0);
    expect(failure.error).toBeInstanceOf(Error);
    expect(await auth.markAccountUnavailable(first.connectionId, 502, failure.error.message, provider, model))
      .toEqual({ shouldFallback: true, cooldownMs: 0 });
    excluded.add(first.connectionId);
    const second = await auth.getProviderCredentials(provider, excluded);
    const response = await proxyAwareFetch(target, { dispatcher, signal: AbortSignal.timeout(2000) }, second.providerSpecificData);
    expect(await response.text()).toBe("proxied fixture");
    expect(connects).toHaveLength(2);
    expect(new Set(connects)).toEqual(new Set(["alpha", "beta"]));
    expect({ directHits, originHits }).toEqual({ directHits: 0, originHits: 1 });
  });

  it("bounds the real chat loop by its pool count and leaves account storage empty", async () => {
    const hits = [];
    await relayPools((id, _req, res) => {
      hits.push(id);
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "temporary upstream failure" } }));
    });
    const response = await handleChat(request(AbortSignal.timeout(2000)));
    expect(response.status).toBe(500);
    expect(hits.sort()).toEqual(["alpha", "beta"]);
    expect(await db.getProviderConnections()).toEqual([]);
  });

  it.each([[403, "IP blocked", 403], [429, "rate limit", 429], [500, "quota exceeded", 429]])("does not contact another relay after an upstream denial (%s)", async (status, message, publicStatus) => {
    const hits = [];
    await relayPools((id, _req, res) => {
      hits.push(id);
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message } }));
    });
    const response = await handleChat(request(AbortSignal.timeout(2000)));
    expect(response.status).toBe(publicStatus);
    expect(hits).toHaveLength(1);
    expect(await db.getProviderConnections()).toEqual([]);
  });

  it("preserves cancellation during a live relay request", async () => {
    const controller = new AbortController();
    const hits = [];
    await relayPools((id, _req, _res) => {
      hits.push(id);
      controller.abort();
    });
    const credentials = await auth.getProviderCredentials(provider);
    const error = await proxyAwareFetch("https://upstream.invalid/chat", {
      method: "POST", body: "{}", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(2000)]),
    }, credentials.providerSpecificData).then(() => null, error => error);
    expect(error?.name).toBe("AbortError");
    expect(await auth.markAccountUnavailable(credentials.connectionId, 502, error, provider, model))
      .toEqual({ shouldFallback: false, cooldownMs: 0 });
    expect(hits).toHaveLength(1);
    expect(await db.getProviderConnections()).toEqual([]);
  });

  it("stops SDK retries on a generic OpenCode 429 without blocking a later request or the gateway limiter", async () => {
    const hits = [];
    await relayPools((id, _req, res) => {
      hits.push(id);
      if (hits.length === 1) {
        res.writeHead(429, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { type: "rate_limit_error", message: "Rate limit exceeded" } }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] }));
    });
    const first = await handleChat(request(AbortSignal.timeout(3000), "big-pickle", "oc"));
    expect(first.status).toBe(429);
    expect(first.headers.get("x-should-retry")).toBe("false");
    expect(first.headers.has("retry-after")).toBe(false);
    expect((await first.json()).error.code).toBe("rate_limit_exceeded");
    expect(hits).toHaveLength(1);
    const limited = await handleChat(request(AbortSignal.timeout(3000)), null, undefined, {
      admission: { settings: {}, rateLimit: { allowed: false, limit: 1, remaining: 0, resetSeconds: 10 } },
    });
    expect(limited.status).toBe(429);
    expect(limited.headers.has("x-should-retry")).toBe(false);
    expect(limited.headers.get("retry-after")).toBe("10");
    const next = await handleChat(request(AbortSignal.timeout(3000), "big-pickle"));
    expect(next.status).toBe(200);
    expect(next.headers.has("x-should-retry")).toBe(false);
    expect(hits).toHaveLength(2);
  });

  it("does not dispatch an already-cancelled chat request", async () => {
    const hits = [];
    await relayPools(id => hits.push(id));
    const response = await handleChat(request(AbortSignal.abort()));
    expect(response.status).toBe(499);
    expect(hits).toHaveLength(0);
    expect(await db.getProviderConnections()).toEqual([]);
  });

  it("runs the real onRequestSuccess callback without creating a fake account", async () => {
    const hits = [];
    await relayPools((id, req, res, body) => {
      hits.push({ id, target: req.headers["x-relay-target"], body });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: "offline", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "relay fixture" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } }));
    });
    const response = await handleChat(request(AbortSignal.timeout(2000)));
    expect(response.status).toBe(200);
    expect((await response.json()).choices[0].message.content).toBe("relay fixture");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ target: "https://opencode.ai", body: { model, messages: [{ role: "user", content: "offline fixture" }] } });
    expect(await db.getProviderConnections()).toEqual([]);
  });

  it.each([
    ["opencode-go", { error: { message: "Upstream rate limit exceeded." } }, "rate_limit_exceeded"],
    ["opencode-zen", { error: { type: "BudgetLimitError" }, metadata: { coverage: "models" } }, "model_budget_limit"],
  ])("returns the first %s throttle without sending the request to a second key or relay", async (paid, payload, code) => {
    const hits = [];
    await relayPools((id, _req, res) => {
      hits.push(id);
      res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "60" });
      res.end(JSON.stringify(payload));
    });
    const connections = [];
    try {
      for (const id of ["alpha", "beta"]) {
        connections.push(await db.createProviderConnection({
          provider: paid, authType: "apikey", apiKey: `synthetic-${id}`, name: id,
          providerSpecificData: { proxyPoolId: id },
        }));
      }
      const response = await handleChat(request(AbortSignal.timeout(2000), "deepseek-v4.1-flash", paid));
      expect(response.status).toBe(429);
      expect(response.headers.get("retry-after")).toBe("60");
      expect(response.headers.get("x-should-retry")).toBe("false");
      expect((await response.json()).error.code).toBe(code);
      expect(hits).toHaveLength(1);
    } finally {
      for (const connection of connections) await db.deleteProviderConnection(connection.id);
    }
  });

  it("skips a second Go model in the same request after a plan throttle and still allows an independent provider", async () => {
    const hits = [];
    await relayPools((_id, _req, res, body) => {
      hits.push(body.model);
      if (body.model === "deepseek-v4.1-flash") {
        res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "60" });
        res.end(JSON.stringify({ error: { type: "GoUsageLimitError" } }));
      } else {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "ok", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] }));
      }
    });
    const combo = await db.createCombo({ name: "throttle-scope", models: ["ocg/deepseek-v4.1-flash", "opencode-go/glm-5.3", "oc/big-pickle"] });
    const connections = [];
    try {
      for (const id of ["alpha", "beta"]) {
        connections.push(await db.createProviderConnection({
          provider: "opencode-go", authType: "apikey", apiKey: `synthetic-${id}`, name: id,
          providerSpecificData: { proxyPoolId: id },
        }));
      }
      const response = await handleChat(request(AbortSignal.timeout(2000), combo.name, null));
      expect(response.status).toBe(200);
      expect((await response.json()).choices[0].message.content).toBe("ok");
      expect(hits).toEqual(["deepseek-v4.1-flash", "big-pickle"]);
    } finally {
      for (const connection of connections) await db.deleteProviderConnection(connection.id);
      await db.deleteCombo(combo.id);
    }
  });

  it("retains the first Free denial within a combo even if its deadline passes during an independent attempt", async () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const hits = [];
    await relayPools((_id, _req, res, body) => {
      hits.push(body.model);
      if (body.model === "big-pickle") {
        res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "1" });
        res.end(JSON.stringify({ error: { type: "FreeUsageLimitError" } }));
      } else if (body.model === "glm-5.3") {
        clock.mockReturnValue(now + 2000);
        res.writeHead(429, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { type: "GoUsageLimitError" } }));
      } else {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ index: 0, message: { role: "assistant", content: "new request" }, finish_reason: "stop" }] }));
      }
    });
    const combo = await db.createCombo({ name: "free-scope", models: ["oc/big-pickle", "ocg/glm-5.3", "opencode/deepseek-v4.1-flash-free"] });
    const connection = await db.createProviderConnection({
      provider: "opencode-go", authType: "apikey", name: "separate-go", apiKey: "synthetic", providerSpecificData: { proxyPoolId: "alpha" },
    });
    try {
      const response = await handleChat(request(AbortSignal.timeout(3000), combo.name, null));
      expect(response.status).toBe(429);
      expect(hits).toEqual(["big-pickle", "glm-5.3"]);
      const next = await handleChat(request(AbortSignal.timeout(3000), "deepseek-v4.1-flash-free"));
      expect(next.status).toBe(200);
      expect(hits).toEqual(["big-pickle", "glm-5.3", "deepseek-v4.1-flash-free"]);
    } finally {
      await db.deleteProviderConnection(connection.id);
      await db.deleteCombo(combo.id);
    }
  });

  it("keeps the OpenCode v2 child and parent affinity separate on the published Free Chat route", async () => {
    const hits = [];
    await relayPools((_id, req, res, body) => {
      hits.push({ headers: req.headers, body });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: "offline", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] }));
    });
    const modelId = "deepseek-v4.1-flash-free";
    const messages = [{ role: "system", content: "Caller instructions" }, { role: "user", content: "fixture" }];
    const tools = [{ type: "function", function: { name: "Lookup", parameters: { type: "object", properties: {} } } }];
    const client = {
      "user-agent": "opencode/fixture/2.6.7/cli", "x-opencode-session-id": "child",
      "x-opencode-parent-session-id": "parent", "x-opencode-session": "parent",
      "x-session-affinity": "parent", "x-session-id": "parent",
    };
    const response = await handleChat(new Request("http://localhost/v1/chat/completions", {
      method: "POST", signal: AbortSignal.timeout(3000),
      headers: { ...client, "Content-Type": "application/json", Authorization: "Bearer synthetic-gateway-key", Cookie: "private=true" },
      body: JSON.stringify({ model: `oc/${modelId}`, messages, tools, tool_choice: "none", reasoning_effort: "low", max_tokens: 128, stream: false }),
    }));
    expect(response.status).toBe(200);
    expect(hits).toHaveLength(1);
    expect(hits[0].headers).toMatchObject({ ...client, "x-parent-session-id": "parent",
      "x-relay-target": "https://opencode.ai", "x-relay-path": "/inference/openai/v1/chat/completions" });
    expect(hits[0].headers).toMatchObject({ authorization: "Bearer public", accept: "text/event-stream" });
    for (const name of ["cookie", "x-api-key", "x-opencode-request"]) expect(hits[0].headers).not.toHaveProperty(name);
    expect(hits[0].body).toMatchObject({ model: modelId, messages, tools, tool_choice: "none", reasoning_effort: "low", max_tokens: 128, stream: true });
  });

  it("retries a transient overload on the same relay, aggregates SSE and records the single delivered result", async () => {
    const hits = [];
    await relayPools((id, req, res, body) => {
      hits.push({ id, body, path: req.headers["x-relay-path"] });
      if (hits.length === 1) {
        res.writeHead(429, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { type: "server_error", message: "The inference service is overloaded. Please try again later." } }));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const chunks = [
        { choices: [{ index: 0, delta: { role: "assistant", content: "resumed" }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
        { choices: [], usage: { prompt_tokens: 11, completion_tokens: 2, total_tokens: 13 } },
      ];
      res.end(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n");
    });
    const id = "flint-v1.1-free";
    const response = await handleChat(request(AbortSignal.timeout(4000), id, "oc"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toMatchObject({
      model: `oc/${id}`, choices: [{ message: { content: "resumed" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 11, completion_tokens: 2, total_tokens: 13 },
    });
    expect(hits).toHaveLength(2);
    expect(hits[0]).toEqual(hits[1]);
    expect(hits[1]).toMatchObject({ body: { model: id, stream: true }, path: "/inference/openai/v1/chat/completions" });
    const { flushUsageQueue } = await import("@/lib/usageDb.js");
    await flushUsageQueue();
    expect(adapter.all("SELECT promptTokens, completionTokens FROM usageHistory WHERE model = ?", [id]))
      .toEqual([{ promptTokens: 11, completionTokens: 2 }]);
  });

  it("routes independent Go dashboard tests with scoped sessions and key separation", async () => {
    const { pingModelByKind } = await import("@/app/api/models/test/ping.js");
    const hits = [];
    await relayPools((id, req, res, body) => {
      hits.push({ id, headers: req.headers, body });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: "test", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] }));
    });
    const connection = await db.createProviderConnection({
      provider: "opencode-go", authType: "apikey", name: "go-fixture", apiKey: "go-synthetic-key",
      providerSpecificData: { proxyPoolId: "alpha" },
    });
    try {
      for (let i = 0; i < 2; i++) {
        const result = await pingModelByKind("ocg/glm-5.3", "llm", undefined, { requiredConnectionId: connection.id });
        expect(result).toMatchObject({ ok: true, status: 200 });
      }
      expect(hits).toHaveLength(2);
      for (const { id, headers, body } of hits) {
        expect(id).toBe("alpha");
        expect(headers).toMatchObject({
          "user-agent": expect.stringMatching(/^kitsune-router\/\d+\.\d+\.\d+$/),
          "x-opencode-session": expect.stringMatching(/^ses_[0-9a-f]{32}$/),
          "x-relay-path": "/inference/go/openai/v1/chat/completions",
          authorization: "Bearer go-synthetic-key",
        });
        expect(headers).not.toHaveProperty("x-session-id");
        expect(body).toMatchObject({ model: "glm-5.3", stream: false, max_tokens: 1024 });
      }
      expect(hits[0].headers["x-opencode-session"]).not.toBe(hits[1].headers["x-opencode-session"]);
    } finally {
      await db.deleteProviderConnection(connection.id);
    }
  });

  it("distinguishes a real Free limit and a local cooldown in the dashboard's loopback test", async () => {
    const { pingModelByKind } = await import("@/app/api/models/test/ping.js");
    const hits = [];
    await relayPools((_id, req, res) => {
      hits.push(req.headers);
      res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "60" });
      res.end(JSON.stringify({ error: { type: "FreeUsageLimitError", message: "private-diagnostic" } }));
    });
    const gateway = await listen(createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const result = await handleChat(new Request(`http://localhost${req.url}`, {
        method: "POST", headers: req.headers, body: Buffer.concat(chunks), signal: AbortSignal.timeout(3000),
      }));
      res.writeHead(result.status, Object.fromEntries(result.headers));
      res.end(await result.text());
    }));
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const first = await pingModelByKind("oc/big-pickle", "llm", gateway);
    expect(first).toMatchObject({ status: 429, code: "free_usage_limit", retryAfterSeconds: 60 });
    expect(first.error).toContain("OpenCode Free usage limit reached.");
    clock.mockReturnValue(now + 3000);
    const second = await pingModelByKind("oc/deepseek-v4.1-flash-free", "llm", gateway);
    expect(second).toMatchObject({ status: 429, code: "free_usage_limit", retryAfterSeconds: 57 });
    expect(second.error).toContain("No new request was sent upstream.");
    expect(JSON.stringify([first, second])).not.toContain("private-diagnostic");
    expect(hits).toHaveLength(1);
    expect(hits[0].authorization).toBe("Bearer public");
    expect(hits[0]).not.toHaveProperty("x-kitsune-router-cli-token");
  });

  it("stops a pending overload retry if another request establishes a Free cooldown", async () => {
    const { recordOpenCodeFreeCooldown } = await import("@/sse/services/opencodeFreeCooldown.js");
    const hits = [];
    const started = Promise.withResolvers();
    await relayPools((id, _req, res) => {
      hits.push(id);
      res.writeHead(429, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { type: "server_error", message: "The inference service is overloaded." } }));
      started.resolve();
    });
    const pending = handleChat(request(AbortSignal.timeout(4000), "flint-v1.1-free"));
    await started.promise;
    await recordOpenCodeFreeCooldown(Date.now() + 60_000);
    const response = await pending;
    expect(response.status).toBe(429);
    expect((await response.json()).error).toMatchObject({
      code: "free_usage_limit", message: expect.stringContaining("No new request was sent"),
    });
    expect(hits).toHaveLength(1);
  });

  it.each([
    ["quota with retry veto", "http", false],
    ["typed quota wrapped in 503", "wrapped", false],
    ["embedded JSON", "json", false],
    ["embedded JSON with a reset header", "json-header", false],
    ["embedded JSON during stream setup", "json-header", true],
    ["buffered Chat SSE", "sse", false],
    ["buffered Chat SSE with a reset header", "sse-header", false],
    ["live Chat SSE with a reset header", "sse-header", true],
    ["buffered Chat choice error", "choice", false],
    ["live Chat SSE", "sse", true],
    ["live Chat choice error", "choice", true],
    ["buffered Responses SSE", "responses", false],
    ["live Responses SSE", "responses", true],
  ])("shares a verified Free reset from %s without sending again", async (_name, kind, stream) => {
    const hits = [];
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    const error = { type: "FreeUsageLimitError", message: "private-raw-detail" };
    const header = kind.endsWith("-header") ? { "retry-after-ms": "48000" } : {};
    const metadata = { resetsAt: new Date(now + (kind.endsWith("-header") ? 15_000 : 48_000)).toISOString(), workspace: "private-workspace" };
    await relayPools((id, _req, res) => {
      hits.push(id);
      if (["http", "wrapped", "json", "json-header"].includes(kind)) {
        res.writeHead(kind === "http" ? 429 : kind === "wrapped" ? 503 : 200, {
          "Content-Type": "application/json", ...header, ...(kind === "http" && { "x-should-retry": "false" }),
        });
        res.end(JSON.stringify({ type: "error", error, metadata }));
        return;
      }
      const frame = kind === "responses"
        ? { type: "response.failed", response: { id: "resp_quota", status: "failed", error,
            metadata: { resetsAt: new Date(now + 3600_000).toISOString() } }, metadata }
        : kind === "choice" ? { choices: [{ index: 0, delta: { error: { ...error, metadata } } }] }
          : { type: "error", error, metadata };
      res.writeHead(200, { "Content-Type": "text/event-stream", ...header });
      res.end(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`);
    });
    const id = kind === "responses" ? "muse-ember-1.1-free" : "big-pickle";
    const first = await handleChat(new Request("http://localhost/v1/chat/completions", {
      method: "POST", signal: AbortSignal.timeout(4000), headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: `oc/${id}`, stream, messages: [{ role: "user", content: "fixture" }] }),
    }));
    if (stream && kind !== "json-header") {
      expect(first.status).toBe(200);
      const wire = await first.text();
      expect(wire).toContain("free_usage_limit");
      expect(wire).not.toMatch(/private-|noReplay|resetsAtMs|"finish_reason":"stop"/);
    } else {
      expect(first.status).toBe(429);
      expect(first.headers.get("retry-after")).toBe("48");
      expect(first.headers.get("x-should-retry")).toBe("false");
      expect((await first.json()).error.code).toBe("free_usage_limit");
    }
    const next = await handleChat(request(AbortSignal.timeout(2000), "another-model"));
    expect(next.status).toBe(429);
    expect(next.headers.get("retry-after")).toBe("48");
    expect(next.headers.get("x-should-retry")).toBe("false");
    expect((await next.json()).error.message).toContain("No new request was sent");
    expect(hits).toHaveLength(1);
    expect(await db.getProviderConnections()).toEqual([]);
  });

  it.each([true, false])("ignores echoed Chat metadata on a quota in a choice (stream=%s)", async stream => {
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    const metadata = { resetsAt: new Date(now + 86400_000).toISOString() };
    const frame = { object: "chat.completion.chunk", metadata, choices: [
      { index: 0, delta: { error: { type: "FreeUsageLimitError" } } },
    ] };
    await relayPools((_id, _req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`);
    });
    const first = await handleChat(new Request("http://localhost/v1/chat/completions", {
      method: "POST", signal: AbortSignal.timeout(3000), headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "oc/big-pickle", stream, metadata, messages: [{ role: "user", content: "fixture" }] }),
    }));
    expect(await first.text()).toContain("free_usage_limit");
    const next = await handleChat(request(AbortSignal.timeout(2000), "big-pickle"));
    expect(next.status).toBe(429);
    expect(next.headers.get("retry-after")).toBeNull();
    expect((await next.json()).error.message).toContain("No new request was sent");
  });

  it("does not let a malformed stored deadline or a diagnostic code alone block every Free request", async () => {
    const key = "provider-cooldown:opencode-free";
    const until = Date.now() * 2;
    adapter.run("INSERT INTO _meta(key, value) VALUES(?, ?)", [key, JSON.stringify({ until, resetsAtMs: until })]);
    const hits = [];
    await relayPools((id, _req, res) => {
      hits.push(id);
      res.writeHead(429, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { type: "invalid_request_error", param: "messages", code: "free_usage_limit", message: "Invalid input" } }));
    });
    for (const id of ["big-pickle", "mimo-v2.6-flash-free"]) {
      const response = await handleChat(request(AbortSignal.timeout(2000), id));
      expect(response.status).toBe(429);
    }
    expect(hits).toHaveLength(2);
  });

  it("stops after a late quota frame, retains partial output and records the measured usage exactly once", async () => {
    const hits = [];
    const id = "iceman-free";
    await relayPools((poolId, _req, res) => {
      hits.push(poolId);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const events = [
        { choices: [{ index: 0, delta: { role: "assistant", content: "Partial text" } }] },
        { type: "error", error: { type: "FreeUsageLimitError", message: "private message" },
          usage: { prompt_tokens: 17, completion_tokens: 3, total_tokens: 20 }, metadata: { workspace: "private workspace" } },
        { choices: [{ index: 0, delta: { content: "must not appear" }, finish_reason: "stop" }] },
      ];
      res.end(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n");
    });
    const first = await handleChat(new Request("http://localhost/v1/chat/completions", {
      method: "POST", signal: AbortSignal.timeout(3000), headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: `oc/${id}`, stream: true, messages: [{ role: "user", content: "fixture" }] }),
    }));
    expect(first.status).toBe(200);
    const wire = await first.text();
    expect(wire).toContain("Partial text");
    expect(wire.match(/free_usage_limit/g)).toHaveLength(1);
    expect(wire).not.toMatch(/private|must not appear|"finish_reason":"stop"/);
    const next = await handleChat(request(AbortSignal.timeout(2000), "big-pickle"));
    expect(next.status).toBe(429);
    expect(next.headers.get("retry-after")).toBeNull();
    expect(hits).toHaveLength(1);
    const { flushUsageQueue } = await import("@/lib/usageDb.js");
    await flushUsageQueue();
    expect(adapter.all("SELECT promptTokens, completionTokens FROM usageHistory WHERE model = ?", [id]))
      .toEqual([{ promptTokens: 17, completionTokens: 3 }]);
  });

  it("pauses Free requests across models and relays until the upstream allowance resets", async () => {
    const hits = [];
    await relayPools((id, _req, res) => {
      hits.push(id);
      if (hits.length > 1) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "after-reset", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "resumed" }, finish_reason: "stop" }] }));
        return;
      }
      res.writeHead(429, { "Content-Type": "application/json", "retry-after-ms": "-1", "retry-after": "60" });
      res.end(JSON.stringify({ error: { type: "FreeUsageLimitError", message: "Rate limit exceeded." } }));
    });
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const firstResponse = await handleChat(request(AbortSignal.timeout(2000), "deepseek-v4.1-flash-free"));
    expect(firstResponse.status).toBe(429);
    expect(firstResponse.headers.get("retry-after")).toBe("60");
    expect((await firstResponse.json()).error.code).toBe("free_usage_limit");

    clock.mockReturnValue(now + 5_000);
    const secondResponse = await handleChat(request(AbortSignal.timeout(2000), "other-free-fixture"));
    expect(secondResponse.status).toBe(429);
    expect(secondResponse.headers.get("retry-after")).toBe("55");
    expect((await secondResponse.json()).error).toMatchObject({ code: "free_usage_limit", message: expect.stringContaining("No new request was sent") });
    expect(hits).toHaveLength(1);

    clock.mockReturnValue(now + 60_001);
    const resumed = await handleChat(request(AbortSignal.timeout(2000), "deepseek-v4.1-flash-free"));
    expect(resumed.status).toBe(200);
    expect((await resumed.json()).choices[0].message.content).toBe("resumed");
    expect(hits).toHaveLength(2);
    expect(await db.getProviderConnections()).toEqual([]);
  });
});
