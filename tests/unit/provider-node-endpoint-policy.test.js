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
import embeddings from "../../open-sse/handlers/embeddingProviders/openaiCompatNode.js";

const appOrigin = "http://localhost/api/provider-nodes";
const nodeId = "fixture-node";
function nodeRequest(method, baseUrl, options = {}) {
  return new Request(appOrigin, { method, body: JSON.stringify({
    name: "Fixture", prefix: "fixture", apiType: "chat", baseUrl, ...options,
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
    expect(nodes.update).toHaveBeenCalledWith(nodeId, expect.objectContaining({ baseUrl: "https://provider.example/prefix/v1" }));
  });

  it.each(["https://fixture.example/v1?version=2026", "https://fixture.example/v1#primary", "/v1"])(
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

  it("refuses legacy ambiguous bases before building a credentialed request", () => {
    const credentials = { providerSpecificData: { baseUrl: "https://fixture.example/v1#primary" } };
    expect(() => new DefaultExecutor("openai-compatible-chat-fixture").buildUrl("fixture", false, 0, credentials))
      .toThrow(/Base URL/);
    expect(() => embeddings.buildUrl("fixture", credentials)).toThrow(/Base URL/);
  });
});
