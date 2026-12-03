import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("@/lib/network/proxyTest", () => ({ testProxyUrl: vi.fn() }));
vi.mock("@/models", async () => import("@/lib/db/repos/proxyPoolsRepo.js"));
import { testProxyUrl } from "@/lib/network/proxyTest";

let repo, route, directory, previousAdapter, listeners;
const events = ["beforeExit", "exit", "SIGINT", "SIGTERM"];

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "kitsune-pool-health-"));
  listeners = new Map(events.map(event => [event, new Set(process.listeners(event))]));
  previousAdapter = global._dbAdapter;
  delete global._dbAdapter;
  vi.stubEnv("DATA_DIR", directory);
  repo = await import("@/lib/db/repos/proxyPoolsRepo.js");
  route = await import("@/app/api/proxy-pools/[id]/test/route.js");
});

afterAll(async () => {
  await global._dbAdapter?.instance?.close();
  if (previousAdapter) global._dbAdapter = previousAdapter;
  else delete global._dbAdapter;
  for (const event of events) for (const listener of process.listeners(event)) {
    if (!listeners.get(event).has(listener)) process.removeListener(event, listener);
  }
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

beforeEach(() => { testProxyUrl.mockReset(); });

function createPool(isActive) {
  return repo.createProxyPool({ name: "test", proxyUrl: "http://localhost:3128", isActive });
}

function check(pool, signal) {
  const request = new Request("http://localhost/test", { method: "POST", signal });
  return route.POST(request, { params: { id: pool.id } });
}

it.each([true, false])("records health and elapsed time independently of routing (enabled=%s)", async enabled => {
  const pool = await createPool(enabled);
  testProxyUrl.mockResolvedValue({ ok: !enabled, status: enabled ? 504 : 204, elapsedMs: 12 });
  expect((await check(pool)).status).toBe(200);
  expect(await repo.getProxyPoolById(pool.id)).toMatchObject({
    testStatus: enabled ? "error" : "active", isActive: enabled, lastTestElapsedMs: 12,
  });
});

it("discards a cancelled diagnostic", async () => {
  const pool = await createPool(true);
  const caller = new AbortController();
  testProxyUrl.mockImplementation(({ signal }) => {
    caller.abort();
    expect(signal.aborted).toBe(true);
    return { ok: false, status: 499 };
  });
  expect((await check(pool, caller.signal)).status).toBe(499);
  expect(await repo.getProxyPoolById(pool.id)).toMatchObject({ testStatus: "unknown", lastTestedAt: null });
});

it("discards observations for a replaced endpoint and clears its old health", async () => {
  const pool = await createPool(true);
  testProxyUrl.mockResolvedValueOnce({ ok: true, status: 204, elapsedMs: 35 });
  await check(pool);
  testProxyUrl.mockImplementationOnce(async () => {
    await repo.updateProxyPool(pool.id, { proxyUrl: "http://localhost:3130" });
    return { ok: true, status: 204, elapsedMs: 10 };
  });
  expect((await check(pool)).status).toBe(409);
  expect(await repo.getProxyPoolById(pool.id)).toMatchObject({
    testStatus: "unknown", lastTestElapsedMs: null, lastTestedAt: null,
  });
});

it("keeps an overlapping completed probe when an older request finishes late", async () => {
  const pool = await createPool(true);
  testProxyUrl.mockImplementationOnce(async () => {
    testProxyUrl.mockResolvedValueOnce({ ok: true, status: 204, elapsedMs: 4 });
    expect((await check(pool)).status).toBe(200);
    return { ok: false, status: 504, elapsedMs: 5000 };
  });
  expect((await check(pool)).status).toBe(409);
  expect(await repo.getProxyPoolById(pool.id)).toMatchObject({ testStatus: "active", lastTestElapsedMs: 4 });
});
