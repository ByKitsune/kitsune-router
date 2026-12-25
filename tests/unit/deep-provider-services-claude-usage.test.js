import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const network = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: network.fetch }));

let getClaudeUsage;
beforeEach(async () => {
  vi.resetModules();
  network.fetch.mockReset();
  ({ getClaudeUsage } = await import("../../open-sse/services/usage/claude.js"));
});
afterEach(() => vi.restoreAllMocks());

const quota = used => Response.json({ five_hour: { utilization: used, resets_at: "2090-11-18T00:00:00Z" } });

describe("Claude quota failures recover without force or process restart", () => {
  it("removes a completed failed read so the next normal poll can recover", async () => {
    network.fetch.mockRejectedValueOnce(new Error("temporary quota outage"))
      .mockResolvedValueOnce(quota(13));
    expect(await getClaudeUsage("same-proof")).toMatchObject({ message: expect.any(String) });
    const recovered = await getClaudeUsage("same-proof");
    expect(recovered.quotas["session (5h)"].used).toBe(13);
    expect(network.fetch).toHaveBeenCalledTimes(2);
  });

  it("does not let an old forced read overwrite a newer forced quota result", async () => {
    let finishOld;
    network.fetch.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }))
      .mockResolvedValueOnce(quota(35));
    const old = getClaudeUsage("same-proof", null, { force: true });
    const recent = await getClaudeUsage("same-proof", null, { force: true });
    finishOld(quota(90));
    await old;
    expect(recent.quotas["session (5h)"].used).toBe(35);
    expect((await getClaudeUsage("same-proof")).quotas["session (5h)"].used).toBe(35);
    expect(network.fetch).toHaveBeenCalledTimes(2);
  });

  it("isolates concurrent quota reads by the chosen transport policy", async () => {
    const firstPolicy = { proxyPoolId: "first-pool", vercelRelayUrl: "https://relay-one.invalid" };
    const secondPolicy = { proxyPoolId: "second-pool", vercelRelayUrl: "https://relay-two.invalid" };
    network.fetch.mockImplementation(async (_url, _init, policy) => quota(policy === firstPolicy ? 10 : 20));
    const [first, second] = await Promise.all([
      getClaudeUsage("same-proof", firstPolicy), getClaudeUsage("same-proof", secondPolicy),
    ]);
    expect(first.quotas["session (5h)"].used).toBe(10);
    expect(second.quotas["session (5h)"].used).toBe(20);
    expect(network.fetch).toHaveBeenCalledTimes(2);
  });

  it("still joins concurrent normal polls and caches successful quota data", async () => {
    network.fetch.mockResolvedValue(quota(22));
    const [first, second] = await Promise.all([getClaudeUsage("same-proof"), getClaudeUsage("same-proof")]);
    expect(first).toEqual(second);
    expect((await getClaudeUsage("same-proof")).quotas["session (5h)"].used).toBe(22);
    expect(network.fetch).toHaveBeenCalledTimes(1);
  });
});

