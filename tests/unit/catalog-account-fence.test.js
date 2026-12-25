import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Exercise real SQLite read, import and credential-epoch fences. Only transport,
// authentication of the local dashboard, and upstream grants are synthetic.
const io = vi.hoisted(() => ({ fetch: vi.fn(), proxy: vi.fn(), refresh: vi.fn() }));
vi.mock("@/dashboardGuard", () => ({ hasValidCliToken: async () => true, isAuthenticated: async () => false }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: io.proxy }));
vi.mock("open-sse/utils/proxyFetch.js", async load => ({ ...await load(), proxyAwareFetch: io.fetch }));
vi.mock("@/sse/services/tokenRefresh", async load => ({ ...await load(), refreshGoogleToken: io.refresh, refreshCodexToken: io.refresh }));

let root, dataDir, db, dashboard, publicList, buildModelsList, nativeList, info, combos;
const consent = "KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED";
const grant = { accessToken: "synthetic-rotated", refreshToken: "synthetic-rotated-grant", expiresIn: 3600 };
const create = (provider, overrides = {}) => db.createProviderConnection({
  name: "synthetic-account", provider, authType: "oauth", isActive: true, testStatus: "active",
  accessToken: "synthetic-access", refreshToken: "synthetic-grant", ...overrides,
});
const lookup = (id, refresh = true, signal = new AbortController().signal) => dashboard({
  nextUrl: new URL(`http://localhost/api/providers/${id}/models${refresh ? "?refresh=1" : ""}`), signal,
}, { params: Promise.resolve({ id }) });
const catalog = id => Response.json({ models: [{ id }] });
const denial = (reason, status = 403) => Response.json([{ response: { error: {
  status: "PERMISSION_DENIED", code: 7, message: "private-echo", details: [{
    "@type": "type.googleapis.com/google.rpc.ErrorInfo", domain: "cloudcode-pa.googleapis.com", reason,
    metadata: { appeal_url: "https://private.invalid/appeal", validation_url: "https://private.invalid/verify" },
  }],
} } }], { status });
const list = async () => {
  const response = await publicList();
  expect(response.status).toBe(200);
  return (await response.json()).data;
};

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "kitsune-catalog-fences-"));
  dataDir = join(root, "data");
  vi.stubEnv("HOME", root);
  vi.stubEnv("DATA_DIR", dataDir);
  vi.stubEnv("KITSUNE_ROUTER_MIGRATION", "skip");
  vi.stubEnv("MODEL_CATALOG_SYNC", "off");
  vi.stubEnv("KITSUNE_OFFICIAL_AGENT_ONLY", "1");
  vi.stubGlobal("_dbAdapter", undefined);
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  ({ GET: dashboard } = await import("@/app/api/providers/[id]/models/route.js"));
  ({ GET: publicList, buildModelsList } = await import("@/app/api/v1/models/route.js"));
  ({ GET: nativeList } = await import("@/app/api/v1beta/models/route.js"));
  ({ GET: info } = await import("@/app/api/v1/models/info/route.js"));
  ({ GET: combos } = await import("@/app/api/combos/discovery/route.js"));
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected network request"); }));
});
beforeEach(() => {
  vi.stubEnv(consent, "antigravity,gemini-cli");
  io.fetch.mockReset().mockRejectedValue(new Error("Unexpected catalog request"));
  io.proxy.mockReset().mockResolvedValue({});
  io.refresh.mockReset().mockResolvedValue(grant);
});
afterEach(async () => {
  await db.closeDb();
  await rm(dataDir, { recursive: true, force: true });
  expect(fetch).not.toHaveBeenCalled();
});
afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
  await rm(root, { recursive: true, force: true });
});

