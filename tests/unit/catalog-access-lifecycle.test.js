import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MODEL_CATALOG_TIMEOUT_MS } from "open-sse/config/modelCatalog.js";
import { unmarkedManagedRelayDenials } from "open-sse/config/managedRelay.js";
import { resolveGoogleOAuthModels, clearGoogleOAuthModelsCache } from "open-sse/services/googleOAuthModels.js";
import { clearCodexModelsCache, resolveCodexModels } from "open-sse/services/codexModels.js";
import { resolveKiroModels } from "open-sse/services/kiroModels.js";
import { resolveGrokCliModels } from "open-sse/services/grokCliModels.js";
import { fetchProviderLiveModels, clearProviderLiveModelsCache, invalidateApiKeyCatalog } from "@/shared/utils/providerLiveModels.js";
import { fetchSuggestedModels } from "@/shared/utils/providerModelsFetcher.js";

const upstream = vi.hoisted(() => vi.fn());
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: upstream }));
const selected = (provider, overrides = {}) => ({ id: "account", provider, accessToken: "synthetic-proof", refreshToken: "synthetic-refresh", ...overrides });
const catalog = id => Response.json({ models: [{ id }] });
const clear = () => { clearGoogleOAuthModelsCache(); clearCodexModelsCache(); clearProviderLiveModelsCache(); };

