import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let directory, adapter, driver, health, connections, previousAdapter;

beforeEach(async () => {
  previousAdapter = Object.getOwnPropertyDescriptor(globalThis, "_dbAdapter");
  delete globalThis._dbAdapter;
  directory = await mkdtemp(join(tmpdir(), "kitsune-health-"));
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
  if (previousAdapter) Object.defineProperty(globalThis, "_dbAdapter", previousAdapter);
  else delete globalThis._dbAdapter;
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

    await connections.updateProviderConnection(first.id, { testStatus: "active" });
    expect((await (await health.GET()).json()).accounts).toEqual({ locked: 0, needsReauth: 0 });
  });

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