describe("catalog authorization before side effects", () => {
  it.each(["restricted", "needs_reauth"])("rejects %s even when a legacy row is still marked active", async testStatus => {
    for (const provider of ["ag", "gc", "cx", "claude", "kiro", "grok-cli", "openai", "openai-compatible-fixture", "tokenrouter"]) {
      const { id } = await create(provider, { testStatus, apiKey: "synthetic-key" });
      const before = await db.getProviderConnectionById(id);
      for (const force of [false, true]) {
        const response = await lookup(id, force);
        expect(response.status).toBe(testStatus === "restricted" ? 403 : 401);
        expect(response.headers.get("x-should-retry")).toBe("false");
        expect(await response.text()).not.toMatch(/synthetic|models/);
      }
      expect(await db.getProviderConnectionById(id)).toEqual(before);
    }
    expect((await list()).some(row => ["ag", "gc", "cx", "claude", "openai", "tokenrouter"].includes(row.owned_by))).toBe(false);
    expect(io.proxy).not.toHaveBeenCalled();
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.fetch).not.toHaveBeenCalled();
  });

  it.each([["ag", "antigravity"], ["gc", "gemini-cli"]])("rechecks actual server consent for %s after proxy resolution, after metadata, and on a warm public list", async (provider, profile) => {
    const { id } = await create(provider);
    const before = await db.getProviderConnectionById(id);
    vi.stubEnv(consent, "");
    expect((await lookup(id)).status).toBe(403);
    expect(io.proxy).not.toHaveBeenCalled();
    vi.stubEnv(consent, profile);
    io.proxy.mockImplementationOnce(async () => { vi.stubEnv(consent, ""); return {}; });
    expect((await lookup(id)).status).toBe(403);
    expect(io.fetch).not.toHaveBeenCalled();
    vi.stubEnv(consent, profile);
    io.fetch.mockImplementationOnce(async () => { vi.stubEnv(consent, ""); return denial("TOS_VIOLATION"); });
    expect((await lookup(id)).status).toBe(403);
    expect(await db.getProviderConnectionById(id)).toEqual(before);
    vi.stubEnv(consent, profile);
    io.fetch.mockResolvedValueOnce(catalog("permitted-model"));
    expect((await list()).some(row => row.id.endsWith("/permitted-model"))).toBe(true);
    vi.stubEnv(consent, "");
    expect((await list()).some(row => row.owned_by === provider)).toBe(false);
    expect(io.fetch).toHaveBeenCalledTimes(2);
    expect(io.refresh).not.toHaveBeenCalled();
  });

  it("removes saved Code Assist aliases from native discovery and passive info without hiding Gemini API models", async () => {
    await create("ag", { providerSpecificData: { enabledModels: ["gemini-4-argon"] } });
    await create("gemini", { authType: "apikey", apiKey: "fixture-key", providerSpecificData: { enabledModels: ["gemini-3.8-flash"] } });
    const names = async () => (await (await nativeList()).json()).models.map(row => row.name);
    const getInfo = () => info(new Request("http://localhost/v1/models/info?id=ag/gemini-4-argon"));
    expect(await names()).toContain("models/ag/gemini-4-argon");
    expect((await getInfo()).status).toBe(200);
    vi.stubEnv(consent, "gemini-cli");
    const after = await names();
    expect(after).not.toContain("models/ag/gemini-4-argon");
    expect(after).toContain("models/gemini/gemini-3.8-flash");
    expect((await getInfo()).status).toBe(404);
    expect(io.fetch).not.toHaveBeenCalled();
    expect(io.proxy).not.toHaveBeenCalled();
  });

  it.each(["codex", "gemini-cli"])("uses the committed %s grant for one authorized retry, then records a new denial against that proof", async provider => {
    const { id } = await create(provider);
    io.fetch.mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(provider === "codex" ? Response.json({ error: { code: "account_disabled" } }, { status: 403 })
        : denial("VALIDATION_REQUIRED"));
    expect((await lookup(id)).status).toBe(403);
    expect(io.fetch.mock.calls.map(([, init]) => init.headers.Authorization)).toEqual(["Bearer synthetic-access", "Bearer synthetic-rotated"]);
    expect(io.refresh).toHaveBeenCalledOnce();
    expect(await db.getProviderConnectionById(id)).toMatchObject({
      accessToken: grant.accessToken, refreshToken: grant.refreshToken, testStatus: "restricted", isActive: false,
    });
  });

  it("does not apply a Google grant or start another lookup if consent is withdrawn mid-exchange", async () => {
    const { id } = await create("gemini-cli");
    const before = await db.getProviderConnectionById(id);
    io.fetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
    io.refresh.mockImplementationOnce(async () => { vi.stubEnv(consent, "antigravity"); return grant; });
    const response = await lookup(id);
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe("official_agent_required");
    expect(await db.getProviderConnectionById(id)).toEqual(before);
    expect(io.refresh).toHaveBeenCalledOnce();
    expect(io.fetch).toHaveBeenCalledOnce();
  });
});

