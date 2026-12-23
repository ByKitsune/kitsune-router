import { afterEach, describe, expect, it, vi } from "vitest";
import {
  matchHiddenConnections,
  readHiddenConnections,
  resolveHiddenConnections,
  saveHiddenConnections,
  visibleConnections,
} from "@/app/(dashboard)/dashboard/usage/components/ProviderLimits/connectionVisibility.js";

const primary = { id: "one", provider: "github", name: "Work", email: "work@example.invalid" };
const sibling = { id: "two", provider: "github", name: "Personal" };
const other = { id: "three", provider: "codex", name: "Work" };
const accounts = [primary, sibling, other];
const storageKey = "quotaHiddenConnectionIds";

function stubStorage(initial) {
  const items = new Map([[storageKey, initial]]);
  vi.stubGlobal("window", { localStorage: {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, value),
    removeItem: (key) => items.delete(key),
  } });
  return items;
}

afterEach(() => vi.unstubAllGlobals());

describe("browser-local quota connection visibility", () => {
  it("hides by connection ID rather than provider or display name, persisting only confirmed IDs", () => {
    const storage = stubStorage(JSON.stringify(["one", "one", "deleted", null, {}, primary.email]));
    const hidden = matchHiddenConnections(readHiddenConnections(), accounts, 3);
    expect(visibleConnections(accounts, hidden)).toEqual([sibling, other]);
    expect(hidden.get(primary.id)).toContain(primary.name);
    expect(saveHiddenConnections(hidden)).toBe(true);
    expect(JSON.parse(storage.get(storageKey))).toEqual([primary.id]);
    expect(visibleConnections(accounts, readHiddenConnections())).toEqual([sibling, other]);
    saveHiddenConnections(new Map());
    expect(visibleConnections(accounts, readHiddenConnections())).toEqual(accounts);
  });

  it("retains filtered and off-page choices until a complete snapshot proves deletion", () => {
    stubStorage(JSON.stringify(["one", "two", "three"]));
    const hidden = matchHiddenConnections(readHiddenConnections(), [primary], 3);
    expect(visibleConnections(accounts, hidden)).toEqual([]);
    const filtered = matchHiddenConnections(hidden, [], 3);
    expect(visibleConnections(accounts, filtered)).toEqual([]);
    const renamed = { ...sibling, name: "New label" };
    const reconciled = matchHiddenConnections(filtered, [primary, renamed], 2);
    expect(reconciled.get(sibling.id)).toContain(renamed.name);
    expect(reconciled.has(other.id)).toBe(false);
    expect(matchHiddenConnections(reconciled, [], 0).size).toBe(0);
  });

  it("resolves names beyond the first metadata page without sending a stored ID to any endpoint", async () => {
    const firstPage = Array.from({ length: 500 }, (_, index) => ({ id: `row-${index}` }));
    const hidden = new Map([[primary.id, null], ["removed", null]]);
    const requests = [];
    vi.stubGlobal("fetch", async (url) => {
      requests.push(url);
      const page = new URL(url, "http://localhost").searchParams.get("page");
      return Response.json({ connections: page === "1" ? firstPage : [primary], totals: { eligibleConnections: 501 } });
    });
    const resolved = await resolveHiddenConnections(hidden, 501);
    expect([...resolved.keys()]).toEqual([primary.id]);
    expect(resolved.get(primary.id)).toContain(primary.name);
    for (const url of requests) {
      expect(url).toMatch(/^\/api\/providers\/client\?/);
      expect(url).not.toMatch(/one|removed/);
    }
  });

  it("does not discard choices on incomplete, changed or rejected metadata responses", async () => {
    const hidden = new Map([[primary.id, null], [sibling.id, null]]);
    for (const response of [
      Response.json({ connections: [primary], totals: { eligibleConnections: 2 } }),
      Response.json({ connections: [primary], totals: { eligibleConnections: 1 } }),
      Response.json({ error: "Unavailable" }, { status: 503 }),
    ]) {
      vi.stubGlobal("fetch", async () => response);
      expect(await resolveHiddenConnections(hidden, 2)).toBeNull();
    }
    expect(visibleConnections(accounts, hidden)).toEqual([other]);
  });

  it("ignores corrupt preferences and keeps in-memory choices usable with storage denied", () => {
    for (const invalid of ["not JSON", "{}", '"one"', '[false, null, "", "../path"]']) {
      stubStorage(invalid);
      expect(visibleConnections(accounts, readHiddenConnections())).toEqual(accounts);
    }
    vi.stubGlobal("window", { get localStorage() { throw new Error("Storage denied"); } });
    const hidden = readHiddenConnections();
    hidden.set(primary.id, primary.name);
    expect(saveHiddenConnections(hidden)).toBe(false);
    expect(visibleConnections(accounts, hidden)).toEqual([sibling, other]);
  });
});
