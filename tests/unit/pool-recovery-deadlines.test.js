import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureExpectedDiagnostics } from "../helpers/expectedDiagnostics.js";

// The public routes, executors, selector, conditional writes and SQLite are real.
// No inference or usage lookup can leave this test process.
const io = vi.hoisted(() => ({ send: vi.fn(), usage: vi.fn(), network: vi.fn() }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.send }));
vi.mock("open-sse/services/usage/codex.js", () => ({ getCodexUsage: io.usage }));
vi.mock("open-sse/services/usage/claude.js", () => ({ getClaudeUsage: io.usage }));

const model = "gpt-6.2-sol";
const lock = `modelLock_${model}`;
const claude = "claude-sonnet-5-5";
const now = Date.parse("2026-12-27T10:00:00Z");
const iso = seconds => new Date(now + seconds * 1000).toISOString();
const globals = ["_dbAdapter", "_pendingRequests", "_lastErrorProvider", "_statsEmitter", "_pendingTimers", "_recentRing",
  "_connectionMapCache", "_statsEmitTimers", "_requestFailureCounts", ...["db.lifecycle", "db.importState", "accountLoad.v1",
    "accountOutcomes.v1", "providerSelectors.v1"].map(name => Symbol.for(`kitsunerouter.${name}`))];
const previous = new Map();
let root, db, auth, routes, diagnostics;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "kitsune-pool-deadlines-"));
  for (const key of globals) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    delete globalThis[key];
  }
  vi.stubEnv("HOME", root);
  vi.stubEnv("DATA_DIR", join(root, "data"));
  vi.stubEnv("REQUIRE_API_KEY", "false");
  vi.stubEnv("KITSUNE_OFFICIAL_AGENT_ONLY", "0");
  vi.stubEnv("LOG_LEVEL", "error");
  vi.stubEnv("ENABLE_REQUEST_LOGS", "false");
  vi.stubEnv("OBSERVABILITY_ENABLED", "false");
  vi.stubGlobal("fetch", io.network.mockImplementation(() => { throw new Error("Unexpected network"); }));
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  db.configureDbLifecycle();
  auth = await import("@/sse/services/auth.js");
  routes = {
    responses: (await import("@/app/api/v1/responses/route.js")).POST,
    "chat/completions": (await import("@/app/api/v1/chat/completions/route.js")).POST,
    messages: (await import("@/app/api/v1/messages/route.js")).POST,
  };
});
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  io.send.mockReset().mockImplementation(() => { throw new Error("Unexpected dispatch"); });
  io.usage.mockReset().mockImplementation(() => { throw new Error("Unexpected usage lookup"); });
  await db.importDb({ settings: { requireApiKey: false, quotaAwareSelection: false, fallbackStrategy: "fill-first" }, providerConnections: [] });
  diagnostics = captureExpectedDiagnostics();
});
afterEach(() => {
  vi.useRealTimers();
  diagnostics.verify();
  expect(io.network).not.toHaveBeenCalled();
});
afterAll(async () => {
  try {
    await db?.flushUsageQueue({ stop: true });
    await db?.closeDb();
  } finally {
    for (const timer of Object.values(globalThis._pendingTimers || {})) clearTimeout(timer);
    for (const timer of Object.values(globalThis._statsEmitTimers || {})) clearTimeout(timer);
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
    await rm(root, { recursive: true, force: true });
  }
});

