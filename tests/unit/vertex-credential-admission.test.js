import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportPKCS8, generateKeyPair } from "jose";
import { POST } from "../../src/app/api/providers/validate/route.js";
import { VertexExecutor } from "../../open-sse/executors/vertex.js";
import { UPSTREAM_DELIVERY_UNCONFIRMED, unconfirmedDelivery } from "../../open-sse/config/accountTransport.js";
import { withManagedRelayToken } from "../../open-sse/config/managedRelay.js";

const pool = vi.hoisted(() => vi.fn());
vi.mock("@/models", () => ({ getProviderNodeById: vi.fn(), getProxyPoolById: pool }));
const network = vi.fn();
const adc = { type: "authorized_user", client_id: "fixture-client", client_secret: "fixture-secret",
  refresh_token: "fixture-refresh", quota_project_id: "billing-project" };
const body = { contents: [{ role: "user", parts: [{ text: "fixture" }] }] };
const model = "gemini-4-argon";
const notFound = { error: { code: 404, status: "NOT_FOUND",
  message: "Publisher Model `projects/123456789012/locations/global/publishers/google/models/__probe__` was not found." } };

beforeEach(() => {
  network.mockReset().mockImplementation(() => { throw new Error("Unexpected provider request"); });
  pool.mockReset();
  vi.stubGlobal("fetch", network);
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "NO_PROXY", "no_proxy"]) {
    vi.stubEnv(key, "");
  }
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

async function validate(provider, apiKey, extra = {}) {
  const response = await POST(new Request("http://gateway.test/api/providers/validate", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider, apiKey, ...extra }),
  }));
  return response.json();
}

describe.each(["vertex", "vertex-partner"])("%s credential boundaries", provider => {
  it("does not reinterpret malformed, oversized or unsupported credentials as raw API keys", async () => {
    const keys = [
      " ", ["fixture-secret"], { token: "fixture-secret" }, "fixture-secret\r\nExtra: injected", "fixture-secret-雪",
      '{"private_key":"fixture-secret"', JSON.stringify({ type: "service_account", private_key: "fixture-secret" }),
      JSON.stringify({ type: "external_account", client_secret: "fixture-secret" }), JSON.stringify([adc]),
      JSON.stringify({ ...adc, client_id: { value: "fixture-secret" } }), JSON.stringify({ ...adc, quota_project_id: false }),
      JSON.stringify({ ...adc, client_secret: "fixture-secret\n" }), JSON.stringify({ ...adc, ignored: "a".repeat(65536) }),
      "x".repeat(8193),
    ];
    const executor = new VertexExecutor(provider);
    for (const apiKey of keys) {
      const output = await validate(provider, apiKey);
      expect(output.valid).toBe(false);
      expect(JSON.stringify(output)).not.toContain("fixture-secret");
      const error = await executor.execute({ model, body, stream: false, credentials: { apiKey } }).catch(error => error);
      expect(error).toBeInstanceOf(Error);
      expect(error.message).not.toContain("fixture-secret");
    }
    for (const credentials of [{}, { apiKey: "" }, { accessToken: ["fixture-secret"] }, { accessToken: "bad\ntoken" }]) {
      await expect(executor.execute({ model, body, stream: false, credentials })).rejects.toThrow(/Vertex/);
    }
    expect(network).not.toHaveBeenCalled();
  });

  it("sends an unsaved raw key through the selected relay as a header, never in its target path", async () => {
    const apiKey = "fixture+key&key=second#fragment";
    pool.mockResolvedValue({ id: "selected", type: "vercel", isActive: true, strictProxy: true, proxyUrl: "https://relay.invalid/" });
    network.mockResolvedValueOnce(Response.json(notFound, { status: 404 }));
    const result = await validate(provider, apiKey, { proxyPoolId: "selected" });
    expect(result).toEqual({ valid: true, error: null });
    expect(network).toHaveBeenCalledOnce();
    const [url, init] = network.mock.calls[0];
    expect(url).toBe("https://relay.invalid/");
    expect(init.redirect).toBe("error");
    expect(init.headers.get("x-relay-target")).toBe("https://aiplatform.googleapis.com");
    expect(init.headers.get("x-relay-path")).toBe("/v1/publishers/google/models/__probe__:generateContent");
    expect(init.headers.get("x-goog-api-key")).toBe(apiKey);
    expect(init.headers.has("authorization")).toBe(false);
  });

  it("does not call a denial, arbitrary 404 or transport exception a successful credential check", async () => {
    for (const status of [200, 301, 403, 404, 429, 503]) {
      network.mockResolvedValueOnce(Response.json({ error: { message: "fixture-secret" } }, { status }));
      const result = await validate(provider, "fixture-secret");
      expect(result.valid).toBe(false);
      expect(JSON.stringify(result)).not.toContain("fixture-secret");
    }
    network.mockRejectedValueOnce(new Error("sensitive upstream fixture-secret"));
    const failure = await validate(provider, "fixture-secret");
    expect(failure.valid).toBe(false);
    expect(JSON.stringify(failure)).not.toContain("fixture-secret");
    expect(network).toHaveBeenCalledTimes(7);
  });
});

it("checks the selected regional project and rejects unrelated 404s, including a valid resource in another location", async () => {
  const check = () => validate("vertex", "regional-fixture", { providerSpecificData: { projectId: "research-project", location: "eu" } });
  for (const [project, location, valid] of [
    ["research-project", "eu", true], ["123456789012", "eu", true], ["different-project", "eu", false], ["research-project", "global", false],
  ]) {
    network.mockResolvedValueOnce(Response.json({ error: { code: 404, status: "NOT_FOUND",
      message: `Publisher Model projects/${project}/locations/${location}/publishers/google/models/__probe__ was not found`,
    } }, { status: 404 }));
    expect((await check()).valid).toBe(valid);
    expect(network.mock.calls.at(-1)[0]).toBe("https://aiplatform.eu.rep.googleapis.com/v1/projects/research-project/locations/eu/publishers/google/models/__probe__:generateContent");
  }
});

