import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  nextResponse: Symbol("next"),
  jsonResponse: vi.fn((body, init) => ({
    status: init?.status || 200,
    body,
    headers: new Headers(init?.headers),
  })),
  getSettings: vi.fn(),
  validateApiKey: vi.fn(),
  getConsistentMachineId: vi.fn(),
  verifyDashboardAuthToken: vi.fn(),
}));

vi.mock("next/server", () => ({
  NextResponse: {
    next: vi.fn(() => mocks.nextResponse),
    json: mocks.jsonResponse,
    redirect: vi.fn((url) => ({ status: 307, url })),
  },
}));

vi.mock("@/lib/localDb", () => ({
  getSettings: mocks.getSettings,
  validateApiKey: mocks.validateApiKey,
}));

vi.mock("@/shared/utils/machineId", () => ({
  getConsistentMachineId: mocks.getConsistentMachineId,
}));

vi.mock("@/lib/auth/dashboardSession", () => ({
  verifyDashboardAuthToken: mocks.verifyDashboardAuthToken,
}));

const { proxy, __test__ } = await import("../../src/dashboardGuard.js");

const PEER_TOKEN = "peer-token-fixture";

function request(pathname, headers = {}) {
  const normalizedHeaders = new Headers(headers);
  return {
    nextUrl: { pathname, searchParams: new URL(`http://localhost${pathname}`).searchParams },
    headers: normalizedHeaders,
    cookies: { get: vi.fn(() => undefined) },
    url: `http://localhost${pathname}`,
  };
}

// A request that actually came through custom-server.js: peer IP stamped from the TCP
// socket and proven by the per-process secret.
function localRequest(pathname, headers = {}) {
  return request(pathname, { "x-kitsune-router-peer-token": PEER_TOKEN, "x-kitsune-router-real-ip": "127.0.0.1", ...headers });
}

describe("dashboard guard public LLM API access", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.KITSUNE_ROUTER_PEER_TOKEN = PEER_TOKEN;
    mocks.getSettings.mockResolvedValue({ requireLogin: true });
    mocks.validateApiKey.mockResolvedValue(false);
    mocks.getConsistentMachineId.mockResolvedValue("cli-token");
    mocks.verifyDashboardAuthToken.mockResolvedValue(false);
  });

  it("allows loopback public LLM API without API key", async () => {
    const response = await proxy(localRequest("/v1/chat/completions", { host: "localhost:20128" }));

    expect(response).toBe(mocks.nextResponse);
    expect(mocks.validateApiKey).not.toHaveBeenCalled();
  });

  it.each(["/api/providers/validate", "/api/providers/fixture/test", "/api/models/test"])(
    "requires dashboard authorization for %s even with an inference key",
    async pathname => {
      mocks.validateApiKey.mockResolvedValue(true);
      const incoming = request(pathname, { host: "router.example.com", authorization: "Bearer sk-synthetic" });
      const denied = await proxy({ ...incoming, method: "POST" });
      expect(denied.status).toBe(401);
      expect(mocks.validateApiKey).not.toHaveBeenCalled();
    },
  );

  it("rejects remote Host-spoof when real peer IP is non-loopback", async () => {
    const response = await proxy(localRequest("/v1/chat/completions", {
      host: "localhost",
      "x-kitsune-router-real-ip": "10.204.111.34",
    }));

    expect(response.status).toBe(401);
    expect(response.body.error).toMatchObject({ message: "API key required for remote API access", type: "authentication_error", code: "invalid_api_key", request_id: expect.any(String) });
    expect(response.headers.get("x-request-id")).toBe(response.body.error.request_id);
  });

  it("allows loopback peer IP regardless of Host", async () => {
    const response = await proxy(localRequest("/v1/chat/completions", {
      host: "localhost:20128",
      "x-kitsune-router-real-ip": "127.0.0.1",
    }));

    expect(response).toBe(mocks.nextResponse);
    expect(mocks.validateApiKey).not.toHaveBeenCalled();
  });

  it("rejects remote rewritten public LLM API without API key", async () => {
    const response = await proxy(request("/api/v1/chat/completions", { host: "router.example.com" }));

    expect(response.status).toBe(401);
    expect(response.body.error).toMatchObject({ message: "API key required for remote API access", type: "authentication_error", code: "invalid_api_key", request_id: expect.any(String) });
  });

  it("allows loopback rewritten public LLM API without API key", async () => {
    const response = await proxy(localRequest("/api/v1/chat/completions", { host: "localhost:20128" }));

    expect(response).toBe(mocks.nextResponse);
    expect(mocks.validateApiKey).not.toHaveBeenCalled();
  });

  it.each(["/v1beta/models", "/api/v1beta/models", "/v1beta/models/fixture:countTokens"])("returns native authentication errors before dispatch for %s", async path => {
    const response = await proxy(request(path, { host: "router.example.com" }));
    expect(response.status).toBe(401);
    expect(response.body.error).toMatchObject({ message: "API key required for remote API access", status: "UNAUTHENTICATED", code: 401, request_id: expect.any(String) });
    expect(response.headers.get("x-request-id")).toBe(response.body.error.request_id);
  });

  it("rejects remote codex rewrite without API key", async () => {
    const response = await proxy(request("/codex/x", { host: "router.example.com" }));

    expect(response.status).toBe(401);
    expect(response.body.error).toMatchObject({ message: "API key required for remote API access", type: "authentication_error", code: "invalid_api_key", request_id: expect.any(String) });
  });

  it("allows remote codex rewrite with valid API key", async () => {
    mocks.validateApiKey.mockResolvedValue(true);

    const response = await proxy(request("/codex/x", {
      host: "router.example.com",
      authorization: "Bearer sk-valid",
    }));

    expect(response).toBe(mocks.nextResponse);
    expect(mocks.validateApiKey).toHaveBeenCalledWith("sk-valid");
  });

  it("allows remote public LLM API with valid bearer API key", async () => {
    mocks.validateApiKey.mockResolvedValue(true);

    const response = await proxy(request("/api/v1/chat/completions", {
      host: "router.example.com",
      authorization: "Bearer sk-valid",
    }));

    expect(response).toBe(mocks.nextResponse);
    expect(mocks.validateApiKey).toHaveBeenCalledWith("sk-valid");
  });

  it("allows remote public LLM API with valid x-api-key", async () => {
    mocks.validateApiKey.mockResolvedValue(true);

    const response = await proxy(request("/v1/web/fetch", {
      host: "router.example.com",
      "x-api-key": "sk-valid",
    }));

    expect(response).toBe(mocks.nextResponse);
    expect(mocks.validateApiKey).toHaveBeenCalledWith("sk-valid");
  });

  it("allows remote rewritten beta public LLM API with valid API key", async () => {
    mocks.validateApiKey.mockResolvedValue(true);

    const response = await proxy(request("/api/v1beta/models", {
      host: "router.example.com",
      "x-api-key": "sk-valid",
    }));

    expect(response).toBe(mocks.nextResponse);
    expect(mocks.validateApiKey).toHaveBeenCalledWith("sk-valid");
  });

  it("allows remote beta public LLM API with valid Google API key header", async () => {
    mocks.validateApiKey.mockResolvedValue(true);

    const response = await proxy(request("/v1beta/models", {
      host: "router.example.com",
      "x-goog-api-key": "sk-valid",
    }));

    expect(response).toBe(mocks.nextResponse);
    expect(mocks.validateApiKey).toHaveBeenCalledWith("sk-valid");
  });

  it("allows remote beta public LLM API with valid Google key query parameter", async () => {
    mocks.validateApiKey.mockResolvedValue(true);

    const response = await proxy(request("/v1beta/models?key=sk-valid", {
      host: "router.example.com",
    }));

    expect(response).toBe(mocks.nextResponse);
    expect(mocks.validateApiKey).toHaveBeenCalledWith("sk-valid");
  });
});

