import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetch as localFetch } from "undici/index.js";

// Real request handlers, admission, conditional SQLite writes and outbox.
// Redirect the upstream boundary exclusively to this suite's private origin.
const io = vi.hoisted(() => ({ refresh: vi.fn(), calls: [], replies: [], origin: null, logger: vi.fn() }));
vi.mock("open-sse/utils/proxyFetch.js", async () => {
  const { unmarkedManagedRelayDenials } = await import("open-sse/config/managedRelay.js");
  return { proxyAwareFetch: async (url, options) => {
    const target = new URL(url);
    if (!["api.openai.com", "api.x.ai", "generativelanguage.googleapis.com", "openrouter.ai", "api.cloudflare.com", "integrate.api.nvidia.com"].includes(target.hostname)) throw new Error("Unexpected target");
    const response = await localFetch(io.origin + target.pathname, options);
    if (io.unmarkedRelay) unmarkedManagedRelayDenials.add(response);
    if (io.beforeReturn) await io.beforeReturn();
    return response;
  } };
});
vi.mock("open-sse/executors/index.js", () => ({ getExecutor: () => ({ noAuth: false, refreshCredentials: io.refresh }) }));
vi.mock("open-sse/services/tokenRefresh.js", async original => ({ ...await original(), refreshTokenByProvider: io.refresh }));
vi.mock("@/sse/services/tokenRefresh.js", async original => {
  const token = await original();
  return { ...token, checkAndRefreshToken: async (...args) => {
    if (io.proactiveFailure) throw Object.assign(new Error("private grant response"), { providerAccessFailure: io.proactiveFailure });
    return token.checkAndRefreshToken(...args);
  } };
});
vi.mock("@/sse/handlers/mediaKeepalive.js", async original => {
  const { withMediaKeepalive } = await original();
  return { withMediaKeepalive: (pending, options) => withMediaKeepalive(pending, io.slow ? { ...options, headersDelayMs: 0 } : options) };
});
vi.mock("@/lib/usageDb.js", async original => {
  const usage = await original();
  return { ...usage, enqueueRequestUsage: async entry => {
    if (io.outboxFailure) throw new Error("private database file");
    return usage.enqueueRequestUsage(entry);
  } };
});
vi.mock("@/sse/utils/logger.js", async original => ({ ...await original(), error: io.logger, info: io.logger, debug: io.logger, warn: io.logger }));

const globals = ["_dbAdapter", Symbol.for("kitsunerouter.db.lifecycle"), Symbol.for("kitsunerouter.db.importState"),
  Symbol.for("kitsunerouter.accountOutcomes.v1"), Symbol.for("kitsunerouter.videoJobs.v1"), "_pendingRequests", "_lastErrorProvider",
  "_statsEmitter", "_pendingTimers", "_recentRing", "_connectionMapCache", "_statsEmitTimers", "_requestFailureCounts"];
const previous = new Map();
let root, db, driver, server, handleEmbeddings, handleVideoCreate, handleVideoGet;
const denial = { code: "account_suspended", message: "private grant response https://private.invalid/confirm?plt=fixture" };
const model = "grok-imagine-video";
const vector = { data: [{ index: 0, embedding: [0.2, -0.1] }] };
const json = (status, body, headers = {}) => io.replies.push(res => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
});

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "kitsune-embedding-video-"));
  for (const key of globals) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    delete globalThis[key];
  }
  vi.stubEnv("HOME", root);
  vi.stubEnv("DATA_DIR", join(root, "data"));
  vi.stubEnv("REQUIRE_API_KEY", "false");
  vi.stubEnv("ENABLE_REQUEST_LOGS", "false");
  vi.stubEnv("OBSERVABILITY_ENABLED", "false");
  vi.stubGlobal("fetch", () => { throw new Error("Unexpected external request"); });
  server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    io.calls.push({ path: req.url, auth: req.headers.authorization, payload: Buffer.concat(chunks).toString() });
    const reply = io.replies.shift();
    if (!reply) { res.writeHead(500); res.end(); return; }
    reply(res);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  io.origin = `http://127.0.0.1:${server.address().port}`;
  vi.resetModules();
  driver = await import("@/lib/db/driver.js");
  db = await import("@/lib/db/index.js");
  db.configureDbLifecycle();
  ({ handleEmbeddings } = await import("@/sse/handlers/embeddings.js"));
  ({ handleVideoCreate, handleVideoGet } = await import("@/sse/handlers/videoGeneration.js"));
});

