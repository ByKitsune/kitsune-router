import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ fetch: vi.fn(), refresh: vi.fn(), account: null, proxy: null }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.fetch }));
vi.mock("open-sse/services/tokenRefresh.js", () => ({ refreshCopilotToken: io.refresh }));
vi.mock("@/sse/services/tokenRefresh", () => ({ refreshCodexToken: vi.fn(), refreshGoogleToken: vi.fn(), updateProviderCredentials: vi.fn() }));
vi.mock("@/dashboardGuard", () => ({ hasValidCliToken: async () => true, isAuthenticated: async () => false }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: async () => io.proxy }));
vi.mock("@/models", () => ({ getProviderConnectionById: async () => ({
  ...io.account, _writeFence: { connection: io.account, importRevision: "one" },
}) }));

import { GET } from "@/app/api/providers/[id]/models/route.js";
import { advanceDbImportGeneration } from "@/lib/db/helpers/importGeneration.js";
import { clearProviderLiveModelsCache, fetchProviderLiveModels } from "@/shared/utils/providerLiveModels.js";
import { clearKimchiCatalog, getCachedKimchiModelMetadata, resolveKimchiModels } from "open-sse/services/kimchiModels.js";
import { resolveClinepassModels, resolveClineModels } from "open-sse/services/clinepassModels.js";
import { clearCopilotModelCache, resolveCopilotModels } from "open-sse/services/copilotModels.js";
import { resolveCopilotWire } from "open-sse/services/copilotWire.js";
import { resolveGrokCliModels } from "open-sse/services/grokCliModels.js";
import { FORMATS } from "open-sse/translator/formats.js";

const account = provider => ({ id: "catalog-account", provider, credentialEpoch: "first", accessToken: "synthetic-access", refreshToken: "synthetic-refresh" });
const dashboard = () => GET({ nextUrl: new URL("http://localhost/api/providers/catalog-account/models"), signal: new AbortController().signal }, {
  params: Promise.resolve({ id: "catalog-account" }),
});
const feed = "https://api.cline.bot/api/v1/ai/cline/recommended-models";
const catalog = "https://api.cline.bot/api/v1/models";
const pass = { id: "cline-pass/fixture", name: "Subscription" };
const free = { id: "cline-free/fixture", name: "Free" };
const regular = { id: "publisher/fixture", name: "Regular" };
const kimchi = provider => Response.json({ models: [{ slug: "opaque", provider, input_modalities: ["text"], limits: { context_window: "42000" } }] });
const copilot = id => ({ id, model_picker_enabled: false, capabilities: { type: "chat", supports: { vision: false } }, supported_endpoints: ["/responses"] });
const clear = () => { clearKimchiCatalog(); clearProviderLiveModelsCache(); clearCopilotModelCache(); };

beforeEach(() => {
  clear();
  io.fetch.mockReset().mockRejectedValue(new Error("Unexpected catalog request"));
  io.refresh.mockReset();
  io.proxy = { strictProxy: true, proxyPoolId: "account-pool", vercelRelayUrl: "https://synthetic-relay.invalid" };
});
afterEach(() => { clear(); vi.useRealTimers(); vi.unstubAllEnvs(); });