async function add(name, data = {}, provider = "codex") {
  const row = await db.createProviderConnection({ provider, name, authType: "oauth", accessToken: `synthetic-${name}`,
    expiresAt: iso(86400), providerSpecificData: { workspaceId: name } });
  return Object.keys(data).length ? db.updateProviderConnection(row.id, data) : row;
}
const choose = (id = model, options) => auth.getProviderCredentials("codex", null, id, options);
function send(endpoint = "responses", fields = {}, signal) {
  return routes[endpoint](new Request(`http://localhost/v1/${endpoint}`, {
    method: "POST", headers: { "content-type": "application/json" }, signal,
    body: JSON.stringify({ model: `cx/${model}`, stream: false,
      ...(endpoint === "responses" ? { input: "fixture" } : { messages: [{ role: "user", content: "fixture" }] }),
      ...fields }),
  }));
}
function reject(seconds, { provider = "codex", headers, error, veto = false } = {}) {
  const native = provider === "codex";
  const message = native ? "The usage limit has been reached" : "Too many requests";
  const refusal = error || (native ? { type: "usage_limit_reached", message, ...(seconds && { resets_at: now / 1000 + seconds }) }
    : { type: "rate_limit_error", message });
  io.send.mockResolvedValueOnce(Response.json({ error: refusal }, { status: 429, headers: {
    ...(!native && { "retry-after": String(seconds) }), ...(veto && { "x-should-retry": "false" }), ...headers,
  } }));
  diagnostics.expectError(expect.stringContaining(`ERROR 429 · ${provider}/`));
  if (!veto) diagnostics.expectError(expect.stringContaining(`${provider} [429]:`));
}
async function expectUsageLimit(response, seconds, remaining = seconds) {
  expect(response.status).toBe(429);
  const terminal = remaining > 300;
  expect(response.headers.get("retry-after")).toBe(terminal ? null : String(remaining));
  expect(response.headers.get("x-should-retry")).toBe(terminal ? "false" : null);
  const { error } = await response.json();
  expect(error.retryable).toBe(terminal ? false : undefined);
  expect(error).toMatchObject({ type: "usage_limit_reached", resets_at: now / 1000 + seconds,
    resets_in_seconds: remaining, request_id: response.headers.get("x-request-id") });
  expect(JSON.stringify(error)).not.toMatch(/synthetic-|private|workspaceId|codex|provider:/i);
}