it("uses the discovery endpoint only for a projectless partner, not a regional Gemini prompt", async () => {
  const extra = { providerSpecificData: { location: "eu" } };
  expect((await validate("vertex", "regional-fixture", extra)).valid).toBe(false);
  expect(network).not.toHaveBeenCalled();
  network.mockResolvedValueOnce(Response.json(notFound, { status: 404 }));
  expect((await validate("vertex-partner", "regional-fixture", extra)).valid).toBe(true);
  expect(network).toHaveBeenCalledOnce();
  expect(network.mock.calls[0][0]).toBe("https://aiplatform.googleapis.com/v1/publishers/google/models/__probe__:generateContent");
});

it("rejects an ADC proof echoed as a bearer rather than forwarding it on a second request", async () => {
  const credential = { ...adc, refresh_token: "private-echo-refresh" };
  network.mockResolvedValueOnce(Response.json({ access_token: credential.refresh_token, token_type: "Bearer", expires_in: 3600 }));
  const error = await new VertexExecutor().execute({ model, body, stream: false, credentials: { apiKey: JSON.stringify(credential) } })
    .catch(error => error);
  expect(error).toBeInstanceOf(Error);
  expect(error.message).not.toContain(credential.refresh_token);
  expect(network).toHaveBeenCalledOnce();
  expect(network.mock.calls[0][0]).toBe("https://oauth2.googleapis.com/token");
});

it("checks an unsaved ADC only at the fixed token endpoint and keeps resource and billing projects distinct", async () => {
  const credentials = { apiKey: JSON.stringify({ ...adc, token_uri: "https://incorrect.invalid/token", project_id: "untrusted/project" }),
    providerSpecificData: { projectId: "resource-project", location: "us" } };
  network.mockResolvedValueOnce(Response.json({ access_token: "verified-access", token_type: "Bearer", expires_in: 3600 }));
  const result = await validate("vertex", credentials.apiKey, { providerSpecificData: credentials.providerSpecificData });
  expect(result).toEqual({ valid: true, error: null });
  expect(network).toHaveBeenCalledOnce();
  const [url, init] = network.mock.calls[0];
  expect(url).toBe("https://oauth2.googleapis.com/token");
  expect(init.redirect).toBe("error");
  expect(new Headers(init.headers).has("x-goog-api-key")).toBe(false);
  expect(Object.fromEntries(init.body)).toEqual({ grant_type: "refresh_token", client_id: adc.client_id, client_secret: adc.client_secret, refresh_token: adc.refresh_token });
  expect(new VertexExecutor().buildUrl(model, false, 0, credentials))
    .toBe("https://aiplatform.us.rep.googleapis.com/v1/projects/resource-project/locations/us/publishers/google/models/gemini-4-argon:generateContent");
});

it("validates a service account with its own proof, not just the presence of three fields", async () => {
  const account = { type: "service_account", client_email: "fixture@example.invalid", private_key: "not-a-key", project_id: "fixture-project" };
  expect((await validate("vertex", JSON.stringify(account))).valid).toBe(false);
  expect(network).not.toHaveBeenCalled();
  const private_key = await exportPKCS8((await generateKeyPair("RS256", { extractable: true })).privateKey);
  network.mockResolvedValueOnce(Response.json({ access_token: "synthetic-verified-access", expires_in: 3600 }));
  expect(await validate("vertex-partner", JSON.stringify({ ...account, private_key }))).toEqual({ valid: true, error: null });
  expect(network).toHaveBeenCalledOnce();
  const [url, init] = network.mock.calls[0];
  expect(url).toBe("https://oauth2.googleapis.com/token");
  expect(init.body.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
  expect(init.body.has("assertion")).toBe(true);
  expect(init.body.toString()).not.toContain("PRIVATE+KEY");
});

it("preserves the transport's replay veto and cancels a refused redirect before returning any response", async () => {
  const dispatch = () => new VertexExecutor().execute({ model, body, stream: false, credentials: { apiKey: "fixture-secret" } });
  const cancel = vi.fn();
  network.mockRejectedValueOnce(unconfirmedDelivery()).mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), {
    status: 307, headers: { location: "https://different.invalid/" },
  }));
  await expect(dispatch()).rejects.toMatchObject({ code: UPSTREAM_DELIVERY_UNCONFIRMED });
  await expect(dispatch()).rejects.toMatchObject({ code: "ACCOUNT_REDIRECT_REFUSED" });
  expect(cancel).toHaveBeenCalledOnce();
  expect(network).toHaveBeenCalledTimes(2);
});

it("never treats permission for the global origin as permission for the configured regional destination", async () => {
  const vercelRelayUrl = withManagedRelayToken("https://relay.invalid/", "ab".repeat(32), {
    originMode: "manual", allowedOrigins: ["https://aiplatform.googleapis.com"],
  });
  await expect(new VertexExecutor().execute({ model, body, credentials: { apiKey: "fixture-key",
    providerSpecificData: { projectId: "resource-project", location: "eu" } }, proxyOptions: { strictProxy: true, vercelRelayUrl } }))
    .rejects.toThrow(/denied the provider origin/);
  expect(network).not.toHaveBeenCalled();
});
