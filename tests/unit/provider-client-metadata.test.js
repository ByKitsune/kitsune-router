import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "@/app/api/providers/client/route.js";
import { PUT } from "@/app/api/providers/[id]/route.js";
import { createDashboardAuthToken } from "@/lib/auth/dashboardSession.js";
import { createBunSqliteAdapter } from "@/lib/db/adapters/bunSqliteAdapter.js";
import { TABLES, buildCreateTableSql } from "@/lib/db/schema.js";
import {
  createProviderConnection, getProviderConnectionById, getProviderConnections, updateProviderConnection,
} from "@/lib/db/repos/connectionsRepo.js";

const io = vi.hoisted(() => ({ db: null, list: vi.fn(), backfill: vi.fn(), cliToken: "fixture-cli-token" }));
vi.mock("@/lib/db/driver.js", () => ({ getAdapter: async () => io.db, getAdapterSync: () => io.db }));
vi.mock("@/lib/localDb", () => ({ getProviderConnections: io.list }));
vi.mock("@/models", async () => import("@/lib/db/repos/connectionsRepo.js"));
vi.mock("@/lib/oauth/providers", () => ({ backfillCodexEmails: io.backfill }));
vi.mock("@/shared/utils/machineId", () => ({ getConsistentMachineId: async () => io.cliToken }));

const cli = { "x-kitsune-router-cli-token": io.cliToken };
const call = (headers = cli, query = "") => GET(new NextRequest(`http://localhost/api/providers/client${query}`, { headers }));
const session = async () => ({ cookie: `auth_token=${await createDashboardAuthToken()}` });
const add = (provider, fields = {}) => createProviderConnection({
  provider, authType: "oauth", accessToken: "private-access", refreshToken: "private-refresh", testStatus: "active", ...fields,
});

beforeEach(async () => {
  vi.resetAllMocks();
  vi.stubEnv("JWT_SECRET", "synthetic-dashboard-secret-for-provider-client-tests");
  vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(new Date("2026-12-01T00:00:00Z"));
  io.db = await createBunSqliteAdapter(":memory:");
  for (const table of ["_meta", "kv", "providerConnections", "connectionRuntime"]) {
    io.db.exec(buildCreateTableSql(table, TABLES[table]));
  }
  io.list.mockImplementation(getProviderConnections);
});

