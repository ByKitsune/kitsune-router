import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { googleOAuthRiskAccepted, requiresOfficialAgent } from "open-sse/services/antigravityAccess.js";
import { generateCodeChallenge } from "@/lib/oauth/utils/pkce.js";
import { generateAuthData, getProvider } from "@/lib/oauth/providers/index.js";
import { GET, POST } from "@/app/api/oauth/[provider]/[action]/route.js";

const io = vi.hoisted(() => ({ save: vi.fn(), fetch: vi.fn() }));
vi.mock("@/models", () => ({ createProviderConnection: io.save }));
vi.mock("open-sse/index.js", () => ({}));
vi.mock("@/lib/oauth/utils/server", () => ({}));

const env = "KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED";
const callback = "http://localhost:20128/callback";

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("KITSUNE_OFFICIAL_AGENT_ONLY", "1");
  vi.stubEnv(env, undefined);
  vi.stubGlobal("fetch", io.fetch);
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const get = (provider, action) => GET(new Request(`http://localhost/api/oauth/${provider}/${action}?redirect_uri=${encodeURIComponent(callback)}&enabled=true`, {
  headers: { "x-risk-accepted": "1" },
}), { params: { provider, action } });

const exchange = (provider, body) => POST(new Request(`http://localhost/api/oauth/${provider}/exchange`, {
  method: "POST", body: JSON.stringify(body),
}), { params: { provider, action: "exchange" } });

describe.each([["antigravity", "ag", "gemini-cli"], ["gemini-cli", "gc", "antigravity"]])(
  "Google OAuth risk control for %s", (provider, alias, other) => {
    it("defaults to a warning, never accepts a browser opt-in and leaves unrelated profiles alone", async () => {
      for (const value of [undefined, alias, other, "*", "1", provider.toUpperCase(), provider+"-demo"]) {
        vi.stubEnv(env, value);
        const status = await get(alias, "risk-status");
        expect(status.headers.get("cache-control")).toContain("no-store");
        expect(await status.json()).toEqual({ provider, enabled: false });
        for (const profile of [provider, alias.toUpperCase()]) {
          expect(requiresOfficialAgent(profile)).toBe(true);
          expect((await get(profile, "authorize")).status).toBe(403);
          const result = await exchange(profile, { code: "synthetic", enabled: true, riskAccepted: true });
          expect(result.status).toBe(403);
          expect(result.headers.get("x-should-retry")).toBe("false");
        }
      }
      expect(requiresOfficialAgent("gemini")).toBe(false);
      expect(requiresOfficialAgent("vertex")).toBe(false);
      expect(io.fetch).not.toHaveBeenCalled();
      expect(io.save).not.toHaveBeenCalled();
    });

    it("enables only listed profiles, including aliases, without leaking the server setting", async () => {
      vi.stubEnv(env, provider);
      expect(googleOAuthRiskAccepted(alias)).toBe(true);
      expect(requiresOfficialAgent(provider)).toBe(false);
      expect(requiresOfficialAgent(other)).toBe(true);
      expect(await (await get(provider, "risk-status")).json()).toEqual({ provider, enabled: true });
      vi.stubEnv(env, " antigravity, gemini-cli ");
      expect(requiresOfficialAgent(other)).toBe(false);
      expect(googleOAuthRiskAccepted("gemini")).toBe(false);
      expect(io.fetch).not.toHaveBeenCalled();
    });

    it("binds the exchange to the provider, state, challenge and exact callback, then consumes it once", async () => {
      vi.stubEnv(env, provider);
      const start = await get(alias, "authorize");
      expect(start.status).toBe(200);
      expect(start.headers.get("cache-control")).toContain("no-store");
      const { authUrl, redirectUri, codeVerifier, state, flowType } = await start.json();
      expect(flowType).toBe("authorization_code_pkce");
      const query = new URL(authUrl).searchParams;
      expect(query.get("code_challenge_method")).toBe("S256");
      expect(query.get("code_challenge")).toBe(generateCodeChallenge(codeVerifier));
      expect(query.get("state")).toBe(state);
      expect(query.has("code_verifier")).toBe(false);
      const attempt = { state, redirectUri, codeVerifier, code: "fixture-code" };
      for (const fields of [{ state: null }, { codeVerifier: "x".repeat(43) }, { redirectUri: callback+"?other" }, { code: "eyJaaaaa.aaaaa.aaaa" }]) {
        expect((await exchange(provider, { ...attempt, ...fields })).ok).toBe(false);
      }
      vi.stubEnv(env, other);
      expect((await exchange(other, attempt)).ok).toBe(false);
      expect((await exchange(provider, attempt)).status).toBe(403);
      expect(io.fetch).not.toHaveBeenCalled();
      expect(io.save).not.toHaveBeenCalled();
      vi.stubEnv(env, provider);
      io.fetch.mockResolvedValueOnce(Response.json({ access_token:"fixture-access", expires_in:3600 }))
        .mockResolvedValueOnce(Response.json({ email: "fixture@example.test" }))
        .mockResolvedValueOnce(Response.json({ currentTier: { id: "active" }, cloudaicompanionProject:"fixture-project" }));
      io.save.mockResolvedValueOnce({ provider, id: "fixture-id" });
      const [first, replay] = await Promise.all([exchange(alias, attempt), exchange(provider, attempt)]);
      expect([first.status, replay.status].filter(value => value === 200)).toHaveLength(1);
      expect(io.fetch).toHaveBeenCalledTimes(3);
      const [url, options] = io.fetch.mock.calls[0];
      expect(url).toBe(getProvider(provider).config.tokenUrl);
      expect(options.body.get("code_verifier")).toBe(codeVerifier);
      expect(options.redirect).toBe("error");
      expect(io.save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ provider, authType:"oauth", projectId:"fixture-project" }));
    });

    it("expires after five minutes and never replays a denied exchange", async () => {
      vi.stubEnv(env, provider);
      vi.useFakeTimers();
      const expired = await generateAuthData(provider, callback);
      vi.advanceTimersByTime(300000);
      expect((await exchange(provider, { ...expired, code:"fixture-code" })).ok).toBe(false);
      expect(io.fetch).not.toHaveBeenCalled();
      const valid = { ...await generateAuthData(provider, callback), code:"fixture-code" };
      io.fetch.mockResolvedValueOnce(new Response("private denial", { status: 403 }));
      for (let i = 0; i < 2; i++) {
        const result = await exchange(provider, valid);
        expect(result.ok).toBe(false);
        expect(await result.text()).not.toContain("private denial");
      }
      expect(io.fetch).toHaveBeenCalledOnce();
      expect(io.save).not.toHaveBeenCalled();
    });
  }
);
