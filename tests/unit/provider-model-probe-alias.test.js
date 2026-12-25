import { afterEach, describe, expect, it, vi } from "vitest";

const embedding = vi.hoisted(() => vi.fn());
vi.mock("@/sse/handlers/embeddings.js", () => ({ handleEmbeddings: embedding }));
vi.mock("@/dashboardGuard", () => ({ hasValidCliToken: async () => true }));
vi.mock("@/lib/db/index.js", () => ({ getDisabledByProvider: async () => [] }));

vi.mock("@/lib/localDb", () => ({
  getProviderConnectionById: async () => ({ provider: "jina-ai" }),
  getApiKeys: async () => [],
}));
vi.mock("@/shared/utils/machineId", () => ({ getConsistentMachineId: async () => "synthetic" }));

import { POST } from "@/app/api/providers/[id]/test-models/route.js";
import { getProviderModels } from "open-sse/config/providerModels.js";

afterEach(() => vi.unstubAllGlobals());

describe("provider model probes", () => {
  it("resolves media and UI aliases to the same registered models", () => {
    expect(getProviderModels("jina-ai")).toBe(getProviderModels("jina"));
    expect(getProviderModels("vx")).toBe(getProviderModels("vertex"));
    expect(getProviderModels("unknown-provider")).toEqual([]);
  });

  it("probes Jina models through embeddings and checks that a vector was returned", async () => {
    const paths = [];
    embedding.mockImplementation(async (request, options) => {
      expect(options.requiredConnectionId).toBe("example");
      paths.push(new URL(request.url).pathname);
      const { model, input } = await request.json();
      expect(model).toMatch(/^jina-ai\//);
      expect(input).toBeTruthy();
      const data = model.endsWith("-v4") ? [] : [{ embedding: [0.1, 0.2] }];
      return Response.json({ data });
    });
    const response = await POST(new Request("http://localhost/api/providers/example/test-models"), { params: { id: "example" } });
    expect(response.status).toBe(200);
    const { results } = await response.json();
    expect(results.find(row => row.modelId === "jina-embeddings-v5-text-small")).toMatchObject({ ok: true });
    expect(results.find(row => row.modelId === "jina-embeddings-v4")).toMatchObject({ ok: false, error: "Provider returned no embedding data" });
    expect(new Set(paths)).toEqual(new Set(["/api/v1/embeddings"]));
  });
});

it.each([0,1])("retains sibling results after model probe %i times out (#6135)", async failure => {
  let calls = 0;
  embedding.mockImplementation(async () => {
    if (calls++ === failure) throw new DOMException("private token", "TimeoutError");
    return Response.json({ data: [{embedding:[0.1]}] });
  });
  const response = await POST(new Request("http://localhost/api/providers/example/test-models"), {params:{id:"example"}});
  const {results} = await response.json();
  expect(response.status).toBe(200);
  expect(results[failure]).toMatchObject({ok:false,status:504});
  expect(JSON.stringify(results)).not.toContain("private token");
  expect(results.filter(r => r.ok)).toHaveLength(results.length-1);
  expect(results.length).toBeGreaterThan(1);
});