beforeEach(async () => {
  await db.flushUsageQueue();
  await db.importDb({ settings: { requireApiKey: false, quotaAwareSelection: false, fallbackStrategy: "fill-first" }, providerConnections: [] });
  io.calls = []; io.replies = []; io.slow = false; io.unmarkedRelay = false;
  io.outboxFailure = false; io.proactiveFailure = null; io.beforeReturn = null;
  io.refresh.mockReset(); io.logger.mockClear();
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await db?.flushUsageQueue({ stop: true });
  await driver?.closeDb();
  for (const timer of Object.values(globalThis._statsEmitTimers || {})) clearTimeout(timer);
  for (const timer of Object.values(globalThis._pendingTimers || {})) clearTimeout(timer);
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
  vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules();
  await rm(root, { recursive: true, force: true });
});

const add = (provider, name = "first") => db.createProviderConnection({
  provider, name, authType: "oauth", testStatus: "active", accessToken: `private-access-${name}`,
  refreshToken: `private-refresh-${name}`, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
});
const post = (path, body, signal) => new Request(`http://localhost/v1/${path}`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
});
const embed = (signal, body = {}) => handleEmbeddings(post("embeddings", {
  model: "openai/text-embedding-3-small", input: "synthetic private input", ...body,
}, signal));
const create = signal => handleVideoCreate(post("videos/generations", {
  model: `xai/${model}`, prompt: "synthetic private input", image: { url: "https://fixture.invalid/input.png" },
}, signal), "generations");
const poll = (id, connectionId) => handleVideoGet(new Request(`http://localhost/v1/videos/${id}`, {
  headers: connectionId ? { "x-connection-id": connectionId } : {},
}), id);
async function history(row) {
  expect((await db.flushUsageQueue()).drained).toBe(true);
  return (await db.getUsageHistory()).filter(entry => entry.connectionId === row.id);
}

