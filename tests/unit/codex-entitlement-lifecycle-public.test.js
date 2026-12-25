import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sanitizeProviderResponse } from "@/shared/utils/sanitizeProviderResponse.js";
import { MODEL_LOCK_ALL } from "open-sse/services/accountFallback.js";

// Import, connection revisions, account selection, error classification, core and
// Codex dispatch stay real. Only unrelated persistence/logging and the HTTP edge
// are replaced; upstream responses come from the local fixture server.
const fixture = vi.hoisted(() => ({
  origin: "", nativeFetch: null, requests: [], usageReads: [], usageAccounts: [], denied: new Set(), exhausted: new Set(),
  quotaLimited: new Set(), sharingLimited: new Set(), recoveryUsage: null, hold: null, holdUsage: null, stream: null,
}));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestDetail: async () => {},
  saveRequestUsage: async () => {}, enqueueRequestUsage: async entry => ({ accepted: true, eventId: entry.eventId }),
}));
vi.mock("@/lib/pxpipe/loader.js", () => ({ getTransform: async () => null }));
vi.mock("@/lib/pxpipe/events.js", () => ({ appendPxpipeEvent() {} }));
vi.mock("@/sse/utils/logger.js", () => ({
  debug() {}, info() {}, warn() {}, error() {}, line() {}, errorLine() {},
  nextTag: () => "", tagForSession: () => "", fmtThink: () => "high", maskKey: () => "offline",
}));
vi.mock("open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {}, logOpenAIRequest() {}, logProviderResponse() {}, logConvertedResponse() {}, logError() {},
}) }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (url, init) => {
    const target = new URL(url);
    if (target.hostname !== "chatgpt.com") throw new Error("Unexpected external fixture destination");
    return fixture.nativeFetch(`${fixture.origin}${target.pathname}${target.search}`, init);
  },
}));

const ASTRA = "gpt-6-astra";
const LUNA = "gpt-6-luna";
const A_OLD = "synthetic-old-account-a";
const A_NEW = "synthetic-new-account-a";
const B = "synthetic-account-b";
const realNow = Date.now;
const globalKeys = [
  Symbol.for("kitsunerouter.db.importState"), Symbol.for("kitsunerouter.db.lifecycle"),
  "_dbAdapter", "_pendingRequests", "_pendingTimers", "_recentRing", "_connectionMapCache", "_statsEmitter", "_statsEmitTimers", "_lastErrorProvider",
];
const shutdownEvents = ["beforeExit", "exit", "SIGINT", "SIGTERM"];
let root;
let previousDataDir;
let previousGlobals;
let previousListeners;
let db;
let auth;
let driver;
let handleChat;
let generation;
let server;
let writeSpy;
let warningSpy;
let errorSpy;
let releases;
let pending;

function connection(id, priority, token) {
  return { id, provider: "codex", authType: "oauth", accessToken: token, isActive: true, priority,
    providerSpecificData: { chatgptAccountId: id } };
}
function payload(token = A_OLD, quotaAwareSelection = false) {
  return { settings: { requireApiKey: false, outboundProxyEnabled: false, quotaAwareSelection, fallbackStrategy: "fill-first" },
    providerConnections: [connection("account-a", 1, token), connection("account-b", 2, B)] };
}
function denial(model) {
  return { error: { message: `The '${model}' model is not supported when using Codex with a ChatGPT account.`, type: "invalid_request_error" } };
}
function answer(model) {
  return { id: "resp_lifecycle_fixture", object: "response", status: "completed", model,
    output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] }],
    usage: { input_tokens: 2, output_tokens: 1, total_tokens: 3 } };
}
function hold(token, status) {
  let entered;
  let release;
  const reached = new Promise(resolve => { entered = resolve; });
  const wait = new Promise(resolve => { release = resolve; });
  fixture.hold = { token, status, entered, wait };
  releases.push(release);
  return { reached, release };
}
function holdRecoveryUsage() {
  let entered;
  let release;
  const reached = new Promise(resolve => { entered = resolve; });
  const wait = new Promise(resolve => { release = resolve; });
  fixture.holdUsage = { entered, wait };
  releases.push(release);
  return { reached, release };
}
function call(model = ASTRA, signal) {
  const operation = handleChat(new Request("http://localhost/v1/chat/completions", {
    method: "POST", headers: { "Content-Type": "application/json" }, signal,
    body: JSON.stringify({ model: `codex/${model}`, stream: false, messages: [{ role: "user", content: "Synthetic lifecycle request" }] }),
  })).then(async response => ({ status: response.status, headers: response.headers, body: await response.json() }));
  pending.push(operation);
  return operation;
}
function resetRecordedTraffic() {
  fixture.requests = [];
  fixture.usageReads = [];
  fixture.usageAccounts = [];
  writeSpy.mockClear();
}
function expectNoAccountWrites() {
  const accountWrites = writeSpy.mock.calls.filter(([sql]) => /^(?:INSERT|UPDATE|DELETE)\b/i.test(sql.trim()) && /\b(?:providerConnections|connectionRuntime)\b/.test(sql));
  expect(accountWrites).toEqual([]);
}
async function seedDenial() {
  expect((await call()).status).toBe(200);
  expect(fixture.requests.map(value => value.token)).toEqual([A_OLD, B]);
  expectNoAccountWrites();
  resetRecordedTraffic();
}

