import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ lookup: vi.fn(), update: vi.fn(), resolve: vi.fn(), public: vi.fn(), local: vi.fn() }));
vi.mock("@/lib/localDb", () => ({ getProviderConnectionById: io.lookup, updateProviderConnection: io.update }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: io.resolve }));
vi.mock("@/shared/utils/ssrfGuard.js", () => ({ fetchPublic: io.public, fetchTrustedLocal: io.local }));

// Keep the real proxy dispatcher and credential manager. A mock at the terminal
// fetch boundary records any unintended egress without contacting a provider.
import "open-sse/utils/proxyFetch.js";
import { testApiKeyConnection, testSingleConnection } from "@/app/api/providers/[id]/test/testUtils.js";

beforeEach(() => {
  vi.resetAllMocks();
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "NO_PROXY", "no_proxy"]) {
    vi.stubEnv(key, "");
  }
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("unexpected direct egress"); }));
  io.resolve.mockResolvedValue({ strictProxy: true, connectionProxyEnabled: false });
});
afterEach(() => {
  try {
    expect(io.update).not.toHaveBeenCalled();
    expect(io.public).not.toHaveBeenCalled();
    expect(io.local).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});

describe("credential probes honor strict egress", () => {
  it("rejects a saved API-key probe without a required proxy", async () => {
    const result = await testApiKeyConnection({ provider: "openai", apiKey: "synthetic-key" }, { strictProxy: true });
    expect(result).toMatchObject({ valid: false, inconclusive: true, statusCode: 503 });
  });

  it.each(["gemini-cli", "codex", "grok-cli", "cline"])("does not directly refresh expired %s credentials without a required proxy", async provider => {
    io.lookup.mockResolvedValue({ id: "strict", provider, authType: "oauth", accessToken: "synthetic-access",
      refreshToken: `synthetic-${provider}`, expiresAt: "2000-01-01T00:00:00Z", providerSpecificData: { strictProxy: true } });
    const result = await testSingleConnection("strict");
    expect(result).toMatchObject({ valid: false, inconclusive: true, statusCode: 503 });
    expect(JSON.stringify(result)).not.toMatch(/synthetic|strictProxy|ProxyFetch/);
  });

  it("does not leak a raw Cline transport error or mutate account health", async () => {
    io.lookup.mockResolvedValue({ id: "strict", provider: "cline", authType: "oauth", accessToken: "synthetic-access" });
    expect(await testSingleConnection("strict")).toMatchObject({ valid: false, statusCode: 503, inconclusive: true });
  });

  it("refuses to send rotating Codex proofs through an unmanaged URL-rewriting relay", async () => {
    io.lookup.mockResolvedValue({ id: "relay-codex", provider: "codex", authType: "oauth", accessToken: "expired-access",
      refreshToken: "relay-synthetic-refresh", expiresAt: "2000-01-01T00:00:00Z" });
    io.resolve.mockResolvedValue({ strictProxy: true, vercelRelayUrl: "https://relay.invalid/private" });
    expect(await testSingleConnection("relay-codex")).toMatchObject({ valid: false, statusCode: 503, inconclusive: true });
  });

  it.each(["openai", "ollama", "ollama-local", "openai-compatible-node"])("never treats a missing non-strict pool route as direct (%s)", async provider => {
    io.lookup.mockResolvedValue({ id: "row", provider, authType: "apikey", apiKey: "fixture-proof" });
    io.resolve.mockResolvedValue({ proxyPoolId: "pool", connectionProxyEnabled: true, connectionProxyUrl: "" });
    expect(await testSingleConnection("row")).toMatchObject({ valid: false, statusCode: 503, inconclusive: true });
  });
});
