import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { Database } from "bun:sqlite";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planCommand } from "../../scripts/lib/plan-commands.mjs";
import { TABLES, buildCreateTableSql } from "../../src/lib/db/schema.js";

let dir;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "kitsune-plan-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
async function run(input, command = "plan", ...args) {
  const file = join(dir, "input.json");
  await Bun.write(file, JSON.stringify(input));
  return planCommand(command, [file, ...args]);
}

const secret = "do-not-reflect-this";
const accounts = ["a", "b", "c"].map((id, i) => ({ id, provider: "openai", priority: i + 1, apiKey: secret }));

describe("offline plan", () => {
  it("resolves reserved provider aliases, nested legacy combos and custom nodes", async () => {
    const output = await run({
      body: { model: "dev[1M]", messages: [{ role: "user", content: secret }] },
      nodes: [{ prefix: "cx", id: "other" }, { prefix: "lab", id: "custom" }],
      combos: [{ name: "dev", models: ["nested", "writer", { provider: "ds", model: "deepseek-flash" }] },
        { name: "nested", models: [{ fullModel: "cx/gpt-5.4" }] }],
      aliases: { dev: "openai/wrong", writer: "lab/org/model/v1" },
      settings: { private: secret }, state: { accounts: { a: { extra: secret } } },
    });
    expect(output.routes.map(r => [r.route, r.provider, r.model])).toEqual([
      ["cx/gpt-5.4", "codex", "gpt-5.4"], ["writer", "custom", "org/model/v1"], ["ds/deepseek-flash", "deepseek", "deepseek-flash"],
    ]);
    expect(output.routes.every(r => r.status === "unbound")).toBe(true);
    expect(JSON.stringify(output)).not.toContain(secret);
  });

  it("keeps disabled and locked accounts out, respects load, pins, strict profiles and exclusions", async () => {
    const input = { model: "openai/a", nowMs: 100, inFlight: { a: 3 }, connections: accounts,
      settings: { fallbackStrategy: "least-loaded" } };
    expect((await run(input)).routes[0].connectionId).toBe("b");
    expect((await run({ ...input, preferredConnectionId: "a" })).routes[0].connectionId).toBe("a");
    const filtered = { ...input, connections: [{ ...accounts[0], isActive: false }, { ...accounts[1], modelLock___all: 150 }, accounts[2]] };
    expect((await run(filtered)).routes[0].accountOrder).toEqual(["c"]);
    expect((await run({ ...filtered, excludeConnectionIds: ["c"] })).routes[0]).toMatchObject({ status: "blocked", retryAtMs: 150 });
    const strict = { ...input, configuredProfilesOnly: true, connections: [{ ...accounts[0], models: ["other"] }] };
    expect((await run(strict)).routes[0].status).toBe("noCredentials");
  });

  it("returns reusable rotation state without incrementing it on retries or cancellation", async () => {
    const input = { model: "loop", combos: { loop: ["openai/a", "openai/b"] }, nowMs: 100, connections: accounts,
      settings: { comboStrategy: "round-robin", fallbackStrategy: "round-robin", stickyRoundRobinLimit: 2 } };
    const first = await run(input);
    const second = await run({ ...input, state: first.state });
    const third = await run({ ...input, state: second.state });
    expect([first, second, third].map(p => [p.routes[0].route, p.routes[0].connectionId])).toEqual([
      ["openai/a", "a"], ["openai/b", "a"], ["openai/a", "b"],
    ]);
    const retry = await run({ ...input, state: third.state, retryConnectionId: "c" });
    expect(retry.state.accounts).toEqual(third.state.accounts);
    expect((await run({ ...input, state: third.state, cancelled: true }))).toMatchObject({ httpStatus: 499, state: third.state, routes: [] });
    expect(JSON.stringify(first)).not.toContain(secret);
  });

  it("ranks vision-capable models and reports a fusion panel with a separate judge", async () => {
    const input = { model: "vision", body: { messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: secret } }] }] },
      combos: { vision: ["q/text", "q/visual", "q/visual2"] },
      capabilities: { "q/text": { vision: false }, "q/visual": { vision: true }, "q/visual2": { vision: true } } };
    const output = await run(input);
    expect(output.requiredCapabilities).toContain("vision");
    expect(output.routes[0].route).toBe("q/visual");
    const fusion = await run({ ...input, settings: { comboStrategy: "fusion" } });
    expect(fusion.tree).toMatchObject({ kind: "fusion", judge: { kind: "model", index: 2 } });
    expect(fusion.routes.map(r => r.route)).toEqual(["q/visual", "q/visual2", "q/visual"]);
  });

  it("requires trusted tier evidence and rolls back every choice on a policy denial", async () => {
    const input = { model: "pool", combos: { pool: ["openai/x", "ag/gemini-3.8-flash"] },
      connections: [...accounts, { id: "g", provider: "antigravity", providerSpecificData: { subscriptionInfo: {
        currentTier: { id: "free-tier" }, cloudaicompanionProject: { id: secret },
      } } }], settings: { comboStrategy: "round-robin", providerStrategies: { antigravity: { requiredTierId: "paid" } } } };
    const denied = await run(input);
    expect(denied).toMatchObject({ status: "policyDenied", terminal: true, httpStatus: 403, state: { combos: {} } });
    expect(denied.routes.every(route => !route.connectionId && !route.accountOrder.length)).toBe(true);
    input.connections.at(-1).providerSpecificData.subscriptionInfo.paidTier = { id: "paid" };
    const allowed = await run(input);
    expect(allowed.routes[1].connectionId).toBe("g");
    expect(JSON.stringify(allowed)).not.toContain(secret);
  });

  it("does not silently use direct egress for a required proxy pool", async () => {
    const input = { model: "oc/private", settings: { providerStrategies: { opencode: { rotateStrategy: "round-robin" } } } };
    expect((await run(input)).routes[0].status).toBe("noCredentials");
    expect((await run({ ...input, proxyPools: [{ id: "p" }] })).routes[0]).toMatchObject({ strictProxy: true, connectionId: "noauth:opencode:p" });
  });

  it("uses the latest reset per account and earliest available account across the pool", async () => {
    const input = { nowMs: 100, model: "cx/gpt-5.4", connections: [
      { id: "a", provider: "codex", quotas: { weekly: { remaining: 0, resetAt: 120 }, monthly: { used: 8, total: 8, resetAt: 160 } } },
      { id: "b", provider: "codex", quotas: { weekly: { remainingPercentage: "0", resetAt: 150 } } },
    ] };
    expect((await run(input)).routes[0]).toMatchObject({ httpStatus: 429, retryAtMs: 150 });
    expect((await run({ ...input, nowMs: 150 })).routes[0].connectionId).toBe("b");
  });

  it("applies effort-specific tier rules and quota resets only to the selected wire model", async () => {
    const input = { nowMs: 100, model: "ag/gemini-3.8-flash", body: { reasoning_effort: "high" },
      settings: { providerStrategies: { antigravity: { tierRequirements: { "gemini-3.8-flash-high": ["premium"] } } } },
      connections: ["base", "premium"].map(id => ({ id, provider: "antigravity", projectId: secret, currentTier: { id } })),
      quotaSnapshots: { premium: { quotas: { "gemini-3.8-flash-low": { remaining: 0, resetAt: 200 } } } } };
    expect((await run(input)).routes[0].accountOrder).toEqual(["premium"]);
    expect((await run({ ...input, preferredConnectionId: "base" })).status).toBe("policyDenied");
    expect((await run({ ...input, model: "ag/gemini-3.8-flash-low(high)" })).status).toBe("policyDenied");
    expect((await run({ ...input, body: { reasoning_effort: "unsupported" } })).status).toBe("policyDenied");
    input.connections.shift();
    input.quotaSnapshots.premium.quotas["gemini-3.8-flash-high"] = { remaining: 0, resetAt: 140 };
    expect((await run(input)).routes[0]).toMatchObject({ httpStatus: 429, retryAtMs: 140 });
  });

  it("rejects cycles and excessive fan-out", async () => {
    await expect(run({ model: "a", combos: { a: ["alias"] }, aliases: { alias: "a" } })).rejects.toThrow(/cycle/i);
    await expect(run({ model: "a", combos: { a: Array(513).fill("x") } })).rejects.toThrow();
  });

  it("reads a stopped v1 snapshot without writes, sidecars or credentials in output", async () => {
    const file = join(dir, "data.sqlite");
    const db = new Database(file);
    try {
      for (const [name, def] of Object.entries(TABLES)) db.exec(buildCreateTableSql(name, def));
      db.exec("CREATE UNIQUE INDEX idx_uh_event ON usageHistory(eventId)");
      db.exec("INSERT INTO _meta VALUES ('backupSchemaVersion','6'),('schemaVersion','4')");
      db.query("INSERT INTO settings VALUES (1, ?)").run(JSON.stringify({ token: secret }));
      db.query("INSERT INTO kv VALUES ('modelAliases','writer',?)").run(JSON.stringify("openai/gpt-4o"));
      db.query("INSERT INTO providerConnections(id,provider,authType,data,createdAt,updatedAt) VALUES ('x','openai','apikey',?,'','')").run(JSON.stringify({ apiKey: secret }));
    } finally { db.close(); }
    const before = readFileSync(file);
    const output = await run({ model: "writer", connections: accounts }, "plan", "--database", file);
    expect(output.routes[0]).toMatchObject({ provider: "openai", model: "gpt-4o", connectionId: "x" });
    expect(JSON.stringify(output)).not.toContain(secret);
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(readdirSync(dir).sort()).toEqual(["data.sqlite", "input.json"]);
  });
});