for (const [provider, invoke] of [["openai", embed], ["xai", create]]) {
  describe(`${provider} private account boundary`, () => {
    let row;
    beforeEach(async () => {
      row = await add(provider);
      await add(provider, "sibling");
    });

    it.each([200, 403])("records only the classified suspension, preserving the HTTP %i bill", async status => {
      json(status, { error: { ...denial, usage: { total_tokens: 11, cost: 0.125, debug: "private trace" } } }, { "retry-after": "18" });
      const response = await invoke();
      expect(response.status).toBe(403);
      expect(response.headers.get("x-should-retry")).toBe("false");
      expect(response.headers.has("retry-after")).toBe(false);
      const text = await response.text();
      expect(JSON.parse(text).error.code).toBe("upstream_account_restricted");
      expect(text).not.toMatch(/private|account_suspended|providerAccessFailure/);
      expect(JSON.stringify(io.logger.mock.calls)).not.toMatch(/private|confirm\?|plt=|Bearer /);
      const saved = await db.getProviderConnectionById(row.id);
      expect(saved).toMatchObject({ testStatus: "restricted", isActive: false, providerAccessFailure: "account_suspended" });
      expect(saved.lastError).not.toContain("private");
      const entries = await history(row);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ status: "error", cost: null });
      expect(entries[0].tokens).toEqual({ cost: 0.125, total_tokens: 11, token_counts_partial: true,
        ...(provider === "xai" && { video_pricing_unavailable: true }) });
      expect(io.calls).toHaveLength(1); expect(io.refresh).not.toHaveBeenCalled();
    });

    it.each([200, 403])("never persists a challenge page's apparent HTTP %i account verdict or repeats the billed request", async status => {
      json(status, { error: denial, usage: { total_tokens: 5, cost: 0.125 } }, { "cf-mitigated": "challenge", "retry-after": "60" });
      const response = await invoke();
      expect(response.status).toBe(status === 200 ? 502 : status);
      expect(response.headers.get("x-should-retry")).toBe("false");
      expect(response.headers.has("retry-after")).toBe(false);
      expect(await response.text()).not.toMatch(/private|account_suspended|providerAccessFailure/);
      expect(io.calls).toHaveLength(1);
      expect(io.refresh).not.toHaveBeenCalled();
      expect(await db.getProviderConnectionById(row.id)).toMatchObject({ isActive: true, testStatus: "active" });
      expect(await history(row)).toMatchObject([{ status: "error", tokens: { total_tokens: 5, cost: 0.125 } }]);
    });

    it.each(["proactive", "reactive"])('stops on %s grant denial without sending or switching accounts', async mode => {
      if (mode === "proactive") io.proactiveFailure = "credential_revoked";
      else {
        json(401, { error: { code: "access_token_expired" } });
        io.refresh.mockResolvedValue({ error: "unrecoverable_refresh_error", code: "invalid_grant" });
      }
      const response = await invoke();
      expect(response.status).toBe(401);
      expect(response.headers.get("x-should-retry")).toBe("false");
      expect((await response.json()).error.code).toBe("upstream_reauthentication_required");
      expect(io.calls).toHaveLength(mode === "proactive" ? 0 : 1);
      expect(io.refresh).toHaveBeenCalledTimes(mode === "proactive" ? 0 : 1);
      if (mode === "reactive") expect(await db.getProviderConnectionById(row.id)).toMatchObject({ testStatus: "needs_reauth", isActive: false });
    });

    it("binds a refusal after one clean renewal to the committed replacement proof", async () => {
      json(401, { error: "expired" });
      io.refresh.mockResolvedValue({ accessToken: "private-rotated", refreshToken: "private-next" });
      json(403, { error: denial });
      expect((await invoke()).status).toBe(403);
      expect(io.calls.map(entry => entry.auth)).toEqual(["Bearer private-access-first", "Bearer private-rotated"]);
      expect(io.refresh).toHaveBeenCalledOnce();
      expect(await db.getProviderConnectionById(row.id)).toMatchObject({ accessToken: "private-rotated", testStatus: "restricted", isActive: false });
    });

    it("does not apply a late denial to an operator-replaced credential", async () => {
      io.beforeReturn = () => db.updateProviderConnection(row.id, { accessToken: "private-replacement" });
      json(403, { error: denial });
      const response = await invoke();
      expect(response.status).toBe(403);
      expect(io.calls).toHaveLength(1);
      expect(await db.getProviderConnectionById(row.id)).toMatchObject({ accessToken: "private-replacement", testStatus: "active", isActive: true });
    });

    it.each([
      [401, { error: "expired" }, { "x-should-retry": "true, FaLsE" }],
      [401, { error: { code: "access_token_expired", should_retry: false } }],
      [401, { error: "expired", response: { error: { retryable: false } } }],
      [401, { error: "expired", usage: { total_tokens: 8 } }],
      [403, { error: { code: "content_policy_violation", message: "private input" } }],
      [403, { error: { type: "permission_denied", code: "quota_exceeded" } }],
      [429, { error: { code: "content_policy_violation", message: "private input" } }],
      [403, { code: "permission-denied", error: "I'm sorry, I can't help with that request." }],
      [403, { error: { providerAccessFailure: "account_suspended", message: 'Invalid "account_suspended"' } }],
      [403, { error: denial }, { "content-range": "bytes 0-93/4096" }],
      [429, { error: "quota", response: { noReplay: true } }],
      [429, { error: "quota", job_id: "accepted" }],
      [429, { error: "quota", data: [{ embedding: [0.5] }] }],
      [500, { error: "private response" }],
    ])("refuses an unsafe HTTP %i replay without a health write (%#)", async (status, body, headers) => {
      json(status, body, headers);
      const response = await invoke();
      expect(response.status).toBe(status);
      expect(response.headers.get("x-should-retry")).toBe("false");
      expect(await response.text()).not.toMatch(/private|account_suspended|providerAccessFailure/);
      expect(io.calls).toHaveLength(1); expect(io.refresh).not.toHaveBeenCalled();
      expect(await db.getProviderConnectionById(row.id)).toMatchObject({ isActive: true, testStatus: "active" });
    });

    it.each(["relay", "malformed-json", "invalid-utf8"])('does not promote %s evidence to a suspension or retry', async mode => {
      io.unmarkedRelay = mode === "relay";
      io.replies.push(res => {
        res.writeHead(403, { "content-type": "application/json" });
        if (mode === "invalid-utf8") res.write(Buffer.from([0xff]));
        res.end(JSON.stringify({ error: denial }) + (mode === "malformed-json" ? "{" : ""));
      });
      const response = await invoke();
      expect(response.headers.get("x-should-retry")).toBe("false");
      expect(io.calls).toHaveLength(1); expect(io.refresh).not.toHaveBeenCalled();
      expect(await db.getProviderConnectionById(row.id)).toMatchObject({ isActive: true, testStatus: "active" });
    });

    it("does not lose the access verdict or permit replay on outbox rejection", async () => {
      io.outboxFailure = true;
      json(403, { error: denial, usage: { cost: 0.04 } });
      const response = await invoke();
      expect(response.status).toBe(503);
      expect(response.headers.get("x-should-retry")).toBe("false");
      expect((await response.json()).error.code).toBe("usage_acceptance_failed");
      expect(await db.getProviderConnectionById(row.id)).toMatchObject({ isActive: false, testStatus: "restricted" });
      expect(io.calls).toHaveLength(1); expect(io.refresh).not.toHaveBeenCalled();
    });

    it("cancels an open token-expiry rejection before using it as evidence", async () => {
      const seen = Promise.withResolvers();
      const closed = Promise.withResolvers();
      const caller = new AbortController();
      io.replies.push(res => {
        res.on("close", closed.resolve);
        res.writeHead(401, { "content-type": "application/json" });
        res.write('{"error":"expired","usage":{"cost":0.1}}');
        seen.resolve();
      });
      const pending = invoke(caller.signal);
      await seen.promise;
      caller.abort(new Error("private disconnect"));
      const response = await pending;
      expect(response.status).toBe(499);
      expect(response.headers.get("x-should-retry")).toBe("false");
      await closed.promise;
      expect(io.calls).toHaveLength(1); expect(io.refresh).not.toHaveBeenCalled();
      expect(await history(row)).toEqual([]);
      expect(await db.getProviderConnectionById(row.id)).toMatchObject({ testStatus: "active" });
    });

    it("allows a genuine typed quota rejection to select a sibling without renewing the exhausted grant", async () => {
      json(403, { error: { code: "quota_exceeded", message: "Quota exhausted" } }, { "retry-after": "71" });
      json(200, provider === "xai" ? { request_id: "quota-owned" } : vector);
      const response = await invoke();
      expect(response.status).toBe(200);
      expect(io.calls.map(call => call.auth)).toEqual(["Bearer private-access-first", "Bearer private-access-sibling"]);
      expect(io.refresh).not.toHaveBeenCalled();
      expect((await db.getProviderConnectionById(row.id)).errorCode).toBe(429);
    });
  });
}

