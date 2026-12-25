import { beforeEach, describe, expect, it, vi } from "vitest";

const nodes = vi.hoisted(() => ({
  create: vi.fn(async node => node),
  get: vi.fn(),
  update: vi.fn(async (id, changes) => ({ id, ...changes })),
}));
vi.mock("@/models", () => ({
  createProviderNode: nodes.create,
  getProviderNodeById: nodes.get,
  updateProviderNode: nodes.update,
}));

import { POST } from "../../src/app/api/provider-nodes/route.js";
import { PUT } from "../../src/app/api/provider-nodes/[id]/route.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { BaseExecutor } from "../../open-sse/executors/base.js";
import embeddings from "../../open-sse/handlers/embeddingProviders/openaiCompatNode.js";

const appOrigin = "http://localhost/api/provider-nodes";
const nodeId = "fixture-node";
function nodeRequest(method, baseUrl, options = {}) {
  return new Request(appOrigin, { method, body: JSON.stringify({
    name: "Fixture", prefix: "fixture", ...(method === "POST" && { apiType: "chat" }), baseUrl, ...options,
  }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  nodes.get.mockResolvedValue({ id: nodeId, type: "anthropic-compatible" });
});

describe("compatible node bases", () => {
  it("preserves operator-controlled loopback and HTTP path prefixes on create/update", async () => {
    const response = await POST(nodeRequest("POST", "http://127.0.0.1:11434/prefix/v1/"));
    expect(response.status).toBe(201);
    expect(nodes.create).toHaveBeenCalledWith(expect.objectContaining({ baseUrl: "http://127.0.0.1:11434/prefix/v1" }), { checkPrefix: true });
    const updated = await PUT(nodeRequest("PUT", "https://provider.example/prefix/v1/messages/"), { params: { id: nodeId } });
    expect(updated.status).toBe(200);
    expect(nodes.update).toHaveBeenCalledWith(nodeId, expect.objectContaining({ baseUrl: "https://provider.example/prefix/v1" }),
      expect.objectContaining({ expected: { id: nodeId, type: "anthropic-compatible" } }));
  });

  it.each(["https://fixture.example/v1?version=2026", "https://fixture.example/v1#primary", "/v1",
    "https:///fixture.example/v1", "http://@fixture.example", "https://fixture.example:/v1",
    "https://fixture.example\\@other.example/v1", "https://fixture.example/\nmodels", "https://fixture.example/v1/%",
    "https://fixture.example/a/../v1", "https://fixture.example/a/%2e./v1", "https://fixture.example/v1%2fmessages",
    "http://fixture.example/api%00", "http://fixture.example/v1%253fkey", "https://fixture.example/v1%23test",
    "https://fixture.example/v1/chat/completions/chat/completions", "https://fixture.example/v1/responses/messages",
    "https://fixture.example/v1/embeddings", "", null])(
    "rejects a non-base URL before storing it", async baseUrl => {
      expect((await POST(nodeRequest("POST", baseUrl))).status).toBe(400);
      expect((await PUT(nodeRequest("PUT", baseUrl), { params: { id: nodeId } })).status).toBe(400);
      expect(nodes.create).not.toHaveBeenCalled();
      expect(nodes.update).not.toHaveBeenCalled();
    });

  it("uses the intended paths for stored chat, Responses, Anthropic and embedding configurations", () => {
    const credentials = { providerSpecificData: { baseUrl: "http://127.0.0.1:11434/prefix/v1/" } };
    for (const [id, path] of [
      ["openai-compatible-chat-fixture", "/chat/completions"],
      ["openai-compatible-responses-fixture", "/responses"],
      ["anthropic-compatible-fixture", "/messages"],
    ]) {
      expect(new DefaultExecutor(id).buildUrl("fixture-model", false, 0, credentials))
        .toBe(`http://127.0.0.1:11434/prefix/v1${path}`);
    }
    expect(embeddings.buildUrl("fixture-model", credentials)).toBe("http://127.0.0.1:11434/prefix/v1/embeddings");
  });

  it.each([
    ["openai-compatible-chat-fixture", "/chat/completions"],
    ["openai-compatible-responses-fixture", "/responses"],
    ["anthropic-compatible-fixture", "/messages"],
    ["custom-embedding-fixture", "/embeddings"],
  ])("accepts a full endpoint exactly once and retains the tenant path for %s", (id, endpoint) => {
    const base = "http://[::1]:11434/proxy/tenant%20with%20spaces";
    for (const suffix of [endpoint, "/models", ""]) {
      const credentials = { providerSpecificData: { baseUrl: ` ${base}///${suffix}/// ` } };
      const target = endpoint === "/embeddings" ? embeddings.buildUrl("fixture", credentials)
        : new DefaultExecutor(id).buildUrl("fixture", false, 0, credentials);
      expect(target).toBe(base + endpoint);
    }
  });

  it.each(["openai-compatible-chat-orphan", "openai-compatible-responses-orphan", "anthropic-compatible-orphan"])(
    "fails before transport instead of inheriting a publisher URL for %s", async provider => {
      const executor = new BaseExecutor(provider, { baseUrl: "https://unrelated.example/v1" });
      const transport = { fetch: vi.fn() };
      for (const baseUrl of [undefined, null, "", " ", "https://node.invalid/%2e./v1"]) {
        await expect(executor.execute({ model: "m", body: {}, credentials: { apiKey: "fixture-key", providerSpecificData: { baseUrl } }, transport }))
          .rejects.toThrow(/Base URL/);
      }
      expect(transport.fetch).not.toHaveBeenCalled();
    });

  it("refuses legacy ambiguous bases before building a credentialed request", () => {
    const credentials = { providerSpecificData: { baseUrl: "https://fixture.example/v1#primary" } };
    expect(() => new DefaultExecutor("openai-compatible-chat-fixture").buildUrl("fixture", false, 0, credentials))
      .toThrow(/Base URL/);
    expect(() => embeddings.buildUrl("fixture", credentials)).toThrow(/Base URL/);
  });
});