describe("typed account decisions belong to the selected registration", () => {
  it.each([
    ["antigravity", "TOS_VIOLATION", 403], ["ag", "WORKSPACE_TOS_VIOLATION_CONTACT_SUPPORT", 200],
    ["gemini-cli", "VALIDATION_REQUIRED", 403], ["gc", "USER_SUSPENDED", 403],
  ])("quarantines an intact %s RPC batch (%s) without a static fallback, identity change or URL disclosure", async (provider, reason, status) => {
    const { id } = await create(provider);
    io.fetch.mockResolvedValueOnce(denial(reason, status));
    const response = await lookup(id);
    expect(response.status).toBe(403);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.text()).not.toMatch(/models|private|https:|synthetic|TOS_VIOLATION/);
    const saved = await db.getProviderConnectionById(id);
    expect(saved).toMatchObject({ providerAccessFailure: reason, isActive: false, testStatus: "restricted" });
    expect(saved.lastError).not.toMatch(/private|https:|synthetic/);
    expect((await lookup(id)).status).toBe(403);
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.refresh).not.toHaveBeenCalled();
  });

  it.each([
    ["codex", 403, { error: { code: "workspace_deactivated" } }, "providerAccessFailure", "account_deactivated"],
    ["claude", 403, { type: "error", error: { type: "permission_error", code: "account_on_hold" } }, "claudeAccessFailure", "claude_account_on_hold"],
    ["openai", 200, { error: { code: "account_suspended" } }, "providerAccessFailure", "account_suspended"],
    ["kiro", 401, { error: { code: "credential_revoked" } }, "providerAccessFailure", "credential_revoked"],
    ["grok-cli", 403, { error: { code: "user_disabled" } }, "providerAccessFailure", "account_deactivated"],
  ])("records a %s refusal and does not perform a grant exchange", async (provider, status, body, field, reason) => {
    const { id } = await create(provider);
    io.fetch.mockResolvedValueOnce(Response.json(body, { status }));
    const result = await lookup(id);
    expect(result.status).toBe(status === 401 ? 401 : 403);
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect(await db.getProviderConnectionById(id)).toMatchObject({
      [field]: reason, isActive: false, testStatus: status === 401 ? "needs_reauth" : "restricted",
    });
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.refresh).not.toHaveBeenCalled();
  });

  it("does not rotate Codex or persist an account ban for a request-only official-client requirement", async () => {
    const { id } = await create("codex");
    const before = await db.getProviderConnectionById(id);
    io.fetch.mockResolvedValueOnce(Response.json({ error: {
      type: "forbidden_error", message: "This account only allows Codex official clients",
    } }, { status: 403 }));
    const response = await lookup(id);
    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("upstream_request_blocked");
    expect(await db.getProviderConnectionById(id)).toEqual(before);
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.refresh).not.toHaveBeenCalled();
  });

  it("keeps both incomplete policy material and quoted text out of persistent state", async () => {
    const { id } = await create("openai");
    const before = await db.getProviderConnectionById(id);
    io.fetch.mockResolvedValueOnce(Response.json({ error: { code: "account_suspended" } }, { status: 403, headers: { "content-length": "999" } }))
      .mockResolvedValueOnce(Response.json({ error: { message: "account_suspended", param: "private" } }, { status: 403 }))
      .mockResolvedValueOnce(Response.json({ error: { code: "account_suspended" }, data: [{ id: "echo" }] }));
    for (const status of [403, 403, 502]) expect((await lookup(id)).status).toBe(status);
    expect(await db.getProviderConnectionById(id)).toEqual(before);
  });

  it("uses the public immutable snapshot fence on a denial, without advertising aliases or exchanging credentials", async () => {
    const { id } = await create("antigravity");
    await db.setModelAlias("saved", "ag/fixture-model");
    io.fetch.mockResolvedValueOnce(denial("TOS_VIOLATION_CONTACT_SUPPORT"));
    expect((await list()).some(row => row.owned_by === "ag")).toBe(false);
    expect(await db.getProviderConnectionById(id)).toMatchObject({ isActive: false, testStatus: "restricted", providerAccessFailure: "TOS_VIOLATION_CONTACT_SUPPORT" });
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.refresh).not.toHaveBeenCalled();
  });

  it.each(["public", "combo"])("does not probe a sibling during %s cache reconciliation, but permits a new independent listing", async surface => {
    const first = await create("antigravity");
    await create("antigravity", { accessToken: "synthetic-sibling", refreshToken: "sibling-refresh" });
    io.fetch.mockResolvedValueOnce(denial("TOS_VIOLATION")).mockResolvedValueOnce(catalog("independent"));
    const rows = surface === "public" ? await list() : (await (await combos(new Request("http://localhost/api/combos/discovery"))).json()).data;
    expect(rows.some(row => row.owned_by === "ag")).toBe(false);
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(await db.getProviderConnectionById(first.id)).toMatchObject({ isActive: false, testStatus: "restricted" });
    expect((await list()).some(row => row.id === "ag/independent")).toBe(true);
    expect(io.fetch.mock.calls.map(([, init]) => init.headers.Authorization)).toEqual(["Bearer synthetic-access", "Bearer synthetic-sibling"]);
  });

  it.each(["codex", "gemini-cli"])("does not exchange a rejected %s proof after an operator disables the account", async provider => {
    const { id } = await create(provider);
    io.fetch.mockImplementationOnce(async () => {
      await db.updateProviderConnection(id, { testStatus: "restricted" });
      return new Response(null, { status: 401 });
    });
    expect((await lookup(id)).status).toBe(409);
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(await db.getProviderConnectionById(id)).toMatchObject({ testStatus: "restricted", accessToken: "synthetic-access" });
  });

  it("does not apply a late rotation or return metadata after an identical-token disable/enable cycle", async () => {
    const { id } = await create("codex");
    io.fetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
    io.refresh.mockImplementationOnce(async () => {
      await db.updateProviderConnection(id, { isActive: false });
      await db.updateProviderConnection(id, { isActive: true });
      return grant;
    });
    expect((await lookup(id)).status).toBe(409);
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(await db.getProviderConnectionById(id)).toMatchObject({ accessToken: "synthetic-access", refreshToken: "synthetic-grant" });
  });

  it("does not write a previous registration's Google denial to a replacement using the same access token", async () => {
    const { id } = await create("antigravity");
    const started = Promise.withResolvers();
    const late = Promise.withResolvers();
    io.fetch.mockImplementationOnce(() => { started.resolve(); return late.promise; });
    const previous = lookup(id);
    await started.promise;
    await db.updateProviderConnection(id, { refreshToken: "replacement-registration" });
    io.fetch.mockResolvedValueOnce(catalog("replacement"));
    const replacement = lookup(id);
    late.resolve(denial("TOS_VIOLATION"));
    expect((await previous).status).toBe(409);
    expect((await (await replacement).json()).models).toMatchObject([{ id: "replacement" }]);
    expect(await db.getProviderConnectionById(id)).toMatchObject({ refreshToken: "replacement-registration", testStatus: "active", isActive: true });
    expect(io.fetch).toHaveBeenCalledTimes(2);
  });

  it("stops before the second native catalog page if a grant is replaced during public discovery", async () => {
    const { id } = await create("claude");
    io.fetch.mockImplementationOnce(async () => {
      await db.updateProviderConnection(id, { refreshToken: "new-registration" });
      return Response.json({ data: [{ id: "stale" }], has_more: true, last_id: "stale" });
    });
    const result = await buildModelsList(["llm"]);
    expect(result.some(row => row.id.endsWith("/stale"))).toBe(false);
    expect(io.fetch).toHaveBeenCalledOnce();
  });
});