describe("the exhaustion turn and the next request describe the same usable pool", () => {
  it.each(["responses", "chat/completions"])("uses an earlier already-cooling account on /v1/%s, not the last upstream reset", async endpoint => {
    await add("first");
    reject(480);
    await expectUsageLimit(await send(endpoint), 480);
    await add("second");
    await add("needs-login", { testStatus: "needs_reauth", [lock]: iso(1), errorCode: 401 });
    await add("held", { testStatus: "restricted", [lock]: iso(2), errorCode: 403 });
    await add("once-active", { isActive: false, [lock]: iso(3), errorCode: 429 });
    await add("other-model", { providerSpecificData: { enabledModels: [`${model}-review`] }, [lock]: iso(4), errorCode: 429 });
    vi.setSystemTime(now + 20_100);
    reject(17100);
    await expectUsageLimit(await send(endpoint, { stream: true }), 480, 460);
    vi.setSystemTime(now + 43_000);
    await expectUsageLimit(await send(endpoint), 480, 437);
    expect(io.send).toHaveBeenCalledTimes(2);
    expect(io.usage).not.toHaveBeenCalled();
  });

  it("retains a confirmed weekly allowance across local witness eviction, then restores the short retry window", async () => {
    const row = await add("weekly");
    const seconds = 506177;
    reject(seconds);
    await expectUsageLimit(await send(), seconds);
    expect((await db.getProviderConnectionById(row.id))[lock]).toBe(iso(seconds));
    // Simulate another worker that can read only the committed SQLite rows.
    globalThis[Symbol.for("kitsunerouter.accountOutcomes.v1")].scopes.clear();
    await expectUsageLimit(await send(), seconds);
    vi.setSystemTime(now + (seconds - 301) * 1000);
    const native = await send("messages", { max_tokens: 32 });
    expect(native.headers.get("x-should-retry")).toBe("false");
    expect(native.headers.get("retry-after")).toBeNull();
    expect((await native.json()).error).toMatchObject({ type: "rate_limit_error", retryable: false, resets_in_seconds: 301 });
    vi.setSystemTime(now + (seconds - 300) * 1000);
    await expectUsageLimit(await send(), seconds, 300);
    expect(io.send).toHaveBeenCalledOnce();
  });

  it("uses the trusted Google quota reason but not a capacity report as proof for a long wait", async () => {
    const gemini = "gemini-4-neon";
    await add("google", { authType: "apikey", apiKey: "fixture" }, "gemini");
    const deny = reason => reject(900, { provider: "gemini", error: { code: 429, status: "RESOURCE_EXHAUSTED",
      message: "Rate limited", details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", domain: "googleapis.com", reason }] } });
    const chat = () => send("chat/completions", { model: "gemini/" + gemini });
    deny("QUOTA_EXHAUSTED");
    await expectUsageLimit(await chat(), 900);
    vi.setSystemTime(now + 901_000);
    deny("MODEL_CAPACITY_EXHAUSTED");
    const transient = await chat();
    expect(transient.headers.get("retry-after")).toBe("900");
    expect(transient.headers.get("x-should-retry")).toBeNull();
    expect((await transient.json()).error).not.toHaveProperty("resets_at");
  });

  it("does not manufacture terminal evidence from long untyped HTTP throttling or a mixed pool", async () => {
    await add("generic");
    reject(0, { headers: { "retry-after": "14400" }, error: { type: "rate_limit_error", message: "Rate limited" } });
    const generic = await send();
    expect(generic.headers.get("retry-after")).toBe("14400");
    expect(generic.headers.get("x-should-retry")).toBeNull();
    await add("confirmed");
    reject(10800);
    const response = await send();
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("10800");
    expect(response.headers.get("x-should-retry")).toBeNull();
    expect((await response.json()).error).not.toHaveProperty("retryable");
  });

  it("does not schedule even an explicit Retry-After on a provider-vetoed quota", async () => {
    const row = await add("disabled-retry");
    reject(0, { headers: { "retry-after": "900" }, veto: true,
      error: { type: "usage_limit_reached", retryable: false, message: "Usage limit reached; retry in 1h." } });
    const response = await send();
    expect(response.status).toBe(429);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(response.headers.get("retry-after")).toBeNull();
    expect((await db.getProviderConnectionById(row.id))[lock]).toBeFalsy();
  });

  it("distinguishes a direct official OpenAI insufficient_quota from duration alone", async () => {
    await add("openai", { authType: "apikey", apiKey: "fixture" }, "openai");
    reject(601, { provider: "openai", error: { type: "insufficient_quota", code: "insufficient_quota", message: "Quota full" } });
    await expectUsageLimit(await send("chat/completions", { model: "openai/gpt-4o" }), 601);
    expect(io.send).toHaveBeenCalledOnce();
  });

  it("retains the first opening when every credential rejects in one round and respects the exact boundary", async () => {
    const first = await add("one");
    const second = await add("two");
    reject(201);
    reject(600);
    await expectUsageLimit(await send(), 201);
    expect((await db.getProviderConnectionById(second.id))[lock]).toBe(iso(600));
    vi.setSystemTime(now + 201_000);
    expect((await choose()).connectionId).toBe(first.id);
    expect(io.send).toHaveBeenCalledTimes(2);
  });

  it("ignores another route's later health diagnosis when reporting a current timed quota", async () => {
    await add("one");
    const first = await choose();
    const second = await choose(`${model}-review`);
    diagnostics.expectError(expect.stringContaining("codex [429]:"));
    diagnostics.expectError(expect.stringContaining("codex [503]:"));
    await auth.markAccountUnavailable(first.connectionId, 429, { code: "usage_limit_reached" }, "codex", model,
      now + 900_000, null, first._healthWriteFence);
    await auth.markAccountUnavailable(second.connectionId, 503, "Server is overloaded", "codex", `${model}-review`,
      now + 90_000, null, second._healthWriteFence);
    expect(await choose(`${model}-fast(high)`)).toMatchObject({ lastErrorCode: 429, retryAfter: iso(900) });
    expect(await choose(`${model}-review(high)`)).toMatchObject({ lastErrorCode: 503, retryAfter: iso(90) });
    await expectUsageLimit(await send(), 900);
    expect(io.send).not.toHaveBeenCalled();
  });

  it("keeps a native Messages countdown consistent for first and cached quota responses", async () => {
    await add("cc-one", {}, "claude");
    await add("cc-two", {}, "claude");
    reject(530, { provider: "claude" });
    reject(810, { provider: "claude" });
    for (let turn = 0; turn < 2; turn++) {
      const response = await send("messages", { model: `cc/${claude}`, max_tokens: 32 });
      expect(response.status).toBe(429);
      expect(response.headers.get("retry-after")).toBe("530");
      const { error } = await response.json();
      expect(error.type).toBe("rate_limit_error");
      expect(error.message.match(/\(retry after 530s\)/g)).toEqual(["(retry after 530s)"]);
      expect(error).not.toHaveProperty("resets_at");
    }
    expect(io.send).toHaveBeenCalledTimes(2);
  });

  it("keeps a mixed quota and capacity pool at 503 and does not copy the last seat's longer wait", async () => {
    await add("capacity", { [lock]: iso(45), errorCode: 503, lastError: "Server overloaded private" });
    await add("available");
    reject(900);
    const response = await send();
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("45");
    const { error } = await response.json();
    expect(error.message).toMatch(/capacity and usage limits/i);
    expect(error).not.toHaveProperty("resets_at");
    expect(io.send).toHaveBeenCalledOnce();
  });

  it("does not schedule a reset from guessed backoff or upgrade a generic throttle to a usage limit", async () => {
    await add("no-hint");
    reject(null);
    const first = await send();
    expect(first.headers.get("retry-after")).toBeNull();
    expect((await first.json()).error).not.toHaveProperty("resets_at");
    const cached = await send();
    expect(cached.status).toBe(429);
    expect((await cached.json()).error).not.toHaveProperty("resets_in_seconds");
    vi.setSystemTime(now + 3000);
    reject(null, { headers: { "retry-after": "75" }, error: { message: "Rate limited", type: "rate_limit_error", resets_at: now / 1000 + 30 } });
    const ordinary = await send();
    expect(ordinary.headers.get("retry-after")).toBe("75");
    const { error } = await ordinary.json();
    expect(error.type).toBe("rate_limit_error");
    expect(error).not.toHaveProperty("resets_at");
  });

  it("leaves a non-retryable reply terminal, with no synthetic reset or sibling dispatch", async () => {
    const account = await add("one");
    await add("two");
    reject(600, { veto: true });
    const response = await send();
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect((await response.json()).error).not.toHaveProperty("resets_at");
    expect((await db.getProviderConnectionById(account.id))[lock]).toBeFalsy();
    expect(io.send).toHaveBeenCalledOnce();
  });

  it("does not turn a charged rejection into a pooled retry or change account health", async () => {
    const row = await add("incurred");
    await add("unused");
    io.send.mockResolvedValueOnce(Response.json({
      error: { type: "usage_limit_reached", message: "Usage limit reached", resets_in_seconds: 300 },
      usage: { input_tokens: 11, output_tokens: 2, total_tokens: 13 },
    }, { status: 429 }));
    diagnostics.expectError(expect.stringContaining("ERROR 429 · codex/"));
    const response = await send();
    expect(response.status).toBe(429);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect((await response.json()).error).not.toHaveProperty("resets_at");
    expect(io.send).toHaveBeenCalledOnce();
    expect((await db.getProviderConnectionById(row.id))[lock]).toBeFalsy();
    await db.flushUsageQueue();
    expect((await db.getUsageHistory()).filter(item => item.connectionId === row.id)).toEqual([
      expect.objectContaining({ tokens: expect.objectContaining({ prompt_tokens: 11, completion_tokens: 2 }) }),
    ]);
  });

  it("does not manufacture a reset for a known model with only disabled or held credentials", async () => {
    await add("disabled", { isActive: false, [lock]: iso(5), errorCode: 429 });
    await add("held", { testStatus: "needs_reauth", [lock]: iso(10), errorCode: 401 });
    const response = await send();
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBeNull();
    expect((await response.json()).error.code).toBe("service_unavailable");
    expect(io.send).not.toHaveBeenCalled();
  });

  it("does not turn an unrelated rejection into a cached pool quota", async () => {
    await add("cooling", { [lock]: iso(45), errorCode: 429 });
    await add("one");
    io.send.mockResolvedValueOnce(Response.json({ error: { code: "invalid_parameter", param: "input", message: "Invalid parameter input" } }, { status: 400 }));
    diagnostics.expectError(expect.stringContaining("ERROR 400 · codex/"));
    const response = await send();
    expect(response.status).toBe(400);
    expect(response.headers.get("retry-after")).toBeNull();
    expect((await response.json()).error).toMatchObject({ code: "invalid_parameter", param: "input" });
  });

  it("does not reattach a typed reset when a manual lock replaces the exact same expiry", async () => {
    const row = await add("replaced");
    reject(301);
    await expectUsageLimit(await send(), 301);
    await db.updateProviderConnection(row.id, { [lock]: iso(301), lastError: "Operator-selected lock" });
    const response = await send();
    expect(response.headers.get("retry-after")).toBe("301");
    expect(response.headers.get("x-should-retry")).toBeNull();
    expect((await response.json()).error).not.toHaveProperty("resets_at");
    expect(io.send).toHaveBeenCalledOnce();
  });

  it("does not borrow another account's reset for an untimed final rejection", async () => {
    await add("explicit");
    await add("unknown");
    reject(900);
    reject(null);
    const response = await send();
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBeNull();
    expect((await response.json()).error).not.toHaveProperty("resets_at");
    expect(io.send).toHaveBeenCalledTimes(2);
  });

  it("honors cancellation while the last rejection is being read", async () => {
    const controller = new AbortController();
    const row = await add("cancelled");
    io.send.mockImplementationOnce(async () => {
      controller.abort(new Error("caller left"));
      return Response.json({ error: { type: "usage_limit_reached", resets_in_seconds: 600 } }, { status: 429 });
    });
    const response = await send("responses", {}, controller.signal);
    expect(response.status).toBe(499);
    expect(response.headers.get("retry-after")).toBeNull();
    expect((await db.getProviderConnectionById(row.id))[lock]).toBeFalsy();
    expect(io.send).toHaveBeenCalledOnce();
  });

  it("does not offer recovery on a seat that cannot deliver the requested speed", async () => {
    await add("restricted-tier", { [lock]: iso(2), errorCode: 429, providerSpecificData: { serviceTierPermissions: { ultrafast: false } } });
    const eligible = await add("allowed-tier", { [lock]: iso(300), errorCode: 429 });
    await db.updateSettings({ providerServiceTier: { codex: { mode: "ultrafast" } } });
    expect((await send()).headers.get("retry-after")).toBe("300");
    expect((await send("responses", { service_tier: "default" })).headers.get("retry-after")).toBe("2");
    await db.updateProviderConnection(eligible.id, { isActive: false });
    const denied = await send();
    expect(denied.status).toBe(400);
    expect((await denied.json()).error).toMatchObject({ code: "unsupported_service_tier", param: "service_tier" });
    expect(denied.headers.get("retry-after")).toBeNull();
    expect(io.send).not.toHaveBeenCalled();
  });
});

describe("HTTP 400 destination and billing counterparts", () => {
  it.each(["kiro", "anthropic"])("lets a configured combo advance past a precise %s rejection", async provider => {
    const id = provider === "kiro" ? "claude-opus-5" : claude;
    const row = await add("first", provider === "kiro" ? {} : { apiKey: "synthetic-api", authType: "apikey" }, provider);
    if (provider === "kiro") await add("same-model", {}, provider);
    await add("next-destination");
    await db.createCombo({ name: "alternate", models: [`${provider}/${id}`, `cx/${model}`] });
    const rejection = provider === "kiro"
      ? { reason: "INVALID_MODEL_ID", message: "Invalid model. Please select a different model to continue." }
      : { type: "error", error: { type: "invalid_request_error", message: "Usage credits too low" } };
    io.send.mockResolvedValueOnce(Response.json(rejection, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ id: "resp_synthetic", object: "response", status: "completed", model,
        output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "alternate accepted" }] }],
        usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 } }));
    diagnostics.expectError(expect.stringContaining(`ERROR 400 · ${provider}/`));
    if (provider === "anthropic") diagnostics.expectError(expect.stringContaining("anthropic [503]:"));
    const response = await send("chat/completions", { model: "alternate" });
    expect(response.status).toBe(200);
    expect((await response.json()).choices[0].message.content).toBe("alternate accepted");
    expect(io.send).toHaveBeenCalledTimes(2);
    expect(io.send.mock.calls[1][0]).toMatch(/\/codex\/responses/);
    const current = await db.getProviderConnectionById(row.id);
    if (provider === "kiro") expect(current[`modelLock_${id}`]).toBeFalsy();
    else expect(Date.parse(current[`modelLock_${id}`])).toBeGreaterThan(now);
  });
});

