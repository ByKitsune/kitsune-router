import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { captureExpectedDiagnostics } from "../helpers/expectedDiagnostics.js";

// Keep the Messages route, executor, account selection, SQLite health and usage
// real. Only the HTTP destination is replaced, and it can only be loopback.
const transport = vi.hoisted(() => vi.fn());
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: transport }));

const fable = "claude-fable-5-2";
const sonnet = "claude-sonnet-5-5";
const lock = `modelLock_${fable}`;
const epoch = Date.parse("2026-12-19T12:00:00Z");
const extra = { type: "invalid_request_error", message: "You're out of extra usage." };
const secrets = /synthetic-oauth-|(?:first|second|private)@example\.test|sensitive-example|private-debug/;
const globals = ["_dbAdapter", "_pendingRequests", "_lastErrorProvider", "_statsEmitter", "_pendingTimers", "_recentRing",
  "_connectionMapCache", "_statsEmitTimers", "_requestFailureCounts", Symbol.for("kitsunerouter.db.lifecycle")];
const previous = new Map();
const attempts = [];
const blockedFetch = vi.fn(async () => { throw new Error("Unexpected non-fixture fetch"); });
let root, db, messages, server, diagnostics, failure, first, second;

function reject(status, error, headers = {}, fields = {}) {
  failure = { status, headers, body: { type: "error", error, request_id: "req_fixture", ...fields } };
}

function request(model = fable, signal, provider = "cc") {
  return messages.POST(new Request("http://localhost/v1/messages", {
    method: "POST", signal, headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: `${provider}/${model}`, stream: false, max_tokens: 32, messages: [{ role: "user", content: "fixture" }] }),
  }));
}

function expectRejection(status, lockStatus) {
  diagnostics.expectError(expect.stringContaining(`ERROR ${status} · claude/${fable}`));
  if (lockStatus) diagnostics.expectError(expect.stringContaining(`claude [${lockStatus}]: [${status}]:`));
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "kitsune-claude-quota-"));
  for (const key of globals) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    delete globalThis[key];
  }
  vi.stubEnv("HOME", root);
  vi.stubEnv("DATA_DIR", join(root, "data"));
  vi.stubEnv("LOG_LEVEL", "error");
  vi.stubEnv("REQUIRE_API_KEY", "false");
  vi.stubEnv("ENABLE_REQUEST_LOGS", "false");
  vi.stubEnv("OBSERVABILITY_ENABLED", "false");
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) vi.stubEnv(key, "");
  const nativeFetch = globalThis.fetch;
  vi.stubGlobal("fetch", blockedFetch);
  server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { model } = JSON.parse(Buffer.concat(chunks).toString());
    attempts.push([req.headers.authorization, model]);
    const response = failure;
    failure = null;
    response?.abort?.abort(new Error("caller left"));
    res.writeHead(response?.status || 200, { "content-type": "application/json", ...response?.headers });
    res.end(JSON.stringify(response?.body || { type: "message", id: "msg_fixture", role: "assistant", model,
      content: [{ type: "text", text: "OK" }], stop_reason: "end_turn", usage: { input_tokens: 3, output_tokens: 1 } }));
  });
  await new Promise((resolve, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", resolve);
  });
  const fixture = `http://127.0.0.1:${server.address().port}/v1/messages`;
  transport.mockImplementation(async (url, init) => {
    const target = new URL(url);
    if (target.origin !== "https://api.anthropic.com" || target.pathname !== "/v1/messages") throw new Error("Unexpected provider request");
    // Preserve the selected destination's origin on this loopback-only double.
    const result = await nativeFetch(fixture, init);
    Object.defineProperty(result, "url", { value: url });
    return result;
  });
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  db.configureDbLifecycle();
  await db.updateSettings({ requireApiKey: false, quotaAwareSelection: false, fallbackStrategy: "fill-first" });
  messages = await import("@/app/api/v1/messages/route.js");
});

beforeEach(async () => {
  diagnostics = captureExpectedDiagnostics();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(epoch);
  attempts.length = 0;
  failure = null;
  await db.deleteProviderConnectionsByProvider("claude");
  const account = name => db.createProviderConnection({ provider: "claude", authType: "oauth", name: `${name}@example.test`,
    // Keep the credential valid beyond the longest simulated quota hold.
    accessToken: `synthetic-oauth-${name}`, expiresAt: new Date(epoch + 3 * 86_400_000).toISOString() });
  first = await account("first");
  second = await account("second");
});