beforeEach(async () => {
  previousDataDir = process.env.DATA_DIR;
  previousGlobals = Object.fromEntries(globalKeys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  previousListeners = new Map(shutdownEvents.map(event => [event, process.rawListeners(event)]));
  root = await mkdtemp(join(tmpdir(), "kitsune-codex-entitlement-lifecycle-"));
  process.env.DATA_DIR = join(root, "data");
  for (const key of globalKeys) delete globalThis[key];
  vi.resetModules();
  warningSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  releases = [];
  pending = [];
  fixture.nativeFetch = globalThis.fetch;
  fixture.requests = [];
  fixture.usageReads = [];
  fixture.usageAccounts = [];
  fixture.denied = new Set([A_OLD]);
  fixture.exhausted = new Set();
  fixture.quotaLimited = new Set();
  fixture.sharingLimited = new Set();
  fixture.recoveryUsage = null;
  fixture.hold = null;
  fixture.holdUsage = null;
  fixture.stream = null;
  server = createServer((request, response) => {
    const serve = async () => {
      const token = String(request.headers.authorization || "").replace(/^Bearer /, "");
      if (request.url.endsWith("/wham/usage")) {
        fixture.usageReads.push(token);
        const account = request.headers["chatgpt-account-id"];
        if (account) fixture.usageAccounts.push(account);
        if (account && fixture.holdUsage) {
          const held = fixture.holdUsage;
          fixture.holdUsage = null;
          held.entered();
          await held.wait;
        }
        const resetAt = Date.now() / 1000 + 3600;
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify(account && fixture.recoveryUsage ? fixture.recoveryUsage : {
          rate_limit: { secondary_window: { used_percent: fixture.exhausted.has(token) ? 100 : 0, reset_at: resetAt } },
        }));
        return;
      }
      if (!request.url.endsWith("/codex/responses")) throw new Error("Unexpected loopback request path");
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      fixture.requests.push({ token, account: request.headers["chatgpt-account-id"], model: body.model });
      if (fixture.stream?.token === token) {
        const frame = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
        const completion = answer(body.model);
        if (fixture.stream.httpBusy) {
          response.writeHead(503, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ error: { message: "Busy" } }));
          return;
        }
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        if (fixture.stream.overloaded) {
          response.end(frame("error", { error: { code: "server_is_overloaded", message: "Busy" } }));
          return;
        }
        response.write(frame("response.created", { response: { ...completion, status: "in_progress", output: [], usage: null } }));
        if (fixture.stream.preAdmission) {
          response.end(frame("response.in_progress", { response: { id: completion.id, status: "in_progress", output: [] } })
            + frame("error", { error: fixture.stream.preAdmission }));
          return;
        }
        if (fixture.stream.error) {
          response.end(frame("response.failed", { response: { id: completion.id, status: "failed", error: fixture.stream.error } }));
          return;
        }
        response.write(frame("response.output_text.delta", { item_id: "msg_fixture", output_index: 0, content_index: 0, delta: "partial" }));
        await fixture.stream.wait;
        response.end(frame("response.completed", { response: completion }));
        return;
      }
      if (fixture.sharingLimited.has(token)) {
        response.writeHead(400, { "Content-Type": "application/json", "Retry-After": "5" });
        response.end(JSON.stringify({ error: { type: "invalid_request_error", code: "subscription_sharing_usage_limit_exceeded",
          message: "Subscription Sharing allowance reached", resets_in_seconds: 120 } }));
        return;
      }
      let status = fixture.denied.has(token) && body.model === ASTRA ? 400 : 200;
      if (fixture.quotaLimited.has(token)) status = 429;
      if (fixture.hold?.token === token) {
        const held = fixture.hold;
        fixture.hold = null;
        held.entered();
        await held.wait;
        status = held.status;
      }
      response.writeHead(status, { "Content-Type": "application/json" });
      const error = { error: { type: "usage_limit_reached", message: "The usage limit has been reached", resets_at: Math.floor(Date.now() / 1000) + 3600 } };
      response.end(JSON.stringify(status === 429 ? error : status === 400 ? denial(body.model) : answer(body.model)));
    };
    serve().catch(error => response.destroy(error));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  fixture.origin = `http://127.0.0.1:${server.address().port}`;
  db = await import("@/lib/db/index.js");
  driver = await import("@/lib/db/driver.js");
  generation = await import("@/lib/db/helpers/importGeneration.js");
  await db.importDb(payload());
  auth = await import("@/sse/services/auth.js");
  auth.clearCodexEntitlementDenials();
  ({ handleChat } = await import("@/sse/handlers/chat.js"));
  writeSpy = vi.spyOn(await driver.getAdapter(), "run");
});

