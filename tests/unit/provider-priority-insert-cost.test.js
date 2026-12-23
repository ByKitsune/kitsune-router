import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let dataDir;
let previousDataDir;
let previousListeners;
const shutdownEvents = ["beforeExit", "SIGINT", "SIGTERM"];
let createProviderConnection;
let getProviderConnections;
let deleteProviderConnection;
let updateProviderConnection;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-02T00:00:00.000Z"));
  previousDataDir = process.env.DATA_DIR;
  previousListeners = new Map(
    shutdownEvents.map((event) => [event, process.rawListeners(event)])
  );
  dataDir = await mkdtemp(join(tmpdir(), "kitsunerouter-provider-priority-"));
  process.env.DATA_DIR = dataDir;
  vi.resetModules();
  delete global._dbAdapter;
  ({
    createProviderConnection,
    getProviderConnections,
    deleteProviderConnection,
    updateProviderConnection,
  } = await import("../../src/lib/db/index.js"));
});

afterEach(async () => {
  try {
    await global._dbAdapter?.instance?.close();
  } finally {
    for (const event of shutdownEvents) {
      const existing = [...previousListeners.get(event)];
      for (const listener of process.rawListeners(event)) {
        const index = existing.indexOf(listener);
        if (index === -1) process.removeListener(event, listener);
        else existing.splice(index, 1);
      }
    }
    delete global._dbAdapter;
    vi.useRealTimers();
    vi.resetModules();
    if (previousDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previousDataDir;
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
    dataDir = undefined;
  }
});

async function seed(provider, n) {
  for (let i = 0; i < n; i++) {
    await createProviderConnection({
      provider,
      authType: "apikey",
      name: `seed-${i}`,
      apiKey: `k${i}`,
    });
  }
}

describe("provider insertion ordering (#4311)", () => {
  it("keeps a large pool in insertion order with sequential priorities", async () => {
    const provider = "openai-compatible-order";
    await seed(provider, 60);
    const list = await getProviderConnections({ provider });
    expect(list.map((c) => c.name)).toEqual(
      Array.from({ length: 60 }, (_, i) => `seed-${i}`)
    );
    expect(list.map((c) => c.priority)).toEqual(
      Array.from({ length: 60 }, (_, i) => i + 1)
    );
  });

  it("preserves remaining order and renumbers after delete", async () => {
    const provider = "openai-compatible-delete";
    await seed(provider, 4);
    const before = await getProviderConnections({ provider });
    await deleteProviderConnection(before[1].id);
    const after = await getProviderConnections({ provider });
    expect(after.map((c) => c.name)).toEqual(["seed-0", "seed-2", "seed-3"]);
    expect(after.map((c) => c.priority)).toEqual([1, 2, 3]);
  });

  it("moves a connection to the requested priority", async () => {
    const provider = "openai-compatible-update";
    await seed(provider, 4);
    const list = await getProviderConnections({ provider });
    vi.setSystemTime(new Date("2026-10-02T00:00:01.000Z"));
    await updateProviderConnection(list[3].id, { priority: 1 });
    const after = await getProviderConnections({ provider });
    expect(after.map((c) => c.name)).toEqual(["seed-3", "seed-0", "seed-1", "seed-2"]);
    expect(after.map((c) => c.priority)).toEqual([1, 2, 3, 4]);
  });
});

describe("single-request adjacent account moves (#6100)", () => {
  async function put(id, body) {
    const { PUT } = await import("@/app/api/providers/[id]/route.js");
    return PUT(new Request(`http://localhost/api/providers/${id}`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }), { params: Promise.resolve({ id }) });
  }

  it("swaps only the selected neighbors across page 40/41 despite ties, preserving paused accounts and runtime data", async () => {
    const provider = "selfhosted-stt";
    const ids = [];
    for (let i = 1; i <= 41; i++) {
      const row = await createProviderConnection({
        provider, authType: "apikey", name: `Account ${i}`, apiKey: `synthetic-private-${i}`,
        priority: 1, isActive: i !== 41,
      });
      ids.push(row.id);
    }
    const id = ids[40];
    const neighborId = ids[39];
    await updateProviderConnection(id, { consecutiveUseCount: 7 });
    await seed("other", 1);
    const other = await getProviderConnections({ provider: "other" });
    expect((await getProviderConnections()).filter(c => c.provider === provider).map(c => c.id)).toEqual(ids);
    expect((await getProviderConnections({ provider })).map(c => c.id)).toEqual(ids);
    await getProviderConnections({ provider, isActive: false });

    const move = { provider, neighborId, direction: "up" };
    const responses = await Promise.all([put(id, { move }), put(id, { move })]);
    expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
    expect(await responses.find(r => r.ok).json()).toEqual({
      connection: { id, priority: 40 }, neighbor: { id: neighborId, priority: 41 },
    });
    expect(await responses.find(r => !r.ok).json()).toMatchObject({ code: "STALE_CONNECTION_ORDER" });
    const ordered = await getProviderConnections({ provider });
    expect(ordered.map(c => c.id)).toEqual([...ids.slice(0, 39), id, neighborId]);
    expect(ordered.map(c => c.priority)).toEqual(ids.map((_, i) => i + 1));
    expect(await getProviderConnections({ provider, isActive: false })).toMatchObject([
      { id, priority: 40, isActive: false, consecutiveUseCount: 7, apiKey: "synthetic-private-41" },
    ]);
    expect(await getProviderConnections({ provider: "other" })).toBe(other);

    const down = await put(id, { move: { ...move, direction: "down" } });
    expect(down.status).toBe(200);
    expect(await down.json()).toEqual({
      connection: { id, priority: 41 }, neighbor: { id: neighborId, priority: 40 },
    });
    expect((await getProviderConnections()).filter(c => c.provider === provider).map(c => c.id)).toEqual(ids);
  });

  it("rejects cross-provider, nonadjacent, wrong-direction and mixed edits without touching the pool", async () => {
    const provider = "openai";
    await seed(provider, 3);
    await seed("other", 1);
    const before = await getProviderConnections();
    const [first, second, third] = before.filter(row => row.provider === provider);
    const foreign = before.find(row => row.provider === "other");
    const move = { provider, direction: "down", neighborId: second.id };
    for (const stale of [
      { ...move, provider: "other" }, { ...move, neighborId: foreign.id },
      { ...move, direction: "up" }, { ...move, neighborId: third.id }, { ...move, neighborId: "deleted" },
    ]) {
      const result = await put(first.id, { move: stale });
      expect(result.status).toBe(409);
      expect(await result.json()).toMatchObject({ code: "STALE_CONNECTION_ORDER" });
    }
    for (const body of [
      { move, priority: 9 }, { move, apiKey: "unexpected" }, { move, isActive: false },
      { move: null }, { move: { ...move, direction: "sideways" } }, { move: { ...move, neighborId: first.id } },
      { move: { ...move, provider: "" } }, { move: { ...move, neighborId: [second.id] } },
      { move: { ...move, priority: 42 } },
    ]) expect((await put(first.id, body)).status).toBe(400);
    expect((await put("missing", { move })).status).toBe(404);
    expect(await getProviderConnections()).toBe(before);
    expect(await getProviderConnections({ provider })).toEqual([first, second, third]);
  });

  it("rolls back the first changed rank when SQLite rejects the second", async () => {
    const provider = "openai";
    await seed(provider, 3);
    const before = await getProviderConnections({ provider });
    const { getAdapter } = await import("@/lib/db/driver.js");
    const { moveProviderConnection } = await import("@/lib/db/repos/connectionsRepo.js");
    const db = await getAdapter();
    db.exec(`CREATE TEMP TRIGGER reject_second_rank BEFORE UPDATE OF priority ON providerConnections
      WHEN NEW.priority = 2 BEGIN SELECT RAISE(ABORT, 'second rank rejected'); END`);
    await expect(moveProviderConnection(before[0].id, {
      provider, direction: "down", neighborId: before[1].id,
    })).rejects.toThrow("second rank rejected");
    expect(db.all("SELECT id, priority FROM providerConnections ORDER BY priority")).toEqual(
      before.map(({ id, priority }) => ({ id, priority }))
    );
    expect(await getProviderConnections({ provider })).toBe(before);
  });
});