afterEach(() => {
  vi.useRealTimers();
  const errors = JSON.stringify(diagnostics.error.mock.calls);
  diagnostics.verify();
  expect(errors).not.toMatch(secrets);
  expect(blockedFetch).not.toHaveBeenCalled();
});

afterAll(async () => {
  try {
    await db?.flushUsageQueue({ stop: true });
    await db?.closeDb();
  } finally {
    server?.closeAllConnections();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    for (const timer of Object.values(globalThis._statsEmitTimers || {})) clearTimeout(timer);
    for (const timer of Object.values(globalThis._pendingTimers || {})) clearTimeout(timer);
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("Claude subscription limits through the public Messages route", () => {
  const at = seconds => String(epoch / 1000 + seconds);
  const rateDenied = { type: "rate_limit_error", message: "Account rate limit reached." };
  const unified = fields => Object.fromEntries(Object.entries({ status: "rejected", ...fields })
    .map(([key, value]) => [`Anthropic-RateLimit-Unified-${key}`, value]));

  it.each([
    ["weekly", { "5h-status": "allowed", "5h-reset": at(18000), "7d-status": "rejected", "7d-reset": at(3600) }, 20, 3600],
    ["both exhausted", { "5h-status": "rejected", "5h-reset": at(120), "7d-status": "rejected", "7d-reset": at(172800) }, 180, 172800],
    ["representative", { "5h-status": "rejected", "representative-claim": "five_hour", reset: at(900) }, 60, 900],
    ["longer explicit delay", { "5h-status": "rejected", "5h-reset": at(120) + "000" }, 23000, 23000],
  ])("holds all models until the last confirmed shared deadline (%s), without probing or exposing windows", async (_name, headers, retry, seconds) => {
    await db.updateProviderConnection(second.id, { isActive: false });
    reject(429, rateDenied, { ...unified(headers), "retry-after": String(retry) });
    expectRejection(429, 429);
    const answer = await request();
    expect(answer.status).toBe(429);
    expect(answer.headers.get("retry-after")).toBe(String(seconds));
    expect(answer.headers.get("anthropic-ratelimit-unified-status")).toBeNull();
    expect((await db.getProviderConnectionById(first.id)).modelLock___all).toBe(new Date(epoch + seconds * 1000).toISOString());
    vi.setSystemTime(epoch + seconds * 1000 - 500);
    expect((await request(sonnet)).status).toBe(429);
    expect(attempts).toHaveLength(1);
    vi.setSystemTime(epoch + seconds * 1000 + 1);
    expect((await request(sonnet)).status).toBe(200);
    expect(attempts.at(-1)).toEqual(["Bearer synthetic-oauth-first", sonnet]);
  });

  it("records a verified shared cooldown but does not try a sibling after a retry veto", async () => {
    reject(429, rateDenied, { ...unified({ "7d-status": "rejected", "7d-reset": at(180) }), "x-should-retry": "false" });
    expectRejection(429);
    diagnostics.expectError(expect.stringContaining(`claude [429]: ${rateDenied.message}`));
    const denied = await request();
    expect(denied.headers.get("x-should-retry")).toBe("false");
    expect((await db.getProviderConnectionById(first.id)).modelLock___all).toBe(new Date(epoch + 180_000).toISOString());
    expect(attempts).toHaveLength(1);
    expect((await request(sonnet)).status).toBe(200);
    expect(attempts.at(-1)).toEqual(["Bearer synthetic-oauth-second", sonnet]);
  });

  it.each([
    ["rejected overage", { "representative-claim": "seven_day_overage_included", "7d-status": "allowed", "7d_oi-status": "rejected",
      "overage-status": "rejected", reset: at(2064000) }, 97273],
    ["unscoped monthly boundary", { "representative-claim": "overage", "overage-status": "rejected", reset: at(2064000) }, null],
    ["unknown", { "5h-status": "allowed", "7d-status": "rejected", "7d-reset": "1, 2" }, null],
    ["contradictory", { status: "allowed", "5h-status": "rejected", "5h-reset": at(1800) }, null],
    ["implausible", { "7d-status": "rejected", "7d-reset": at(2064000) }, null],
    ["expired", { "7d-status": "rejected", "7d-reset": at(-100) }, null],
  ])("does not convert %s into an account-wide hold", async (_name, headers, retry) => {
    reject(429, rateDenied, { ...unified(headers), ...(retry && { "retry-after": String(retry) }) });
    expectRejection(429, 429);
    expect((await request()).status).toBe(200);
    const account = await db.getProviderConnectionById(first.id);
    expect(account.modelLock___all).toBeFalsy();
    expect(account[lock]).toBe(new Date(epoch + (retry || 2) * 1000).toISOString());
    expect((await request(sonnet)).status).toBe(200);
    expect(attempts.at(-1)).toEqual(["Bearer synthetic-oauth-first", sonnet]);
  });

  it("reports a long-context credit requirement once, leaving the account available for smaller requests", async () => {
    reject(429, { type: "rate_limit_error", message: "Extra usage is required for long context requests." }, { "retry-after": "86399" });
    expectRejection(429);
    const response = await request();
    expect(response.status).toBe(429);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(response.headers.get("retry-after")).toBeNull();
    expect((await response.json()).error).toMatchObject({ code: "extra_usage_required" });
    expect(attempts).toEqual([["Bearer synthetic-oauth-first", fable]]);
    expect((await db.getProviderConnectionById(first.id))[lock]).toBeFalsy();
    expect((await request(sonnet)).status).toBe(200);
    expect(attempts.at(-1)).toEqual(["Bearer synthetic-oauth-first", sonnet]);
  });

  it.each([
    [429, { type: "rate_limit_error", message: "This request would exceed your account's rate limit. Please try again later." }, 429, null],
    [429, { type: "rate_limit_error", code: "credits_required", message: "Usage credits are required for this model" }, 429, null],
    [429, { type: "rate_limit_error", code: "out_of_credits", message: "Denied. Bearer sensitive-example; private@example.test", debug: "private-debug" }, 429, "90"],
    [400, { ...extra, message: `${extra.message} Add more at claude.ai/settings/usage and keep going.` }, 503, "90"],
  ])("isolates HTTP %i %j to the rejected account and model until reset", async (status, error, lockStatus, retryAfter) => {
    const expiry = epoch + (retryAfter ? 90_000 : 2000);
    reject(status, error, retryAfter ? { "retry-after": retryAfter } : {});
    expectRejection(status, lockStatus);
    const answer = await request();
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({ content: [{ text: "OK" }] });
    const account = await db.getProviderConnectionById(first.id);
    expect(account).toMatchObject({ [lock]: new Date(expiry).toISOString(), errorCode: lockStatus, backoffLevel: retryAfter ? 0 : 1 });
    expect(account.lastError).not.toMatch(secrets);
    expect(account.modelLock___all).toBeFalsy();
    expect((await db.getProviderConnectionById(second.id))[lock]).toBeFalsy();
    expect((await request(sonnet)).status).toBe(200);
    expect((await request()).status).toBe(200);
    vi.setSystemTime(expiry + 1);
    expect((await request()).status).toBe(200);
    expect(attempts).toEqual([
      ["Bearer synthetic-oauth-first", fable], ["Bearer synthetic-oauth-second", fable],
      ["Bearer synthetic-oauth-first", sonnet], ["Bearer synthetic-oauth-second", fable], ["Bearer synthetic-oauth-first", fable],
    ]);
    expect(await db.getProviderConnectionById(first.id)).toMatchObject({ [lock]: null, testStatus: "active", lastError: null });
  });

  it("returns a safe billing error and backs off exponentially without inventing a provider reset", async () => {
    await db.updateProviderConnection(second.id, { isActive: false });
    for (const [level, delay] of [[1, 2000], [2, 4000]]) {
      reject(400, { ...extra, message: `${extra.message} Add more at claude.ai/admin-settings/usage and keep going.` });
      expectRejection(400, 503);
      const result = await request();
      expect(result.status).toBe(503);
      expect(result.headers.get("retry-after")).toBeNull();
      expect((await result.json()).error).toMatchObject({ message: extra.message, code: "insufficient_credits", request_id: result.headers.get("x-request-id") });
      expect(await db.getProviderConnectionById(first.id)).toMatchObject({ backoffLevel: level, [lock]: new Date(Date.now() + delay).toISOString() });
      vi.setSystemTime(Date.now() + delay);
    }
    expect(attempts).toHaveLength(2);
  });

  it("keeps the precise billing reset on the first error and subsequent locked response", async () => {
    await db.updateProviderConnection(second.id, { isActive: false });
    reject(400, extra, { "retry-after": "80" });
    expectRejection(400, 503);
    for (const remaining of [80, 50]) {
      const result = await request();
      expect(result.status).toBe(503);
      expect(result.headers.get("retry-after")).toBe(String(remaining));
      vi.setSystemTime(Date.now() + 30_000);
    }
    expect(attempts).toHaveLength(1);
  });

  it.each([
    { ...extra, code: "invalid_parameter", param: "messages.0.content" },
    { message: extra.message },
    { ...extra, details: [{ error_code: "oauth_not_allowed_for_organization" }] },
    { ...extra, type: "permission_error" },
    { ...extra, message: `Invalid field: "${extra.message}"` },
    { ...extra, message: `${extra.message} debug: private-debug` },
    { ...extra, message: "Fast mode requires extra usage to be enabled." },
    { ...extra, message: "Bad request" },
  ])("does not rotate, lock or adopt a reset for a validation failure: %j", async error => {
    reject(400, error, { "retry-after": "21600" });
    expectRejection(400);
    const result = await request();
    expect(result.status).toBe(400);
    expect(result.headers.get("retry-after")).toBeNull();
    if (error.param) expect((await result.json()).error).toMatchObject({ code: error.code, param: error.param });
    expect(attempts).toHaveLength(1);
    expect((await db.getProviderConnectionById(first.id))[lock]).toBeFalsy();
  });

  it("does not replay incurred work even with an exact matching message", async () => {
    reject(400, extra, { "retry-after": "60" }, { usage: { input_tokens: 17, output_tokens: 4, cost: 0.125 } });
    expectRejection(400);
    expect((await request()).status).toBe(400);
    expect(attempts).toHaveLength(1);
    await db.flushUsageQueue();
    const rows = (await db.getUsageHistory()).filter(row => row.connectionId === first.id);
    expect(rows).toEqual([expect.objectContaining({ status: "error", tokens: expect.objectContaining({ prompt_tokens: 17, completion_tokens: 4, cost: 0.125 }) })]);
  });

  it("keeps an upstream no-retry decision terminal", async () => {
    reject(400, extra, { "x-should-retry": "false" });
    expectRejection(400);
    const result = await request();
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect(attempts).toHaveLength(1);
    expect((await db.getProviderConnectionById(first.id))[lock]).toBeFalsy();
  });

  it.each([
    "Third-party apps now draw from your extra usage, not your plan limits. Add more at claude.ai/settings/usage and keep going.",
    "Third-party apps now draw from extra usage, not plan limits. Ask your workspace admin to add more and keep going.",
  ])("stops a third-party policy notice without changing either account: %s", async message => {
    reject(400, { type: "invalid_request_error", message }, { "retry-after": "3600" });
    const result = await request();
    expect(result.status).toBe(403);
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect(result.headers.get("retry-after")).toBeNull();
    expect((await result.json()).error).toMatchObject({ code: "upstream_request_refused", message: "The upstream provider refused this request." });
    expect(attempts).toEqual([["Bearer synthetic-oauth-first", fable]]);
    for (const account of [first, second]) {
      const current = await db.getProviderConnectionById(account.id);
      expect(current.isActive).toBe(true);
      expect(current.testStatus).toBe(account.testStatus);
      expect(current[lock] || current.modelLock___all || current.claudeAccessFailure || current.lastError).toBeFalsy();
    }
  });

  it("honors a Claude organization denial rather than using a sibling account", async () => {
    reject(403, { ...extra, type: "permission_error", code: "oauth_org_not_allowed" }, { "retry-after": "90" });
    const result = await request();
    expect(result.status).toBe(403);
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect((await result.json()).error.code).toBe("upstream_oauth_access_denied");
    expect(attempts).toHaveLength(1);
    expect(await db.getProviderConnectionById(first.id)).toMatchObject({ testStatus: "restricted", isActive: false });
  });

  it("stops on caller cancellation before a rejection can affect health", async () => {
    reject(400, extra);
    failure.abort = new AbortController();
    expect((await request(fable, failure.abort.signal)).status).toBe(499);
    expect(attempts).toHaveLength(1);
    expect((await db.getProviderConnectionById(first.id))[lock]).toBeFalsy();
  });

  it("does not apply the subscription rule to the public Anthropic API", async () => {
    const api = await db.createProviderConnection({ provider: "anthropic", name: "public", authType: "apikey", apiKey: "synthetic-api-key" });
    reject(400, extra, { "retry-after": "60" });
    diagnostics.expectError(expect.stringContaining(`ERROR 400 · anthropic/${fable}`));
    const result = await request(fable, undefined, "anthropic");
    expect(result.status).toBe(400);
    expect(result.headers.get("retry-after")).toBeNull();
    expect((await db.getProviderConnectionById(api.id))[lock]).toBeFalsy();
  });
});