describe("Codex routing limits on loopback", () => {
  it("applies the weekly cap before contacting inference, and readmits on fresh evidence", async () => {
    fixture.denied.clear();
    fixture.exhausted.add(A_OLD);
    await db.updateProviderConnection("account-a", { quotaCaps: { weekly: 50 } });
    await db.updateProviderConnection("account-b", { isActive: false });
    resetRecordedTraffic();
    const blocked = await call();
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(3000);
    expect(fixture.requests).toEqual([]);
    fixture.exhausted.clear();
    expect((await call()).status).toBe(200);
    expect(fixture.usageAccounts).toEqual(["account-a", "account-a"]);
    expect(fixture.requests.map(row => row.token)).toEqual([A_OLD]);
    expectNoAccountWrites();
  });

  it("routes only the winning response after an explicit empty-handshake credit rejection", async () => {
    fixture.denied.clear();
    fixture.stream = { token: A_OLD, preAdmission: { type: "insufficient_quota", code: "credit_balance_exhausted" } };
    const result = await call();
    expect(result.status).toBe(200);
    expect(result.body.choices[0].message.content).toBe("ok");
    expect(fixture.requests.map(row => row.token)).toEqual([A_OLD, B]);
    expect(errorSpy).toHaveBeenCalledOnce();
    errorSpy.mockClear();
  });

  it("learns the same account-scoped entitlement from an unbound SSE denial as from HTTP 400", async () => {
    fixture.denied.clear();
    fixture.stream = { token: A_OLD, preAdmission: denial(ASTRA).error };
    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(200);
    expect(fixture.requests.map(row => row.token)).toEqual([A_OLD, B, B]);
    expectNoAccountWrites();
  });

  it("persists only the typed account ban without retrying the prompt on a sibling", async () => {
    fixture.denied.clear();
    fixture.stream = { token: A_OLD, preAdmission: { code: "workspace_deactivated", message: "private-internal-note" } };
    const result = await call();
    expect(result.status).toBe(403);
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect(result.body.error.code).toBe("upstream_account_restricted");
    expect(JSON.stringify(result.body)).not.toMatch(/private|workspace_deactivated/);
    expect(fixture.requests.map(row => row.token)).toEqual([A_OLD]);
    expect(await db.getProviderConnectionById("account-a")).toMatchObject({
      isActive: false, testStatus: "restricted", providerAccessFailure: "account_deactivated",
    });
    expect((await db.getProviderConnectionById("account-b")).isActive).toBe(true);
  });

  it("rejects an official-client restriction without retry, rotation or a lasting account ban", async () => {
    fixture.denied.clear();
    fixture.stream = { token: A_OLD, preAdmission: {
      type: "forbidden_error", message: "This account only allows Codex official clients", providerAccessFailure: "account_suspended",
    } };
    const result = await call();
    expect(result.status).toBe(403);
    expect(result.body.error.code).toBe("upstream_request_blocked");
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect(fixture.requests.map(row => row.token)).toEqual([A_OLD]);
    expectNoAccountWrites();
  });

  it("keeps an explicit quota veto terminal on the HTTP route even with a healthy sibling", async () => {
    fixture.denied.clear();
    fixture.stream = { token: A_OLD, preAdmission: {
      type: "usage_limit_reached", retryable: false, headers: { "retry-after": "36000" },
    } };
    const result = await call();
    expect(result.status).toBe(429);
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect(result.headers.get("retry-after")).toBeNull();
    expect(result.body.error.code).toBe("usage_limit_reached");
    expect(fixture.requests.map(row => row.token)).toEqual([A_OLD]);
    expectNoAccountWrites();
  });

  it("preserves a nested sharing-quota code and reset through admission and cross-model locks", async () => {
    fixture.denied.clear();
    fixture.stream = { token: A_OLD, preAdmission: {
      type: "invalid_request_error", code: "subscription_sharing_usage_limit_exceeded",
      headers: { "retry-after-ms": "121000" }, resets_in_seconds: 30,
    } };
    expect((await call()).status).toBe(200);
    const account = await db.getProviderConnectionById("account-a");
    expect(Date.parse(account[MODEL_LOCK_ALL]) - Date.now()).toBeGreaterThan(115_000);
    expect((await call(LUNA)).status).toBe(200);
    expect(fixture.requests.map(row => row.token)).toEqual([A_OLD, B, B]);
    expect(errorSpy).toHaveBeenCalledOnce();
    errorSpy.mockClear();
  });

  it.each(["overloaded", "httpBusy"])("does not replay a Codex pre-admission %s through the outer 5xx loop", async failure => {
    fixture.denied.clear();
    fixture.stream = { token: A_OLD, [failure]: true };
    await db.updateSettings({ providerAttemptBudget: { codex: { maxWindowMs: 1800 } } });
    expect((await call()).status).toBe(200);
    expect(fixture.requests.map(row => row.token)).toEqual([A_OLD, B]);
    errorSpy.mockClear();
  });
});