describe("Cline recommendation tiers (9Router #4674, #4959)", () => {
  it("uses the public Pass tier with no account header, duplicate, unknown fields or free namespace", async () => {
    io.account = account("clinepass");
    io.fetch.mockResolvedValueOnce(Response.json({
      free: [free], recommended: [regular], clinePass: [{ ...pass, input_modalities: ["text"], metadata_model_id: "private" }, free, pass],
    }));
    const result = await dashboard();
    expect(result.status).toBe(200);
    expect((await result.json()).models).toEqual([{ ...pass, input_modalities: ["text"] }]);
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.fetch.mock.calls[0]).toEqual([feed, expect.objectContaining({ headers: { Accept: "application/json" }, redirect: "error", cache: "no-store" }), io.proxy]);
  });

  it.each(["missing tier", "unavailable", "incomplete"])('uses the same account egress and OAuth format for fallback on %s', async reason => {
    io.account = account("clinepass");
    io.fetch.mockResolvedValueOnce(reason === "unavailable" ? new Response(null, { status: 503 })
      : Response.json(reason === "missing tier" ? { clinePass: [free] } : { clinePass: [{ id: "cline-pass/partial" }], partial: true }))
      .mockResolvedValueOnce(Response.json({ success: true, data: [free, pass, regular] }));
    expect((await (await dashboard()).json()).models).toEqual([pass]);
    expect(io.fetch.mock.calls.map(([url]) => url)).toEqual([feed, catalog]);
    expect(io.fetch.mock.calls[1][1].headers.Authorization).toBe("Bearer workos:synthetic-access");
    expect(io.fetch.mock.calls[1][2]).toEqual(io.proxy);
  });

  it("does not turn a public refusal or closed registration into a second credentialed call", async () => {
    io.account = account("clinepass");
    io.fetch.mockResolvedValueOnce(new Response(null, { status: 429 }));
    expect((await dashboard()).status).toBe(502);
    io.fetch.mockImplementationOnce(async () => {
      io.account = { ...io.account, credentialEpoch: "replacement" };
      return Response.json({ clinePass: [] });
    });
    expect((await dashboard()).status).toBe(409);
    expect(io.fetch.mock.calls.map(([url]) => url)).toEqual([feed, feed]);
  });

  it.each([true, false])("keeps the ordinary account list separate when recommendations succeed=%s", async available => {
    io.account = { ...account("cline"), apiKey: "synthetic-api-key" };
    io.fetch.mockResolvedValueOnce(Response.json({ data: [pass, regular] })).mockResolvedValueOnce(available
      ? Response.json({ free: [free, pass, { ...regular, name: "inferior" }] }) : new Response(null, { status: 503 }));
    const result = await dashboard();
    expect((await result.json()).models).toEqual(available ? [regular, free] : [regular]);
    expect(io.fetch.mock.calls[0][1].headers.Authorization).toBe("Bearer synthetic-api-key");
    expect(io.fetch.mock.calls[1][1].headers.Authorization).toBeUndefined();
    io.fetch.mockResolvedValueOnce(Response.json({ data: [pass, regular] }));
    expect((await fetchProviderLiveModels("cline", io.account.apiKey)).map(row => row.id)).toEqual([regular.id]);
  });

  it("does not issue either request without credentials or accept a partial account list", async () => {
    expect(await resolveClinepassModels({})).toBeNull();
    expect(await resolveClineModels(account("clinepass"))).toBeNull();
    io.fetch.mockResolvedValueOnce(Response.json({ data: [regular], next_page_token: "unknown" }));
    expect(await resolveClineModels(account("cline"))).toBeNull();
    expect(io.fetch.mock.calls.map(([url]) => url)).toEqual([catalog]);
  });
});