describe("opt-in recovery never overrides a deadline or reserves a sleeping account", () => {
  const waitKey = "KITSUNE_ROUTER_POOL_WAIT_MS";
  const ceilingKey = "KITSUNE_ROUTER_COMPUTED_COOLDOWN_MAX_MS";
  const original = new Map([waitKey, ceilingKey].map(key => [key, process.env[key]]));
  beforeEach(() => {
    process.env[waitKey] = "1000";
    process.env[ceilingKey] = "1200";
  });
  afterEach(() => {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  function startClock() {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(now);
  }

  it("waits once before dispatch, then reselects the earliest eligible recovered credential", async () => {
    await add("held", { testStatus: "needs_reauth", [lock]: iso(0.01), errorCode: 401 });
    await add("later", { [lock]: iso(1), errorCode: 429 });
    await add("first", { [lock]: iso(0.5), errorCode: 429 });
    startClock();
    io.send.mockResolvedValueOnce(Response.json({ object: "response", id: "resp_recovered", status: "completed", model,
      output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "recovered" }] }],
      usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 } }));
    const pending = send();
    await vi.advanceTimersByTimeAsync(499);
    expect(io.send).not.toHaveBeenCalled();
    expect(await choose()).toMatchObject({ allRateLimited: true, retryAfter: iso(0.5) });
    await vi.advanceTimersByTimeAsync(1);
    const response = await pending;
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("recovered");
    expect(io.send).toHaveBeenCalledOnce();
    expect(new Headers(io.send.mock.calls[0][1].headers).get("authorization")).toBe("Bearer synthetic-first");
  });

  it.each(["disabled", "extended", "import", "abort"])("revalidates after a waiting request is %s", async reason => {
    const account = await add("one", { [lock]: iso(0.8), errorCode: 429 });
    const controller = new AbortController();
    startClock();
    const pending = send("responses", {}, controller.signal);
    await vi.advanceTimersByTimeAsync(400);
    if (reason === "abort") controller.abort();
    if (reason === "disabled") await db.updateProviderConnection(account.id, { isActive: false });
    if (reason === "extended") await db.updateProviderConnection(account.id, { [lock]: iso(1.4) });
    if (reason === "import") await db.importDb({ settings: { requireApiKey: false }, providerConnections: [account] });
    if (reason !== "abort") await vi.advanceTimersByTimeAsync(400);
    const response = await pending;
    expect(response.status).toBe(reason === "abort" ? 499 : reason === "extended" ? 429 : 503);
    if (reason === "import") expect(response.headers.get("x-should-retry")).toBe("false");
    expect(io.send).not.toHaveBeenCalled();
  });

  it("answers immediately instead of consuming an attempt window or retrying after a genuine rejection", async () => {
    const account = await add("no-window", { [lock]: iso(0.8), errorCode: 429 });
    await db.updateSettings({ providerAttemptBudget: { codex: { maxWindowMs: 600 } } });
    startClock();
    expect((await send()).status).toBe(429);
    expect(io.send).not.toHaveBeenCalled();
    await db.updateSettings({ providerAttemptBudget: {} });
    await db.updateProviderConnection(account.id, { [lock]: null });
    reject(1);
    expect((await send()).status).toBe(429);
    expect(io.send).toHaveBeenCalledOnce();
  });

  it("caps a calculated lock, but retains an explicit longer provider reset", async () => {
    const seat = await add("capped");
    reject(null);
    await send();
    expect((await db.getProviderConnectionById(seat.id))[lock]).toBe(iso(1.2));
    vi.setSystemTime(now + 1400);
    reject(80);
    await send();
    expect((await db.getProviderConnectionById(seat.id))[lock]).toBe(iso(80));
  });
});