afterEach(() => {
  io.db?.close();
  io.db = null;
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("paged quota account metadata", () => {
  it("rejects untrusted callers and an expired dashboard session before reading or backfilling accounts", async () => {
    const expired = await session();
    vi.setSystemTime(new Date("2026-12-02T00:01:00Z"));
    for (const headers of [{}, { authorization: "Bearer gateway-key" }, { "x-kitsune-router-cli-token": "wrong" }, expired]) {
      const response = await call(headers);
      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(await response.json()).toEqual({ error: "Unauthorized" });
    }
    expect(io.list).not.toHaveBeenCalled();
    expect(io.backfill).not.toHaveBeenCalled();
  });

  it("keeps the dashboard's bound Kiro profile and preserves omitted credentials across a metadata edit", async () => {
    const profile = {
      region: "eu-west-1", authMethod: "external_idp", profileArn: "arn:aws:codewhisperer:eu-west-1:123456789012:profile/example",
      proxyPoolId: "pool-a", connectionProxyEnabled: true, connectionNoProxy: "localhost,.example.test",
      baseUrl: "https://service.example.test:8443/prefix/v1/",
    };
    const data = {
      ...profile, clientSecret: "private-client", headers: { Authorization: "Bearer private-header" },
      connectionProxyUrl: "https://private-user:private-pass@proxy.test:8123/relay?region=eu&token=private-token#private-fragment",
      resourceUrl: "https://private-user:private-pass@resource.test/path", azureEndpoint: "https://host.test/v1?sig=private-signature",
    };
    const { id } = await add("kiro", { name: "Work", email: "work@example.test", providerSpecificData: data });
    const cached = await getProviderConnections();
    const headers = await session();
    const response = await call(headers);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const page = await response.json();
    expect(JSON.stringify(page)).not.toContain("private-");
    const [account] = page.connections;
    expect(account).toMatchObject({ id, name: "Work", email: "work@example.test", provider: "kiro" });
    expect(account.providerSpecificData).toEqual({ ...profile, connectionProxyUrl: "https://proxy.test:8123/relay?region=eu" });
    expect(cached[0].providerSpecificData).toEqual(data);

    const saved = await PUT(new NextRequest(`http://localhost/api/providers/${id}`, {
      method: "PUT", headers, body: JSON.stringify({ name: "Renamed", providerSpecificData: account.providerSpecificData }),
    }), { params: Promise.resolve({ id }) });
    expect(saved.status).toBe(200);
    expect(await getProviderConnectionById(id)).toMatchObject({
      name: "Renamed", accessToken: "private-access", refreshToken: "private-refresh", providerSpecificData: data,
    });
  });

  it("exposes the Claude billing guard only as an enabled boolean on a Claude OAuth connection", async () => {
    const caps = { requireExtraUsageOff: true, weekly: 80 };
    await add("claude", { quotaCaps: caps });
    await add("codex", { quotaCaps: caps });
    const { connections } = await (await call()).json();
    expect(connections.find(row => row.provider === "claude").quotaCaps).toEqual(caps);
    expect(connections.find(row => row.provider === "codex").quotaCaps).toEqual({ weekly: 80 });
  });

  it("pages the CLI's eligible accounts without dropping numeric IDs, limits, expiry or scheduling metadata", async () => {
    const fields = {
      name: "Second", email: "work@example.test", priority: 2, globalPriority: 0, defaultModel: "gpt-6.2-sol",
      pausedUntil: "2026-12-02T03:00:00Z", quotaCaps: { session: 62.5, weekly: 100 }, expiresAt: "1798761600000",
      providerSpecificData: { accountId: 1234, projectId: "team", connectionProxyUrl: "127.0.0.1:8123" },
    };
    const { id } = await add("codex", fields);
    await add("codex", { name: "First", priority: 1 });
    await add("codex", { name: "Hidden", isActive: false });
    await add("github", { expiresAt: 1798761600000, providerSpecificData: {
      githubUserId: 42, githubLogin: "operator", githubEmail: "operator@example.test", copilotToken: "private-copilot",
    } });
    await add("deepseek", { authType: "apikey", name: "Billing", apiKey: "private-api-key" });
    await add("codex", { authType: "apikey", name: "Unsupported key" });
    const response = await call(cli, "?provider=codex&accountStatus=active&pageSize=1&page=2");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      connections: [{ id, ...fields }], providerOptions: ["codex", "deepseek", "github"],
      pagination: { page: 2, pageSize: 1, total: 2, totalPages: 2 },
      totals: { eligibleConnections: 5, providerFilteredConnections: 3 },
    });
    const all = await (await call()).json();
    expect(all.connections.find(item => item.provider === "github")).toMatchObject({
      expiresAt: 1798761600000, providerSpecificData: { githubUserId: 42, githubLogin: "operator", githubEmail: "operator@example.test" },
    });
    expect(JSON.stringify(all)).not.toContain("private-");
  });

  it("keeps malformed imports and nested credential payloads out of labels, expiry, endpoints and caps", async () => {
    const secret = { token: "private-nested" };
    const row = { id: "one", provider: "codex", authType: "oauth" };
    io.list.mockResolvedValue([
      null, { ...row, id: secret }, { ...row, id: "../private-path" }, { ...row, provider: "kiro", authType: secret },
      { ...row, name: secret, email: [secret], displayName: 12, testStatus: secret, lastError: [secret], lastErrorAt: secret,
        expiresAt: secret, errorCode: secret, priority: { toString: secret }, isActive: secret, defaultModel: "Bearer private-model",
        quotaCaps: { session: 55, weekly: secret, secret: 70 },
        providerSpecificData: { profileArn: [secret], accountId: secret, githubUserId: secret, region: secret, authMethod: [secret],
          baseUrl: "https://host.test/#private-link", resourceUrl: "file:///private-location", azureEndpoint: secret,
          connectionProxyUrl: [secret], connectionProxyEnabled: secret, connectionNoProxy: "https://user:private-pass@proxy.test" } },
      { ...row, id: "two", quotaCaps: [secret], providerSpecificData: { connectionProxyUrl: "private-user:private-pass@proxy.test:8123" } },
    ]);
    const body = await (await call()).json();
    expect(body.connections).toEqual([
      { ...row, quotaCaps: { session: 55 }, providerSpecificData: {} },
      { ...row, id: "two", providerSpecificData: { connectionProxyUrl: "[invalid proxy URL]" } },
    ]);
    expect(JSON.stringify(body)).not.toContain("private-");
  });

  it("withholds opaque credential echoes and sensitive proxy parameters without changing the registration", async () => {
    const data = {
      region: "us-east-1", authMethod: "api_key", profileArn: "private-access",
      username: "password=private-password", connectionProxyUrl: "https://proxy.test?access_key=private-key",
      resourceUrl: "https://provider.test/v1/private-access",
    };
    const { id } = await add("kiro", { authType: "api_key", providerSpecificData: data, lastError: "Invalid private-access" });
    const body = await (await call()).json();
    expect(body.connections).toMatchObject([{ id, providerSpecificData: { region: "us-east-1", authMethod: "api_key" } }]);
    expect(JSON.stringify(body)).not.toContain("private-");
    expect((await getProviderConnectionById(id)).providerSpecificData).toEqual(data);
  });

  it.each([
    ["antigravity", { providerAccessFailure: "VALIDATION_REQUIRED" }, "restricted"],
    ["codex", { providerAccessFailure: "credential_revoked" }, "needs_reauth"],
    ["claude", { claudeAccessFailure: "claude_account_on_hold" }, "restricted"],
    ["claude", { claudeAccessFailure: "claude_reauth_required" }, "needs_reauth"],
    ["codex", { testStatus: "restricted" }, "restricted"],
    ["github", { testStatus: "needs_reauth" }, "needs_reauth"],
  ])("projects a saved %s hold (%j) without upstream details", async (provider, evidence, status) => {
    const { id } = await add(provider);
    await updateProviderConnection(id, { ...evidence, lastError: "private-provider-message https://provider.test/verify?plt=private-proof" });
    const { connections } = await (await call()).json();
    expect(connections).toMatchObject([{ id, testStatus: status }]);
    expect(JSON.stringify(connections)).not.toMatch(/private-|providerAccessFailure|claudeAccessFailure/);
  });

  it("redacts and bounds ordinary diagnostics without inferring a hold from upstream prose", async () => {
    await add("claude", { testStatus: "error", errorCode: 429,
      lastError: "Retry later: account_on_hold private-user@example.test https://host.test/?plt=private-link " +
        "Bearer private-access ya29.private-oauth API_KEY=private-key Basic private-basic " + "x".repeat(700),
    });
    const { connections } = await (await call()).json();
    expect(connections[0]).toMatchObject({ testStatus: "error", errorCode: 429, lastError: expect.stringContaining("Retry later") });
    expect(connections[0].lastError.length).toBeLessThanOrEqual(500);
    expect(JSON.stringify(connections)).not.toContain("private-");
  });

  it("returns an uncached neutral failure when the account read fails", async () => {
    io.list.mockRejectedValue(new Error("private-storage-diagnostic"));
    const response = await call();
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.text()).not.toContain("private-");
  });
});