describe("Kimchi catalog publication", () => {
  it("publishes the validated dashboard result only to its selected registration and transport", async () => {
    io.account = account("kimchi");
    io.fetch.mockResolvedValueOnce(kimchi("anthropic"));
    const response = await dashboard();
    expect((await response.json()).models[0]).toMatchObject({ id: "opaque", contextLength: 42000 });
    const options = { proxyOptions: io.proxy, importRevision: "one" };
    const read = () => getCachedKimchiModelMetadata("opaque", io.account, options);
    const model = read();
    expect(model.capabilities).toMatchObject({ vision: false, contextWindow: 42000 });
    expect(model.capabilities).not.toHaveProperty("reasoning");
    model.input_modalities.push("image");
    expect(read().input_modalities).toEqual(["text"]);
    expect(getCachedKimchiModelMetadata("opaque", io.account)).toBeNull();
    expect(getCachedKimchiModelMetadata("opaque", { ...io.account, id: "other" }, options)).toBeNull();
    expect(getCachedKimchiModelMetadata("opaque", { ...io.account, credentialEpoch: "next" }, options)).toBeNull();
    expect(getCachedKimchiModelMetadata("opaque", io.account, { ...options, importRevision: "two" })).toBeNull();
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.fetch.mock.calls[0][2]).toEqual(io.proxy);
  });

  it("drops a read replaced in SQLite before installing runtime model facts", async () => {
    const previous = io.account = account("kimchi");
    io.fetch.mockImplementationOnce(async () => {
      io.account = { ...previous, credentialEpoch: "next" };
      return kimchi("anthropic");
    });
    expect((await dashboard()).status).toBe(409);
    expect(getCachedKimchiModelMetadata("opaque", previous, { proxyOptions: io.proxy, importRevision: "one" })).toBeNull();
  });

  it("refuses invalid and partial rows without logging the upstream diagnostics or poisoning the last good result", async () => {
    const credentials = account("kimchi");
    const log = { warn: vi.fn() };
    const read = forceRefresh => resolveKimchiModels(credentials, { forceRefresh, log });
    io.fetch.mockResolvedValueOnce(kimchi("anthropic"))
      .mockResolvedValueOnce(Response.json({ models: [{ id: "wrong" }, { id: null }] }))
      .mockResolvedValueOnce(Response.json({ models: [{ id: "wrong" }], hasMore: true }))
      .mockRejectedValueOnce(new TypeError("private diagnostic"));
    const initial = await read(false);
    initial.models[0].capabilities.vision = true;
    for (let i = 0; i < 3; i++) expect(await read(true)).toBeNull();
    expect((await read(false)).models[0]).toMatchObject({ id: "opaque", capabilities: { vision: false } });
    expect(log.warn).toHaveBeenCalled();
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain("private diagnostic");
    io.fetch.mockResolvedValueOnce(Response.json({ models: [] }));
    expect((await read(true)).models).toEqual([]);
    expect(getCachedKimchiModelMetadata("opaque", credentials)).toBeNull();
  });

  it("does not install a late result after reset or database replacement", async () => {
    const credentials = account("kimchi");
    for (const invalidate of [clearKimchiCatalog, advanceDbImportGeneration]) {
      const gate = Promise.withResolvers();
      io.fetch.mockReturnValueOnce(gate.promise);
      const pending = resolveKimchiModels(credentials);
      invalidate();
      gate.resolve(kimchi("anthropic"));
      expect(await pending).toBeNull();
      expect(getCachedKimchiModelMetadata("opaque", credentials)).toBeNull();
    }
  });
});

