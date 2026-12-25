import { describe, expect, it } from "vitest";
import { VertexExecutor } from "../../open-sse/executors/vertex.js";

const model = "gemini-2.5-flash";
const modes = [
  { stream: false, action: "generateContent" },
  { stream: true, action: "streamGenerateContent?alt=sse" },
];
const locations = [
  ["global", "https://aiplatform.googleapis.com"],
  ["eu", "https://aiplatform.eu.rep.googleapis.com"],
  ["us", "https://aiplatform.us.rep.googleapis.com"],
  ["europe-west1", "https://europe-west1-aiplatform.googleapis.com"],
];

describe.each(modes)("Vertex routes (stream=$stream)", ({ stream, action }) => {
  it.each(locations)("honors the configured %s origin and resource on Gemini and Partner", (location, origin) => {
    for (const auth of [{ apiKey: "fixture-key" }, { accessToken: "fixture-token" }]) {
      const credentials = { ...auth, providerSpecificData: { projectId: "research-project", location } };
      const endpoint = `${origin}/v1/projects/research-project/locations/${location}`;
      expect(new VertexExecutor().buildUrl(model, stream, 0, credentials)).toBe(`${endpoint}/publishers/google/models/${model}:${action}`);
      expect(new VertexExecutor("vertex-partner").buildUrl("qwen/fixture-model", stream, 0, credentials))
        .toBe(`${endpoint}/endpoints/openapi/chat/completions`);
    }
  });

  it.each([undefined, null, ""])("defaults an explicit raw-key project to global when location=%s", location => {
    const url = new VertexExecutor().buildUrl(model, stream, 0, {
      apiKey: "fixture-key", providerSpecificData: { projectId: "research-project", location },
    });
    expect(url).toBe(`https://aiplatform.googleapis.com/v1/projects/research-project/locations/global/publishers/google/models/${model}:${action}`);
  });

  it.each([undefined, null, ""])("retains express mode when project=%s and no region is requested", projectId => {
    const url = new VertexExecutor().buildUrl(model, stream, 0, {
      apiKey: "fixture-key", providerSpecificData: { projectId },
    });
    expect(url).toBe(`https://aiplatform.googleapis.com/v1/publishers/google/models/${model}:${action}`);
  });

  it("accepts a numeric project number without changing its path segment", () => {
    const url = new VertexExecutor().buildUrl(model, stream, 0, {
      apiKey: "fixture-key", providerSpecificData: { projectId: "123456789012" },
    });
    expect(url).toBe(`https://aiplatform.googleapis.com/v1/projects/123456789012/locations/global/publishers/google/models/${model}:${action}`);
  });

  it.each([
    { name: "access token", credentials: { accessToken: "fixture-token", providerSpecificData: { projectId: "oauth-project" } } },
    { name: "service account", credentials: { apiKey: JSON.stringify({ type: "service_account", client_email: "fixture@example.invalid", private_key: "not-a-real-key", project_id: "oauth-project" }) } },
    { name: "ADC", credentials: { apiKey: JSON.stringify({ type: "authorized_user", client_id: "fixture-client", client_secret: "fixture-secret", refresh_token: "fixture-refresh", quota_project_id: "oauth-project" }) } },
  ])("preserves the OAuth regional default for $name and routes reviewed global models separately", ({ credentials }) => {
    const executor = new VertexExecutor();
    expect(executor.buildUrl(model, stream, 0, credentials))
      .toBe(`https://us-central1-aiplatform.googleapis.com/v1/projects/oauth-project/locations/us-central1/publishers/google/models/${model}:${action}`);
    expect(executor.buildUrl("gemini-4-argon(high)", stream, 0, credentials))
      .toBe(`https://aiplatform.googleapis.com/v1/projects/oauth-project/locations/global/publishers/google/models/gemini-4-argon:${action}`);
  });

  it("sends each credential once in the corresponding header, never in a URL or another auth scheme", () => {
    const apiKey = "fixture+key&alt=wrong&key=second#fragment%/?=";
    for (const provider of ["vertex", "vertex-partner"]) {
      const executor = new VertexExecutor(provider);
      const credentials = { apiKey, providerSpecificData: { projectId: "research-project" } };
      const url = new URL(executor.buildUrl(model, stream, 0, credentials));
      expect(url.origin).toBe("https://aiplatform.googleapis.com");
      expect(url.hash).toBe("");
      expect(url.search).toBe(provider === "vertex" && stream ? "?alt=sse" : "");
      expect(executor.buildHeaders(credentials, stream)).toMatchObject({ "x-goog-api-key": apiKey });
      expect(executor.buildHeaders(credentials, stream)).not.toHaveProperty("Authorization");
      const bearer = executor.buildHeaders({ ...credentials, accessToken: "fixture-token" }, stream);
      expect(bearer.Authorization).toBe("Bearer fixture-token");
      expect(bearer).not.toHaveProperty("x-goog-api-key");
    }
  });
});

