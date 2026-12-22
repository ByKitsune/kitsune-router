import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({
  fetch: vi.fn(), proxy: vi.fn(), lookup: vi.fn(), update: vi.fn(), keys: vi.fn(),
}));
vi.mock("open-sse/index.js", () => ({}));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.fetch }));
vi.mock("@/lib/localDb.js", () => ({
  getProviderConnectionById: io.lookup, updateProviderConnection: io.update, getApiKeys: io.keys,
}));
vi.mock("@/models", () => ({ getProviderConnectionById: io.lookup }));
vi.mock("@/lib/network/connectionProxy.js", () => ({ resolveConnectionProxyConfig: io.proxy }));
vi.mock("@/dashboardGuard", () => ({ hasValidCliToken: async () => true, isAuthenticated: async () => false }));

import { PROVIDERS } from "open-sse/config/providers.js";
import { refreshAccessToken, refreshGoogleToken } from "open-sse/services/tokenRefresh/providers.js";
import { getAccessToken, refreshTokenByProvider } from "open-sse/services/tokenRefresh.js";
import { getProjectIdForConnection, verifyGoogleAccess } from "open-sse/services/projectId.js";
import { resolveGoogleOAuthModels } from "open-sse/services/googleOAuthModels.js";
import { getUsageForProvider } from "open-sse/services/usage.js";
import { requiresOfficialAgent } from "open-sse/services/antigravityAccess.js";
import { checkAndRefreshToken } from "@/sse/services/tokenRefresh.js";
import { refreshAntigravityQuota, handleAntigravityQuotaError } from "@/sse/services/antigravityQuota.js";
import { testSingleConnection, testApiKeyConnection } from "@/app/api/providers/[id]/test/testUtils.js";
import { POST as testAccount } from "@/app/api/providers/[id]/test/route.js";
import { GET as models } from "@/app/api/providers/[id]/models/route.js";
import { GET as usage } from "@/app/api/usage/[connectionId]/route.js";
import { pingModelByKind } from "@/app/api/models/test/ping.js";

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("KITSUNE_OFFICIAL_AGENT_ONLY", "1");
  vi.stubGlobal("fetch", io.fetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const credentials = {
  id: "synthetic-id", connectionId: "synthetic-id", accessToken: "synthetic-access",
  refreshToken: "synthetic-refresh", expiresAt: "2020-01-01T00:00:00Z", projectId: "synthetic-project",
  authType: "oauth", isActive: true,
};

describe.each([["antigravity", "ag"], ["gemini-cli", "gc"]])("%s background requests in official-agent mode", (provider, alias) => {
  const connection = { ...credentials, provider };
  afterEach(() => {
    for (const mock of [io.fetch, io.proxy, io.update, io.keys]) expect(mock).not.toHaveBeenCalled();
  });

  it("rejects provider, generic and direct CLI grants before refresh or account mutation", async () => {
    await expect(checkAndRefreshToken(provider, connection)).rejects.toMatchObject({ status: 403, code: "official_agent_required" });
    expect(await getAccessToken(provider, connection)).toBeNull();
    expect(await refreshTokenByProvider(provider, connection)).toBeNull();
    expect(await refreshAccessToken(provider, connection.refreshToken, connection)).toBeNull();
    expect(await refreshGoogleToken(connection.refreshToken, PROVIDERS[provider].clientId, "synthetic-client-secret")).toBeNull();
    expect(io.lookup).not.toHaveBeenCalled();
  });

  it("does not probe usage, projects, catalog or any eligible tier even with a saved binding", async () => {
    expect(await getUsageForProvider(connection)).toMatchObject({ code: "official_agent_required" });
    expect(await getProjectIdForConnection(connection.id, connection.accessToken, provider)).toBeNull();
    expect(await verifyGoogleAccess({ ...connection, model: "synthetic-model" })).toMatchObject({ eligible: false, httpStatus: 403 });
    expect(await resolveGoogleOAuthModels(provider, connection, { forceRefresh: true })).toBeNull();
    expect(await resolveGoogleOAuthModels(provider, connection, { forDispatch: true })).toEqual({ denied: 403 });
    expect(io.lookup).not.toHaveBeenCalled();
  });

  it("leaves saved connections untouched and never probes an internal inference URL", async () => {
    io.lookup.mockResolvedValue(connection);
    expect(await testSingleConnection(connection.id)).toMatchObject({ valid: false, statusCode: 403 });
    expect(await testApiKeyConnection(connection)).toMatchObject({ valid: false, statusCode: 403 });
    for (const id of [provider, alias]) {
      expect(await pingModelByKind(id + "/test", "llm")).toMatchObject({ ok: false, status: 403 });
    }
    for (const handler of [testAccount, usage, models]) {
      const result = await handler(new Request("http://localhost/test?force=1&refresh=1"), { params: { id: connection.id, connectionId: connection.id } });
      expect(result.status).toBe(403);
      expect(result.headers.get("x-should-retry")).toBe("false");
      const data = await result.json();
      expect(data.error.code).toBe("official_agent_required");
      expect(JSON.stringify(data)).not.toContain("synthetic");
    }
  });
});

it("does not refresh quota or collect strikes on blocked Antigravity accounts", async () => {
  expect(await refreshAntigravityQuota(credentials.id, credentials.accessToken, {})).toBeNull();
  expect(await handleAntigravityQuotaError(credentials.id, 429, "synthetic-model", credentials.accessToken, {})).toBeNull();
  expect(io.fetch).not.toHaveBeenCalled();
  expect(io.proxy).not.toHaveBeenCalled();
});

it("keeps independent Gemini API and Vertex credentials available", async () => {
  for (const provider of ["gemini", "vertex", "vertex-partner"]) expect(requiresOfficialAgent(provider)).toBe(false);
  io.fetch.mockResolvedValueOnce(Response.json({ access_token: "synthetic-new", expires_in: 3600, token_type: "Bearer" }));
  expect(await refreshGoogleToken(credentials.refreshToken, "synthetic-adc-client", "synthetic-secret")).toMatchObject({ accessToken: "synthetic-new" });
  expect(io.fetch).toHaveBeenCalledOnce();
});
