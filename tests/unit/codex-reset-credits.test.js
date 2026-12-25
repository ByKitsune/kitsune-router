import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBunSqliteAdapter } from "@/lib/db/adapters/bunSqliteAdapter.js";
import { TABLES, buildCreateTableSql } from "@/lib/db/schema.js";
import { UPSTREAM_QUOTA_MAX_RESPONSE_BYTES, UPSTREAM_QUOTA_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";
import { dedupRefresh } from "open-sse/services/tokenRefresh/dedup.js";
import { consumeCodexRateLimitResetCredit, getCodexRateLimitResetCredits } from "open-sse/services/usage/codex.js";
import { GET, POST } from "@/app/api/usage/[connectionId]/codex-reset-credits/route.js";

const io = vi.hoisted(() => ({
  fetch: vi.fn(), read: vi.fn(), update: vi.fn(), proxy: vi.fn(), authorized: vi.fn(),
  needsRefresh: vi.fn(), refresh: vi.fn(), adapter: vi.fn(),
}));
vi.mock("open-sse/index.js", () => ({}));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.fetch }));
vi.mock("@/dashboardGuard", () => ({ hasValidCliToken: async () => false, isAuthenticated: io.authorized }));
vi.mock("@/lib/localDb", () => ({ getProviderConnectionById: io.read, updateProviderConnection: io.update }));
vi.mock("@/lib/db/driver.js", () => ({ getAdapterSync: io.adapter }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: io.proxy }));
vi.mock("open-sse/executors/index.js", () => ({
  getExecutor: () => ({ needsRefresh: io.needsRefresh, refreshCredentials: io.refresh }),
}));

const now = Date.parse("2026-07-01T00:00:00Z");
const pausedUntil = new Date(now + 60_000).toISOString();
const policy = { proxyPoolId: "pool", strictProxy: true, vercelRelayUrl: "https://relay.invalid" };
const early = { id: "early", status: "available", expires_at: "2026-07-01T02:00:00+01:00" };
const late = { id: "late", status: "available", expires_at: "2026-07-02T00:00:00Z" };
const listing = (...credits) => Response.json({ credits, available_count: credits.length });
const success = () => Response.json({ code: "reset", windows_reset: 1 });
const denied = () => Response.json({ error: "private-token" }, { status: 401 });
const rotated = { accessToken: "new-access", refreshToken: "new-refresh" };
const outbound = () => io.fetch.mock.calls.map(([, init]) => init.method);
let row, directory, firstDb, secondDb;

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), "codex-reset-"));
  const file = join(directory, "test.sqlite");
  firstDb = await createBunSqliteAdapter(file);
  firstDb.exec(buildCreateTableSql("_meta", TABLES._meta));
  secondDb = await createBunSqliteAdapter(file);
});

afterAll(() => {
  secondDb?.close();
  firstDb?.close();
  if (directory) rmSync(directory, { recursive: true, force: true });
});

