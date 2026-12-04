import { beforeEach, describe, expect, it, vi } from "vitest";

const issuer = "https://auth.x.ai";

vi.mock("open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (url, options) => globalThis.fetch(url, options),
}));

// Warm transitive transforms outside hooks; each test still gets fresh discovery state.
await import("../../src/lib/oauth/providers.js");

describe("xai/oauth service", () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.restoreAllMocks();
    // Initialize transitive transports before installing response fixtures.
    await import("../../src/lib/oauth/providers.js");
    await import("../../src/lib/oauth/services/xai.js");
    vi.stubGlobal("fetch", vi.fn());
  });

  it("validates discovered endpoints are https x.ai URLs", async () => {
    const { validateOAuthEndpoint } = await import("../../src/lib/oauth/services/xai.js");

    expect(validateOAuthEndpoint("https://auth.x.ai/oauth2/authorize", "authorization_endpoint")).toBe(
      "https://auth.x.ai/oauth2/authorize"
    );
    expect(() => validateOAuthEndpoint("http://auth.x.ai/oauth2/authorize", "authorization_endpoint")).toThrow(
      /must use https/
    );
    expect(() => validateOAuthEndpoint("https://example.com/oauth2/authorize", "authorization_endpoint")).toThrow(
      /is not on x\.ai/
    );
  });

  it("discovers valid OAuth endpoints", async () => {
    fetch.mockResolvedValueOnce(Response.json({
      issuer,
      authorization_endpoint: "https://auth.x.ai/oauth2/authorize",
      token_endpoint: "https://auth.x.ai/oauth2/token",
    }));

    const { discoverEndpoints } = await import("../../src/lib/oauth/services/xai.js");
    const endpoints = await discoverEndpoints();
    expect(Object.isFrozen(endpoints)).toBe(true);
    expect(endpoints).toEqual({
      authorizeUrl: "https://auth.x.ai/oauth2/authorize",
      tokenUrl: "https://auth.x.ai/oauth2/token",
    });
    expect(fetch.mock.calls[0][1]).toMatchObject({ redirect: "error", cache: "no-store", signal: expect.any(AbortSignal) });
  });

  it("builds authorize URLs with CLIProxyAPI query extras", async () => {
    const { XaiService } = await import("../../src/lib/oauth/services/xai.js");
    const authUrl = new XaiService().buildXaiAuthUrl(
      "http://127.0.0.1:56121/callback",
      "state-1",
      "challenge-1",
      "https://auth.x.ai/oauth2/authorize?audience=api"
    );
    const parsed = new URL(authUrl);

    expect(parsed.origin + parsed.pathname).toBe("https://auth.x.ai/oauth2/authorize");
    expect(parsed.searchParams.get("response_type")).toBe("code");
    expect(parsed.searchParams.get("client_id")).toBe("b1a00492-073a-47ea-816f-4c329264a828");
    expect(parsed.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:56121/callback");
    expect(parsed.searchParams.get("code_challenge")).toBe("challenge-1");
    expect(parsed.searchParams.get("code_challenge_method")).toBe("S256");
    expect(parsed.searchParams.get("state")).toBe("state-1");
    expect(parsed.searchParams.get("nonce")).toMatch(/^[a-f0-9]{32}$/);
    expect(parsed.searchParams.get("audience")).toBe("api");
    expect(parsed.searchParams.get("plan")).toBe("generic");
    expect(parsed.searchParams.get("referrer")).toBe("cli-proxy-api");
  });

  it("generates dashboard auth data with CLIProxyAPI PKCE size and discovered endpoints", async () => {
    fetch.mockResolvedValueOnce(Response.json({
      issuer,
      authorization_endpoint: "https://auth.x.ai/oauth2/authorize-from-discovery",
      token_endpoint: "https://auth.x.ai/oauth2/token-from-discovery",
    }));

    const { generateAuthData } = await import("../../src/lib/oauth/providers.js");
    const data = await generateAuthData("xai", "http://127.0.0.1:56121/callback");
    const parsed = new URL(data.authUrl);

    expect(data.codeVerifier).toHaveLength(128);
    expect(parsed.origin + parsed.pathname).toBe("https://auth.x.ai/oauth2/authorize-from-discovery");
    expect(parsed.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:56121/callback");
    expect(parsed.searchParams.get("code_challenge_method")).toBe("S256");
    expect(parsed.searchParams.get("plan")).toBe("generic");
    expect(parsed.searchParams.get("referrer")).toBe("cli-proxy-api");
  });

  it("exchanges dashboard codes against the discovered xAI token endpoint", async () => {
    const fetchMock = fetch;
    fetchMock
      .mockResolvedValueOnce(Response.json({
        issuer,
        authorization_endpoint: "https://auth.x.ai/oauth2/authorize",
        token_endpoint: "https://auth.x.ai/oauth2/token-from-discovery",
      }))
      .mockResolvedValueOnce(Response.json({
        access_token: "access-token",
        refresh_token: "refresh-token",
        expires_in: 3600,
      }));

    const { exchangeTokens } = await import("../../src/lib/oauth/providers.js");
    const tokens = await exchangeTokens(
      "xai",
      "auth-code",
      "http://127.0.0.1:56121/callback",
      "verifier-1",
      "state-1"
    );

    expect(fetchMock.mock.calls[1][0]).toBe("https://auth.x.ai/oauth2/token-from-discovery");
    expect(fetchMock.mock.calls[1][1].body.get("grant_type")).toBe("authorization_code");
    expect(fetchMock.mock.calls[1][1].body.get("code")).toBe("auth-code");
    expect(fetchMock.mock.calls[1][1].body.get("code_verifier")).toBe("verifier-1");
    expect(tokens).toMatchObject({
      accessToken: "access-token",
      refreshToken: "refresh-token",
      expiresIn: 3600,
    });
  });

  it("uses the pinned fallback after metadata from a different issuer", async () => {
    fetch.mockResolvedValueOnce(Response.json({
      issuer: "https://other.example",
      authorization_endpoint: "https://auth.x.ai/oauth2/alternate",
      token_endpoint: "https://auth.x.ai/oauth2/alternate-token",
    }));
    const { generateAuthData } = await import("../../src/lib/oauth/providers.js");
    const result = await generateAuthData("xai", "http://127.0.0.1:56121/callback");
    expect(new URL(result.authUrl).pathname).toBe("/oauth2/authorize");
    expect(fetch.mock.calls[0][1]).toMatchObject({ redirect: "error", signal: expect.any(AbortSignal) });
  });

  it("refuses an untrusted token URL for either entry point before sending a code", async () => {
    const { XaiService } = await import("../../src/lib/oauth/services/xai.js");
    const { default: xai } = await import("../../src/lib/oauth/providers/xai.js");
    const tokenUrl = "https://other.example/token";
    await expect(new XaiService().exchangeXaiCode({ tokenUrl })).rejects.toThrow(/not on x\.ai/);
    await expect(xai.exchangeToken({ tokenUrl })).rejects.toThrow(/not on x\.ai/);
    expect(fetch).not.toHaveBeenCalled();
  });
});