describe("Claude quota response ownership", () => {
  it("preserves the peer's GET when either dashboard subscriber cancels", async () => {
    const first = new AbortController();
    const second = new AbortController();
    const entered = Promise.withResolvers();
    const response = Promise.withResolvers();
    network.fetch.mockImplementationOnce((_url, init) => { entered.resolve(init.signal); return response.promise; });
    const a = getClaudeUsage("shared", null, { signal: first.signal });
    const b = getClaudeUsage("shared", null, { signal: second.signal });
    const upstream = await entered.promise;
    first.abort(new Error("first left"));
    await expect(a).rejects.toBe(first.signal.reason);
    expect(upstream.aborted).toBe(false);
    response.resolve(quota(7));
    expect((await b).quotas["session (5h)"].used).toBe(7);
    expect(network.fetch).toHaveBeenCalledOnce();
  });

  it("expires the cached observation at the reported reset and recognizes an inactive session with precise usage", async () => {
    const now = Date.parse("2026-12-01T00:00:00Z");
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const session = { kind: "session", group: "session", percent: 3, percent_precise: 2.5,
      is_active: false, resets_at: "2026-12-01T00:00:03Z" };
    network.fetch.mockResolvedValueOnce(Response.json({ limits: [session, { kind: "weekly", percent: 0 }] }))
      .mockResolvedValueOnce(Response.json({ limits: [{ ...session, is_active: true, resets_at: "2026-12-01T05:00:03Z" }] }));
    const initial = await getClaudeUsage("window");
    expect(initial.quotas["session (5h)"]).toMatchObject({ used: 2.5, remaining: 97.5, isActive: false });
    expect(initial.quotas["weekly (7d)"].used).toBe(0);
    clock.mockReturnValue(now + 3000);
    expect((await getClaudeUsage("window")).quotas["session (5h)"].isActive).toBe(true);
    expect(network.fetch).toHaveBeenCalledTimes(2);
  });

  it("rejects contradictory or malformed evidence instead of clamping it into measured quota", async () => {
    for (const bad of [
      { five_hour: { utilization: 101 } },
      { five_hour: { utilization: 0, resets_at: "2026-12-01T03:00:00" } },
      { five_hour: { utilization: 0, resets_at: "2026-02-30T03:00:00Z" } },
      { five_hour: { utilization: 10 }, limits: [{ kind: "session", percent: 0 }] },
      { limits: [{ kind: "session", percent: 0, is_active: "false" }] },
    ]) {
      network.fetch.mockResolvedValueOnce(Response.json(bad));
      expect((await getClaudeUsage("bad")).quotas["session (5h)"]).toBeNull();
    }
    network.fetch.mockResolvedValueOnce(quota(0));
    expect((await getClaudeUsage("bad")).quotas["session (5h)"].used).toBe(0);
  });

  it("uses the same transport and signal for the legacy fallback, never as strict evidence", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const proxy = { strictProxy: true };
    const { signal } = new AbortController();
    const cancel = vi.fn(() => new Promise(() => {}));
    network.fetch.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { status: 429 }))
      .mockResolvedValueOnce(Response.json({ organization_id: "org", plan: "Team" }))
      .mockResolvedValueOnce(Response.json({ weekly: { used: 21 } }));
    expect(await getClaudeUsage("fallback", proxy, { signal })).toMatchObject({ plan: "Team", quotas: { weekly: { used: 21 } } });
    expect(await getClaudeUsage("fallback", proxy, { strict: true })).not.toHaveProperty("quotas");
    expect(cancel).toHaveBeenCalledOnce();
    expect(network.fetch).toHaveBeenCalledTimes(3);
    for (const [, init, route] of network.fetch.mock.calls) {
      expect(init.signal).toBe(network.fetch.mock.calls[0][1].signal);
      expect(init.signal.aborted).toBe(false);
      expect(init.redirect).toBe("error");
      expect(route).toBe(proxy);
    }
  });

  it("does not cache a failed transfer, expose legacy errors or log malformed reset values", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    network.fetch.mockResolvedValueOnce(new Response('{"five_hour":{"utilization":0},'))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ organization_id: "org" }))
      .mockRejectedValueOnce(new Error("https://proxy.invalid/?token=fixture-private"))
      .mockResolvedValueOnce(Response.json({
        five_hour: { utilization: 5, resets_at: "fixture-private" },
        seven_day: { utilization: 11, resets_at: "2030-01-01T00:00:00Z" },
      }));
    expect(await getClaudeUsage("retry")).not.toHaveProperty("quotas");
    const legacy = await getClaudeUsage("retry");
    expect(legacy.message).not.toContain("fixture-private");
    const { quotas } = await getClaudeUsage("retry", null, { strict: true });
    expect(quotas["session (5h)"]).toBeNull();
    expect(quotas["weekly (7d)"].resetAt).toBe("2030-01-01T00:00:00.000Z");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("fixture-private");
  });

  it("trusts only complete structured denials and never echoes private diagnostics", async () => {
    const denial = { error: { code: "account_on_hold", message: "fixture-private" } };
    network.fetch.mockResolvedValueOnce(Response.json(denial, { status: 403, headers: { "content-length": "2000" } }))
      .mockResolvedValueOnce(Response.json(denial, { status: 403 }));
    expect(await getClaudeUsage("denied")).not.toHaveProperty("claudeAccessFailure");
    const result = await getClaudeUsage("denied");
    expect(result.claudeAccessFailure).toBe("claude_account_on_hold");
    expect(result.message).not.toContain("fixture-private");
  });

  it("cancels a stalled legacy body without scheduling another request or awaiting cleanup", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { promise: reading, resolve } = Promise.withResolvers();
    const controller = new AbortController();
    const cancel = vi.fn(() => new Promise(() => {}));
    const stream = new ReadableStream({
      pull() { resolve(); },
      cancel,
    }, { highWaterMark: 0 });
    network.fetch.mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(stream));
    const pending = getClaudeUsage("cancel", null, { signal: controller.signal });
    await reading;
    controller.abort(new Error("caller stopped"));
    await expect(pending).rejects.toBe(controller.signal.reason);
    expect(cancel).toHaveBeenCalledExactlyOnceWith(controller.signal.reason);
    expect(stream.locked).toBe(false);
    expect(network.fetch).toHaveBeenCalledTimes(2);
  });
});

it("isolates malformed and duplicate scoped windows from dashboard usage", async () => {
  const scoped = { kind: "weekly_scoped", scope: { model: { display_name: "Opus" } }, percent: 1 };
  for (const entry of [
    { seven_day_opus: { utilization: -1 } },
    { seven_day_opus: { utilization: "unknown" } },
    { seven_day_opus: { utilization: 4 }, limits: [scoped] },
    { limits: [{ ...scoped, percent: -1 }] },
  ]) {
    network.fetch.mockResolvedValueOnce(Response.json({ seven_day: { utilization: 10 }, ...entry }));
    const result = await getClaudeUsage("limited", null, { strict: true });
    expect(result.quotas["weekly opus (7d)"]).toBeNull();
    expect(result.quotas["weekly (7d)"].used).toBe(10);
  }
  network.fetch.mockResolvedValueOnce(quota(25));
  expect((await getClaudeUsage("limited")).quotas["session (5h)"].used).toBe(25);
});