function call(handler = POST, init = {}, connectionId = "conn_1") {
  const request = new Request(`http://localhost/api/usage/${connectionId}/codex-reset-credits`,
    { method: handler === GET ? "GET" : "POST", ...init });
  return handler(request, { params: Promise.resolve({ connectionId }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  firstDb.exec("DELETE FROM _meta");
  io.adapter.mockReturnValue(firstDb);
  vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(now);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected direct network request"); }));
  row = {
    provider: "codex", id: "conn_1", authType: "oauth", isActive: true, credentialEpoch: "original",
    accessToken: "old-access", refreshToken: "old-refresh", _writeFence: { importRevision: 2 },
    providerSpecificData: { workspaceId: "chosen", chatgptAccountId: "imported", accountId: "legacy", proxyPoolId: "pool" },
  };
  io.authorized.mockResolvedValue(true);
  io.read.mockImplementation(async () => row);
  io.update.mockImplementation(async (_id, patch) => {
    row = { ...row, ...patch };
    return row;
  });
  io.proxy.mockResolvedValue(policy);
  io.needsRefresh.mockReturnValue(false);
  io.refresh.mockResolvedValue(rotated);
});

afterEach(() => {
  const directFetch = globalThis.fetch;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  expect(directFetch).not.toHaveBeenCalled();
});

describe("Codex reset credits (#6088)", () => {
  it("GET refreshes first and returns only normalized credit details without spending", async () => {
    io.needsRefresh.mockReturnValue(true);
    io.fetch.mockResolvedValueOnce(Response.json({
      available_count: 1, private: "private-token",
      credits: [
        { ...early, granted_at: "2026-06-18T00:25:18Z" },
        { status: "redeemed", granted_at: "bad-date", expires_at: null },
        { status: "private-token", id: { private: "private-token" } },
      ],
    }));
    const res = await call(GET);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(await res.json()).toEqual({
      availableCount: 1,
      credits: [
        { id: "early", status: "available", grantedAt: "2026-06-18T00:25:18.000Z", expiresAt: "2026-07-01T01:00:00.000Z" },
        { id: null, status: "redeemed", grantedAt: null, expiresAt: null },
        { id: null, status: "unknown", grantedAt: null, expiresAt: null },
      ],
    });
    expect(outbound()).toEqual(["GET"]);
    expect(io.fetch.mock.calls[0][1].headers.Authorization).toBe("Bearer new-access");
  });

  it("distinguishes an upstream 401 from private transport errors", async () => {
    io.fetch.mockResolvedValueOnce(denied()).mockRejectedValueOnce(new Error("https://proxy.invalid/?token=private-token"));
    await expect(getCodexRateLimitResetCredits("private-token")).rejects.toThrow(/^Codex reset credits API unavailable \(401\)\.$/);
    await expect(getCodexRateLimitResetCredits("private-token")).rejects.toThrow(/^Provider quota request failed\.$/);
  });

  it.each([GET, POST])("refreshes a rejected listing once for %s with the same account policy", async handler => {
    io.fetch.mockResolvedValueOnce(denied()).mockResolvedValueOnce(listing(early)).mockResolvedValueOnce(success());
    expect((await call(handler)).status).toBe(200);
    expect(outbound()).toEqual(handler === GET ? ["GET", "GET"] : ["GET", "GET", "POST"]);
    expect(io.refresh).toHaveBeenCalledOnce();
    const [, , proxy, signal] = io.refresh.mock.calls[0];
    expect(proxy).toMatchObject(policy);
    for (const [, init, route] of io.fetch.mock.calls.slice(1)) {
      expect(init.headers.Authorization).toBe("Bearer new-access");
      expect(init.headers["ChatGPT-Account-ID"]).toBe("chosen");
      expect(init.signal).toBe(signal);
      expect(route).toBe(proxy);
    }
  });

  it.each([
    [{ workspaceId: "chosen", chatgptAccountId: "imported", accountId: "legacy" }, "chosen"],
    [{ chatgptAccountId: "imported", accountId: "legacy" }, "imported"],
    [{ accountId: "legacy" }, "legacy"],
    [{}, null],
  ])("selects the earliest usable credit by expiry, preserving workspace %j for both calls", async (data, workspace) => {
    row = { ...row, authType: "access_token", providerSpecificData: data };
    io.fetch.mockResolvedValueOnce(listing(
      late, { ...early, id: "expired", expires_at: now - 1 }, { ...early, id: "ends-now", expires_at: now },
      { ...early, id: "redeemed", expires_at: now + 1, status: "redeemed" },
      { ...early, id: "held", usable_now: false, expires_at: now + 1 },
      { ...early, id: "future", granted_at: now + 1, expires_at: now + 2 },
      { ...early, id: null, credit_id: "chosen-credit", expires_at: String(now / 1000 + 60) },
      early, { ...early, id: "unknown", expires_at: null },
    )).mockResolvedValueOnce(Response.json({
      code: "reset", windows_reset: 2, message: "private-token", credit: { id: "chosen-credit", status: "redeemed", token: "private-token" },
    }));

    const res = await call(POST, { headers: { "sec-fetch-site": "same-origin" } });
    expect(res.status).toBe(200);
    const result = await res.json();
    expect(result).toMatchObject({ reset: true, code: "reset", windows_reset: 2, credit: { id: "chosen-credit" } });
    expect(JSON.stringify(result)).not.toContain("private-token");
    expect(result.redeemRequestId).toMatch(/^[a-f0-9-]{36}$/);
    expect(outbound()).toEqual(["GET", "POST"]);
    for (const [url, init, proxy] of io.fetch.mock.calls) {
      const suffix = init.method === "POST" ? "/consume" : "";
      expect(url).toBe("https://chatgpt.com/backend-api/wham/rate-limit-reset-credits" + suffix);
      expect(init.redirect).toBe("error");
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(new Headers(init.headers).get("chatgpt-account-id")).toBe(workspace);
      expect(init.headers.Authorization).toBe("Bearer old-access");
      expect(proxy).toMatchObject(policy);
    }
    expect(JSON.parse(io.fetch.mock.calls[1][1].body)).toEqual({
      credit_id: "chosen-credit", redeem_request_id: result.redeemRequestId,
    });
    expect(io.refresh).not.toHaveBeenCalled();
  });

  it.each([
    ["empty list", []],
    ["no usable ID", [null, undefined, " ", 1, {}, "bad\nid", "x".repeat(257)].map(id => ({ ...early, id }))],
    ["unknown or invalid expiry", [null, undefined, "not-a-time", "2027-02-30T00:00:00Z", "2027-01-01T12:00:00", 999_999_999_999]
      .map(expires_at => ({ ...early, expires_at }))],
    ["expired or already spent", [{ ...early, expires_at: now }, { ...late, status: "redeemed" }]],
    ["conflicting entries", [early, { ...early, status: "redeemed" }]],
  ])("does not post a default redemption for %s", async (_reason, credits) => {
    io.fetch.mockResolvedValueOnce(listing(...credits));
    const res = await call();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "no_credit", reset: false, windows_reset: 0, message: "No Codex reset credits available." });
    expect(outbound()).toEqual(["GET"]);
  });

  it.each([undefined, "", " ", {}, "a".repeat(257)])("refuses implicit or invalid IDs in the consume service: %j", async id => {
    await expect(consumeCodexRateLimitResetCredit("token", "server-id", policy, id)).rejects.toThrow(/credit IDs required/);
    expect(io.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["not an administrator", null, 401], ["cross-site form", { "sec-fetch-site": "cross-site" }, 403],
    ["sibling origin", { "sec-fetch-site": "same-site" }, 403], ["foreign origin", { origin: "https://other.invalid" }, 403],
  ])("blocks %s before reading credentials", async (_name, headers, status) => {
    if (!headers) io.authorized.mockResolvedValue(false);
    expect((await call(POST, { headers: headers || {} })).status).toBe(status);
    expect(io.read).not.toHaveBeenCalled();
    expect(io.fetch).not.toHaveBeenCalled();
  });

  it("rejects caller-supplied redemption data without reading or spending any credit", async () => {
    expect((await call(POST, { body: '{"credit_id":"late","redeem_request_id":"client"}' })).status).toBe(400);
    expect(io.fetch).not.toHaveBeenCalled();
  });

  it.each([
    [{ provider: "other" }, 400], [{ authType: "apikey" }, 400], [{ isActive: false }, 409],
    [{ accessToken: null }, 401], [{ accessToken: "  " }, 401], [{ accessToken: "undefined" }, 401], [{ refreshToken: {} }, 401],
    [{ providerSpecificData: { workspaceId: "bad\nid" } }, 502],
  ])("rejects invalid account credentials %j without dispatching", async (patch, status) => {
    row = { ...row, ...patch };
    expect((await call()).status).toBe(status);
    expect(io.fetch).not.toHaveBeenCalled();
    expect(io.refresh).not.toHaveBeenCalled();
  });

  it.each([
    ["access_token", { testStatus: "restricted" }, 403, "upstream_account_restricted"],
    ["oauth", { testStatus: "needs_reauth" }, 401, "codex_auth_required"],
    ["oauth", { providerAccessFailure: "account_suspended", isActive: false }, 403, "upstream_account_restricted"],
    ["access_token", { providerAccessFailure: "credential_revoked" }, 401, "codex_auth_required"],
    ["access_token", { providerAccessFailure: "private-token" }, 403, "upstream_account_restricted"],
  ])("blocks listing and spending for %s under a stored hold %j", async (authType, patch, status, code) => {
    row = { ...row, authType, lastError: "private-token", ...patch };
    io.needsRefresh.mockReturnValue(true);
    for (const handler of [GET, POST]) {
      const res = await call(handler);
      expect(res.status).toBe(status);
      expect(res.headers.get("x-should-retry")).toBe("false");
      const result = await res.json();
      expect(result).toMatchObject({ code, reset: false, windows_reset: 0 });
      expect(JSON.stringify(result)).not.toMatch(/old-access|old-refresh|private-token/);
    }
    expect(outbound()).toEqual([]);
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.update).not.toHaveBeenCalled();
  });

  it.each([
    { isActive: false }, { authType: "access_token", pausedUntil }, { pausedUntil },
  ])("allows manual inspection, not spending, for %j", async patch => {
    row = { ...row, ...patch, testStatus: "error", lastError: "account_suspended" };
    io.fetch.mockResolvedValueOnce(listing(early));
    const res = await call(GET);
    expect(res.status).toBe(200);
    expect((await res.json()).availableCount).toBe(1);
    expect((await (await call()).json()).code).toBe("connection_changed");
    expect(outbound()).toEqual(["GET"]);
    expect(io.update).not.toHaveBeenCalled();
  });

  it("does not inspect a disabled connection with an expired bearer or try to renew it", async () => {
    row = { ...row, isActive: false, expiresAt: new Date(now).toISOString() };
    expect((await call(GET)).status).toBe(401);
    expect(outbound()).toEqual([]);
    expect(io.refresh).not.toHaveBeenCalled();
  });

  it.each([
    [GET, { testStatus: "needs_reauth" }, 401],
    [GET, { providerAccessFailure: "account_suspended" }, 403],
    [POST, { pausedUntil }, 409],
    [POST, { isActive: false }, 409],
    [POST, { credentialEpoch: "same-proof-replacement" }, 409],
  ])("rechecks access-token %s after a proxy lookup outlives %j", async (handler, patch, status) => {
    row = { ...row, authType: "access_token" };
    io.proxy.mockImplementationOnce(async () => {
      row = { ...row, ...patch };
      return policy;
    });
    expect((await call(handler)).status).toBe(status);
    expect(outbound()).toEqual([]);
    expect(io.update).not.toHaveBeenCalled();
  });

  it("does not list credits under a lease lost during proxy setup", async () => {
    row = { ...row, authType: "access_token" };
    io.proxy.mockImplementationOnce(async () => {
      secondDb.exec("DELETE FROM _meta");
      return policy;
    });
    expect((await (await call()).json()).code).toBe("connection_changed");
    expect(outbound()).toEqual([]);
  });

  it.each([
    ["missing list", () => Response.json({ available_count: 1 })],
    ["wrong workspace", () => Response.json({ account_id: "other", credits: [early] })],
    ["foreign credit", () => listing({ ...early, workspace_id: "other" })],
    ["redirect", () => Response.redirect("https://other.invalid/", 307)],
    ["denial", () => Response.json({ error: "expired private-token" }, { status: 403 })],
    ["transport", () => { throw Object.assign(new Error("401 expired private-token"), { status: 401 }); }],
    ["partial", () => Response.json({ credits: [early] }, { status: 206 })],
  ])("never spends after a listing failure: %s", async (_reason, response) => {
    io.fetch.mockImplementationOnce(response);
    const res = await call();
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain("private-token");
    expect(outbound()).toEqual(["GET"]);
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.update).not.toHaveBeenCalled();
  });

  it.each([
    [{ accessToken: "replacement" }], [{ refreshToken: "replacement" }], [{ providerSpecificData: { workspaceId: "changed" } }],
    [{ _writeFence: { importRevision: 3 } }], [{ isActive: false }], [{ pausedUntil }],
    [{ credentialEpoch: "same-proof-replacement" }],
  ])("rejects a listing that outlived an account change %j", async patch => {
    io.fetch.mockImplementationOnce(async () => {
      row = { ...row, ...patch };
      return listing(early);
    });
    expect((await call()).status).toBe(409);
    expect(outbound()).toEqual(["GET"]);
  });

  it.each([
    [GET, { providerAccessFailure: "credential_revoked" }, 401],
    [GET, { credentialEpoch: "same-proof-replacement" }, 409],
    [POST, { testStatus: "restricted" }, 403],
    [POST, { testStatus: "needs_reauth" }, 401],
    [POST, { pausedUntil }, 409],
  ])("withholds the %s listing and never spends after %j", async (handler, patch, status) => {
    row = { ...row, authType: "access_token" };
    io.fetch.mockImplementationOnce(async () => {
      row = { ...row, ...patch };
      return listing({ ...early, id: "stale-credit" });
    });
    const res = await call(handler);
    expect(res.status).toBe(status);
    expect(await res.text()).not.toContain("stale-credit");
    expect(outbound()).toEqual(["GET"]);
    expect(io.update).not.toHaveBeenCalled();
  });

  it.each([
    ["list", { testStatus: "needs_reauth" }, 401],
    ["redeem", { credentialEpoch: "same-proof-replacement" }, 409],
    ["redeem", { providerAccessFailure: "account_suspended" }, 403],
  ])("does not renew or replay the %s after a 401 outlives %j", async (stage, patch, status) => {
    if (stage === "redeem") io.fetch.mockResolvedValueOnce(listing(early));
    io.fetch.mockImplementationOnce(async () => {
      row = { ...row, ...patch };
      return denied();
    });
    expect((await call()).status).toBe(status);
    expect(outbound()).toEqual(stage === "redeem" ? ["GET", "POST"] : ["GET"]);
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.update).not.toHaveBeenCalled();
  });

  it.each(["list", "redeem"])("honors a pause during OAuth recovery before retrying the %s", async stage => {
    if (stage === "redeem") io.fetch.mockResolvedValueOnce(listing(early));
    io.fetch.mockResolvedValueOnce(denied());
    io.refresh.mockImplementationOnce(async () => {
      row = { ...row, pausedUntil };
      return rotated;
    });
    const res = await call();
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("connection_changed");
    expect(outbound()).toEqual(stage === "redeem" ? ["GET", "POST"] : ["GET"]);
    expect(row).toMatchObject({ ...rotated, pausedUntil });
  });

  it("retries an explicit OAuth 401 with the same credit, proxy, workspace, and redemption ID", async () => {
    io.fetch.mockResolvedValueOnce(listing(late, early)).mockResolvedValueOnce(denied()).mockResolvedValueOnce(success());
    const res = await call();
    expect(res.status).toBe(200);
    expect(outbound()).toEqual(["GET", "POST", "POST"]);
    const [[, , proxy], [, first], [, retry, retryProxy]] = io.fetch.mock.calls;
    expect(io.refresh).toHaveBeenCalledOnce();
    expect(io.refresh.mock.calls[0][2]).toBe(proxy);
    expect(retryProxy).toBe(proxy);
    expect(first.headers.Authorization).toBe("Bearer old-access");
    expect(retry.headers.Authorization).toBe("Bearer new-access");
    expect(retry.headers["ChatGPT-Account-ID"]).toBe("chosen");
    expect(first.body).toBe(retry.body);
    expect(JSON.parse(first.body)).toEqual({ credit_id: "early", redeem_request_id: (await res.json()).redeemRequestId });
  });

  it.each([
    ["not OAuth", { authType: "access_token" }, rotated],
    ["no refresh grant", { refreshToken: null }, rotated],
    ["no new credential", {}, null],
    ["unchanged credential", {}, { accessToken: "old-access" }],
    ["failed refresh", {}, new Error("private-token")],
  ])("does not replay a rejected redemption with %s", async (_reason, patch, result) => {
    row = { ...row, ...patch };
    if (result instanceof Error) io.refresh.mockRejectedValueOnce(result);
    else io.refresh.mockResolvedValueOnce(result);
    io.fetch.mockResolvedValueOnce(listing(early)).mockResolvedValueOnce(denied());
    const res = await call();
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain("private-token");
    expect(outbound()).toEqual(["GET", "POST"]);
    if (patch.authType || !row.refreshToken) expect(io.refresh).not.toHaveBeenCalled();
  });

  it("does not replace a selected credit that expires during authorization refresh", async () => {
    io.refresh.mockImplementationOnce(async () => {
      vi.setSystemTime(now + 1000);
      return rotated;
    });
    io.fetch.mockResolvedValueOnce(listing({ ...early, expires_at: now + 1000 }, late)).mockResolvedValueOnce(denied());
    const res = await call();
    expect(res.status).toBe(409);
    expect((await res.json()).message).toMatch(/review/i);
    expect(outbound()).toEqual(["GET", "POST"]);
  });

  it.each([
    ["stale credit", () => Response.json({ code: "no_credit", message: "expired private-token" }), 409],
    ["removed credit", () => Response.json({ message: "private-token" }, { status: 404 }), 409],
    ["conflict", () => Response.json({ error: "private-token" }, { status: 409 }), 409],
    ["permission failure", () => Response.json({ message: "401 unauthorized private-token" }, { status: 403 }), 502],
    ["server error", () => Response.json({ code: "expired", message: "private-token" }, { status: 500 }), 502],
    ["transport loss", () => { throw new Error("401 expired private-token"); }, 502],
    ["unknown result", () => Response.json({ code: "private-token", message: "expired", windows_reset: 1 }), 502],
    ["mismatched credit", () => Response.json({ code: "reset", credit: { id: "late" } }), 502],
    ["mismatched receipt", () => Response.json({ code: "reset", redeem_request_id: "other-request" }), 502],
    ["contradictory auth rejection", () => Response.json({ code: "reset", windows_reset: 1 }, { status: 401 }), 502],
    ["corrupt auth rejection", () => new Response('{"code":"reset"', { status: 401 }), 502],
    ["workspace mismatch", () => Response.json({ code: "reset", chatgpt_account_id: "other" }), 502],
    ["redirect", () => Response.redirect("https://other.invalid/", 307), 502],
    ["truncated response", () => Response.json({ code: "reset" }, { headers: { "content-length": "500" } }), 502],
    ["partial range", () => Response.json({ code: "reset" }, { headers: { "content-range": "bytes 0-20/30" } }), 502],
    ["malformed JSON", () => new Response('{"private-token":"'), 502],
    ["invalid UTF-8", () => new Response(new Uint8Array([123, 34, 255, 34, 58, 49, 125])), 502],
  ])("does not replay or expose a %s after the POST", async (_reason, response, status) => {
    const warn = vi.spyOn(console, "warn");
    const error = vi.spyOn(console, "error");
    io.fetch.mockResolvedValueOnce(listing(early, late)).mockImplementationOnce(response);
    const res = await call();
    expect(res.status).toBe(status);
    const text = await res.text();
    expect(text).not.toContain("private-token");
    expect(text).not.toContain('"reset":true');
    expect(res.headers.get("x-should-retry")).toBe("false");
    expect(io.refresh).not.toHaveBeenCalled();
    expect(outbound()).toEqual(["GET", "POST"]);
    expect([...warn.mock.calls, ...error.mock.calls].flat().map(String).join(" ")).not.toContain("private-token");
  });

  it.each(["GET", "POST"])("cancels an oversized streaming %s response even if cleanup hangs", async method => {
    const cancel = vi.fn(() => new Promise(() => {}));
    const stream = new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(UPSTREAM_QUOTA_MAX_RESPONSE_BYTES + 1)); }, cancel,
    });
    if (method === "POST") io.fetch.mockResolvedValueOnce(listing(early));
    io.fetch.mockResolvedValueOnce(new Response(stream));
    expect((await call()).status).toBe(502);
    expect(cancel).toHaveBeenCalledOnce();
    expect(stream.locked).toBe(false);
    expect(outbound()).toEqual(method === "GET" ? ["GET"] : ["GET", "POST"]);
  });

  it.each(["GET", "POST"])("shares one deadline through a hanging %s body and cancels it", async method => {
    const deadline = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
    const entered = Promise.withResolvers();
    const cancelled = Promise.withResolvers();
    const body = new ReadableStream({ pull: () => entered.resolve(), cancel: () => cancelled.resolve() }, { highWaterMark: 0 });
    if (method === "POST") io.fetch.mockResolvedValueOnce(listing(early));
    io.fetch.mockResolvedValueOnce(new Response(body));
    const pending = call();
    await entered.promise;
    deadline.abort(new Error("private-token"));
    expect((await pending).status).toBe(504);
    await cancelled.promise;
    expect(io.fetch.mock.calls.every(([, init]) => init.signal.aborted)).toBe(true);
    expect(outbound()).toEqual(method === "GET" ? ["GET"] : ["GET", "POST"]);
  });

  it.each(["GET", "POST"])("stops waiting for %s headers on cancellation and discards a late response", async method => {
    const caller = new AbortController();
    const entered = Promise.withResolvers();
    const delayed = Promise.withResolvers();
    const cancelled = Promise.withResolvers();
    if (method === "POST") io.fetch.mockResolvedValueOnce(listing(early));
    io.fetch.mockImplementationOnce(() => { entered.resolve(); return delayed.promise; });
    const pending = call(POST, { signal: caller.signal });
    await entered.promise;
    caller.abort(new Error("private-token"));
    const res = await pending;
    expect(res.status).toBe(499);
    expect(await res.text()).not.toContain("private-token");
    delayed.resolve(new Response(new ReadableStream({ cancel: () => cancelled.resolve() })));
    await cancelled.promise;
    expect(io.refresh).not.toHaveBeenCalled();
    expect(outbound()).toEqual(method === "GET" ? ["GET"] : ["GET", "POST"]);
  });

  it("commits a rotating grant settling after caller cancellation without sending a reset", async () => {
    const caller = new AbortController();
    const entered = Promise.withResolvers();
    const grant = Promise.withResolvers();
    const committed = Promise.withResolvers();
    io.needsRefresh.mockReturnValue(true);
    io.refresh.mockImplementationOnce((credentials, log, proxy, signal) =>
      dedupRefresh("codex", credentials.refreshToken, () => {
        entered.resolve();
        return grant.promise;
      }, log, proxy, signal));
    io.update.mockImplementationOnce(async (_id, patch) => { committed.resolve(patch); return { ...row, ...patch }; });
    const pending = call(POST, { signal: caller.signal });
    await entered.promise;
    caller.abort(new Error("caller left"));
    expect((await pending).status).toBe(499);
    grant.resolve(rotated);
    expect(await committed.promise).toMatchObject(rotated);
    expect(io.fetch).not.toHaveBeenCalled();
    expect(io.refresh).toHaveBeenCalledOnce();
  });

  it.each(["abort", "transport loss"])("holds an ambiguous POST after %s until lease recovery, never auto-redeeming", async mode => {
    const caller = new AbortController();
    io.fetch.mockResolvedValueOnce(listing(early, late)).mockImplementationOnce(async () => {
      if (mode === "abort") caller.abort(new Error("caller left"));
      throw new Error("delivery unknown");
    });
    expect((await call(POST, { signal: caller.signal })).status).toBe(mode === "abort" ? 499 : 502);
    io.adapter.mockReturnValue(secondDb);
    expect((await (await call()).json()).code).toBe("reset_in_progress");
    vi.setSystemTime(now + 2 * UPSTREAM_QUOTA_TIMEOUT_MS);
    expect(outbound()).toEqual(["GET", "POST"]);
    io.fetch.mockResolvedValueOnce(listing(late)).mockResolvedValueOnce(success());
    expect((await call()).status).toBe(200);
    expect(JSON.parse(io.fetch.mock.calls.at(-1)[1].body).credit_id).toBe("late");
  });

  it("checks the deadline after SQLite waits even before the timeout callback can run", async () => {
    io.fetch.mockImplementationOnce(async () => {
      io.read.mockImplementationOnce(async () => {
        vi.setSystemTime(now + UPSTREAM_QUOTA_TIMEOUT_MS);
        return row;
      });
      return listing(early);
    });
    expect((await call()).status).toBe(504);
    expect(outbound()).toEqual(["GET"]);
  });

  it("does not dispatch or clear a successor's lease after an expired listing resumes", async () => {
    const listingStarted = Promise.withResolvers();
    const lateListing = Promise.withResolvers();
    const consuming = Promise.withResolvers();
    const confirmed = Promise.withResolvers();
    io.adapter.mockReturnValueOnce(firstDb).mockReturnValue(secondDb);
    io.fetch.mockImplementationOnce(() => { listingStarted.resolve(); return lateListing.promise; })
      .mockResolvedValueOnce(listing(late))
      .mockImplementationOnce(() => { consuming.resolve(); return confirmed.promise; });
    const expired = call();
    await listingStarted.promise;
    vi.setSystemTime(now + 2 * UPSTREAM_QUOTA_TIMEOUT_MS);
    const successor = call();
    await consuming.promise;
    lateListing.resolve(listing(early));
    try {
      expect((await expired).status).toBe(504);
      expect((await (await call()).json()).code).toBe("reset_in_progress");
      expect(outbound()).toEqual(["GET", "GET", "POST"]);
    } finally {
      confirmed.resolve(success());
      await successor;
    }
    expect((await successor).status).toBe(200);
  });

  it("rejects concurrent resets across independent SQLite handles, bundles and aliases but allows another workspace", async () => {
    io.adapter.mockReturnValueOnce(firstDb).mockReturnValue(secondDb);
    vi.resetModules();
    const other = await import("@/app/api/usage/[connectionId]/codex-reset-credits/route.js");
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    io.read.mockImplementation(async id => ({
      ...row, id, providerSpecificData: { workspaceId: id === "independent" ? "other" : "chosen" },
    }));
    io.fetch.mockImplementation(async (_url, init) => {
      if (init.method === "GET") return listing(early);
      if (init.headers["ChatGPT-Account-ID"] === "chosen") {
        entered.resolve();
        await release.promise;
      }
      return success();
    });
    const first = call();
    await entered.promise;
    try {
      for (const id of ["conn_1", "alias"]) {
        const duplicate = await call(other.POST, {}, id);
        expect(duplicate.status).toBe(409);
        expect((await duplicate.json()).code).toBe("reset_in_progress");
      }
      expect((await call(other.POST, {}, "independent")).status).toBe(200);
      expect(outbound()).toEqual(["GET", "POST", "GET", "POST"]);
    } finally {
      release.resolve();
      await first;
    }
    expect((await first).status).toBe(200);
    io.fetch.mockResolvedValueOnce(listing());
    expect((await call(other.POST)).status).toBe(409);
    expect(outbound().at(-1)).toBe("GET");
  });
});
