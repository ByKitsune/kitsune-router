import { beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ list: vi.fn(), check: vi.fn(), auth: vi.fn() }));
vi.mock("@/dashboardGuard", () => ({ isAuthenticated: io.auth, hasValidCliToken: async () => false }));
vi.mock("@/models", () => ({ getProviderConnections: io.list }));
vi.mock("@/app/api/providers/[id]/test/testUtils.js", () => ({ testSingleConnection: io.check }));
import { POST } from "@/app/api/providers/test-batch/route.js";

const rows = [
  ["kiro", "api_key"], ["kimchi", "oauth"], ["gemini", "apikey"], ["codebuddy-intl", "apikey"],
  ["github", "oauth"], ["openai", "apikey"], ["openai-compatible-one", "apikey"], ["anthropic-compatible-two", "apikey"],
].map(([provider, authType], index) => ({ id: String(index), isActive: true, provider, authType, apiKey: "private-proof" }));
const call = (mode, signal, providerId) => POST(new Request("http://local.test/batch", { method: "POST", signal,
  body: JSON.stringify({ mode, providerId }),
}));
beforeEach(() => {
  vi.resetAllMocks();
  io.auth.mockResolvedValue(true);
  io.list.mockResolvedValue([...rows, { ...rows[0], isActive: false, id: "disabled" }]);
  io.check.mockResolvedValue({ valid: true });
});

describe("provider Test All groups (#2680)", () => {
  it.each([
    ["free", [0, 1, 2]], ["oauth", [3, 4]], ["apikey", [5]], ["compatible", [6, 7]], ["provider", [3]],
  ])("selects %s by the dashboard category, retaining actual credential types", async (mode, indexes) => {
    const data = await (await call(mode, null, mode === "provider" ? "codebuddy-intl" : undefined)).json();
    const expected = indexes.map(index => rows[index]);
    expect(data.results.map(row => [row.provider, row.authType])).toEqual(expected.map(row => [row.provider, row.authType]));
    expect(io.check.mock.calls.map(([id]) => id)).toEqual(expected.map(row => row.id));
    expect(JSON.stringify(data)).not.toContain("private-proof");
  });

  it("keeps mixed timeout, cancellation, permission denial and network errors with successful out-of-order siblings", async () => {
    const first = Promise.withResolvers();
    const last = Promise.withResolvers();
    let running = 0;
    let peak = 0;
    io.check.mockImplementation(async id => {
      running++;
      peak = Math.max(peak, running);
      try {
        if (id === "0") await first.promise;
        if (id === "1") throw new DOMException("private-timeout", "TimeoutError");
        if (id === "2") throw new DOMException("private-cancelled", "AbortError");
        if (id === "3") throw new Error("private-network");
        if (id === "5") return { valid: false, error: "Access denied", statusCode: 403 };
        if (id === "7") last.resolve();
        return { valid: true };
      } finally { running--; }
    });
    const request = call("all");
    await last.promise;
    first.resolve();
    const data = await (await request).json();
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(4);
    expect(data.results.map(row => row.connectionId)).toEqual(rows.map(row => row.id));
    expect(data.results.map(row => row.statusCode)).toEqual([null, 504, 504, 502, null, 403, null, null]);
    expect(data.summary).toEqual({ total: 8, passed: 4, failed: 1, inconclusive: 3, skipped: 0 });
    expect(JSON.stringify(data)).not.toContain("private-");
  });

  it("stops admission on caller cancellation, retaining already completed rows", async () => {
    const controller = new AbortController();
    const started = Promise.withResolvers();
    io.check.mockImplementation(async (id, { request }) => {
      if (id === "0") return { valid: true };
      if (id === "4") started.resolve();
      return new Promise((_, reject) => request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true }));
    });
    const pending = call("all", controller.signal);
    await started.promise;
    controller.abort(new Error("private cancel"));
    const response = await pending;
    expect(response.status).toBe(499);
    const data = await response.json();
    expect(data.results.map(row => row.statusCode)).toEqual([null, 499, 499, 499, 499, 499, 499, 499]);
    expect(io.check).toHaveBeenCalledTimes(5);
    expect(data.summary).toEqual({ total: 8, passed: 1, failed: 0, inconclusive: 7, skipped: 0 });
    expect(JSON.stringify(data)).not.toContain("private");
  });

  it("keeps untested, unverifiable and limited metadata out of the pass/fail totals", async () => {
    io.list.mockResolvedValue(rows.slice(0, 6));
    io.check.mockResolvedValueOnce({ valid: true, skipped: true })
      .mockResolvedValueOnce({ valid: false, skipped: true, code: "probe_paused" })
      .mockResolvedValueOnce({ valid: false, inconclusive: true, statusCode: 429 })
      .mockResolvedValueOnce({ valid: false, statusCode: 401 })
      .mockResolvedValueOnce({ valid: true, code: "no_accessible_models" });
    const data = await (await call("all")).json();
    expect(data.summary).toEqual({ total: 6, passed: 1, failed: 1, inconclusive: 2, skipped: 2 });
    expect(data.results[4]).toMatchObject({ valid: true, inconclusive: true, code: "no_accessible_models" });
  });

  it("rejects invalid input before querying account secrets", async () => {
    expect((await call("provider")).status).toBe(400);
    expect((await call("invalid")).status).toBe(400);
    io.auth.mockResolvedValue(false);
    expect((await call("all")).status).toBe(401);
    expect(io.list).not.toHaveBeenCalled();
  });
});