describe("Codex quota reset recovery (#5914)", () => {
  const lock = `modelLock_${ASTRA}`;
  const evidence = `codexQuotaLock_${ASTRA}`;

  it("cools the affected credential across models for the longer confirmed sharing allowance window", async () => {
    fixture.denied.clear();
    fixture.sharingLimited.add(A_OLD);
    expect((await call()).status).toBe(200);
    expect(fixture.requests.map(value => value.token)).toEqual([A_OLD, B]);
    const account = await db.getProviderConnectionById("account-a");
    expect(Date.parse(account[MODEL_LOCK_ALL]) - Date.now()).toBeGreaterThan(110_000);
    expect(account[lock]).toBeFalsy();
    expect((await call(LUNA)).status).toBe(200);
    expect(fixture.requests.map(value => value.token)).toEqual([A_OLD, B, B]);
    expect(errorSpy).toHaveBeenCalledOnce();
    errorSpy.mockClear();
  });

  it("does not resubmit an accepted generation when its buffered caller receives an upstream failure", async () => {
    fixture.denied.clear();
    fixture.stream = { token: A_OLD, error: { code: "server_is_overloaded", message: "Upstream response failed after creation" } };
    const result = await call();
    expect(result.status).toBeGreaterThanOrEqual(500);
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect(fixture.requests.map(value => value.token)).toEqual([A_OLD]);
  });

  it("reports a late sharing quota from an accepted response without invoking another account", async () => {
    fixture.denied.clear();
    fixture.stream = { token: A_OLD, error: {
      type: "invalid_request_error", code: "subscription_sharing_usage_limit_exceeded",
      message: "Subscription Sharing allowance reached", resets_in_seconds: 120,
    } };
    const result = await call();
    expect(result.status).toBe(429);
    expect(Number(result.headers.get("retry-after"))).toBeGreaterThan(110);
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect(fixture.requests.map(value => value.token)).toEqual([A_OLD]);
    await vi.waitFor(async () => expect((await db.getProviderConnectionById("account-a"))[MODEL_LOCK_ALL]).toBeTruthy());
    expect(errorSpy).toHaveBeenCalledOnce();
    errorSpy.mockClear();
  });

  function quota(overrides = {}) {
    return { allowed: true, limit_reached: false,
      primary_window: { used_percent: 13, reset_at: Math.floor(Date.now() / 1000) + 1780 }, ...overrides };
  }

  async function recordQuotaLock(model = ASTRA) {
    fixture.denied.clear();
    fixture.quotaLimited.add(A_OLD);
    await db.updateProviderConnection("account-b", { isActive: false });
    expect((await call(model)).status).toBe(429);
    const stored = await db.getProviderConnectionById("account-a");
    const key = `modelLock_${model}`;
    expect(stored[`codexQuotaLock_${model}`]).toMatchObject({ key, until: stored[key], accountId: "account-a" });
    expect(sanitizeProviderResponse(stored)).not.toHaveProperty(`codexQuotaLock_${model}`);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    errorSpy.mockClear();
    fixture.quotaLimited.clear();
    await db.updateSettings({ quotaAwareSelection: true });
    resetRecordedTraffic();
    return stored[key];
  }

  function ageLock(offset = 31_000) {
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + offset);
  }

  it("clears only the proved model after an external reset and reuses the same account", async () => {
    await recordQuotaLock();
    ageLock();
    const unrelated = new Date(Date.now() + 3600_000).toISOString();
    const manual = "2099-01-01T00:00:00.000Z";
    await db.updateProviderConnection("account-a", { [`modelLock_${LUNA}`]: unrelated });
    await db.updateProviderConnection("account-b", { isActive: true, [lock]: manual, testStatus: "unavailable" });
    fixture.recoveryUsage = { rate_limit: quota() };

    expect((await call()).status).toBe(200);
    expect(fixture.usageReads).toEqual([A_OLD]);
    expect(fixture.usageAccounts).toEqual(["account-a"]);
    expect(fixture.requests.map(value => value.token)).toEqual([A_OLD]);
    expect(await db.getProviderConnectionById("account-a")).toMatchObject({ [lock]: null, [evidence]: null, [`modelLock_${LUNA}`]: unrelated });
    expect(await db.getProviderConnectionById("account-b")).toMatchObject({ [lock]: manual });
  });

  it.each([
    ["omits explicit permission", () => ({ rate_limit: quota({ allowed: undefined }) })],
    ["exhausts a secondary window", () => ({ rate_limit: quota({ secondary_window: { used_percent: 100, reset_at: Math.floor(Date.now() / 1000) + 3600 } }) })],
    ["identifies a different account", () => ({ account_id: "account-b", rate_limit: quota() })],
    ["reports a spend cap", () => ({ spend_control: { reached: true }, rate_limit: quota() })],
  ])("preserves the lock when usage %s and throttles repeated probes", async (_description, usage) => {
    const expiry = await recordQuotaLock();
    ageLock();
    fixture.recoveryUsage = usage();
    expect((await call()).status).toBe(429);
    expect((await call()).status).toBe(429);
    expect(fixture.usageAccounts).toEqual(["account-a"]);
    expect(fixture.requests).toEqual([]);
    expect(await db.getProviderConnectionById("account-a")).toMatchObject({ [lock]: expiry });
    expectNoAccountWrites();
  });

  it.each([
    [`${ASTRA}-review`, "code_review"],
    ["gpt-5.3-codex-spark", "gpt-5.3-codex-spark"],
  ])("needs explicit family allowance for %s", async (model, family) => {
    const expiry = await recordQuotaLock(model);
    ageLock();
    fixture.recoveryUsage = { rate_limit: quota() };
    expect((await call(model)).status).toBe(429);
    expect(await db.getProviderConnectionById("account-a")).toMatchObject({ [`modelLock_${model}`]: expiry });

    ageLock(62_000);
    fixture.recoveryUsage.additional_rate_limits = [{ limit_name: family, rate_limit: quota() }];
    expect((await call(model)).status).toBe(200);
    expect(fixture.usageAccounts).toEqual(["account-a", "account-a"]);
    expect(await db.getProviderConnectionById("account-a")).toMatchObject({ [`modelLock_${model}`]: null });
  });

  it("keeps an unproved lock that replaces the proved lock during the probe", async () => {
    const expiry = await recordQuotaLock();
    ageLock();
    fixture.recoveryUsage = { rate_limit: quota() };
    const held = holdRecoveryUsage();
    const request = call();
    await held.reached;
    await db.updateProviderConnection("account-a", { [lock]: expiry, lastError: "A later operator lock" });
    held.release();

    expect((await request).status).toBe(429);
    expect(await db.getProviderConnectionById("account-a")).toMatchObject({ [lock]: expiry, [evidence]: null, lastError: "A later operator lock" });
    expect(fixture.requests).toEqual([]);
  });
});