describe("dashboard guard local-only access", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.KITSUNE_ROUTER_PEER_TOKEN = PEER_TOKEN;
    mocks.getSettings.mockResolvedValue({ requireLogin: true });
    mocks.validateApiKey.mockResolvedValue(false);
    mocks.getConsistentMachineId.mockResolvedValue("cli-token");
    mocks.verifyDashboardAuthToken.mockResolvedValue(false);
  });

  it("rejects local-only route from non-loopback host without CLI token", async () => {
    const response = await proxy(request("/api/mcp/filesystem/sse", {
      host: "router.example.com",
    }));

    expect(response.status).toBe(403);
    expect(response.body.error).toBe("Local only: CLI token required");
  });

  it("rejects local-only route on loopback when requireLogin=true and no JWT", async () => {
    const response = await proxy(localRequest("/api/mcp/filesystem/sse", {
      host: "localhost:20128",
      origin: "http://localhost:20128",
    }));

    expect(response.status).toBe(403);
    expect(response.body.error).toBe("Local only: CLI token required");
  });

  it("allows local-only route on loopback when requireLogin=false", async () => {
    mocks.getSettings.mockResolvedValue({ requireLogin: false });

    const response = await proxy(localRequest("/api/cli-tools/antigravity-mitm", {
      host: "localhost:20128",
      origin: "http://localhost:20128",
    }));

    expect(response).toBe(mocks.nextResponse);
  });

  it("rejects local-only route from tunnel host even when requireLogin=false", async () => {
    mocks.getSettings.mockResolvedValue({ requireLogin: false });

    const response = await proxy(request("/api/cli-tools/antigravity-mitm", {
      host: "router.example.com",
    }));

    expect(response.status).toBe(403);
  });

  it("rejects local-only route when Origin is non-loopback (CSRF block)", async () => {
    mocks.getSettings.mockResolvedValue({ requireLogin: false });

    const response = await proxy(localRequest("/api/cli-tools/antigravity-mitm", {
      host: "localhost:20128",
      origin: "http://evil.example.com",
    }));

    expect(response.status).toBe(403);
  });

  it("allows local-only route with valid CLI token", async () => {
    const response = await proxy(request("/api/mcp/filesystem/sse", {
      host: "router.example.com",
      "x-kitsune-router-cli-token": "cli-token",
    }));

    expect(response).toBe(mocks.nextResponse);
  });
});