describe("metered embedding and video outcomes", () => {
  it("dispatches a Workers AI batch to the selected account and records only its measured usage", async () => {
    const row = await db.createProviderConnection({ provider: "cloudflare-ai", name: "embedding", authType: "apikey",
      apiKey: "synthetic-token", providerSpecificData: { accountId: "selected-account" } });
    const model = "@cf/baai/bge-small-en-v1.5";
    const input = ["first", "second"];
    const usage = { prompt_tokens: 6, total_tokens: 6, cost: 0.09 };
    const data = [1, 0].map(index => ({ object: "embedding", index, embedding: Array(384).fill(index + 0.5) }));
    json(200, { object: "list", data, usage, model });
    const response = await embed(undefined, { model: `cf/${model}`, input, encoding_format: "base64",
      accountId: "other", baseUrl: "https://other.invalid", dimensions: 384 });
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.usage).toEqual(usage);
    expect(result.data.map(item => Buffer.from(item.embedding, "base64").readFloatLE(0))).toEqual([0.5, 1.5]);
    expect(io.calls).toMatchObject([{ path: "/client/v4/accounts/selected-account/ai/v1/embeddings", auth: "Bearer synthetic-token" }]);
    expect(JSON.parse(io.calls[0].payload)).toEqual({ model, input });
    expect(await history(row)).toMatchObject([{ status: "success", provider: "cloudflare-ai", model,
      tokens: { ...usage, completion_tokens: 0 } }]);
  });

  it("routes the discovered self-prefixed NIM embedding ID and never spends a request on its retired predecessor", async () => {
    const row = await db.createProviderConnection({ provider: "nvidia", name: "embedding", authType: "apikey", apiKey: "synthetic-token" });
    const model = "nvidia/nemotron-3.5-embed-8b";
    const payload = { input: "search", input_type: "query", dimensions: 2 };
    json(200, { ...vector, usage: { prompt_tokens: 3, total_tokens: 3 } });
    expect((await embed(undefined, { model: `nvidia/${model}`, ...payload })).status).toBe(200);
    expect((await embed(undefined, { model: "nvidia/nvidia/nv-embedqa-e5-v5", ...payload })).status).toBe(410);
    expect(io.calls).toHaveLength(1);
    expect(io.calls[0].path).toBe("/v1/embeddings");
    expect(JSON.parse(io.calls[0].payload)).toEqual({ model, ...payload, encoding_format: "float" });
    expect(await history(row)).toMatchObject([{ status: "success", provider: "nvidia", model }]);
  });

  it("specifies query mode for an asymmetric dashboard probe but not for another provider's same-named model", async () => {
    const { pingModelByKind } = await import("@/app/api/models/test/ping.js");
    const id = "nvidia/nemotron-3.5-embed-8b";
    for (const provider of ["nvidia", "openrouter"]) {
      const row = await db.createProviderConnection({ provider, name: provider, authType: "apikey", apiKey: "synthetic-token" });
      json(200, { data: [{ index: 0, embedding: Array(4096).fill(0.125) }] });
      const result = await pingModelByKind(`${provider}/${id}`, "embedding", undefined, { requiredConnectionId: row.id });
      expect(result).toMatchObject({ ok: true, status: 200 });
    }
    expect(io.calls.map(call => JSON.parse(call.payload).input_type)).toEqual(["query", undefined]);
  });

  it("rejects malformed embedding controls before any account renewal or dispatch", async () => {
    await add("openai");
    io.proactiveFailure = "credential_revoked";
    const response = await embed(undefined, { dimensions: 0 });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatchObject({ code: "invalid_parameter", param: "dimensions" });
    expect(io.calls).toEqual([]);
  });

  it("records a wrong-width vector as a failed bill and an unmetered valid result as unknown, not free", async () => {
    const row = await add("openai");
    await add("openai", "sibling");
    json(200, { ...vector, usage: { prompt_tokens: 6, total_tokens: 6, cost: 0.09 } });
    const rejected = await embed(undefined, { dimensions: 3 });
    expect(rejected.status).toBe(502);
    expect(rejected.headers.get("x-should-retry")).toBe("false");
    json(200, vector);
    expect((await embed()).status).toBe(200);
    expect(io.calls).toHaveLength(2);
    expect(await history(row)).toMatchObject([
      { status: "error", tokens: { prompt_tokens: 6, total_tokens: 6, completion_tokens: 0, cost: 0.09 } },
      { status: "success", cost: null, tokens: { token_counts_missing: true } },
    ]);
    expect(await db.getProviderConnectionById(row.id)).toMatchObject({ isActive: true, testStatus: "active" });
  });

  it("keeps OpenRouter credits and modality counters separate from a dollar quote", async () => {
    const row = await add("openrouter");
    const details = { file_tokens: 2, video_tokens: 3, text_tokens: 1 };
    const usage = { prompt_tokens: 6, total_tokens: 6, cost: 0.25, prompt_tokens_details: details };
    json(200, { ...vector, usage });
    const response = await embed(undefined, { model: "openrouter/nvidia/llama-nemotron-embed-vl-1b-v2:free" });
    expect((await response.json()).usage).toEqual(usage);
    const entries = await history(row);
    expect(entries).toHaveLength(1);
    expect(entries[0].tokens).toMatchObject({ provider_credits_used: 0.25, prompt_tokens: 6, prompt_tokens_details: details });
    expect(entries[0].tokens).not.toHaveProperty("cost");
  });

  it("preserves a nested amount without admitting estimated token counts or retrying an expired grant", async () => {
    const row = await add("openai");
    json(401, { usage: { prompt_tokens: 29, total_tokens: 29, estimated: true },
      error: { code: "access_token_expired", usage: { cost: 0.25 } } });
    expect((await embed()).status).toBe(401);
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.calls).toHaveLength(1);
    const [entry] = await history(row);
    expect(entry).toMatchObject({ status: "error", cost: null });
    expect(entry.tokens).toEqual({ token_counts_missing: true, cost: 0.25 });
  });

  it("does not guess among multiple possible job owners, including an inactive owner", async () => {
    const row = await add("xai");
    const paused = await add("xai", "paused");
    await db.updateProviderConnection(paused.id, { isActive: false });
    const rejected = await poll("unbound-video");
    expect(rejected.status).toBe(409);
    expect(rejected.headers.get("x-should-retry")).toBe("false");
    expect(await rejected.text()).toContain("x-connection-id");
    expect(io.calls).toEqual([]);
    json(200, { status: "pending" });
    expect((await poll("unbound-video", row.id)).status).toBe(200);
    expect((await poll("unbound-video", paused.id)).status).toBe(409);
    expect(io.calls.map(call => call.auth)).toEqual(["Bearer private-access-first"]);
  });

  it("pins a recovered single-account job and keeps its provisional zero from hiding a terminal charge", async () => {
    const row = await add("xai");
    json(200, { status: "pending", usage: { total_tokens: 0, cost_in_usd_ticks: 0 } });
    expect((await poll("recovered-video")).status).toBe(200);
    expect(await history(row)).toEqual([]);
    const sibling = await add("xai", "sibling");
    expect((await poll("recovered-video", sibling.id)).status).toBe(409);
    const invalid = { status: "done", video: {}, usage: { cost_in_usd_ticks: 100_000_000 } };
    json(200, invalid); json(200, invalid);
    for (let i = 0; i < 2; i++) {
      const result = await poll("recovered-video");
      expect(result.status).toBe(502);
      expect(result.headers.get("x-should-retry")).toBe("false");
    }
    expect(io.calls.map(call => call.auth)).toEqual(Array(3).fill("Bearer private-access-first"));
    expect(await history(row)).toMatchObject([{ status: "error", cost: null,
      tokens: { cost: 0.01, cost_in_usd_ticks: 100_000_000, token_counts_missing: true } }]);
  });

  it("deduplicates a completed unmetered video without turning seconds into tokens", async () => {
    const row = await add("xai");
    json(200, { request_id: "stored-file" });
    expect((await create()).status).toBe(200);
    const complete = { status: "done", video: { duration: 5, respect_moderation: true,
      file_output: { file_id: "fixture-file", public_url: null } } };
    json(200, complete); json(200, complete);
    expect(await (await poll("stored-file")).json()).toEqual(complete);
    expect((await poll("stored-file")).status).toBe(200);
    const entries = await history(row);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ status: "success", model, cost: null });
    expect(entries[0].tokens).toEqual({ token_counts_missing: true, video_duration_seconds: 5, video_pricing_unavailable: true });
  });

  it("retains charged zeroes and never applies a text tariff to a video, including after repricing", async () => {
    const { getCurrentUsagePricing } = await import("@/lib/db/repos/currentUsagePricingRepo.js");
    const { repriceUsage, recoverUnpricedUsage } = await import("@/lib/db/repos/usageRepo.js");
    const { calculateCostBreakdown } = await import("open-sse/providers/pricing.js");
    const videoModel = "grok-imagine-video-1.5-lite";
    const row = await add("xai");
    const rate = { input: 2, output: 5 };
    await db.updatePricing({ xai: { [videoModel]: rate } });
    for (const [id, usage] of [
      ["charged", { input_tokens: 0, output_tokens: 0, total_tokens: 0, cost_in_usd_ticks: 3_500_000_000 }],
      ["unpriced", { input_tokens: 20, output_tokens: 3, total_tokens: 23 }],
    ]) {
      json(200, { request_id: id });
      expect((await handleVideoCreate(post("videos/generations", { model: `xai/${videoModel}`, prompt: "motion", duration: 10 }),
        "generations")).status).toBe(200);
      json(200, { status: "done", usage, video: { duration: 6, url: "https://fixture.invalid/video.mp4" } });
      expect((await poll(id)).status).toBe(200);
    }
    const entries = await history(row);
    expect(entries).toMatchObject([
      { cost: null, tokens: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, cost: 0.35, cost_in_usd_ticks: 3_500_000_000,
        video_duration_seconds: 6, video_pricing_unavailable: true } },
      { cost: null, tokens: { prompt_tokens: 20, completion_tokens: 3, total_tokens: 23, video_pricing_unavailable: true } },
    ]);
    for (const entry of entries) expect(calculateCostBreakdown(entry.tokens, rate).totalCost).toBeNull();
    const preview = await getCurrentUsagePricing("all");
    expect(preview.models.find(group => group.model === videoModel)).toMatchObject({
      totalRequests: 2, totalCost: null, costCoverage: { totalCost: { unknownRequests: 2 } },
    });
    await recoverUnpricedUsage();
    await repriceUsage({ mode: "refresh", dryRun: false });
    expect(await history(row)).toEqual(entries);
  });

  it("keeps native Google prompt counts instead of inventing zero or accepting a clipped batch", async () => {
    const row = await add("gemini");
    const input = { model: "gemini/gemini-embedding-2", input: ["first", "second"] };
    const items = [{ values: [0.5] }, { values: [-0.1] }];
    json(200, { embeddings: items, usageMetadata: { promptTokenCount: 12 } });
    json(200, { embeddings: items.slice(0, 1), usageMetadata: { promptTokenCount: 7 } });
    const success = await embed(undefined, input);
    expect(await success.json()).toMatchObject({ data: [{ index: 0, embedding: [0.5] }, { index: 1, embedding: [-0.1] }], usage: { prompt_tokens: 12 } });
    const failed = await embed(undefined, input);
    expect(failed.status).toBe(502);
    expect(failed.headers.get("x-should-retry")).toBe("false");
    expect(io.calls).toHaveLength(2);
    expect((await history(row)).map(({ status, tokens, cost }) => ({ status, tokens, cost }))).toEqual([
      { status: "success", tokens: { prompt_tokens: 12, token_counts_partial: true }, cost: null },
      { status: "error", tokens: { prompt_tokens: 7, token_counts_partial: true }, cost: null },
    ]);
  });

  it("records observed zeros, strips private usage extensions and never invents missing totals", async () => {
    const row = await add("openai");
    json(200, { ...vector, usage: { prompt_tokens: 0, total_tokens: 0, debug: "private upstream field" } });
    const response = await embed();
    expect((await response.json()).usage).toEqual({ prompt_tokens: 0, total_tokens: 0 });
    const entries = await history(row);
    expect(entries[0].tokens).toEqual({ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 });
  });

  it("retains failed-job USD ticks once across polls without changing account health", async () => {
    const row = await add("xai");
    const other = await add("xai", "other");
    json(200, { request_id: "metered-job" });
    const created = await create();
    expect(created.headers.get("x-kitsune-router-connection-id")).toBe(row.id);
    expect(JSON.parse(io.calls[0].payload).image.url).toBe("https://fixture.invalid/input.png");
    expect((await poll("metered-job", other.id)).status).toBe(409);
    const failed = { status: "failed", error: { code: "internal_error", message: "Bearer private-access-first", debug: "private note" },
      usage: { input_tokens: null, output_tokens: null, total_tokens: null, cost_in_usd_ticks: 1_250_000_000, debug: "private trace" } };
    json(200, failed); json(200, failed);
    const polls = await Promise.all([poll("metered-job"), poll("metered-job", row.id)]);
    for (const response of polls) {
      expect(response.headers.get("x-should-retry")).toBe("false");
      const text = await response.text();
      expect(text).not.toContain("private");
      expect(JSON.parse(text).status).toBe("failed");
    }
    expect(io.calls.map(call => call.auth)).toEqual(Array(3).fill("Bearer private-access-first"));
    const entries = await history(row);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ model, endpoint: "/v1/videos/generations", status: "error", cost: null,
      tokens: { token_counts_missing: true, cost: 0.125, cost_in_usd_ticks: 1_250_000_000 } });
    expect(JSON.stringify(entries)).not.toMatch(/metered-job|private/);
    expect(await db.getProviderConnectionById(row.id)).toMatchObject({ isActive: true, testStatus: "active" });
  });

  it("preserves job identity across a slow response, checks returned IDs, and records terminal counters once", async () => {
    const row = await add("xai");
    io.slow = true;
    const send = Promise.withResolvers();
    io.replies.push(res => { void send.promise.then(() => res.end('{"request_id":"slow-job"}')); });
    const response = await create();
    expect(response.headers.get("x-should-retry")).toBe("false");
    send.resolve();
    expect(await response.json()).toEqual({ request_id: "slow-job" });
    json(200, { request_id: "different", status: "done", video: { url: "https://wrong.invalid/" } });
    expect((await poll("slow-job")).status).toBe(502);
    const terminal = { status: "done", video: { url: "https://fixture.invalid/out.mp4" }, usage: {
      input_tokens: 3, output_tokens: 8, total_tokens: 11, cost_in_usd_ticks: 100_000_000,
      input_tokens_details: { image_tokens: 2, text_tokens: 1, cached_tokens: 1 },
    } };
    json(200, terminal); json(200, terminal);
    expect(await (await poll("slow-job")).json()).toEqual(terminal);
    expect(await (await poll("slow-job")).json()).toEqual(terminal);
    const entries = await history(row);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ model, status: "success", tokens: { prompt_tokens: 3, completion_tokens: 8, total_tokens: 11,
      input_tokens_details: { image_tokens: 2, text_tokens: 1, cached_tokens: 1 }, cost: 0.01 } });
  });

  it("delivers one sanitized late access failure with its original status and cost", async () => {
    const row = await add("xai");
    io.slow = true;
    const send = Promise.withResolvers();
    io.replies.push(res => { void send.promise.then(() => {
      res.writeHead(403); res.end(JSON.stringify({ error: denial, usage: { cost_in_usd_ticks: 600_000_000 } }));
    }); });
    const response = await create();
    expect(response.status).toBe(200);
    expect(response.headers.get("x-should-retry")).toBe("false");
    send.resolve();
    const text = await response.text();
    expect(text).not.toContain("private");
    expect(JSON.parse(text).error).toMatchObject({ status: 403, code: "upstream_account_restricted" });
    expect(await db.getProviderConnectionById(row.id)).toMatchObject({ testStatus: "restricted" });
    expect(await history(row)).toMatchObject([{ status: "error", tokens: { cost: 0.06, token_counts_missing: true } }]);
  });

  it("aborts the actual in-flight request when the slow keepalive reader leaves", async () => {
    const row = await add("xai");
    io.slow = true;
    const sent = Promise.withResolvers();
    const disconnected = Promise.withResolvers();
    io.replies.push(res => {
      res.on("close", disconnected.resolve);
      res.writeHead(401);
      res.write('{"error":"expired"}');
      sent.resolve();
    });
    const response = await create();
    await sent.promise;
    const reader = response.body.getReader();
    await reader.read();
    await reader.cancel(new Error("private disconnect"));
    await disconnected.promise;
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.calls).toHaveLength(1);
    expect(await db.getProviderConnectionById(row.id)).toMatchObject({ testStatus: "active" });
  });
});
