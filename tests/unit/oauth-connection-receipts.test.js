import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { constants, publicEncrypt } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Real login handlers, loopback callback, Zed keypair and SQLite. Only the
// management guard and provider endpoints are replaced with local fixtures.
vi.mock("open-sse/index.js", () => ({}));
// The proxy module installs a global transport on import. Isolate it as
// well as fetch so Code Assist cannot select a different network adapter.
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: (...args) => upstream(...args), getEnvProxyUrl: () => null }));
vi.mock("@/dashboardGuard", () => ({
  hasValidCliToken: request => request.headers.get("x-test-user") === "cli",
  isAuthenticated: request => request.headers.get("x-test-user") === "dashboard",
  isLocalRequest: request => request.headers.get("origin") === "http://localhost:20128",
}));
vi.mock("open-sse/shared/zedAuth.js", async original => ({
  ...await original(),
  fetchZedAuthenticatedUser: async ({ accessToken }) => accessToken === "synthetic-zed" ? { id: 42, email: "zed@example.test" } : null,
}));

const localFetch = globalThis.fetch;
const upstream = vi.fn(async () => { throw new Error("Unexpected provider request"); });
const previous = new Map();
const logins = [];
const origin = "http://localhost:20128";
const hosted = "https://dashboard.example.test";
const jwt = claims => `eyJhbGciOiJmaXh0dXJlIn0.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.fixture`;
const grant = { access_token: "synthetic-access", refresh_token: "synthetic-refresh", expires_in: 3600 };
let root, db, driver, oauth, providers;

