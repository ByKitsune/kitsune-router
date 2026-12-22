import { afterEach, describe, expect, it, vi } from "vitest";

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
    vi.stubGlobal("fetch", vi.fn(async (url, options) => {
      paths.push(new URL(url).pathname);
      const { model, input } = JSON.parse(options.body);
      expect(model).toMatch(/^jina-ai\//);
      expect(input).toBeTruthy();
      const data = model.endsWith("-v4") ? [] : [{ embedding: [0.1, 0.2] }];
      return Response.json({ data });
    }));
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
  const fetcher = vi.fn(async () => {
    if (calls++ === failure) throw new DOMException("private token", "TimeoutError");
    return Response.json({ data: [{embedding:[0.1]}] });
  });
  vi.stubGlobal("fetch",fetcher);
  const response = await POST(new Request("http://localhost/api/providers/example/test-models"), {params:{id:"example"}});
  const {results} = await response.json();
  expect(response.status).toBe(200);
  expect(results[failure]).toMatchObject({ok:false,status:504});
  expect(JSON.stringify(results)).not.toContain("private token");
  expect(results.filter(r => r.ok)).toHaveLength(results.length-1);
  expect(results.length).toBeGreaterThan(1);
});