describe("offline planning uses supplied gates, not live quota probes", () => {
  async function plan(input) {
    const { planCommand } = await import("../../scripts/lib/plan-commands.mjs");
    const path = join(root, "snapshot.json");
    await Bun.write(path, JSON.stringify({ model: `cx/${model}`, nowMs: now, ...input }));
    const { routes: [route] } = await planCommand("plan", [path]);
    expect(io.send).not.toHaveBeenCalled();
    expect(io.usage).not.toHaveBeenCalled();
    return route;
  }

  it("cannot certify a protected Claude credential from an account balance or stale credit settings", async () => {
    const account = { id: "guarded", provider: "claude", authType: "oauth", quotaCaps: { requireExtraUsageOff: true } };
    const input = { model: `cc/${claude}`, connections: [account], settings: { quotaAwareSelection: false } };
    const snapshot = { fetchedAt: now, usage: { quotas: { "weekly (7d)": { total: 100, used: 0 } }, extraUsage: { is_enabled: false } } };
    for (const guarded of [{ ...snapshot, fetchedAt: now - 1 }, { ...snapshot, stale: true },
      { ...snapshot, usage: { ...snapshot.usage, extraUsage: { is_enabled: true } } },
      { ...snapshot, usage: { ...snapshot.usage, extraUsage: { used_credits: 0 } } }]) {
      expect(await plan({ ...input, quotaSnapshots: { guarded } })).toMatchObject({ status: "eligibilityUnavailable", accountOrder: [] });
    }
    expect((await plan({ ...input, quotaSnapshots: { guarded: snapshot } })).connectionId).toBe(account.id);
  });

  it("reports capped eligibility as unknown without a fresh measurement at the simulated instant", async () => {
    const row = { id: "capped", provider: "codex", quotaCaps: { session: 50 }, quotas: { session: { used: 1, total: 100 } } };
    const input = { connections: [row], settings: { quotaAwareSelection: false } };
    const healthy = { fetchedAt: now, quotas: row.quotas };
    for (const observation of [undefined, { ...healthy, fetchedAt: now - 1 }, { ...healthy, stale: true }, { ...healthy, quotas: {} }]) {
      expect(await plan({ ...input, quotaSnapshots: { capped: observation } }))
        .toMatchObject({ status: "eligibilityUnavailable", httpStatus: 503, retryAtMs: null, accountOrder: [] });
    }
    expect(await plan({ ...input, quotaSnapshots: { capped: healthy } })).toMatchObject({ connectionId: "capped" });
    const exhausted = { fetchedAt: now, quotas: {
      session: { used: 70, total: 100, resetAt: now + 30_000 },
      weekly: { used: 100, total: 100, resetAt: now + 90_000 },
    } };
    expect(await plan({ ...input, quotaSnapshots: { capped: exhausted } }))
      .toMatchObject({ status: "blocked", httpStatus: 429, retryAtMs: now + 90_000 });
  });

  it("checks the resolved Antigravity tier for both saved effort and explicit overrides", async () => {
    const base = "gemini-3.8-flash";
    const input = { model: `ag/${base}`, settings: { providerThinking: { antigravity: { mode: "high" } } },
      connections: ["medium", "high"].map(tier => ({
        provider: "antigravity", id: tier, projectId: "fixture", currentTier: { id: "free-tier" },
        providerSpecificData: { enabledModels: [`${base}-${tier}`] },
        [`modelLock_${base}-medium`]: iso(360), errorCode: 429,
      })) };
    expect(await plan(input)).toMatchObject({ accountOrder: ["high"] });
    expect(await plan({ ...input, body: { reasoning_effort: "medium" } }))
      .toMatchObject({ status: "blocked", httpStatus: 429, retryAtMs: now + 360_000 });
  });

  it("does not offer a held, wrong-model or known tier-ineligible connection, even if pinned", async () => {
    const input = { preferredConnectionId: "held", body: { service_tier: "ultrafast" }, connections: [
      { id: "held", provider: "codex", testStatus: "needs_reauth", errorCode: 401 },
      { id: "wrong-model", provider: "codex", providerSpecificData: { enabledModels: [`${model}-review`] } },
      { id: "tier", provider: "codex", providerSpecificData: { serviceTierPermissions: { ultrafast: false } } },
      { id: "ready-later", provider: "codex", rateLimitedUntil: iso(80), [lock]: iso(30), errorCode: 429 },
    ] };
    expect(await plan(input)).toMatchObject({ status: "blocked", httpStatus: 429, retryAtMs: now + 80_000 });
    expect(await plan({ ...input, nowMs: now + 80_000 })).toMatchObject({ accountOrder: ["ready-later"] });
    expect(await plan({ ...input, body: { service_tier: "default" } })).toMatchObject({ accountOrder: ["tier"] });
  });
});