beforeAll(async () => {
  for (const name of ["_dbAdapter", Symbol.for("kitsunerouter.db.lifecycle"), Symbol.for("kitsunerouter.db.importState")]) {
    previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    delete globalThis[name];
  }
  root = await mkdtemp(join(tmpdir(), "kitsune-receipts-"));
  vi.stubEnv("HOME", root);
  vi.stubEnv("DATA_DIR", join(root, "data"));
  vi.stubEnv("KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED", "antigravity,gemini-cli");
  vi.stubEnv("DISABLE_MITM_BYPASS", "1");
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  driver = await import("@/lib/db/driver.js");
  oauth = await import("@/app/api/oauth/[provider]/[action]/route.js");
  providers = await import("@/app/api/providers/route.js");
  vi.stubGlobal("fetch", upstream);
});
afterEach(async () => {
  for (const { provider, proof } of logins.splice(0)) await post(provider, "stop-proxy", proof);
  upstream.mockReset();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
afterAll(async () => {
  await driver?.closeDb();
  for (const [name, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  }
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
  await rm(root, { recursive: true, force: true });
});

function post(provider, action, body, user = "dashboard", site = origin, fetchSite = "same-origin") {
  return oauth.POST(new Request(`${site}/api/oauth/${provider}/${action}`, {
    method: "POST", body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", origin: site, "sec-fetch-site": fetchSite, "x-test-user": user },
  }), { params: { provider, action } });
}
const get = (provider, action, query = "") => oauth.GET(new Request(`${origin}/api/oauth/${provider}/${action}${query}`), { params: { provider, action } });
async function begin(provider, site) {
  const response = site ? await post(provider, "start-proxy", {}, "dashboard", site) : await get(provider, "authorize");
  expect(response.status).toBe(200);
  const data = await response.json();
  const { state, redirectUri, codeVerifier } = data;
  const proof = { state, redirectUri, codeVerifier };
  logins.push({ provider, proof });
  const exchange = (callbackUrl = `code=synthetic-code&state=${state}`) => post(provider, "exchange", { ...proof, callbackUrl });
  const status = async (body = proof, user) => (await post(provider, "poll-status", body, user)).json();
  return { ...data, proof, status, exchange };
}

it("correlates overlapping loopback and pasted Codex logins, including reconnect of the first workspace", async () => {
  // Keep the real TCP path, but ask the OS for a test-only port rather than
  // competing for the operator's fixed Codex callback address.
  const create = http.createServer;
  vi.spyOn(http, "createServer").mockImplementationOnce(handler => {
    const server = create(handler);
    const listen = server.listen.bind(server);
    server.listen = (_port, host, ready) => listen(0, host, ready);
    return server;
  });
  const one = await begin("codex", origin);
  const two = await begin("codex", hosted);
  expect(one.serverSide).toBe(true);
  expect(two.serverSide).toBe(false);
  expect(two.redirectUri).toBe("http://localhost:1455/auth/callback");
  const deadline = Math.floor(Date.now() / 1000) + 120;
  const account = (workspace, plan, token) => ({ ...grant, refresh_token: token, access_token: jwt({
    "https://api.openai.com/auth": { chatgpt_account_id: workspace, chatgpt_plan_type: plan },
    "https://api.openai.com/profile": { email: "shared@example.test" }, exp: deadline,
  }) });
  upstream.mockResolvedValueOnce(Response.json(account("two", "plus", "second")));
  const second = await (await two.exchange()).json();
  expect(second.success).toBe(true);
  expect(await two.status()).toEqual({ status: "done", connection: second.connection });
  expect(await one.status()).toEqual({ status: "pending" });

  const callback = new URL(one.redirectUri);
  callback.hostname = "127.0.0.1";
  callback.search = new URLSearchParams({ state: one.state, code: "synthetic-code" });
  upstream.mockResolvedValueOnce(Response.json(account("one", "plus", "first")));
  const received = await localFetch(callback, { redirect: "error", signal: AbortSignal.timeout(3000) });
  expect(received.status).toBe(200);
  const first = await one.status();
  const saved = await db.getProviderConnectionById(first.connection.id);
  expect(saved).toMatchObject({ email: "shared@example.test", refreshToken: "first", expiresAt: new Date(deadline * 1000).toISOString(),
    providerSpecificData: { chatgptAccountId: "one" } });
  expect(first).toEqual({ status: "done", connection: { id: saved.id, provider: "codex" } });
  expect(first.connection.id).not.toBe(second.connection.id);
  const html = await received.text();
  for (const field of [one.codeVerifier, one.state, "synthetic-code", saved.id, saved.email, saved.accessToken]) expect(html).not.toContain(field);
  expect(await one.status({ state: one.state })).toEqual({ status: "done" });
  expect(await one.status({ ...one.proof, codeVerifier: two.codeVerifier })).toEqual({ status: "unknown" });
  expect(await one.status({ ...one.proof, redirectUri: two.redirectUri })).toEqual({ status: "unknown" });
  expect(await (await post("claude", "poll-status", one.proof)).json()).toEqual({ status: "unknown" });
  expect((await one.exchange()).status).toBe(409);

  const reconnect = await begin("codex");
  upstream.mockResolvedValueOnce(Response.json({ ...account("one", "pro", "rotated"), id_token: jwt({ email: "shared@example.test", exp: 1 }) }));
  expect((await reconnect.exchange()).ok).toBe(true);
  expect(await reconnect.status()).toEqual(first);
  expect(await db.getProviderConnectionById(saved.id)).toMatchObject({ refreshToken: "rotated", providerSpecificData: { chatgptPlanType: "pro" } });
  expect(await db.getProviderConnectionById(second.connection.id)).toMatchObject({ refreshToken: "second" });
  expect(await (await post("codex", "stop-proxy", { state: one.state })).json()).toEqual({ success: true });
  expect(await one.status()).toEqual({ status: "unknown" });
  expect(await reconnect.status()).toEqual(first);
  expect(upstream).toHaveBeenCalledTimes(3);
});

it("returns the Claude save receipt only to the owner with current management access and no conflicting fields", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const login = await begin("claude");
  const started = Date.now();
  vi.setSystemTime(started + 295_000);
  upstream.mockResolvedValueOnce(Response.json(grant));
  const { connection } = await (await login.exchange()).json();
  expect(connection.provider).toBe("claude");
  const denied = await post("claude", "poll-status", login.proof, "anonymous");
  expect(denied.status).toBe(401);
  expect(await denied.text()).not.toContain(connection.id);
  expect((await post("claude", "poll-status", login.proof, "dashboard", origin, "cross-site")).status).toBe(403);
  for (const body of [{ ...login.proof, code: "other" }, { ...login.proof, connectionId: "unrelated" }, { state: login.state, codeVerifier: login.codeVerifier }]) {
    expect((await post("claude", "poll-status", body)).status).toBe(400);
  }
  const receipt = await post("claude", "poll-status", login.proof, "cli");
  expect(receipt.headers.get("cache-control")).toContain("no-store");
  expect(await receipt.json()).toEqual({ status: "done", connection });
  expect(await login.status()).toEqual({ status: "done", connection });
  vi.setSystemTime(started + 300_001);
  expect(await login.status()).toEqual({ status: "unknown" });
  expect((await login.exchange()).status).toBe(409);
  expect(upstream).toHaveBeenCalledOnce();
});

it("binds Antigravity receipts to the verified alias, persists a new grant time on re-login, and never reports a failed save as done", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const initial = Date.now();
  const signIn = async refresh => {
    const attempt = await begin("ag");
    expect(await attempt.status()).toEqual({ status: "pending" });
    upstream.mockResolvedValueOnce(Response.json({ ...grant, refresh_token: refresh, access_token: `access-${refresh}` }))
      .mockResolvedValueOnce(Response.json({ email: "google@example.test" }))
      .mockResolvedValueOnce(Response.json({ cloudaicompanionProject: "fixture-project" }));
    const response = await attempt.exchange();
    return { attempt, response };
  };
  const first = await signIn("initial-refresh");
  const firstResult = await first.response.json();
  expect(firstResult).toMatchObject({ success: true, connection: { provider: "antigravity" } });
  const { connection } = firstResult;
  expect(await first.attempt.status()).toEqual({ status: "done", connection });
  vi.stubEnv("KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED", "gemini-cli");
  try {
    const disabled = await post("ag", "poll-status", first.attempt.proof);
    expect(disabled.status).toBe(403);
    expect(await disabled.text()).not.toContain(connection.id);
  } finally {
    vi.stubEnv("KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED", "antigravity,gemini-cli");
  }
  expect((await db.getProviderConnectionById(connection.id)).lastRefreshAt).toBe(new Date(initial).toISOString());
  vi.setSystemTime(initial + 9000);
  const second = await signIn("new-refresh");
  expect(await second.response.json()).toEqual({ success: true, connection });
  expect(await (await post("antigravity", "poll-status", second.attempt.proof)).json()).toEqual({ status: "done", connection });
  expect(await (await post("gemini-cli", "poll-status", second.attempt.proof)).json()).toEqual({ status: "unknown" });
  expect(await (await post("ag", "stop-proxy", { state: second.attempt.state })).json()).toEqual({ success: false });
  expect(await (await post("ag", "stop-proxy", second.attempt.proof)).json()).toEqual({ success: true });
  expect(await second.attempt.status()).toEqual({ status: "unknown" });
  vi.setSystemTime(initial + 11_000);
  const incomplete = await signIn(undefined);
  expect(incomplete.response.status).toBe(409);
  expect(await incomplete.attempt.status()).toEqual({ status: "unknown" });
  expect((await incomplete.attempt.exchange()).status).toBe(409);
  await driver.closeDb();
  const listed = await providers.GET(new Request(`${origin}/api/providers`, { headers: { "x-test-user": "dashboard" } }));
  const { connections } = await listed.json();
  const row = connections.find(item => item.id === connection.id);
  expect(row.lastRefreshAt).toBe(new Date(initial + 9000).toISOString());
  expect(JSON.stringify(row)).not.toContain("new-refresh");
});

it.each([["gemini-cli", "gc"], ["antigravity", "ag"]])("cancels only the matching %s exchange and cannot resurrect it with a late reply", async (provider, alias) => {
  const login = await begin(provider);
  const entered = Promise.withResolvers();
  const response = Promise.withResolvers();
  upstream.mockImplementationOnce((_url, options) => { entered.resolve(options.signal); return response.promise; });
  const submission = login.exchange();
  const signal = await entered.promise;
  expect((await login.exchange()).status).toBe(409);
  expect(await login.status()).toEqual({ status: "pending" });
  expect(await (await post(alias, "stop-proxy", { ...login.proof, codeVerifier: "x".repeat(43) })).json()).toEqual({ success: false });
  expect(signal.aborted).toBe(false);
  expect(await (await post(alias, "stop-proxy", login.proof)).json()).toEqual({ success: true });
  expect(signal.aborted).toBe(true);
  response.resolve(Response.json(grant));
  expect((await submission).ok).toBe(false);
  expect((await login.exchange()).status).toBe(409);
  expect(await login.status()).toEqual({ status: "unknown" });
  expect(upstream).toHaveBeenCalledOnce();
});

it("uses Zed's negotiated native address and key for a hosted paste without a server-side listener", async () => {
  const login = await begin("zed", hosted);
  expect(login.serverSide).toBe(false);
  const params = new URL(login.authUrl).searchParams;
  expect(login.redirectUri).toBe(`http://127.0.0.1:${params.get("native_app_port")}/`);
  const encrypted = publicEncrypt({
    key: Buffer.from(params.get("native_app_public_key"), "base64url"), type: "pkcs1", format: "der",
    padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256",
  }, Buffer.from("synthetic-zed")).toString("base64url");
  const callback = `${login.redirectUri}?user_id=42&access_token=${encrypted}`;
  expect((await login.exchange(callback.replace("127.0.0.1", "localhost"))).status).toBe(400);
  const result = await (await login.exchange(callback)).json();
  expect(result.success).toBe(true);
  expect(await login.status()).toEqual({ status: "done", connection: { id: result.connection.id, provider: "zed" } });
  expect((await login.exchange(callback)).status).toBe(409);
});

it.each([
  { ...grant, access_token: jwt({ email: "one@example.test" }), id_token: jwt({ email: "two@example.test" }) },
  { ...grant, access_token: jwt({ email: "one@example.test", "https://api.openai.com/profile": { email: "two@example.test" } }) },
  { ...grant, access_token: jwt({ exp: 1 }) },
  { ...grant, access_token: jwt({ exp: 4_102_444_800 }), expires_in: 1e18 },
  { ...grant, refresh_token: grant.access_token },
])("does not issue a Codex receipt for contradictory or expired grant %#", async payload => {
  const login = await begin("codex");
  upstream.mockResolvedValueOnce(Response.json(payload));
  expect((await login.exchange()).status).toBe(502);
  expect(await login.status()).toEqual({ status: "unknown" });
  expect((await login.exchange()).status).toBe(409);
  expect(upstream).toHaveBeenCalledOnce();
});

it("refuses unsupported credential targeting instead of silently enrolling an unrelated account", async () => {
  expect((await get("antigravity", "authorize", "?target_auth_id=other")).status).toBe(400);
  expect((await get("kimi", "device-code", "?name=other")).status).toBe(400);
  const login = await begin("codex");
  expect((await post("codex", "exchange", { ...login.proof, code: "synthetic", connectionId: "other" })).status).toBe(400);
  expect(await login.status()).toEqual({ status: "pending" });
  expect(upstream).not.toHaveBeenCalled();
});
