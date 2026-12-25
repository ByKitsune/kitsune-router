import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const { getProviderNodeById } = vi.hoisted(() => ({ getProviderNodeById: vi.fn() }));
vi.mock("@/models", () => ({ getProviderNodeById }));
vi.mock("@/lib/localDb", () => ({ getProviderConnectionById: vi.fn(), updateProviderConnection: vi.fn() }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: vi.fn() }));
vi.mock("@/shared/utils/ssrfGuard.js", () => ({ fetchPublic: (...args) => fetch(...args) }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: (...args) => fetch(...args), getEnvProxyUrl: () => null }));

import { POST } from "../../src/app/api/providers/validate/route.js";
import { testApiKeyConnection } from "../../src/app/api/providers/[id]/test/testUtils.js";

const activeHaiku = "claude-haiku-4-5-20251001";
const compatibleProvider = "anthropic-compatible-probe-fixture";
const paths = [
  ["Anthropic validation", "anthropic", "validate"],
  ["compatible validation", compatibleProvider, "validate"],
  ["Anthropic retest", "anthropic", "retest"],
  ["compatible retest", compatibleProvider, "retest"],
];

async function probe(provider, operation, defaultModel) {
  getProviderNodeById.mockResolvedValue({ baseUrl: "https://probe.example", defaultModel });
  if (operation === "validate") {
    const response = await POST(new Request("http://localhost/api/providers/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider, apiKey: "synthetic-probe-key", defaultModel }),
    }));
    expect(response.status).toBe(200);
    return response.json();
  }
  return testApiKeyConnection({ provider, apiKey: "synthetic-probe-key", defaultModel, providerSpecificData: { baseUrl: "https://probe.example" } });
}

describe("Anthropic credential probe models", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ data: [{ id: activeHaiku }] })));
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each(paths.filter(([, , operation]) => operation === "validate"))("%s uses active inexpensive Haiku", async (_, provider, operation) => {
    expect((await probe(provider, operation)).valid).toBe(true);
    expect(JSON.parse(fetch.mock.calls[0][1].body).model).toBe(activeHaiku);
  });

  it.each(paths.filter(([, , operation]) => operation === "retest"))("%s verifies access with a read-only catalog, not a paid model", async (_, provider, operation) => {
    expect((await probe(provider, operation, "private-deployment")).valid).toBe(true);
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0];
    expect(url).toMatch(/\/models$/);
    expect(init.method).toBe("GET");
    expect(init.body).toBeUndefined();
    expect(new Headers(init.headers).get("x-api-key")).toBe("synthetic-probe-key");
  });

  it.each(paths.filter(([, provider, operation]) => provider === compatibleProvider && operation === "validate"))("%s preserves configured model", async (_, provider, operation) => {
    await probe(provider, operation, "custom-upstream-model");
    expect(JSON.parse(fetch.mock.calls[0][1].body).model).toBe("custom-upstream-model");
  });

  it.each(paths)("%s rejects unauthorized credentials", async (_, provider, operation) => {
    fetch.mockResolvedValue(new Response("{}", { status: 401 }));
    expect((await probe(provider, operation)).valid).toBe(false);
  });

  it.each(paths)("%s does not mistake a saved permission rejection for success", async (_, provider, operation) => {
    fetch.mockResolvedValue(new Response("{}", { status: 403 }));
    expect((await probe(provider, operation)).valid).toBe(provider === "anthropic" && operation === "validate");
  });
});
