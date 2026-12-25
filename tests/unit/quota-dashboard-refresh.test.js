import { afterEach, describe, expect, it, vi } from "vitest";
import { createQuotaPage, readQuota } from "@/app/(dashboard)/dashboard/usage/components/ProviderLimits/quotaPage.js";
import {
  createQuotaAutoRefresh, getConnectionsEmptyMessage, quotaFilterUrl, quotaProviderFilter,
} from "@/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";

const account = (id, provider = "codex") => ({ id, provider, authType: "oauth" });
const first = account("first");
const second = account("second", "claude");
const json = (body, status = 200) => Response.json(body, { status });
const reading = used => json({ quotas: { session: { used, total: 100 } }, resetCredits: { availableCount: 1 } });

function pageFixture(connections, quotaResponder, provider = "all") {
  const snapshots = [];
  const requests = [];
  const lists = [];
  vi.stubGlobal("fetch", async (path, options) => {
    const url = new URL(path, "http://localhost");
    if (url.pathname === "/api/providers/client") {
      lists.push(url.searchParams);
      return typeof connections === "function" ? connections() : json({ connections });
    }
    const request = { id: url.pathname.split("/").at(-1), force: url.searchParams.has("force"), signal: options.signal };
    requests.push(request);
    return quotaResponder(request);
  });
  const owner = createQuotaPage({
    provider, page: 1, pageSize: 20, accountStatus: "all", acceptPage: items => items,
    publish: state => snapshots.push(state),
  });
  const state = () => snapshots.at(-1);
  const settle = () => vi.waitFor(() => expect(state().refreshing).toBe(false), { interval: 1 });
  return { owner, state, settle, requests, lists, snapshots };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("quota filtering and observation ownership", () => {
  it("uses a deep link on the very first list read and preserves unrelated URL state", async () => {
    const url = new URL("https://gateway.invalid/dashboard/quota?view=small&provider=codex#accounts");
    const fixture = pageFixture([first], () => reading(0), quotaProviderFilter(url.searchParams));
    await fixture.owner.refresh("initial");
    await fixture.settle();
    expect(fixture.lists.map(params => params.get("provider"))).toEqual(["codex"]);
    expect(quotaFilterUrl(url.href, "ollama")).toBe("https://gateway.invalid/dashboard/quota?view=small&provider=ollama#accounts");
    expect(quotaFilterUrl(url.href, "all")).toBe("https://gateway.invalid/dashboard/quota?view=small#accounts");
    expect(quotaProviderFilter(new URLSearchParams({ provider: "../private" }))).toBe("all");
  });

  it("does not turn an unsupported provider link into a refresh of other accounts", async () => {
    const provider = quotaProviderFilter(new URLSearchParams({ provider: "openai" }));
    const { owner, lists, requests, state } = pageFixture([], () => reading(0), provider);
    await owner.refresh("initial");
    expect(lists[0].get("provider")).toBe("openai");
    expect(requests).toEqual([]);
    expect(getConnectionsEmptyMessage(state().totals, provider, "all").title).toMatch(/not available/);
  });

  it("keeps a newer account page when a canceled list request completes late", async () => {
    const old = Promise.withResolvers();
    let current = false;
    const { owner, state, requests, settle } = pageFixture(
      () => current ? json({ connections: [second] }) : old.promise, () => reading(50),
    );
    const initial = owner.refresh("initial");
    current = true;
    await owner.refresh("reconcile");
    await settle();
    old.resolve(json({ connections: [first] }));
    await initial;
    expect(state().connections).toEqual([second]);
    expect(requests.map(req => req.id)).toEqual(["second"]);
  });

  it.each(["restricted", "needs_reauth"])("drops stale readings when a %s hold arrives and only reads after recovery", async testStatus => {
    const old = Promise.withResolvers();
    let row = first;
    const { owner, state, requests, settle } = pageFixture(
      () => json({ connections: [row] }), () => requests.length === 1 ? old.promise : reading(25));
    await owner.refresh("initial");
    row = { ...first, testStatus, isActive: false };
    await owner.refresh("reconcile");
    expect(requests[0].signal.aborted).toBe(true);
    old.resolve(reading(0));
    await settle();
    owner.load(first, { supersede: true });
    await owner.refresh("manual");
    await settle();
    expect(requests).toHaveLength(1);
    expect(state().quotaData.first.error).toMatch(/Reconnect|Access restricted/);
    expect(state().quotaData.first.resetCreditCount).toBeUndefined();
    row = { ...first, testStatus: "active" };
    await owner.refresh("reconcile");
    await settle();
    expect(requests).toHaveLength(2);
    expect(state().quotaData.first.quotas[0].used).toBe(25);
    owner.close();
  });

  it("ends a pending quota read on deadline and lets a manual retry recover", async () => {
    vi.useFakeTimers();
    const { owner, state } = pageFixture([first], request => request.force ? reading(12) : new Promise((_, reject) => {
      request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
    }));
    await owner.refresh("initial");
    await vi.advanceTimersByTimeAsync(30000);
    expect(state().refreshing).toBe(false);
    expect(state().quotaData.first.error).toMatch(/refreshing/);
    owner.load(first);
    await vi.advanceTimersByTimeAsync(0);
    expect(state().quotaData.first.quotas[0].used).toBe(12);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("never publishes a late pre-reset reading or clears a newer request's pending state", async () => {
    const old = Promise.withResolvers();
    const fresh = Promise.withResolvers();
    const { owner, requests, state, settle } = pageFixture([first], req => req.force ? fresh.promise : old.promise);
    await owner.refresh("initial");
    owner.load(first, { supersede: true });
    expect(requests[0].signal.aborted).toBe(true);
    old.resolve(reading(100));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(state().quotaData.first).toEqual({ loading: true });
    fresh.resolve(reading(1));
    await settle();
    expect(state().quotaData.first.quotas[0].used).toBe(1);
  });

  it("coalesces repeated clicks, detaches hidden reads, and ignores late replies after leaving", async () => {
    const old = Promise.withResolvers();
    let count = 0;
    const { owner, state, settle, snapshots, requests } = pageFixture([first], () => ++count === 1 ? old.promise : reading(32));
    await owner.refresh("initial");
    owner.load(first);
    await owner.refresh("manual");
    expect(requests).toHaveLength(1);
    owner.hide(first.id);
    expect(state().quotaData).toEqual({});
    owner.load(first, { reveal: true });
    await settle();
    expect(state().quotaData.first.quotas[0].used).toBe(32);
    owner.close();
    const last = snapshots.length;
    old.resolve(reading(0));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(snapshots).toHaveLength(last);
    expect(requests[0].signal.aborted).toBe(true);
  });

  it("refreshes only due accounts and leaves the throttled Claude card readable and idle", async () => {
    const { owner, state, settle, requests } = pageFixture([first, second], () => reading(25));
    await owner.refresh("initial");
    await settle();
    const original = state().quotaData.second;
    await owner.refresh();
    expect(state().quotaData.second).toBe(original);
    expect(state().quotaData.second.loading).toBeFalsy();
    await settle();
    expect(requests.map(req => req.id)).toEqual(["first", "second", "first"]);
    await owner.refresh();
    await settle();
    expect(requests.filter(req => req.id === "second")).toHaveLength(2);
    await owner.refresh("manual");
    await settle();
    expect(requests.filter(req => req.force).map(req => req.id).sort()).toEqual(["first", "second"]);
  });

  it("bounds a large page, skips a queued hidden account and releases stalled siblings", async () => {
    const release = Promise.withResolvers();
    const connections = Array.from({ length: 20 }, (_, i) => account(String(i)));
    const { owner, state, settle, requests } = pageFixture(connections, async () => {
      await release.promise;
      return reading(10);
    });
    await owner.refresh("initial");
    expect(requests.length).toBeGreaterThan(1);
    expect(requests.length).toBeLessThan(connections.length);
    owner.hide("19");
    release.resolve();
    await settle();
    expect(requests.some(req => req.id === "19")).toBe(false);
    expect(state().quotaData["18"].quotas[0].used).toBe(10);
  });

  it("reconciles a newly paged-in account without refreshing an unchanged sibling", async () => {
    let list = [first, second];
    const { owner, state, requests, settle } = pageFixture(() => json({ connections: list }), () => reading(45));
    await owner.refresh("initial");
    await settle();
    list = [second, account("replacement")];
    await owner.refresh("reconcile");
    await settle();
    expect(requests.map(req => req.id)).toEqual(["first", "second", "replacement"]);
    expect(Object.keys(state().quotaData)).toEqual(["second", "replacement"]);
    expect(state().quotaData.replacement.quotas[0].used).toBe(45);
  });

  it("reports a list failure instead of claiming there are no connected providers, then recovers", async () => {
    let status = 503;
    const { owner, state, settle } = pageFixture(() => json({ connections: [first] }, status), () => reading(99));
    await owner.refresh("initial");
    expect(state()).toMatchObject({ error: "Could not load accounts. Refresh to try again.", connections: [] });
    status = 200;
    await owner.refresh("manual");
    await settle();
    expect(state().error).toBeNull();
    expect(state().quotaData.first.quotas[0].used).toBe(99);
  });

  it("does not leave a stale reading or reset credit on a rejected refresh", async () => {
    const { owner, state, settle } = pageFixture([first], req => req.force
      ? json({ error: "private-provider-diagnostic" }, 404) : reading(0));
    await owner.refresh("initial");
    await settle();
    expect(state().quotaData.first.resetCreditCount).toBe(1);
    owner.load(first);
    await settle();
    expect(state().quotaData.first).toEqual({ error: "Connection not found. Refresh the account list." });
  });

  it("does not probe an ineligible credential or echo raw diagnostics from account checks", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json({ message: "API error (500): private-provider-diagnostic" }))
      .mockResolvedValueOnce(json({ error: { message: "private-provider-diagnostic", code: "official_agent_required" } }, 403));
    vi.stubGlobal("fetch", fetcher);
    const signal = new AbortController().signal;
    expect(await readQuota({ ...first, authType: "apikey" }, false, signal)).toEqual({ message: "Usage not available for this connection" });
    expect(fetcher).not.toHaveBeenCalled();
    expect((await readQuota(first, false, signal)).message).toBe("Could not load quota. Try refreshing this account.");
    expect(await readQuota(second, false, signal)).toEqual({ error: "Check usage in the official agent." });
  });

  it("keeps the deadline through a short background interval and catches up once after a long suspension", () => {
    vi.useFakeTimers();
    const doc = new EventTarget();
    const refresh = vi.fn();
    const timers = createQuotaAutoRefresh({ onRefresh: refresh, doc, refreshIntervalMs: 10000 });
    const hide = value => { doc.hidden = value; doc.dispatchEvent(new Event("visibilitychange")); };
    timers.start();
    vi.advanceTimersByTime(4000);
    hide(true);
    vi.advanceTimersByTime(5000);
    hide(false);
    vi.advanceTimersByTime(1000);
    expect(refresh).toHaveBeenCalledTimes(1);
    hide(true);
    vi.advanceTimersByTime(35000);
    expect(refresh).toHaveBeenCalledTimes(1);
    hide(false);
    expect(refresh).toHaveBeenCalledTimes(2);
    timers.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});
