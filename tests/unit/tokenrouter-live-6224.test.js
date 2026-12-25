import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const env = vi.hoisted(() => ({
  fetch: vi.fn(), update: vi.fn(), saved: null, disabled: {},
  adapter: { all: () => [], close: () => {} },
}));
vi.mock("@/lib/db/driver.js", () => ({ getAdapter: async () => env.adapter }));
vi.mock("@/lib/localDb", () => ({
  getProviderConnections: async () => [
    { ...env.saved, apiKey: "disabled-key", isActive: false },
    env.saved,
    { ...env.saved, apiKey: "second-key" },
  ],
  getCombos: async () => [], getCustomModels: async () => [], getModelAliases: async () => ({}),
  getProviderNodes: async () => [], getComboByName: vi.fn(),
  getProviderConnectionById: async () => env.saved, updateProviderConnection: env.update,
}));
vi.mock("@/models", () => ({ getProviderConnectionById: async () => env.saved, getProviderNodeById: vi.fn() }));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => env.disabled }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: async () => ({}) }));
vi.mock("@/dashboardGuard", () => ({ hasValidCliToken: async () => true, isAuthenticated: async () => false }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: env.fetch, getEnvProxyUrl: () => null }));
vi.mock("@/shared/utils/ssrfGuard.js", () => ({ fetchPublic: env.fetch }));
vi.mock("@/sse/services/tokenRefresh", () => ({
  refreshGoogleToken: vi.fn(), refreshCodexToken: vi.fn(), updateProviderCredentials: vi.fn(),
}));

import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { GET as dashboard } from "@/app/api/providers/[id]/models/route.js";
import { testSingleConnection } from "@/app/api/providers/[id]/test/testUtils.js";
import { POST as validate } from "@/app/api/providers/validate/route.js";
import { GET as publicModels, buildModelsList } from "@/app/api/v1/models/route.js";
import { getModelInfo } from "@/sse/services/model.js";
import { invalidateModelsResponse } from "@/lib/modelsResponseCache.js";
import { clearProviderLiveModelsCache } from "@/shared/utils/providerLiveModels.js";

const origin = "https://api.tokenrouter.com/v1";
const account = { id: "saved", provider: "tokenrouter", authType: "apikey", apiKey: "fixture", isActive: true, testStatus: "error" };
const catalog = id => Response.json({ data: [{ id, display_name: "New model", context_length: 50000, max_completion_tokens: 10000, capabilities: { tools: true } }] });
const refresh = () => dashboard({ nextUrl: new URL("http://localhost/api/providers/saved/models?refresh=1") }, { params: { id: "saved" } });
const list = async () => (await (await publicModels()).json()).data;
beforeEach(async () => {
  vi.stubGlobal("fetch", env.fetch);
  env.fetch.mockReset();
  env.update.mockReset();
  env.saved = { ...account };
  env.disabled = {};
  clearProviderLiveModelsCache();
  await invalidateModelsResponse();
});
afterEach(() => vi.unstubAllGlobals());

