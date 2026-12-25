import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));

let directory, adapter, driver, health, connections;

beforeEach(async () => {
  for (const key of ["_dbAdapter", "_pendingRequests", "_pendingTimers", "_statsEmitter", "_statsEmitTimers",
    "_connectionMapCache", "_lastErrorProvider", "_requestFailureCounts", Symbol.for("kitsunerouter.db.importState"),
    Symbol.for("kitsunerouter.accountLoad.v1"), Symbol.for("kitsunerouter.accountOutcomes.v1")]) {
    vi.stubGlobal(key, undefined);
  }
  directory = await mkdtemp(join(tmpdir(), "kitsune-health-"));
  vi.stubEnv("HOME", directory);
  vi.stubEnv("DATA_DIR", directory);
  vi.resetModules();
  driver = await import("@/lib/db/driver.js");
  adapter = await driver.getAdapter();
  health = await import("@/app/api/health/route.js");
  connections = await import("@/lib/db/repos/connectionsRepo.js");
});

afterEach(async () => {
  vi.restoreAllMocks();
  await driver?.closeDb();
  for (const timer of Object.values(globalThis._statsEmitTimers || {})) clearTimeout(timer);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
  await rm(directory, { recursive: true, force: true });
});

describe("public readiness summary", () => {
  it("returns the existing health shape, reads no runtime rows and recalculates expiry on a warm summary", async () => {
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    const first = await connections.createProviderConnection({
      provider: "health-fixture", authType: "apikey", name: "First fixture", apiKey: "private-fixture-key",
      testStatus: "needs_reauth",
    });
    await connections.updateProviderConnection(first.id, {
      "modelLock___all": new Date(now + 250).toISOString(),
      "modelLock_specific-model": now + 1000,
      "modelLock_invalid": "invalid",
    });
    await connections.createProviderConnection({
      provider: "health-fixture", authType: "apikey", name: "Second fixture", isActive: false,
    });
    const reads = vi.spyOn(adapter, "all");

    const response = await health.GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body).toMatchObject({
      ok: true, status: "ready", checks: { database: true, accounts: 2 }, accounts: { locked: 1, needsReauth: 1 },
    });
    expect(JSON.stringify(body)).not.toMatch(/private-fixture-key|health-fixture|First fixture/);
    expect(reads.mock.calls.filter(([sql]) => sql.includes("FROM providerConnections"))).toEqual([
      ["SELECT data FROM providerConnections"],
    ]);

    await connections.updateProviderConnection(first.id, { lastUsedAt: new Date(now).toISOString(), consecutiveUseCount: 2 });
    reads.mockClear();
    vi.mocked(Date.now).mockReturnValue(now + 1000);
    expect((await (await health.GET()).json()).accounts).toEqual({ locked: 0, needsReauth: 1 });
    expect(reads.mock.calls.map(([sql]) => sql)).toEqual([expect.stringContaining("FROM _meta")]);

    // Neither lock expiry nor an ordinary success can release a legacy credential hold.
    await connections.updateProviderConnection(first.id, { testStatus: "active" });
    expect((await (await health.GET()).json()).accounts).toEqual({ locked: 0, needsReauth: 1 });
    await connections.updateProviderConnection(first.id, {
      apiKey: "private-replacement-key", isActive: true, testStatus: "active",
    });
    const recovered = await (await health.GET()).json();
    expect(recovered.accounts).toEqual({ locked: 0, needsReauth: 0 });
    expect(JSON.stringify(recovered)).not.toMatch(/private-replacement-key|health-fixture|First fixture/);
  });

  it("keeps holds distinct from in-flight load and accounts for 96 overlapping JSON and SSE requests by registration", async () => {
    vi.stubEnv("ENABLE_REQUEST_LOGS", "false");
    vi.stubEnv("LOG_LEVEL", "error");
    vi.stubGlobal("fetch", () => { throw new Error("Unexpected external fetch"); });
    const db = await import("@/lib/db/index.js");
    const { proxyAwareFetch } = await import("open-sse/utils/proxyFetch.js");
    const { POST } = await import("@/app/api/v1/chat/completions/route.js");
    const clients = ["left", "right"].map(id => ({ id, key: `same-mask-${id}`, name: "Shared label" }));
    const account = id => ({ id, provider: "openai", name: "Shared label", authType: "apikey", apiKey: `fixture-${id}`, testStatus: "active" });
    await db.importDb({
      settings: { requireApiKey: true, quotaAwareSelection: false, rtkEnabled: false },
      apiKeys: clients,
      providerConnections: [
        { ...account("locked"), modelLock___all: new Date(Date.now() + 60_000).toISOString() },
        { ...account("held"), testStatus: "needs_reauth" },
        account("a"), account("b"), account("c"),
      ],
    });
    const admitted = Promise.withResolvers();
    const gate = Promise.withResolvers();
    proxyAwareFetch.mockImplementation(async (_url, init) => {
      const { model, stream } = JSON.parse(init.body);
      if (proxyAwareFetch.mock.calls.length === 96) admitted.resolve();
      await gate.promise;
      const message = { role: "assistant", content: "ok" };
      const usage = { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 };
      if (!stream) return Response.json({ model, object: "chat.completion", choices: [{ index: 0, message, finish_reason: "stop" }], usage });
      const frame = data => `data: ${JSON.stringify({ model, object: "chat.completion.chunk", ...data })}\n\n`;
      return new Response(frame({ choices: [{ index: 0, delta: message, finish_reason: "stop" }] })
        + frame({ choices: [], usage }) + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    });
    const pending = Array.from({ length: 96 }, (_, i) => POST(new Request("http://localhost/v1/chat/completions", {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${clients[Math.floor(i / 2) % 2].key}` },
      body: JSON.stringify({ model: "openai/gpt-4o", stream: i % 2 === 1, messages: [{ role: "user", content: "fixture" }] }),
    })));
    try {
      // Any early response is a failed admission. Don't rely on a timed upstream delay.
      await Promise.race([admitted.promise, ...pending]);
      expect(proxyAwareFetch).toHaveBeenCalledTimes(96);
      const busy = { "gpt-4o (openai)": 32 };
      expect((await db.getActiveRequests()).pending.byAccount).toEqual({ a: busy, b: busy, c: busy });
      expect(await (await health.GET()).json()).toMatchObject({
        status: "ready", checks: { accounts: 5 }, accounts: { locked: 1, needsReauth: 1 },
      });
      // The 32 older successes on this registration must not undo a newer hold.
      await connections.updateProviderConnection("a", { isActive: false, testStatus: "needs_reauth" });
    } finally {
      gate.resolve();
      await Promise.all(pending.map(async (request, i) => {
        const response = await request;
        const text = await response.text();
        expect(response.status, text).toBe(200);
        if (i % 2) expect(text).toContain("[DONE]");
        else expect(JSON.parse(text).choices[0].message.content).toBe("ok");
      }));
    }
    expect(proxyAwareFetch).toHaveBeenCalledTimes(96);
    expect((await db.getActiveRequests()).pending).toEqual({ byAccount: {}, byModel: {} });
    await db.flushUsageQueue();
    const stats = await db.getUsageStats("all");
    expect(stats).toMatchObject({ totalRequests: 96, totalPromptTokens: 672, totalCompletionTokens: 288 });
    expect(Object.fromEntries(Object.values(stats.byAccount).map(row => [row.connectionId, row.requests]))).toEqual({ a: 32, b: 32, c: 32 });
    expect(Object.fromEntries(Object.values(stats.byApiKey).map(row => [row.keyId, row.requests]))).toEqual({ left: 48, right: 48 });
    expect((await (await health.GET()).json()).accounts).toEqual({ locked: 1, needsReauth: 2 });
  }, 10_000);

  it("returns 503 when SQLite reads fail, including after the summary is warm", async () => {
    expect((await health.GET()).status).toBe(200);
    vi.spyOn(adapter, "all").mockImplementation(() => { throw new Error("unavailable fixture storage"); });
    const response = await health.GET();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      ok: false, status: "degraded", checks: { database: false }, accounts: { locked: 0, needsReauth: 0 },
    });
  });
});