describe("shared credentialed catalog GETs", () => {
  it.each(["github", "kimchi", "clinepass", "grok-cli"])("detaches a cancelled %s subscriber without abandoning its peer", async provider => {
    const credentials = account(provider);
    const resolve = { github: resolveCopilotModels, kimchi: resolveKimchiModels, clinepass: resolveClinepassModels,
      "grok-cli": (credentials, options) => resolveGrokCliModels(credentials, { ...options, allowRefresh: false }),
    }[provider];
    const gate = Promise.withResolvers();
    io.fetch.mockReturnValueOnce(gate.promise);
    const caller = new AbortController();
    const cancelled = resolve(credentials, { signal: caller.signal });
    const survivor = resolve({ ...credentials });
    caller.abort(new Error("departed reader"));
    if (provider === "github") expect(await cancelled).toBeNull();
    else await expect(cancelled).rejects.toBe(caller.signal.reason);
    expect(io.fetch.mock.calls[0][1].signal.aborted).toBe(false);
    gate.resolve(provider === "github" ? Response.json({ data: [copilot("opaque")] })
      : provider === "kimchi" ? kimchi("anthropic") : provider === "grok-cli" ? Response.json({ data: [{ id: "opaque" }] })
      : Response.json({ clinePass: [pass] }));
    expect((await survivor).models.map(row => row.id)).toEqual([provider === "clinepass" ? pass.id : "opaque"]);
    expect(io.fetch).toHaveBeenCalledOnce();
  });

  it("does not let a failed or contradictory Copilot list replace a complete route or leak private metadata", async () => {
    const credentials = account("github");
    const row = { ...copilot("opaque"), input_modalities: ["text"], output_modalities: ["text"], supported_parameters: ["tools"], metadata_model_id: "private" };
    io.fetch.mockResolvedValueOnce(Response.json({ data: [row] }))
      .mockResolvedValueOnce(Response.json({ data: [copilot("partial"), {}] }))
      .mockResolvedValueOnce(Response.json({ data: [row, { ...row, policy: { state: "disabled" } }] }));
    const read = forceRefresh => resolveCopilotModels(credentials, { forceRefresh, allowRefresh: false });
    const initial = await read(false);
    expect(initial.models[0]).not.toHaveProperty("metadata_model_id");
    initial.models[0].input_modalities.push("audio");
    expect(await read(true)).toBeNull();
    expect(await read(true)).toBeNull();
    expect((await read(false)).models[0]).toMatchObject({ id: "opaque", input_modalities: ["text"], output_modalities: ["text"], supported_parameters: ["tools"] });
    expect(resolveCopilotWire("opaque", FORMATS.OPENAI, credentials).format).toBe(FORMATS.OPENAI_RESPONSES);
  });

  it("matches routed registration fences without borrowing wire evidence from an identical bearer on another registration", async () => {
    const credentials = account("github");
    const read = account => resolveCopilotModels(account, { allowRefresh: false });
    io.fetch.mockResolvedValueOnce(Response.json({ data: [copilot("opaque")] }))
      .mockResolvedValueOnce(Response.json({ data: [copilot("second")] }))
      .mockResolvedValueOnce(Response.json({ data: [copilot("third")] }));
    await read(credentials);
    const wire = account => resolveCopilotWire("opaque", FORMATS.OPENAI, account).format;
    for (const [key, value] of [["_connection", credentials], ["_healthWriteFence", { connection: credentials }], ["_writeFence", { connection: credentials }]]) {
      const routed = { connectionId: credentials.id, accessToken: credentials.accessToken, refreshToken: credentials.refreshToken };
      Object.defineProperty(routed, key, { value });
      expect(wire(routed)).toBe(FORMATS.OPENAI_RESPONSES);
    }
    for (const changed of [{ credentialEpoch: "second" }, { refreshToken: "replacement-refresh" }]) {
      const next = { ...credentials, ...changed };
      expect(wire(next)).toBeUndefined();
      expect((await read(next)).models[0].id).not.toBe("opaque");
    }
    expect((await read(credentials)).models[0].id).toBe("opaque");
    expect(io.fetch).toHaveBeenCalledTimes(3);
    vi.stubEnv("HTTPS_PROXY", "https://changed.invalid");
    expect(wire(credentials)).toBeUndefined();
  });

  it("rejects a retry veto before requesting another Copilot token", async () => {
    io.fetch.mockResolvedValueOnce(new Response(null, { status: 401, headers: { "x-should-retry": "false" } }));
    expect(await resolveCopilotModels(account("github"))).toBeNull();
    expect(io.refresh).not.toHaveBeenCalled();
  });

  it("does not share Grok account metadata across proofs or retain another caller's mutations", async () => {
    const credentials = account("grok-cli");
    io.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: "one", capabilities: { tools: true } }] }))
      .mockResolvedValueOnce(Response.json({ data: [{ id: "two" }] }));
    const read = extra => resolveGrokCliModels({ ...credentials, ...extra }, { allowRefresh: false });
    const [first, joined, replacement] = await Promise.all([read(), read(), read({ credentialEpoch: "new" })]);
    first.models[0].capabilities.tools = false;
    expect(joined.models[0]).toMatchObject({ id: "one", capabilities: { tools: true } });
    expect(replacement.models[0].id).toBe("two");
    expect(io.fetch).toHaveBeenCalledTimes(2);
  });

  it("does not treat an incomplete Grok success as an authoritative list", async () => {
    const data = [{ id: "partial" }];
    io.fetch.mockResolvedValueOnce(Response.json({ data, pagination: { hasMore: true } }))
      .mockResolvedValueOnce(Response.json({ data: [], complete: false }));
    for (let i = 0; i < 2; i++) {
      const result = await resolveGrokCliModels(account("grok-cli"), { log: { warn: vi.fn() } });
      expect(result.models).toEqual([]);
      expect(result.complete).not.toBe(true);
    }
  });
});