describe("TokenRouter native account workflow (#6224, #1675)", () => {
  it.each([200, 401, 403, 429, 503])("uses the same non-billable GET when adding and retesting a saved error-state account (%s)", async status => {
    env.fetch.mockImplementation(async () => status === 200 ? catalog("fixture") : new Response("private response", { status }));
    const result = await validate(new Request("http://localhost/api/providers/validate", {
      method: "POST", body: JSON.stringify(account),
    }));
    const validation = await result.json();
    const retest = await testSingleConnection("saved");
    expect(validation.valid).toBe(status === 200);
    expect(retest.valid).toBe(status === 200);
    expect(retest.error).toBe(validation.error);
    expect(JSON.stringify(retest)).not.toContain("private response");
    if (status === 429 || status >= 500) {
      expect(retest.inconclusive).toBe(true);
      expect(env.update).not.toHaveBeenCalled();
    } else {
      expect(env.update).toHaveBeenCalledWith("saved", expect.objectContaining({ testStatus: status === 200 ? "active" : "error" }),
        expect.objectContaining({ expectedValues: expect.objectContaining({ testStatus: "error" }) }));
    }
    expect(env.fetch).toHaveBeenCalledTimes(2);
    for (const [url, init] of env.fetch.mock.calls) {
      expect(url).toBe(origin + "/models");
      expect(init).toMatchObject({ method: "GET", redirect: "error", headers: { Authorization: "Bearer fixture" } });
    }
  });

  it("refreshes the first active account through both caches, preserving dynamic wire IDs and capabilities", async () => {
    env.fetch.mockResolvedValueOnce(catalog("vendor/old"));
    expect((await list()).some(row => row.id === "tokenrouter/vendor/old")).toBe(true);
    env.fetch.mockResolvedValueOnce(catalog("vendor/new"));
    const refreshed = await refresh();
    expect((await refreshed.json()).models).toMatchObject([{ id: "vendor/new", name: "New model", capabilities: { tools: true } }]);
    const updated = await list();
    expect(updated.some(row => row.id === "tokenrouter/vendor/old")).toBe(false);
    expect(updated.find(row => row.id === "tokenrouter/vendor/new")).toMatchObject({
      context_length: 50000, max_completion_tokens: 10000, capabilities: { tools: true },
    });
    expect(env.fetch).toHaveBeenCalledTimes(2);
    expect(env.fetch.mock.calls.every(([, options]) => options.headers.Authorization === "Bearer fixture")).toBe(true);
    const routed = await getModelInfo("tr/vendor/new");
    expect(routed).toEqual({ provider: "tokenrouter", model: "vendor/new" });
    env.fetch.mockResolvedValueOnce(Response.json({ choices: [] }));
    await new DefaultExecutor(routed.provider).execute({
      model: routed.model, body: { model: routed.model, messages: [] }, stream: false, credentials: account,
    });
    const [url, init] = env.fetch.mock.calls[2];
    expect(url).toBe(origin + "/chat/completions");
    expect(JSON.parse(init.body).model).toBe("vendor/new");
  });

  it("expires a legacy OpenAI dashboard parser's public catalog without importing raw rows", async () => {
    env.saved.provider = "openai";
    env.fetch.mockResolvedValueOnce(catalog("old-id"));
    expect((await list()).some(row => row.id === "openai/old-id")).toBe(true);
    env.fetch.mockResolvedValueOnce(catalog("new-id"));
    expect((await refresh()).status).toBe(200);
    env.fetch.mockResolvedValueOnce(catalog("new-id"));
    const updated = await list();
    expect(updated.some(row => row.id === "openai/old-id")).toBe(false);
    expect(updated.some(row => row.id === "openai/new-id")).toBe(true);
    expect(env.fetch).toHaveBeenCalledTimes(3);
  });

  it("retains operator selection and disabling for newly discovered namespaced IDs", async () => {
    env.disabled = { tr: ["vendor/new"] };
    env.fetch.mockResolvedValueOnce(catalog("vendor/new"));
    expect((await buildModelsList(["llm"])).some(row => row.id === "tokenrouter/vendor/new")).toBe(false);
    env.saved.providerSpecificData = { enabledModels: ["tokenrouter/vendor/only"] };
    expect((await buildModelsList(["llm"])).filter(row => row.owned_by === "tokenrouter")).toMatchObject([{ id: "tokenrouter/vendor/only" }]);
    expect(env.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([401, 403, 429, 503])("preserves HTTP %s without exposing upstream response contents", async status => {
    env.fetch.mockResolvedValueOnce(new Response("private response", { status }));
    const result = await refresh();
    expect(result.status).toBe(status);
    expect(await result.text()).not.toContain("private response");
  });

  it("distinguishes a complete empty catalog from a malformed upstream payload", async () => {
    env.fetch.mockResolvedValueOnce(Response.json({ data: [] }));
    expect(await (await refresh()).json()).toMatchObject({ models: [] });
    env.fetch.mockResolvedValueOnce(Response.json({ error: "fixture" }));
    expect((await refresh()).status).toBe(502);
  });
});
