/**
 * Background OAuth token-refresh scheduler.
 *
 * Covers pure selection (selectConnectionsNeedingRefresh) and a fake tick that
 * exercises checkAndRefreshToken dispatch + fail-open per connection.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { isDeepStrictEqual } from "node:util";

const NOW = Date.parse("2026-08-01T12:00:00.000Z");

const diagnosticExpectations = {
  "calls refresh only for due connections and swallows per-connection errors": [
    ["warn", expect.stringMatching(/\[BG_TOKEN_REFRESH\] Connection refresh failed \(swallowed\) \{"id":"due","provider":"grok-cli","error":"Error"\}$/)],
  ],
  "swallows top-level load errors": [
    ["warn", expect.stringMatching(/\[BG_TOKEN_REFRESH\] Tick failed \(swallowed\) \{"error":"Error"\}$/)],
  ],
};

let expectedDiagnostics = [];
let diagnosticCalls = [];
let diagnosticSpies = [];

beforeEach(({ task }) => {
  expectedDiagnostics = diagnosticExpectations[task.name] || [];
  diagnosticCalls = [];
  diagnosticSpies = ["warn","error"].map(method => {
    const original = console[method].bind(console);
    return vi.spyOn(console, method).mockImplementation((...args) => {
      const call = [method, ...args];
      const expected = expectedDiagnostics[diagnosticCalls.length];
      diagnosticCalls.push(call);
      const matches = expected?.length === call.length && expected.every((value, index) =>
        typeof value?.asymmetricMatch === "function" ? value.asymmetricMatch(call[index]) : isDeepStrictEqual(value, call[index]));
      if (!matches) original(...args);
    });
  });
});

afterEach(() => {
  try {
    expect(diagnosticCalls, "console diagnostics must match this case exactly").toEqual(expectedDiagnostics);
  } finally {
    diagnosticSpies.forEach(spy => spy.mockRestore());
  }
});


function conn(overrides = {}) {
  return {
    id: "c1",
    provider: "grok-cli",
    authType: "oauth",
    refreshToken: "rt-1",
    expiresAt: new Date(NOW + 10 * 60 * 1000).toISOString(),
    isActive: true,
    ...overrides,
  };
}

describe("selectConnectionsNeedingRefresh", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
  });

  it("selects oauth grok-cli connection expiring in 10 minutes", async () => {
    const { selectConnectionsNeedingRefresh } = await import(
      "../../src/sse/services/backgroundTokenRefresh.js"
    );
    const list = selectConnectionsNeedingRefresh(
      [conn({ expiresAt: new Date(NOW + 10 * 60 * 1000).toISOString() })],
      NOW
    );
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe("c1");
  });

  it("keeps scanning due grants after an API-key-only provider with imported OAuth fields", async () => {
    const { selectConnectionsNeedingRefresh } = await import("../../src/sse/services/backgroundTokenRefresh.js");
    const due = selectConnectionsNeedingRefresh([
      conn({ id: "unavailable", provider: "openai" }),
      conn({ id: "supported" }),
    ], NOW);
    expect(due.map(connection => connection.id)).toEqual(["supported"]);
  });

  it("skips connection expiring in 2 hours", async () => {
    const { selectConnectionsNeedingRefresh } = await import(
      "../../src/sse/services/backgroundTokenRefresh.js"
    );
    const list = selectConnectionsNeedingRefresh(
      [conn({ expiresAt: new Date(NOW + 2 * 60 * 60 * 1000).toISOString() })],
      NOW
    );
    expect(list).toHaveLength(0);
  });

  it("never selects apikey connections", async () => {
    const { selectConnectionsNeedingRefresh } = await import(
      "../../src/sse/services/backgroundTokenRefresh.js"
    );
    const list = selectConnectionsNeedingRefresh(
      [
        conn({ authType: "apikey", refreshToken: "rt" }),
        conn({ id: "c2", authType: "api_key", refreshToken: "rt" }),
      ],
      NOW
    );
    expect(list).toHaveLength(0);
  });

  it("skips oauth connection without refreshToken", async () => {
    const { selectConnectionsNeedingRefresh } = await import(
      "../../src/sse/services/backgroundTokenRefresh.js"
    );
    const list = selectConnectionsNeedingRefresh(
      [conn({ refreshToken: null }), conn({ id: "c2", refreshToken: undefined })],
      NOW
    );
    expect(list).toHaveLength(0);
  });

  it("selects already-expired oauth connection", async () => {
    const { selectConnectionsNeedingRefresh } = await import(
      "../../src/sse/services/backgroundTokenRefresh.js"
    );
    const list = selectConnectionsNeedingRefresh(
      [conn({ expiresAt: new Date(NOW - 60 * 1000).toISOString() })],
      NOW
    );
    expect(list).toHaveLength(1);
  });
});

describe("runBackgroundTokenRefreshTick", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    vi.resetModules();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("calls refresh only for due connections and swallows per-connection errors", async () => {
    const due = conn({
      id: "due",
      expiresAt: new Date(NOW + 10 * 60 * 1000).toISOString(),
    });
    const notDue = conn({
      id: "not-due",
      expiresAt: new Date(NOW + 2 * 60 * 60 * 1000).toISOString(),
    });
    const apikey = conn({
      id: "key",
      authType: "apikey",
      expiresAt: new Date(NOW + 60 * 1000).toISOString(),
    });

    const refreshConnection = vi.fn(async (c) => {
      if (c.id === "due") throw new Error("credential echo: synthetic-private-refresh-token");
      return c;
    });
    const loadConnections = vi.fn(async () => [due, notDue, apikey]);

    const { runBackgroundTokenRefreshTick } = await import(
      "../../src/sse/services/backgroundTokenRefresh.js"
    );

    await expect(
      runBackgroundTokenRefreshTick({ loadConnections, refreshConnection })
    ).resolves.toBeUndefined();

    expect(loadConnections).toHaveBeenCalledTimes(1);
    expect(refreshConnection).toHaveBeenCalledTimes(1);
    expect(refreshConnection.mock.calls[0][0].id).toBe("due");
  });

  it("does not call refresh when nothing is due", async () => {
    const refreshConnection = vi.fn();
    const loadConnections = vi.fn(async () => [
      conn({
        expiresAt: new Date(NOW + 3 * 60 * 60 * 1000).toISOString(),
      }),
    ]);

    const { runBackgroundTokenRefreshTick } = await import(
      "../../src/sse/services/backgroundTokenRefresh.js"
    );

    await runBackgroundTokenRefreshTick({ loadConnections, refreshConnection });

    expect(refreshConnection).not.toHaveBeenCalled();
  });

  it("swallows top-level load errors", async () => {
    const refreshConnection = vi.fn();
    const loadConnections = vi.fn(async () => {
      throw new Error("db down");
    });

    const { runBackgroundTokenRefreshTick } = await import(
      "../../src/sse/services/backgroundTokenRefresh.js"
    );

    await expect(
      runBackgroundTokenRefreshTick({ loadConnections, refreshConnection })
    ).resolves.toBeUndefined();
    expect(refreshConnection).not.toHaveBeenCalled();
  });
});

describe("start/stop guards", () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    const mod = await import("../../src/sse/services/backgroundTokenRefresh.js");
    mod.stopBackgroundTokenRefresh();
    vi.resetModules();
  });

  it("honors DISABLE_BACKGROUND_TOKEN_REFRESH kill-switch", async () => {
    vi.stubEnv("DISABLE_BACKGROUND_TOKEN_REFRESH", "1");
    const { startBackgroundTokenRefresh, stopBackgroundTokenRefresh } = await import(
      "../../src/sse/services/backgroundTokenRefresh.js"
    );
    expect(startBackgroundTokenRefresh()).toBe(false);
    stopBackgroundTokenRefresh();
  });

  it("drains an active credential operation and prevents new ticks", async () => {
    const mod = await import("../../src/sse/services/backgroundTokenRefresh.js");
    let entered;
    let settle;
    const ready = new Promise(resolve => { entered = resolve; });
    const committed = new Promise(resolve => { settle = resolve; });
    let signal;
    const refreshConnection = vi.fn(async (_connection, value) => {
      signal = value;
      entered();
      await committed;
    });
    const tick = mod.runBackgroundTokenRefreshTick({ loadConnections: async () => [conn({ expiresAt: new Date().toISOString() })], refreshConnection });
    await ready;
    let drained = false;
    const stop = mod.stopBackgroundTokenRefresh({ drain: true }).then(() => { drained = true; });
    expect(signal.aborted).toBe(false);
    await Promise.resolve();
    expect(drained).toBe(false);
    settle();
    await Promise.all([tick, stop]);
    await mod.runBackgroundTokenRefreshTick({ loadConnections: async () => [conn()], refreshConnection });
    expect(refreshConnection).toHaveBeenCalledTimes(1);
    expect(mod.startBackgroundTokenRefresh()).toBe(false);
  });

  it("bounds simultaneous renewals and does not start pending grants after shutdown", async () => {
    const mod = await import("../../src/sse/services/backgroundTokenRefresh.js");
    const rows = Array.from({ length: 30 }, (_, i) => conn({ id: `idle-${i}`, expiresAt: new Date().toISOString() }));
    const started = [];
    const hold = Promise.withResolvers();
    const tick = mod.runBackgroundTokenRefreshTick({ loadConnections: async () => rows, refreshConnection: row => {
      started.push(row.id);
      return hold.promise;
    } });
    await new Promise(resolve => setImmediate(resolve));
    expect(started.length).toBeGreaterThan(1);
    expect(started.length).toBeLessThan(rows.length);
    const admitted = started.slice();
    const stop = mod.stopBackgroundTokenRefresh({ drain: true });
    hold.resolve();
    await Promise.all([tick, stop]);
    expect(started).toEqual(admitted);
  });

  it("is idempotent: second start is no-op", async () => {
    vi.stubEnv("DISABLE_BACKGROUND_TOKEN_REFRESH", "");
    const { startBackgroundTokenRefresh, stopBackgroundTokenRefresh } = await import(
      "../../src/sse/services/backgroundTokenRefresh.js"
    );
    const first = startBackgroundTokenRefresh({ intervalMs: 60_000 });
    const second = startBackgroundTokenRefresh({ intervalMs: 60_000 });
    expect(first).toBe(true);
    expect(second).toBe(false);
    stopBackgroundTokenRefresh();
  });
});