describe("Vertex route input safety", () => {
  it.each([
    ["projectId", "research-project/../../elsewhere"],
    ["projectId", "//attacker.invalid"],
    ["projectId", "research-project?key=injected"],
    ["projectId", "research-project#fragment"],
    ["projectId", "research-project%2flocations%2feu"],
    ["projectId", "research-project\\locations\\eu"],
    ["projectId", " research-project"],
    ["projectId", "Research_Project"],
    ["projectId", { secret: "fixture-secret" }],
    ["projectId", ["research-project"]],
    ["projectId", false],
    ["projectId", 0],
    ["location", "eu/publishers/attacker"],
    ["location", "eu?key=injected"],
    ["location", "eu#fragment"],
    ["location", "%2e%2e"],
    ["location", ".."],
    ["location", "eu.googleapis.com"],
    ["location", "eu\\elsewhere"],
    ["location", "eu\n"],
    ["location", { secret: "fixture-secret" }],
    ["location", ["eu"]],
    ["location", false],
    ["location", 0],
    ["location", "constructor"],
    ["location", "unknown-region1"],
    ["location", "us-central1-"],
    ["baseUrl", "https://aiplatform.googleapis.com@attacker.invalid"],
    ["baseUrl", "https://attacker.invalid/aiplatform.googleapis.com"],
    ["baseUrl", "https://aiplatform.googleapis.com.attacker.invalid"],
    ["baseUrl", "https://aiplatform.googleapis.com/v1/../v1"],
    ["baseUrl", "https://aiplatform.googleapis.com?key=fixture-secret"],
    ["baseUrl", "http://aiplatform.googleapis.com"],
    ["baseUrl", "https://aiplatform.us.rep.googleapis.com"],
  ])("rejects malformed %s without exposing credentials (%j)", (field, value) => {
    for (const provider of ["vertex", "vertex-partner"]) {
      for (const auth of [{ apiKey: "fixture-secret-key" }, { accessToken: "fixture-secret-token" }]) {
        const credentials = { ...auth, providerSpecificData: { projectId: "research-project", location: "eu", [field]: value } };
        let error;
        try { new VertexExecutor(provider).buildUrl(model, true, 0, credentials); } catch (caught) { error = caught; }
        expect(error).toBeInstanceOf(Error);
        expect(error.message).toMatch({ projectId: /project/i, location: /location/i, baseUrl: /endpoint/i }[field]);
        expect(error.message).not.toMatch(/fixture-secret|attacker|key=/);
      }
    }
  });

  it.each(["", "/", "/v1", "/v1/"])("keeps exactly one API version on a registered base ending in %s", suffix => {
    const url = new VertexExecutor().buildUrl("gemini-4-argon(high)", false, 0, {
      apiKey: "fixture-key", providerSpecificData: { baseUrl: `https://aiplatform.googleapis.com${suffix}` },
    });
    expect(url).toBe("https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-4-argon:generateContent");
  });

  it.each(["../other?key=leak", "gemini#fragment", "gemini:generateContent", "gemini%2fforged", "gemini\\forged",
    "gemini(../wrong)", "gemini(invalid)", "gemini(high)(low)", "gemini(high)\n", "invalid/path/extra", "a".repeat(257)])("rejects model path or suffix injection: %s", unsafeModel => {
    for (const provider of ["vertex", "vertex-partner"]) {
      expect(() => new VertexExecutor(provider).buildUrl(unsafeModel, true, 0, { apiKey: "fixture-secret-key" }))
        .toThrow(expect.objectContaining({ code: "unsupported_parameter", param: "model" }));
    }
  });

  it("requires a project for OAuth and partner routes, and never silently sends regional Gemini prompts through global express mode", () => {
    expect(() => new VertexExecutor().buildUrl(model, false, 0, { accessToken: "fixture-secret-token" })).toThrow(/project/i);
    expect(() => new VertexExecutor("vertex-partner").buildUrl(model, false, 0, { apiKey: "fixture-secret-key" })).toThrow(/project/i);
    expect(() => new VertexExecutor().buildUrl(model, false, 0, { apiKey: "fixture-secret-key", providerSpecificData: { location: "eu" } })).toThrow(/project/i);
  });
});
