import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Exercise the actual HTTP handler and bounded readers. Network pinning and
// redirect refusal are exercised over loopback in provider-probe-network.
const guarded = vi.hoisted(() => vi.fn());
vi.mock("@/shared/utils/ssrfGuard.js", () => ({ fetchPublic: guarded, fetchTrustedLocal: guarded }));
vi.mock("@/dashboardGuard", () => ({ isLocalRequest: () => false }));
vi.mock("open-sse/utils/proxyFetch.js", async original => ({ ...await original(), getEnvProxyUrl: () => null }));
import { POST } from "@/app/api/provider-nodes/validate/route.js";

const baseUrl = "https://provider.example/tenant/v1";
const apiKey = "synthetic-draft-key";
const validate = (fields = {}, signal) => POST(new Request("http://localhost/api/provider-nodes/validate", {
  method: "POST", signal, body: JSON.stringify({ baseUrl, apiKey, ...fields }),
}));

beforeEach(() => {
  guarded.mockReset();
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("Unexpected direct request"); }));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("compatible node draft validation", () => {
  it.each([
    ["openai-compatible", "chat", "/chat/completions"],
    ["openai-compatible", "responses", "/responses"],
    ["anthropic-compatible", undefined, "/messages"],
  ])("checks the catalog first for %s %s with only that protocol's credentials", async (type, apiType, path) => {
    guarded.mockResolvedValueOnce(Response.json({ data: [{ id: "vendor/model" }] }));
    const result = await validate({ type, apiType, baseUrl: baseUrl + path + "///", modelId: "vendor/model" });
    expect(await result.json()).toEqual({ valid: true, modelListed: true });
    expect(guarded).toHaveBeenCalledOnce();
    const [url, init, policy] = guarded.mock.calls[0];
    expect(url).toBe(`${baseUrl}/models`);
    expect(init.method).toBe("GET");
    expect(policy.maxRedirects).toBe(0);
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${apiKey}`);
    expect(headers.get("x-api-key")).toBe(type === "anthropic-compatible" ? apiKey : null);
    expect(headers.has("anthropic-version")).toBe(type === "anthropic-compatible");
  });

  it.each([
    [], [{ id: "model" }], [{ id: "vendor/model", available: false }], [{ id: "vendor/model", enabled: false }],
    [{ id: "different", name: "vendor/model" }], [{ id: "vendor/model", deprecated: true }],
  ].map(data => [data]))("does not infer model access from an unrelated or restricted list %j (#2032)", async data => {
    guarded.mockResolvedValueOnce(Response.json({ data, has_more: true }));
    const result = await (await validate({ modelId: "vendor/model" })).json();
    expect(result).toMatchObject({ valid: false, inconclusive: true, modelListed: false });
    expect(guarded).toHaveBeenCalledOnce();
    expect(guarded.mock.calls[0][1].method).toBe("GET");
  });

  it.each([
    ["chat", { choices: [{ message: {} }] }],
    ["chat", { choices: [{ message: { content: "echo", role: "user" } }] }],
    ["chat", { choices: [{ message: { content: "rejected", refusal: "no" } }] }],
    ["messages", { content: [] }],
    ["messages", { content: [{ type: "text", text: "private" }], stop_reason: "refusal" }],
    ["responses", { output: [] }],
    ["responses", { output: [{ type: "message", content: [] }] }],
    ["responses", { status: "incomplete", output: [{ type: "message", content: [{ type: "output_text", text: "private" }] }] }],
  ])("requires a real %s answer and never retries a malformed success (%j)", async (method, data) => {
    guarded.mockResolvedValueOnce(new Response(null, { status: 404 })).mockResolvedValueOnce(Response.json(data));
    const fields = method === "messages" ? { type: "anthropic-compatible" } : { apiType: method };
    const result = await (await validate({ ...fields, modelId: "vendor/model" })).json();
    expect(result).toMatchObject({ valid: false, inconclusive: true, method });
    expect(JSON.stringify(result)).not.toContain("private");
    expect(guarded).toHaveBeenCalledTimes(2);
  });

  it("refuses oversized credential uploads before contacting a provider", async () => {
    expect((await validate({ apiKey: "x".repeat(1024 * 1024) })).status).toBe(413);
    expect(guarded).not.toHaveBeenCalled();
  });

  it.each(["null", "[]", "not JSON", "{}", '{"baseUrl":"relative","apiKey":"sample"}'])("returns 400 for invalid input %s before credentialed dispatch", async body => {
    const response = await POST(new Request("http://localhost/api/provider-nodes/validate", { method: "POST", body }));
    expect(response.status).toBe(400);
    expect((await response.json()).valid).toBe(false);
    expect(guarded).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404, 429, 500, 502])("will not manufacture a successful check from status %s or echo its body", async status => {
    guarded.mockResolvedValueOnce(new Response(apiKey, { status }));
    const result = await (await validate()).json();
    expect(result).toMatchObject({ valid: false, method: "models" });
    expect(result.error).not.toContain(apiKey);
    expect(guarded).toHaveBeenCalledOnce();
  });

  it.each([["gpt-5-mini", "max_completion_tokens"], ["o4-mini", "max_completion_tokens"], ["gpt-4.1", "max_tokens"]])(
    "uses a supported bounded Chat output field for %s without retrying", async (modelId, cap) => {
      guarded.mockResolvedValueOnce(new Response(null, { status: 404 }));
      guarded.mockImplementationOnce(async (_url, init) => {
        const body = JSON.parse(init.body);
        if (body[cap] < 3 || body[cap] > 16 || !Number.isInteger(body[cap])
          || (body.max_tokens !== undefined && body.max_completion_tokens !== undefined)) return new Response(null, { status: 400 });
        return Response.json({ choices: [{ message: { content: "ok" } }] });
      });
      const result = await (await validate({ modelId })).json();
      expect(result).toEqual({ valid: true, method: "chat" });
      expect(guarded).toHaveBeenCalledTimes(2);
    });

  it.each([400, 401, 403, 404, 429, 503])("reports rejected explicit inference (%s) without trying another endpoint", async status => {
    guarded.mockResolvedValueOnce(new Response(null, { status: 405 })).mockResolvedValueOnce(new Response(apiKey, { status }));
    const result = await (await validate({ modelId: "vendor/model" })).json();
    expect(result).toMatchObject({ valid: false, method: "chat" });
    expect(result.error).not.toContain(apiKey);
    expect(guarded.mock.calls.map(call => call[0])).toEqual([`${baseUrl}/models`, `${baseUrl}/chat/completions`]);
  });

  it.each([
    ["ECONNREFUSED", 502, /Connection refused/],
    ["ENOTFOUND", 502, /DNS/],
    ["ETIMEDOUT", 504, /timed out/],
    ["CERT_HAS_EXPIRED", 502, /expired/],
    ["ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION", 502, /TLS protocol version/],
    ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", 502, /could not be verified/],
    [apiKey, 502, /Could not complete/],
  ])("reports only known network diagnostics for %s without retrying insecurely", async (code, status, message) => {
    guarded.mockRejectedValueOnce(new Error(`Network failure: ${apiKey}`, { cause: { code } }));
    const response = await validate({ modelId: "explicit" });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ valid: false, inconclusive: true, statusCode: status, error: expect.stringMatching(message) });
    expect(JSON.stringify(body)).not.toContain(apiKey);
    expect(guarded).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects partial, invalid UTF-8 and oversize catalog successes rather than inferring against a bad endpoint", async () => {
    for (const response of [
      Response.json({ data: [] }, { status: 206 }),
      new Response(new Uint8Array([123, 34, 255, 34, 58, 49, 125])),
      Response.json({ data: [] }, { headers: { "content-length": String(64 * 1024 * 1024) } }),
      Response.json({ data: [], error: { message: apiKey } }),
    ]) {
      guarded.mockResolvedValueOnce(response);
      const body = await (await validate({ modelId: "demo" })).json();
      expect(body).toMatchObject({ valid: false, inconclusive: true });
      expect(JSON.stringify(body)).not.toContain(apiKey);
    }
    expect(guarded.mock.calls.map(call => call[0])).toEqual(Array(4).fill(`${baseUrl}/models`));
  });

  it("cancels a stalled response on caller abort without issuing a fallback or surfacing the reason", async () => {
    const controller = new AbortController();
    const started = Promise.withResolvers();
    const cancel = vi.fn();
    guarded.mockResolvedValueOnce(new Response(new ReadableStream({ pull() { started.resolve(); }, cancel }, { highWaterMark: 0 })));
    const work = validate({ modelId: "explicit" }, controller.signal);
    await started.promise;
    controller.abort(new Error(apiKey));
    const result = await work;
    expect(result.status).toBe(499);
    expect(await result.text()).toBe("");
    expect(cancel).toHaveBeenCalledOnce();
    expect(guarded).toHaveBeenCalledOnce();
  });
});