afterEach(async () => {
  try {
    for (const release of releases || []) release();
    await Promise.allSettled(pending || []);
    auth?.clearCodexEntitlementDenials();
    for (const timer of Object.values(globalThis._pendingTimers || {})) clearTimeout(timer);
    for (const timer of Object.values(globalThis._statsEmitTimers || {})) clearTimeout(timer);
    await driver?.closeDb();
    server?.closeAllConnections();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    expect(warningSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    for (const event of shutdownEvents) {
      const existing = [...previousListeners.get(event)];
      for (const listener of process.rawListeners(event)) {
        const index = existing.indexOf(listener);
        if (index === -1) process.removeListener(event, listener);
        else existing.splice(index, 1);
      }
    }
    for (const key of globalKeys) {
      if (previousGlobals[key]) Object.defineProperty(globalThis, key, previousGlobals[key]);
      else delete globalThis[key];
    }
    if (previousDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previousDataDir;
    vi.resetModules();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("Codex entitlement hints across real import and re-authentication", () => {
  it("selects replacement credentials imported under the same ID when a sibling has exhausted quota", async () => {
    await seedDenial();
    const previousGeneration = generation.getDbImportGeneration();
    await db.importDb(payload(A_NEW, true));
    expect(generation.getDbImportGeneration()).toBeGreaterThan(previousGeneration);
    fixture.exhausted.add(B);
    resetRecordedTraffic();
    expect((await call()).status).toBe(200);
    expect(fixture.usageReads).toContain(A_NEW);
    expect(fixture.requests.map(value => value.token)).toEqual([A_NEW]);
    expectNoAccountWrites();
  });

  it("selects newly authenticated credentials without waiting for an import or denial expiry", async () => {
    await seedDenial();
    const previousGeneration = generation.getDbImportGeneration();
    await db.updateProviderConnection("account-a", { accessToken: A_NEW });
    await db.updateSettings({ quotaAwareSelection: true });
    expect(generation.getDbImportGeneration()).toBe(previousGeneration);
    fixture.exhausted.add(B);
    resetRecordedTraffic();
    expect((await call()).status).toBe(200);
    expect(fixture.requests.map(value => value.token)).toEqual([A_NEW]);
    expectNoAccountWrites();
  });

  it("still asks a denied-but-available account when its non-denied sibling is quota-blocked", async () => {
    await seedDenial();
    await db.updateSettings({ quotaAwareSelection: true });
    fixture.exhausted.add(B);
    resetRecordedTraffic();
    const result = await call();
    expect(result.status).toBe(400);
    expect(result.headers.get("retry-after")).toBeNull();
    expect(fixture.requests.map(value => value.token)).toEqual([A_OLD]);
    expectNoAccountWrites();
  });

  it("does not attach an old in-flight denial to credentials that were re-authenticated meanwhile", async () => {
    const held = hold(A_OLD, 400);
    const oldRequest = call();
    await held.reached;
    await db.updateProviderConnection("account-a", { accessToken: A_NEW });
    writeSpy.mockClear();
    held.release();
    expect((await oldRequest).status).toBe(200);
    resetRecordedTraffic();
    expect((await call()).status).toBe(200);
    expect(fixture.requests.map(value => value.token)).toEqual([A_NEW]);
    expectNoAccountWrites();
  });

  it("does not let an old in-flight success clear the replacement credential's newer denial", async () => {
    const held = hold(A_OLD, 200);
    const oldRequest = call();
    await held.reached;
    await db.updateProviderConnection("account-a", { accessToken: A_NEW });
    fixture.denied.add(A_NEW);
    resetRecordedTraffic();
    expect((await call()).status).toBe(200);
    expect(fixture.requests.map(value => value.token)).toEqual([A_NEW, B]);
    held.release();
    expect((await oldRequest).status).toBe(200);
    resetRecordedTraffic();
    expect((await call()).status).toBe(200);
    expect(fixture.requests.map(value => value.token)).toEqual([B]);
    expectNoAccountWrites();
  });

  it("does not clear an imported account's future lock using an old success and expired-lock snapshot", async () => {
    const lockKey = `modelLock_${ASTRA}`;
    const oldLock = new Date(Date.now() - 60_000).toISOString();
    await db.updateProviderConnection("account-a", {
      [lockKey]: oldLock, testStatus: "unavailable", lastError: "expired synthetic quota", errorCode: 429,
    });
    const held = hold(A_OLD, 200);
    const oldRequest = call();
    await held.reached;

    const futureLock = new Date(Date.now() + 3600_000).toISOString();
    const replacement = payload(A_NEW);
    Object.assign(replacement.providerConnections[0], {
      [lockKey]: futureLock, testStatus: "unavailable", lastError: "replacement synthetic quota", errorCode: 429,
    });
    await db.importDb(replacement);
    expect(await db.getProviderConnectionById("account-a")).toMatchObject({
      accessToken: A_NEW, [lockKey]: futureLock, testStatus: "unavailable", lastError: "replacement synthetic quota", errorCode: 429,
    });
    writeSpy.mockClear();

    held.release();
    expect((await oldRequest).status).toBe(200);
    expect(await db.getProviderConnectionById("account-a")).toMatchObject({
      accessToken: A_NEW, [lockKey]: futureLock, testStatus: "unavailable", lastError: "replacement synthetic quota", errorCode: 429,
    });
    expectNoAccountWrites();
  });

  it.each([null, ASTRA, LUNA])("conditionally resets observed health after a genuine stream completes (newer lock: %s)", async newerModel => {
    fixture.denied.clear();
    const oldKey = `modelLock_${ASTRA}`;
    const expired = new Date(Date.now() - 60_000).toISOString();
    await db.updateProviderConnection("account-a", { [oldKey]: expired, testStatus: "unavailable", lastError: "expired synthetic quota", errorCode: 429 });
    const { promise: wait, resolve: release } = Promise.withResolvers();
    fixture.stream = { token: A_OLD, wait };
    releases.push(release);
    const clear = vi.spyOn(auth, "clearAccountError");
    const response = await handleChat(new Request("http://localhost/v1/responses", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: `codex/${ASTRA}`, stream: true, input: "Synthetic stream lifecycle" }),
    }));
    expect(response.status).toBe(200);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let wire = "";
    try {
      while (!wire.includes("partial")) {
        const next = await reader.read();
        expect(next.done).toBe(false);
        wire += decoder.decode(next.value);
      }
      expect(clear).not.toHaveBeenCalled();
      const nextKey = `modelLock_${newerModel}`;
      const future = new Date(Date.now() + 3600_000).toISOString();
      if (newerModel) await db.updateProviderConnection("account-a", { [nextKey]: future });
      resetRecordedTraffic();
      release();
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        wire += decoder.decode(next.value);
      }
      expect(wire).toContain("response.completed");
      await vi.waitFor(() => expect(clear).toHaveBeenCalledOnce());
      expect(await clear.mock.results[0].value).toBe(!newerModel);
      const row = await db.getProviderConnectionById("account-a");
      if (newerModel) {
        expect(row).toMatchObject({ [nextKey]: future, testStatus: "unavailable", lastError: "expired synthetic quota", errorCode: 429 });
        expectNoAccountWrites();
      } else expect(row).toMatchObject({ [oldKey]: null, testStatus: "active", lastError: null });
    } finally {
      release();
      await reader.cancel().catch(() => {});
    }
  });

  it("keeps cancellation terminal without learning a denied hint from the abandoned request", async () => {
    const controller = new AbortController();
    const held = hold(A_OLD, 400);
    const abandoned = call(ASTRA, controller.signal);
    await held.reached;
    controller.abort(new Error("Synthetic caller cancellation"));
    held.release();
    expect((await abandoned).status).toBe(499);
    fixture.denied.clear();
    resetRecordedTraffic();
    expect((await call()).status).toBe(200);
    expect(fixture.requests.map(value => value.token)).toEqual([A_OLD]);
    expectNoAccountWrites();
  });

  it("retains per-model routing and never writes denial state into the real account rows", async () => {
    await seedDenial();
    expect((await call(LUNA)).status).toBe(200);
    expect(fixture.requests.map(value => value.token)).toEqual([A_OLD]);
    const accounts = await db.getProviderConnections({ provider: "codex" });
    for (const account of accounts) {
      expect(Object.keys(account).some(key => key.startsWith("modelLock_"))).toBe(false);
      expect(account.lastError).toBeUndefined();
      expect(account.testStatus).toBeUndefined();
    }
    expectNoAccountWrites();
  });
});