describe("overlapping quota and local gates", () => {
  it("keeps longer matching observations across a local lock and activation cycle without probing a paused seat", async () => {
    const account = await add("previously-measured");
    await db.updateSettings({ quotaAwareSelection: true });
    io.usage.mockResolvedValueOnce({ quotas: { weekly: { remaining: 0, resetAt: iso(800) }, review_weekly: { remaining: 0, resetAt: iso(1400) } } });
    expect(await choose()).toMatchObject({ retryAfter: iso(800), lastErrorCode: 429 });
    await db.updateProviderConnection(account.id, { isActive: false, pausedUntil: iso(15), [lock]: iso(70), errorCode: 429 });
    expect(await choose()).toBeNull();
    await db.updateProviderConnection(account.id, { isActive: true });
    expect(await choose()).toMatchObject({ retryAfter: iso(800), lastErrorCode: 429 });
    await add("next", { modelLock___all: iso(240), [lock]: iso(20), modelLock_unrelated: iso(1900), errorCode: 429 });
    expect(await choose()).toMatchObject({ retryAfter: iso(240), lastErrorCode: 429 });
    expect(io.usage).toHaveBeenCalledOnce();
  });

  it("does not call a pause a quota reset or erase another known recovery when a configured cap cannot be checked", async () => {
    await add("paused", { pausedUntil: iso(90) });
    expect(await choose()).toMatchObject({ lastErrorCode: 503, retryAfter: iso(90) });
    await add("unverified", { quotaCaps: { weekly: 60 } });
    io.usage.mockRejectedValueOnce(new Error("usage unavailable"));
    expect(await choose()).toMatchObject({ lastErrorCode: 503, retryAfter: iso(90) });
    expect(io.usage).toHaveBeenCalledOnce();
    expect(io.send).not.toHaveBeenCalled();
  });

  it("requires a fresh strict observation but keeps advisory lookup failure routable", async () => {
    await db.updateSettings({ quotaAwareSelection: true });
    await add("capped", { quotaCaps: { session: 50 } });
    const advisory = await add("advisory");
    io.usage.mockRejectedValue(new Error("usage unavailable"));
    expect((await choose()).connectionId).toBe(advisory.id);
    await db.updateProviderConnection(advisory.id, { isActive: false });
    expect(await choose()).toMatchObject({ lastErrorCode: 503, retryAfter: null });
    expect(io.send).not.toHaveBeenCalled();
  });

  it("keeps a stable survivor during parallel sticky selections, then returns to the recovered account", async () => {
    await db.updateSettings({ quotaAwareSelection: true, fallbackStrategy: "session-sticky" });
    const rows = await Promise.all(["A", "B", "C", "D"].map(name => add(name)));
    io.usage.mockResolvedValue({ quotas: { session: { remaining: 50, total: 100 } } });
    const sessionKey = "same-conversation";
    const pick = async () => (await choose(model, { sessionKey })).connectionId;
    const primary = await pick();
    vi.setSystemTime(now + 1000);
    expect(await pick()).toBe(primary);
    await db.updateProviderConnection(primary, { [lock]: iso(30), errorCode: 503 });
    const survivor = await pick();
    expect(survivor).not.toBe(primary);
    const other = rows.find(row => row.id !== primary && row.id !== survivor);
    await db.updateProviderConnection(other.id, { pausedUntil: iso(20) });
    expect(new Set(await Promise.all(Array.from({ length: 8 }, pick)))).toEqual(new Set([survivor]));
    const { planCommand } = await import("../../scripts/lib/plan-commands.mjs");
    const file = join(root, "advisory.json");
    await Bun.write(file, JSON.stringify({ model: `cx/${model}`, nowMs: Date.now(), headers: { "Session-Id": sessionKey },
      settings: { fallbackStrategy: "session-sticky" }, connections: [...await db.getProviderConnections()].reverse() }));
    const plan = (await planCommand("plan", [file])).routes[0];
    expect(plan.connectionId).toBe(survivor);
    expect(plan.accountOrder).not.toContain(other.id);
    expect(plan.accountOrder[1]).toBe((await auth.getProviderCredentials("codex", new Set([survivor]), model, { sessionKey })).connectionId);
    vi.setSystemTime(now + 20_000);
    expect(await pick()).toBe(survivor);
    vi.setSystemTime(now + 30_000);
    expect(await pick()).toBe(primary);
  });
});
