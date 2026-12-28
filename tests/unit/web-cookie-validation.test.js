import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ metadata: vi.fn(), proxy: vi.fn() }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: async () => ({}) }));
vi.mock("@/shared/utils/ssrfGuard.js", () => ({ fetchPublic: io.metadata }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.proxy, getEnvProxyUrl: () => null }));
import { POST } from "@/app/api/providers/validate/route.js";

async function validate(provider, apiKey) {
  const response = await POST(new Request("https://gateway.invalid/api/providers/validate", {
    method: "POST", headers: { Cookie: "dashboard=private-browser" }, body: JSON.stringify({ provider, apiKey }),
  }));
  const result = await response.json();
  expect(JSON.stringify(result)).not.toContain("private");
  return result;
}

beforeEach(() => { vi.resetAllMocks(); vi.stubGlobal("fetch", vi.fn()); });
afterEach(() => {
  try { expect(io.proxy).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled(); }
  finally { vi.unstubAllGlobals(); }
});

describe("web credential checks never generate conversations", () => {
  it("reports an unsupported Grok Web check without contacting an inference host", async () => {
    expect(await validate("grok-web", "private-fixture")).toMatchObject({ valid: false, inconclusive: true, code: "probe_unsupported" });
    expect(io.metadata).not.toHaveBeenCalled();
  });

  it.each(["private-fixture", "__Secure-next-auth.session-token=private-fixture"])("checks only Perplexity session metadata (%s)", async apiKey => {
    io.metadata.mockResolvedValueOnce(Response.json({ user: { id: "private-profile" } }));
    expect(await validate("perplexity-web", apiKey)).toMatchObject({ valid: true });
    expect(io.metadata).toHaveBeenCalledOnce();
    const [url, init, policy] = io.metadata.mock.calls[0];
    expect(url).toBe("https://www.perplexity.ai/api/auth/session");
    expect(init).toMatchObject({ method: "GET", cache: "no-store", redirect: "error" });
    expect(policy.maxRedirects).toBe(0);
    expect(init.headers.Cookie).toBe("__Secure-next-auth.session-token=private-fixture");
    expect(init.headers.Authorization).toBeUndefined();
    expect(init.body).toBeUndefined();
  });

  it.each([200, 401, 403, 429, 503])("does not treat an HTTP %i response without an identity as successful", async status => {
    io.metadata.mockResolvedValueOnce(Response.json({ message: "private-reason" }, { status }));
    expect((await validate("perplexity-web", "private-fixture")).valid).toBe(false);
    expect(io.metadata).toHaveBeenCalledOnce();
  });
});