describe("dashboard guard helpers", () => {
  it("matches local-only routes canonically regardless of trailing slash", () => {
    expect(__test__.isLocalOnlyRoute("/api/mcp")).toBe(true);
    expect(__test__.isLocalOnlyRoute("/api/mcp/")).toBe(true);
    expect(__test__.isLocalOnlyRoute("/api/mcp/servers")).toBe(true);
    expect(__test__.isLocalOnlyRoute("/api/mcp-other")).toBe(false);
  });

  it("extracts bearer API keys before x-api-key", () => {
    const apiRequest = request("/v1/chat/completions", {
      authorization: "Bearer bearer-key",
      "x-api-key": "header-key",
    });

    expect(__test__.extractApiKey(apiRequest)).toBe("bearer-key");
  });

  it("extracts Google API keys after x-api-key", () => {
    const apiRequest = request("/v1beta/models?key=query-key", {
      "x-api-key": "header-key",
      "x-goog-api-key": "google-key",
    });

    expect(__test__.extractApiKey(apiRequest)).toBe("header-key");
  });
});

describe("dashboard management admission", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.KITSUNE_ROUTER_PEER_TOKEN = PEER_TOKEN;
    mocks.getSettings.mockResolvedValue({ requireLogin: false });
    mocks.getConsistentMachineId.mockResolvedValue("cli-token");
    mocks.verifyDashboardAuthToken.mockResolvedValue(false);
  });

  it("gates translator diagnostics, not Console, and still checks dashboard access when enabled", async () => {
    const paths = ["/dashboard/translator", "/api/translator/translate", "/api/translator/send/"];
    try {
      vi.stubEnv("ENABLE_TRANSLATOR", "1");
      mocks.verifyDashboardAuthToken.mockResolvedValue(true);
      for (const path of paths) expect((await proxy(request(path))).status).toBe(404);
      expect(await proxy(request("/api/translator/console-logs/stream"))).toBe(mocks.nextResponse);
      vi.stubEnv("ENABLE_TRANSLATOR", "true");
      for (const path of paths) expect(await proxy(request(path))).toBe(mocks.nextResponse);
      mocks.verifyDashboardAuthToken.mockResolvedValue(false);
      expect((await proxy(request(paths[0]))).status).toBe(307);
      for (const path of paths.slice(1)) expect((await proxy(request(path))).status).toBe(401);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps the login exemption on direct loopback management requests", async () => {
    expect(await proxy(localRequest("/api/keys", { host: "localhost:20128" }))).toBe(mocks.nextResponse);
    expect(await proxy(localRequest("/dashboard", { host: "[::1]:20128" }))).toBe(mocks.nextResponse);
  });

  it.each([
    { host: "localhost:20128", "x-kitsune-router-real-ip": "192.0.2.4" },
    { host: "localhost:20128", "x-kitsune-router-via-proxy": "1" },
    { host: "router.example" },
  ])("requires authentication outside direct loopback for %j", async (headers) => {
    expect((await proxy(localRequest("/api/keys", headers))).status).toBe(401);
    expect((await proxy(localRequest("/dashboard", headers))).status).toBe(307);
  });

  it("allows an authenticated remote management session even when local login is optional", async () => {
    const remote = request("/api/keys", { host: "router.example" });
    remote.cookies.get.mockReturnValue({ value: "dashboard-session" });
    mocks.verifyDashboardAuthToken.mockResolvedValue(true);
    expect(await proxy(remote)).toBe(mocks.nextResponse);
  });

  it.each([
    "/api/keys", "/api/auth/login", "/api/auth/oidc/start", "/api/auth/oidc/callback",
    "/api/auth/saml/start", "/api/auth/saml/acs", "/api/auth/saml/metadata",
  ])("blocks %s through a disabled configured tunnel even with a dashboard session", async (pathname) => {
    mocks.getSettings.mockResolvedValue({
      requireLogin: false, tunnelDashboardAccess: false, tunnelUrl: "https://tunnel.example",
    });
    const tunneled = request(pathname, { host: "localhost:20128", "x-forwarded-host": "tunnel.example" });
    tunneled.cookies.get.mockReturnValue({ value: "dashboard-session" });
    mocks.verifyDashboardAuthToken.mockResolvedValue(true);
    expect((await proxy(tunneled)).status).toBe(403);
  });

  it("keeps gateway-key access independent of the dashboard tunnel toggle", async () => {
    mocks.getSettings.mockResolvedValue({ tunnelDashboardAccess: false, tailscaleUrl: "https://tail.example" });
    mocks.validateApiKey.mockResolvedValue(true);
    expect(await proxy(request("/v1/models", { host: "tail.example", "x-api-key": "fixture-key" }))).toBe(mocks.nextResponse);
  });

  it.each(["/api/auth/oidc/test", "/api/auth/saml/test"])("requires management auth at %s", async (pathname) => {
    expect((await proxy(request(pathname, { host: "router.example" }))).status).toBe(401);
  });
});
