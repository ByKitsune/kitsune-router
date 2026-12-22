import { describe, expect, it, vi } from "vitest";
const fetchUsage = vi.hoisted(() => vi.fn());
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: fetchUsage }));
import { getCodexUsage } from "open-sse/services/usage/codex.js";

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
});