describe("offline retry", () => {
  it.each([
    [{ status: 503 }, "sameAccount", "transient"],
    [{ status: 503, sameAccountRetried: true }, "nextAccount", "transient"],
    [{ status: 400, code: "context_length_exceeded" }, "nextModel", "model_incompatible"],
    [{ status: 400, message: "invalid role 'quota exceeded'" }, "stop", "validation"],
    [{ status: 429, usage: { input_tokens: 15 } }, "stop", "quota"],
    [{ status: 429, accepted: true }, "stop", "quota"],
    [{ status: 503, deadlineMs: 100 }, "stop", "transient"],
    [{ status: 503, cancelled: true }, "stop", "client_aborted"],
    [{ status: 429, body: { error: { details: [{ reason: "TOS_VIOLATION" }] } } }, "stop", "policy_denied"],
    [{ status: 429, shouldRetry: false }, "stop", "terminal"],
  ])("classifies %o without sending or echoing a provider request", async (failure, action, reason) => {
    const result = await run({ nowMs: 100, headers: { authorization: secret }, ...failure }, "retry");
    expect(result).toMatchObject({ action, reason });
    expect(JSON.stringify(result)).not.toContain(secret);
  });
  it("admits only valid calculated cooldown ceilings and leaves billing, reset hints and aborts alone", async () => {
    try {
      const retry = args => run({ nowMs: 100, ...args }, "retry");
      vi.stubEnv("KITSUNE_ROUTER_COMPUTED_COOLDOWN_MAX_MS", "1200");
      expect((await retry({ status: 429, backoffLevel: 8 })).cooldownMs).toBe(1200);
      expect((await retry({ status: 502, sameAccountRetried: true })).cooldownMs).toBe(1200);
      expect((await retry({ status: 503, retryAfter: 60 })).cooldownMs).toBe(60000);
      expect((await retry({ status: 402, code: "insufficient_credits" })).cooldownMs).toBeGreaterThan(1200);
      vi.stubEnv("KITSUNE_ROUTER_COMPUTED_COOLDOWN_MAX_MS", "1");
      expect((await retry({ status: 429 })).cooldownMs).toBe(1000);
      for (const invalid of ["", "0", "-1", "55ms", "1.5", "9999999999999999"]) {
        vi.stubEnv("KITSUNE_ROUTER_COMPUTED_COOLDOWN_MAX_MS", invalid);
        expect((await retry({ status: 429 })).cooldownMs).toBe(2000);
      }
    } finally { vi.unstubAllEnvs(); }
  });

  it("honors retry hints and account-wide limits", async () => {
    const result = await run({ nowMs: 100, status: 429, code: "subscription_sharing_usage_limit_exceeded", retryAfter: 3, resetsAtMs: 2200 }, "retry");
    expect(result).toMatchObject({ action: "nextAccount", lockScope: "account", retryAtMs: 3100, cooldownMs: 3000, backoffLevel: 0 });
  });
});