describe("name collision does not destroy a key silently (#4311)", () => {
  it("throws a typed conflict and preserves the key when overwrite is refused", async () => {
    const provider = "openai-compatible-conflict";
    await seed(provider, 1);
    const [original] = await getProviderConnections({ provider });
    await expect(
      createProviderConnection({
        provider,
        authType: "apikey",
        name: original.name,
        apiKey: "REPLACEMENT-KEY",
        allowOverwrite: false,
      })
    ).rejects.toMatchObject({ code: "PROVIDER_NAME_CONFLICT", existingId: original.id });
    const after = await getProviderConnections({ provider });
    expect(after.map((c) => ({ id: c.id, apiKey: c.apiKey }))).toEqual([
      { id: original.id, apiKey: original.apiKey },
    ]);
  });

  it("replaces the key without adding a connection when overwrite is explicit", async () => {
    const provider = "openai-compatible-overwrite";
    await seed(provider, 1);
    const [original] = await getProviderConnections({ provider });
    const updated = await createProviderConnection({
      provider,
      authType: "apikey",
      name: original.name,
      apiKey: "REPLACEMENT-KEY",
      allowOverwrite: true,
    });
    expect(updated.id).toBe(original.id);
    const after = await getProviderConnections({ provider });
    expect(after.map((c) => ({ id: c.id, apiKey: c.apiKey }))).toEqual([
      { id: original.id, apiKey: "REPLACEMENT-KEY" },
    ]);
  });

  it("allows the same name in separate providers without changing either key", async () => {
    const provider = "openai-compatible-first";
    const otherProvider = "openai-compatible-second";
    await seed(provider, 1);
    const [original] = await getProviderConnections({ provider });
    const other = await createProviderConnection({
      provider: otherProvider,
      authType: "apikey",
      name: original.name,
      apiKey: "other-key",
      allowOverwrite: false,
    });
    expect(other.id).not.toBe(original.id);
    expect((await getProviderConnections({ provider }))[0].apiKey).toBe(original.apiKey);
    expect((await getProviderConnections({ provider: otherProvider }))[0].apiKey).toBe("other-key");
  });
});