beforeEach(() => {
  clear();
  vi.stubEnv("KITSUNE_OFFICIAL_AGENT_ONLY", "1");
  vi.stubEnv("KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED", "antigravity,gemini-cli");
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected direct request"); }));
  upstream.mockReset().mockImplementation(async () => catalog("verified"));
});
afterEach(() => { clear(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("catalog operation ownership", () => {
  it.each(["restricted", "needs_reauth"])("does not dispatch metadata or refresh %s credentials via any force option", async testStatus => {
    const blocked = provider => selected(provider, { testStatus });
    const options = { forceRefresh: true, onUnauthorized: vi.fn() };
    expect(await resolveGoogleOAuthModels("ag", blocked("antigravity"), options)).toBeNull();
    expect(await resolveCodexModels(blocked("cx"), options)).toBeNull();
    expect(await resolveKiroModels(blocked("kiro"), options)).toBeNull();
    expect((await resolveGrokCliModels(blocked("grok-cli"), options)).models).toEqual([]);
    expect(await fetchProviderLiveModels("claude", "synthetic-proof", { authProfile: "oauth", useCache: false, connection: blocked("claude") })).toBeNull();
    for (const provider of ["ag", "antigravity", "gc", "gemini-cli"]) expect(await fetchProviderLiveModels(provider, "synthetic-proof")).toBeNull();
    expect(options.onUnauthorized).not.toHaveBeenCalled();
    expect(upstream).not.toHaveBeenCalled();
  });

  it("withdraws Google consent before a deferred dispatch or joined result without refreshing or warming cache", async () => {
    const key = "KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED";
    const load = () => resolveGoogleOAuthModels("antigravity", selected("ag"));
    const prior = load();
    vi.stubEnv(key, "gemini-cli");
    expect(await prior).toBeNull();
    expect(upstream).not.toHaveBeenCalled();
    vi.stubEnv(key, "antigravity");
    const body = Promise.withResolvers();
    upstream.mockReturnValueOnce(body.promise);
    const pair = Promise.all([load(), load()]);
    await Promise.resolve();
    expect(upstream).toHaveBeenCalledOnce();
    vi.stubEnv(key, "");
    body.resolve(catalog("outdated"));
    expect(await pair).toEqual([null, null]);
    vi.stubEnv(key, "antigravity");
    expect((await load()).models[0].id).toBe("verified");
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it("fences an awaiting follower even after a shared metadata read completes", async () => {
    const reading = Promise.withResolvers();
    const allow = Promise.withResolvers();
    const account = selected("gc");
    const owner = resolveGoogleOAuthModels("gemini-cli", account);
    const joined = resolveGoogleOAuthModels("gemini-cli", { ...account }, {
      isCurrent: () => { reading.resolve(); return allow.promise; },
    });
    expect((await owner).models[0].id).toBe("verified");
    await reading.promise;
    clearGoogleOAuthModelsCache(account.id);
    allow.resolve(true);
    expect(await joined).toBeNull();
    expect(upstream).toHaveBeenCalledOnce();
  });

  it("separates identical Google proofs on different refresh registrations and suppresses invalidated followers", async () => {
    const body = Promise.withResolvers();
    upstream.mockReturnValueOnce(body.promise);
    const load = connection => resolveGoogleOAuthModels("gemini-cli", connection, { forceRefresh: true });
    const leader = selected("gc");
    const follower = { ...leader };
    const previous = load(leader);
    const joined = load(follower);
    await Promise.resolve();
    follower.testStatus = "restricted";
    const replacement = await load({ ...leader, refreshToken: "replacement-grant" });
    expect(replacement.models[0].id).toBe("verified");
    body.resolve(catalog("first-grant"));
    expect((await previous).models[0].id).toBe("first-grant");
    expect(await joined).toBeNull();
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it("invalidates every credential profile and an awaiting cache subscriber, without reviving a previous registration", async () => {
    const options = { authProfile: "oauth", connection: selected("claude") };
    const load = extra => fetchProviderLiveModels("claude", "synthetic-proof", { ...options, ...extra });
    upstream.mockResolvedValueOnce(catalog("first-grant"));
    expect((await load())[0].id).toBe("first-grant");
    const blocked = Promise.withResolvers();
    const stale = load({ isCurrent: () => blocked.promise });
    invalidateApiKeyCatalog("claude", "synthetic-proof");
    blocked.resolve(true);
    expect(await stale).toBeNull();
    expect((await load())[0].id).toBe("verified");
    upstream.mockResolvedValueOnce(catalog("replacement"));
    expect((await load({ connection: selected("claude", { credentialEpoch: "replacement" }) }))[0].id).toBe("replacement");
    expect(upstream).toHaveBeenCalledTimes(3);
  });

  it("cancels a competing discovery on a confirmed key revocation instead of caching a late success", async () => {
    const body = Promise.withResolvers();
    const options = { connection: { provider: "openai", id: "account", apiKey: "key" } };
    const load = extra => fetchProviderLiveModels("openai", "key", { ...options, ...extra });
    upstream.mockReturnValueOnce(body.promise).mockResolvedValueOnce(Response.json({ error: { code: "api_key_revoked" } }, { status: 401 }));
    const late = load();
    await expect(load({ useCache: false })).rejects.toMatchObject({ status: 401 });
    expect(upstream.mock.calls[0][1].signal.aborted).toBe(true);
    body.resolve(catalog("stale"));
    expect(await late).toBeNull();
    expect((await load({ connection: { ...options.connection, credentialEpoch: "reconnected" } }))[0].id).toBe("verified");
  });

  it.each(["unmarked relay", "truncated response", "retry veto"])("does not treat a %s as authorization to rotate or quarantine Codex", async kind => {
    const headers = kind === "truncated response" ? { "content-length": "900" } : kind === "retry veto" ? { "x-should-retry": "false" } : {};
    const response = Response.json({ error: kind === "retry veto" ? "expired" : { code: "account_deactivated" } }, { status: 401, headers });
    if (kind === "unmarked relay") unmarkedManagedRelayDenials.add(response);
    upstream.mockResolvedValueOnce(response);
    const onUnauthorized = vi.fn();
    const outcome = await resolveCodexModels(selected("codex"), { onUnauthorized }).catch(error => error);
    expect(outcome?.providerAccessFailure).toBeUndefined();
    expect(outcome?.models).toBeUndefined();
    expect(onUnauthorized).not.toHaveBeenCalled();
    expect(upstream).toHaveBeenCalledOnce();
  });

  it("bounds a stalled Grok authentication body and does not exchange an ambiguous failure", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    upstream.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { status: 401 }));
    const pending = resolveGrokCliModels(selected("grok-cli"));
    await vi.advanceTimersByTimeAsync(MODEL_CATALOG_TIMEOUT_MS + 1);
    expect((await pending).warning).toContain("timed out");
    expect(cancel).toHaveBeenCalledOnce();
    expect(upstream).toHaveBeenCalledOnce();
  });

  it("does not project a late free suggestion onto a changed provider while an unchanged reader remains", async () => {
    const fetcher = { url: "https://catalog.invalid/unrelated", type: "opencode-free" };
    const gate = Promise.withResolvers();
    fetch.mockReturnValueOnce(gate.promise);
    const previous = fetchSuggestedModels(fetcher);
    const other = fetchSuggestedModels({ ...fetcher });
    fetcher.url = "https://catalog.invalid/replaced";
    gate.resolve(Response.json({ data: [{ id: "free-suggestion" }] }));
    expect(await previous).toEqual([]);
    expect(await other).toEqual([{ id: "free-suggestion" }]);
    expect(fetch).toHaveBeenCalledOnce();
  });
});
