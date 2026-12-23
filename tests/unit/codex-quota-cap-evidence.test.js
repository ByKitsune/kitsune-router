import { afterEach, describe, expect, it, vi } from "vitest";
import { UPSTREAM_QUOTA_MAX_RESPONSE_BYTES } from "open-sse/config/runtimeConfig.js";
const fetchUsage = vi.hoisted(() => vi.fn());
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: fetchUsage }));
import { getCodexUsage } from "open-sse/services/usage/codex.js";

afterEach(() => fetchUsage.mockReset());

const probe = async (primary, account = "workspace") => {
  fetchUsage.mockResolvedValueOnce(Response.json({ account_id: account, rate_limit: { primary_window: primary } }));
  return getCodexUsage("fixture", null, { force: true, accountId: "workspace" });
};
describe("Codex cap evidence", () => {
  it("uses the selected workspace and recognizes a weekly-only subscription", async () => {
    const result = await probe({ used_percent: 40, limit_window_seconds: 604800 });
    expect(result.quotas.weekly.used).toBe(40);
    expect(result.quotas.session).toBeUndefined();
    expect(fetchUsage.mock.calls.at(-1)[1]).toMatchObject({ redirect: "error", headers: { "ChatGPT-Account-ID": "workspace" } });
    expect((await probe({ used_percent: 0 }, "different")).quotas).toBeUndefined();
  });
  it("does not infer zero usage from incomplete or unrecognized counters", async () => {
    for (const window of [{}, { used_percent: -1 }, { used_percent: 130 }, { used_percent: 0, limit_window_seconds: 3600 }]) {
      expect((await probe(window)).quotas.session).toBeNull();
    }
    expect((await probe({ used_percent: 0 })).quotas.session.used).toBe(0);
  });

  it("reads a split UTF-8 character without comparing decoded bytes to a compressed length", async () => {
    const bytes = new TextEncoder().encode('{"plan_type":"猫","rate_limit":{"primary_window":{"used_percent":12}}}');
    const split = bytes.indexOf(0xe7) + 1;
    fetchUsage.mockResolvedValueOnce(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.subarray(0, split));
        controller.enqueue(bytes.subarray(split));
        controller.close();
      },
    }), { headers: { "content-encoding": "gzip", "content-length": "40" } }));
    expect(await getCodexUsage("fixture")).toMatchObject({ plan: "猫", quotas: { session: { used: 12 } } });
    expect(fetchUsage.mock.calls[0][1].redirect).toBe("error");
  });

  it.each([
    ["partial transfer", { status: 206 }],
    ["partial range", { headers: { "content-range": "bytes 0-50/80" } }],
    ["short body", { headers: { "content-length": "500" } }],
  ])("rejects a parseable %s as cap or recovery evidence", async (_name, init) => {
    const rate_limit = { allowed: true, limit_reached: false, primary_window: { used_percent: 0, reset_at: 4102444800 } };
    fetchUsage.mockResolvedValueOnce(Response.json({ rate_limit }, init));
    await expect(getCodexUsage("fixture", null, { force: true, recoveryAccountId: "workspace" }))
      .rejects.toThrow("Failed to fetch Codex usage");
  });

  it("cancels an oversized stream without waiting for transport cleanup", async () => {
    const cancel = vi.fn(() => new Promise(() => {}));
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"rate_limit":{"primary_window":{"used_percent":0}}}'));
        controller.enqueue(new Uint8Array(UPSTREAM_QUOTA_MAX_RESPONSE_BYTES).fill(32));
      },
      cancel,
    }, { highWaterMark: 0 });
    fetchUsage.mockResolvedValueOnce(new Response(stream));
    await expect(getCodexUsage("fixture", null, { force: true })).rejects.toThrow("Failed to fetch Codex usage");
    expect(cancel).toHaveBeenCalledOnce();
    expect(stream.locked).toBe(false);
  });

  it("sanitizes protocol and transport errors but retains the caller's abort reason", async () => {
    fetchUsage.mockRejectedValueOnce(new Error("https://proxy.invalid/?token=fixture-private"))
      .mockResolvedValueOnce(new Response('{"fixture-private":'))
      .mockResolvedValueOnce(new Response(new Uint8Array([123, 34, 255, 34, 58, 48, 125])));
    for (let i = 0; i < 3; i++) {
      await expect(getCodexUsage("fixture-private")).rejects.toThrow(/^Failed to fetch Codex usage\.$/);
    }
    const controller = new AbortController();
    controller.abort(new Error("caller stopped"));
    await expect(getCodexUsage("fixture", null, { signal: controller.signal })).rejects.toBe(controller.signal.reason);
    expect(fetchUsage).toHaveBeenCalledTimes(3);
  });
});
