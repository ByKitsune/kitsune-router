import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ upstream: vi.fn(), node: vi.fn(), public: vi.fn(), local: vi.fn(), isLocal: vi.fn() }));
vi.mock("@/models", () => ({ getProviderNodeById: io.node }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: async () => ({ strictProxy: true }) }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.upstream, getEnvProxyUrl: () => null }));
vi.mock("@/dashboardGuard", () => ({ isLocalRequest: io.isLocal }));
vi.mock("@/shared/utils/ssrfGuard.js", async importOriginal => ({
  ...await importOriginal(), fetchPublic: io.public, fetchTrustedLocal: io.local,
}));
vi.mock("@/sse/handlers/chat.js", () => ({ handleChat: vi.fn() }));

import { POST as validateNode } from "@/app/api/provider-nodes/validate/route.js";
import { POST as validateKey } from "@/app/api/providers/validate/route.js";
import { testApiKeyConnection } from "@/app/api/providers/[id]/test/testUtils.js";
import { OPTIONS as chat } from "@/app/api/v1/chat/completions/route.js";
import { OPTIONS as responses } from "@/app/api/v1/responses/route.js";
import { OPTIONS as messages } from "@/app/api/v1/messages/route.js";
import { API_CORS_HEADERS } from "@/shared/utils/cors.js";

const apiKey = "synthetic-upstream-key";
const session = "commandcode-session-id";
const base = "https://api.commandcode.ai/provider/v1";
const other = "https://api.commandcode.ai.example/provider/v1";
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/;
const probe = body => new Request("http://gateway.test/probe", {
  method: "POST", body: JSON.stringify({ apiKey, ...body }),
  headers: { [session]: "dashboard-private", authorization: "Bearer dashboard-private", "x-session-id": "dashboard-private" },
});

beforeEach(() => {
  vi.clearAllMocks();
  io.upstream.mockImplementation(async () => Response.json({}));
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected network request"); }));
});
afterEach(() => vi.unstubAllGlobals());

describe("Command Code validation has its own identity, not the browser's", () => {
  it("aligns the native validation headers with the generated thread", async () => {
    const response = await validateKey(probe({ provider: "commandcode" }));
    expect(await response.json()).toMatchObject({ valid: true });
    const [url, init] = io.upstream.mock.calls[0];
    const request = new Request(url, init);
    expect(url).toBe("https://api.commandcode.ai/alpha/generate");
    expect(request.redirect).toBe("error");
    const { threadId } = await request.json();
    expect(threadId).toMatch(uuid);
    expect(request.headers.get(session)).toBe(threadId);
    expect(request.headers.get("x-session-id")).toBe(threadId);
    expect(request.headers.get("authorization")).toBe(`Bearer ${apiKey}`);
  });

  it.each([base, other, `${base}/near`])("restricts generated sessions to actual Messages requests at %s", async baseUrl => {
    const provider = "anthropic-compatible-fixture";
    io.node.mockResolvedValue({ baseUrl, defaultModel: "fixture-model" });
    const result = await validateKey(probe({ provider }));
    expect(await result.json()).toMatchObject({ valid: true });
    io.public.mockResolvedValueOnce(Response.json({ data: [{ id: "fixture-model" }] }));
    const saved = await testApiKeyConnection({ provider, apiKey, defaultModel: "fixture-model", providerSpecificData: { baseUrl } });
    expect(saved.valid).toBe(true);
    expect(io.upstream).toHaveBeenCalledOnce();
    const [catalogUrl, catalog] = io.public.mock.calls[0];
    expect(catalogUrl).toBe(`${baseUrl}/models`);
    expect(catalog.method).toBe("GET");
    expect(new Headers(catalog.headers).has(session)).toBe(false);
    for (const [url, init, policy] of io.upstream.mock.calls) {
      const request = new Request(url, init);
      expect(request.redirect).toBe("error");
      expect(policy.strictProxy).toBe(true);
      expect(request.headers.get("x-api-key")).toBe(apiKey);
      expect(request.headers.get("authorization")).toBe(`Bearer ${apiKey}`);
      expect(request.headers.has("x-session-id")).toBe(false);
      if (baseUrl === base) {
        expect(url).toBe(`${base}/messages`);
        expect(request.headers.get(session)).toMatch(uuid);
      } else expect(request.headers.has(session)).toBe(false);
    }
  });

  it.each([
    ["openai-compatible", false, base], ["anthropic-compatible", true, base],
    ["openai-compatible", true, other], ["anthropic-compatible", false, other],
  ])("keeps %s node validation (local=%s) scoped to the exact inference route at %s", async (type, local, baseUrl) => {
    io.isLocal.mockReturnValue(local);
    const guarded = local ? io.local : io.public;
    const anthropic = type === "anthropic-compatible";
    const reply = anthropic ? { content: [{ type: "text", text: "ok" }] } : { choices: [{ message: { content: "ok" } }] };
    guarded.mockResolvedValueOnce(new Response(null, { status: 404 })).mockResolvedValueOnce(Response.json(reply));
    const response = await validateNode(probe({ type, baseUrl, modelId: "fixture-model" }));
    expect(await response.json()).toMatchObject({ valid: true, method: anthropic ? "messages" : "chat" });
    const [[modelsUrl, catalog], [url, init, policy]] = guarded.mock.calls;
    expect(modelsUrl).toBe(`${baseUrl}/models`);
    expect(new Headers(catalog.headers).has(session)).toBe(false);
    const request = new Request(url, init);
    expect(request.url).toBe(`${baseUrl}/${anthropic ? "messages" : "chat/completions"}`);
    expect(request.headers.get("authorization")).toBe(`Bearer ${apiKey}`);
    if (baseUrl === base) {
      expect(request.headers.get(session)).toMatch(uuid);
      expect(policy.maxRedirects).toBe(0);
    } else expect(request.headers.has(session)).toBe(false);
    expect(local ? io.public : io.local).not.toHaveBeenCalled();
  });
});

describe("Browser conversation preflight", () => {
  it.each([["chat", chat], ["messages", messages], ["responses", responses]])("permits documented session headers only for conversation requests: %s", async (_, options) => {
    const { headers } = await options();
    const allowed = headers.get("access-control-allow-headers").toLowerCase().split(/,\s*/);
    expect(allowed).toEqual(expect.arrayContaining([session, "x-claude-code-session-id", "session-id", "session_id", "x-session-affinity", "x-deepseek-harness-session-id", "agent-session-id", "x-session-id"]));
    expect(allowed).not.toContain("*");
    expect(headers.has("access-control-allow-credentials")).toBe(false);
    expect(API_CORS_HEADERS["Access-Control-Allow-Headers"].toLowerCase()).not.toContain(session);
  });
});
