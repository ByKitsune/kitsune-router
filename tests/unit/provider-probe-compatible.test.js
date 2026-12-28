import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ public: vi.fn(), local: vi.fn(), trusted: vi.fn(), proxy: vi.fn(), env: vi.fn(), policy: vi.fn(),
  read: vi.fn(), update: vi.fn(), nodes: vi.fn(), node: vi.fn(), custom: vi.fn(), disabled: vi.fn(), keys: vi.fn(),
  chat: vi.fn(), embedding: vi.fn(), loopback: vi.fn() }));
vi.mock("@/models", () => ({ getProviderNodeById: io.node }));
vi.mock("@/lib/localDb", () => ({ getProviderConnectionById: io.read, getApiKeys: io.keys, getProviderNodes: io.nodes, updateProviderConnection: io.update,
  getCustomModels: io.custom,
  getModelAliases: async () => ({ legacy: `${provider}/legacy-model` }),
}));
vi.mock("@/lib/db/index.js", () => ({ getDisabledByProvider: io.disabled }));
vi.mock("@/dashboardGuard", () => ({ isLocalRequest: io.trusted, hasValidCliToken: async () => true }));
vi.mock("@/shared/utils/machineId", () => ({ getConsistentMachineId: async () => "private-cli" }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: io.policy }));
vi.mock("@/shared/utils/ssrfGuard.js", () => ({ fetchPublic: io.public, fetchTrustedLocal: io.local }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.proxy, getEnvProxyUrl: io.env }));
vi.mock("@/sse/handlers/chat.js", () => ({ handleChat: io.chat }));
vi.mock("@/sse/handlers/embeddings.js", () => ({ handleEmbeddings: io.embedding }));

import { POST as single } from "@/app/api/providers/[id]/test/route.js";
import { POST as validate } from "@/app/api/providers/validate/route.js";
import { POST as models } from "@/app/api/providers/[id]/test-models/route.js";
import { POST as model } from "@/app/api/models/test/route.js";

const provider = "openai-compatible-chat-unique";
const baseUrl = "https://provider.invalid/api/v1";
const selected = { id: "conn", provider, authType: "apikey", apiKey: "private-proof", providerSpecificData: { baseUrl } };
const run = (handler, signal, body = {}) => handler(new Request("http://localhost/fixture", { method: "POST", body: JSON.stringify(body), signal }), { params: { id: selected.id } });
const answer = () => Response.json({ choices: [{ message: { role: "assistant", content: "fixture output" } }] });
const catalog = ids => Response.json({ data: ids.map(id => ({ id })) });

beforeEach(() => {
  vi.resetAllMocks();
  io.read.mockResolvedValue(selected);
  io.policy.mockResolvedValue({});
  io.custom.mockResolvedValue([{ providerAlias: provider, id: "vendor/model" }, { providerAlias: provider, id: "hidden", caps: { unlisted: true } }]);
  io.disabled.mockResolvedValue(["disabled"]);
  io.nodes.mockResolvedValue([{ id: provider, prefix: "custom" }]);
  io.keys.mockResolvedValue([{ isActive: true, key: "private-gateway" }]);
  vi.stubGlobal("fetch", io.loopback);
});
afterEach(() => vi.unstubAllGlobals());

describe.each([["initial", validate], ["saved", single]])("%s read-only service probes", (_, route) => {
  async function verify(provider, providerSpecificData = {}, apiKey = "private-proof") {
    const account = { ...selected, provider, apiKey, providerSpecificData };
    io.read.mockResolvedValue(account);
    return (await run(route, undefined, account)).json();
  }

  it.each([
    ["deepseek", "https://api.deepseek.com/models", { data: [{ id: "deepseek-chat" }] }],
    ["perplexity", "https://api.perplexity.ai/v1/models", { data: [{ id: "sonar" }] }],
    ["perplexity-agent", "https://api.perplexity.ai/v1/models", { data: [{ id: "sonar" }] }],
    ["venice", "https://api.venice.ai/api/v1/models", { data: [{ id: "a" }] }],
    ["openrouter", "https://openrouter.ai/api/v1/auth/key", { data: { label: "private-label" } }],
    ["xiaomi-tokenplan", "https://token-plan-ams.xiaomimimo.com/v1/models", { data: [{ id: "mimo" }] }],
    ["kimi", "https://api.kimi.com/coding/v1/usages", { usage: { remaining: 0 } }],
    ["cloudflare-ai", "https://api.cloudflare.com/client/v4/accounts/tenant/ai/models/search", { success: true, result: [] }],
  ])("uses only %s's registered metadata route and credential scheme", async (provider, url, reply) => {
    io.public.mockResolvedValueOnce(Response.json(reply));
    const result = await verify(provider, { region: "ams", baseUrl: "https://unrelated.invalid", accountId: "tenant" });
    expect(result.valid).toBe(true);
    expect(JSON.stringify(result)).not.toContain("private");
    expect(io.public).toHaveBeenCalledOnce();
    const [target, init, policy] = io.public.mock.calls[0];
    expect(target).toBe(url);
    expect(init).toMatchObject({ method: "GET", redirect: "error", cache: "no-store" });
    expect(policy).toEqual({ maxRedirects: 0 });
    const headers = new Headers(init.headers);
    expect(headers.get(provider === "kimi" ? "x-api-key" : "authorization")).toBe(provider === "kimi" ? "private-proof" : "Bearer private-proof");
    expect(init.body).toBeUndefined();
    expect(io.loopback).not.toHaveBeenCalled();
  });

  it.each(["deepseek", "perplexity", "tokenrouter", "venice"])("does not accept a malformed or partial %s list, or diagnose a bad key", async provider => {
    for (const response of [
      new Response("<html>Sign in</html>"), Response.json({ data: [], status: "failed" }),
      Response.json({ data: [{ id: "private" }] }, { headers: { "content-length": "5000" } }),
      Response.json({ data: [{ id: "private" }] }, { status: 206 }),
    ]) {
      io.public.mockResolvedValueOnce(response);
      const result = await verify(provider);
      expect(result).toMatchObject({ valid: false, inconclusive: true });
      expect(JSON.stringify(result)).not.toMatch(/invalid api key|private/i);
    }
    expect(io.public).toHaveBeenCalledTimes(4);
    expect(io.update).not.toHaveBeenCalled();
  });

  it.each([false, true])("checks keyless Ollama Local at its own host and path (trusted=%s)", async local => {
    io.trusted.mockReturnValue(local);
    const target = local ? io.local : io.public;
    target.mockResolvedValueOnce(Response.json({ models: [{ name: "vendor/model:q4" }] }));
    const result = await verify("ollama-local", { baseUrl: "http://fixture.invalid:14444/subpath/" }, "");
    expect(result.valid).toBe(true);
    const [url, init, policy] = target.mock.calls[0];
    expect(url).toBe("http://fixture.invalid:14444/subpath/api/tags");
    expect(init.method).toBe("GET");
    expect(new Headers(init.headers).has("authorization")).toBe(false);
    expect(policy.maxRedirects).toBe(0);
    expect(local ? io.public : io.local).not.toHaveBeenCalled();
  });

  it.each([
    ["openai-compatible-chat-example", "/chat/completions"],
    ["openai-compatible-responses-example", "/responses"],
    ["anthropic-compatible-example", "/messages"],
    ["custom-embedding-example", "/embeddings"],
  ])("normalizes the saved %s endpoint without accepting a caller override or issuing paid work", async (id, path) => {
    const saved = { baseUrl: baseUrl + path + "///" };
    io.node.mockResolvedValue(saved);
    io.public.mockResolvedValueOnce(catalog(["vendor/model"]));
    const result = await verify(id, route === validate ? { baseUrl: "https://unrelated.invalid" } : saved);
    expect(result).toMatchObject({ valid: true, verification: "catalog" });
    expect(io.public).toHaveBeenCalledExactlyOnceWith(baseUrl + "/models", expect.objectContaining({
      method: "GET", headers: expect.objectContaining({ Authorization: "Bearer private-proof" }),
    }), { maxRedirects: 0 });
    expect(io.loopback).not.toHaveBeenCalled();
  });

  it.each([403, 404, 429, 500])("does not try embeddings after a catalog HTTP %d", async status => {
    io.node.mockResolvedValue({ baseUrl });
    io.public.mockResolvedValueOnce(new Response("private", { status }));
    const result = await verify("custom-embedding-example", { baseUrl });
    expect(result).toMatchObject({ valid: false, inconclusive: true, statusCode: status });
    expect(JSON.stringify(result)).not.toContain("private");
    expect(io.public).toHaveBeenCalledOnce();
    expect(io.public.mock.calls[0][1].method).toBe("GET");
    expect(io.update).not.toHaveBeenCalled();
  });

  it.each([
    ["ENOTFOUND", 502, "DNS lookup failed"], ["ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION", 502, "TLS protocol"],
    ["UND_ERR_CONNECT_TIMEOUT", 504, "timed out"],
  ])("reports bounded %s diagnostics without exposing exception details", async (code, statusCode, message) => {
    io.node.mockResolvedValue({ baseUrl });
    io.public.mockRejectedValueOnce(new Error("private endpoint", { cause: { code } }));
    const result = await verify(provider, { baseUrl });
    expect(result).toMatchObject({ valid: false, inconclusive: true, statusCode, error: expect.stringContaining(message) });
    expect(JSON.stringify(result)).not.toContain("private");
    expect(io.public).toHaveBeenCalledOnce();
    expect(io.update).not.toHaveBeenCalled();
  });
});

describe("saved credential destination and disclosure", () => {
  it.each([false, true])("pins the actual /models GET to the authenticated peer's allowed network (local=%s)", async local => {
    io.trusted.mockReturnValue(local);
    const target = local ? io.local : io.public;
    target.mockResolvedValue(catalog(["vendor/model"]));
    expect(await (await run(single)).json()).toMatchObject({ valid: true });
    expect(target).toHaveBeenCalledWith(`${baseUrl}/models`, expect.objectContaining({ method: "GET", redirect: "error",
      signal: expect.any(AbortSignal), headers: expect.objectContaining({ Authorization: "Bearer private-proof" }) }), { maxRedirects: 0 });
    expect(local ? io.public : io.local).not.toHaveBeenCalled();
    expect(io.proxy).not.toHaveBeenCalled();
    expect(io.loopback).not.toHaveBeenCalled();
  });

  it.each(["pool", "environment"])("cannot bypass an applicable %s proxy on a custom destination", async source => {
    if (source === "pool") io.policy.mockResolvedValue({ proxyPoolId: "pool", connectionProxyEnabled: true, connectionProxyUrl: "http://private.invalid" });
    else io.env.mockReturnValue("http://private.invalid");
    expect(await (await run(single)).json()).toMatchObject({ valid: false, inconclusive: true, statusCode: 503 });
    expect((await run(models)).status).toBe(503);
    for (const mock of [io.public, io.local, io.proxy, io.loopback, io.chat, io.update]) expect(mock).not.toHaveBeenCalled();
  });

  it("uses the stored self-hosted GitLab endpoint and PAT scheme, not the public OAuth host", async () => {
    io.read.mockResolvedValue({ id: "conn", provider: "gitlab", accessToken: "private-proof", authType: "oauth",
      providerSpecificData: { baseUrl: "https://gitlab.invalid/subpath/", authKind: "personal_access_token" } });
    io.public.mockResolvedValue(Response.json({ id: 42, username: "fixture" }));
    expect((await (await run(single)).json()).valid).toBe(true);
    const [url, init, policy] = io.public.mock.calls[0];
    expect(url).toBe("https://gitlab.invalid/subpath/api/v4/user");
    expect(init.headers["Private-Token"]).toBe("private-proof");
    expect(init.headers.Authorization).toBeUndefined();
    expect(policy.maxRedirects).toBe(0);
  });

  it.each(["timeout", "transport", "empty", "truncated", "invalid UTF-8", "error envelope", "redirect"])("keeps %s inconclusive, not a false success or a revoked credential", async kind => {
    io.read.mockResolvedValue({ ...selected, provider: "deepseek" });
    io.public.mockImplementation(() => {
      if (kind === "timeout") throw Object.assign(new Error("private host"), { cause: { code: "ETIMEDOUT" } });
      if (kind === "transport") throw new Error("private-proof");
      if (kind === "truncated") return new Response('{"data":[]}', { headers: { "content-length": "300" } });
      if (kind === "invalid UTF-8") return new Response(Uint8Array.of(0xff, 0xfe));
      if (kind === "redirect") return new Response(null, { status: 307, headers: { location: "https://private.invalid" } });
      if (kind === "error envelope") return Response.json({ error: { message: "private-password" }, data: [] });
      return Response.json({});
    });
    const report = await (await run(single)).json();
    expect(report).toMatchObject({ valid: false, inconclusive: true, statusCode: kind === "timeout" ? 504 : 502 });
    expect(JSON.stringify(report)).not.toMatch(/private|invalid api key|too slow/i);
    expect(io.public.mock.calls[0][0]).toBe("https://api.deepseek.com/models");
    expect(io.update).not.toHaveBeenCalled();
  });

  it.each([
    ["ollama", "https://ollama.com/api/balance", { included: { session: { remaining_percent: 0 } } }],
    ["vercel-ai-gateway", "https://ai-gateway.vercel.sh/v1/credits", { balance: "0", total_used: "4.5" }],
    ["deepseek", "https://api.deepseek.com/models", { data: [{ id: "fixture" }] }],
    ["xiaomi-tokenplan", "https://token-plan-ams.xiaomimimo.com/v1/models", { data: [{ id: "fixture" }] }],
  ])("checks %s at the registered read-only endpoint without sending the key to an unrelated override", async (provider, url, data) => {
    io.read.mockResolvedValue({ ...selected, provider, providerSpecificData: { baseUrl: "https://unrelated.invalid", region: "ams" } });
    io.public.mockResolvedValue(Response.json(data));
    expect((await (await run(single)).json()).valid).toBe(true);
    const [target, init] = io.public.mock.calls[0];
    expect(target).toBe(url);
    expect(init).toMatchObject({ method: "GET", redirect: "error", headers: { Authorization: "Bearer private-proof" } });
    expect(init.body).toBeUndefined();
  });

  it("does not send a credential test or alter health for OpenCode Free (#5149)", async () => {
    io.read.mockResolvedValue({ ...selected, provider: "opencode", apiKey: null });
    expect(await (await run(single)).json()).toMatchObject({ skipped: true });
    for (const mock of [io.policy, io.public, io.local, io.proxy, io.update]) expect(mock).not.toHaveBeenCalled();
  });

  it("does not verify grok-web via a paid prompt or a public catalog", async () => {
    io.read.mockResolvedValue({ ...selected, provider: "grok-web" });
    expect(await (await run(single)).json()).toMatchObject({ valid: false, inconclusive: true });
    for (const mock of [io.public, io.local, io.proxy, io.update]) expect(mock).not.toHaveBeenCalled();
  });

  it.each(["api_key", "external_idp"])("checks a regional Kiro %s credential using the correct token type and profile binding", async method => {
    io.read.mockResolvedValue({ id: "conn", provider: "kiro", authType: method === "api_key" ? method : "oauth",
      accessToken: "fixture-kiro", providerSpecificData: { authMethod: method, region: "eu-west-1", profileArn: "arn:aws:codewhisperer:eu-west-1:fixture:profile/one" } });
    io.public.mockResolvedValue(Response.json({ models: [{ modelId: "fixture" }] }));
    expect((await (await run(single)).json()).valid).toBe(true);
    const [url, init] = io.public.mock.calls[0];
    expect(new URL(url).origin).toBe("https://q.eu-west-1.amazonaws.com");
    expect(new URL(url).pathname).toBe("/ListAvailableModels");
    expect(new URL(url).searchParams.has("profileArn")).toBe(method === "external_idp");
    expect(init.headers).toMatchObject({ TokenType: method.toUpperCase(), Authorization: "Bearer fixture-kiro" });
  });

  it("rejects malformed Kiro region metadata before sending a key", async () => {
    io.read.mockResolvedValue({ id: "conn", provider: "kiro", authType: "api_key", accessToken: "fixture-key",
      providerSpecificData: { region: "untrusted.invalid/path", authMethod: "api_key" } });
    const report = await (await run(single)).json();
    expect(report).toMatchObject({ valid: false, inconclusive: true });
    expect(io.public).not.toHaveBeenCalled();
    expect(io.proxy).not.toHaveBeenCalled();
    expect(io.update).not.toHaveBeenCalled();
  });

  it.each([{ isActive: false }, { pausedUntil: "2099-01-01T00:00:00Z" }])("skips an unavailable key and expired OAuth account (%j) before routing", async patch => {
    for (const fields of [{}, { provider: "codex", authType: "oauth", accessToken: "private-expired", expiresAt: "2001-01-01T00:00:00Z", refreshToken: "private-refresh" }]) {
      io.read.mockResolvedValue({ ...selected, ...fields, ...patch });
      expect(await (await run(single)).json()).toMatchObject({ valid: false, skipped: true, statusCode: 409 });
    }
    for (const mock of [io.policy, io.public, io.local, io.proxy, io.loopback, io.update]) expect(mock).not.toHaveBeenCalled();
  });

  it.each([{ isActive: false }, { testStatus: "needs_reauth" }, { pausedUntil: "2099-01-01T00:00:00Z" }])("rechecks activation after slow route selection (%j)", async patch => {
    io.policy.mockImplementationOnce(() => { io.read.mockResolvedValue({ ...selected, ...patch }); return {}; });
    expect(await (await run(single)).json()).toMatchObject({ valid: false, inconclusive: true, statusCode: 409 });
    for (const mock of [io.public, io.local, io.proxy, io.loopback, io.update]) expect(mock).not.toHaveBeenCalled();
  });

  it("never labels a multiline Vertex credential as an expired HTTP header", async () => {
    io.read.mockResolvedValue({ ...selected, provider: "vertex", apiKey: JSON.stringify({ type: "service_account", data: "private" }, null, 2) });
    const result = await (await run(single)).json();
    expect(result).toMatchObject({ valid: false, inconclusive: true, code: "probe_unsupported" });
    expect(JSON.stringify(result)).not.toContain("private");
    expect(io.update).not.toHaveBeenCalled();
    expect(io.public).not.toHaveBeenCalled();
  });

  it.each([provider, "anthropic-compatible-example", "custom-embedding-example"])("does not allow blank custom keys for %s", async provider => {
    expect((await run(validate, undefined, { provider, apiKey: "" })).status).toBe(400);
    io.read.mockResolvedValue({ ...selected, provider, apiKey: "" });
    expect(await (await run(single)).json()).toMatchObject({ valid: false, statusCode: 401 });
    for (const mock of [io.public, io.local, io.proxy, io.loopback]) expect(mock).not.toHaveBeenCalled();
  });

  it("does not test a replacement account after the batch snapshot changed", async () => {
    const { testSingleConnection } = await import("@/app/api/providers/[id]/test/testUtils.js");
    expect(await testSingleConnection("conn", { selected: { ...selected, apiKey: "old" } })).toMatchObject({ valid: false, statusCode: 409 });
    expect(io.public).not.toHaveBeenCalled();
    expect(io.update).not.toHaveBeenCalled();
  });
});

describe.each([["saved", single], ["unsaved", validate]])("OpenCode %s key checks", (_, handler) => {
  const meter = { status: "ok", percent: 0, resetsAt: "2027-01-01T00:00:00Z" };
  const usage = { rolling: meter, weekly: meter, monthly: meter };
  const opencode = { id: "opencode", name: "private-workspace", models: {} };
  const policy = { connectionProxyEnabled: true, connectionProxyUrl: "http://private-proxy.invalid", strictProxy: true };
  function check(provider, signal, fields = {}) {
    const connection = { ...selected, provider, ...fields };
    io.read.mockResolvedValue(connection);
    return run(handler, signal, connection);
  }

  it.each([
    ["opencode-go", "https://opencode.ai/inference/go/v1/usage",
      { usage: { ...usage, monthly: { ...meter, percent: 100, status: "rate-limited" } } }, "plan_usage_limit"],
    ["opencode-zen", "https://opencode.ai/console/api/v1/models", { opencode }, "no_accessible_models"],
  ])("uses the configured proxy once and reports limited %s availability without health changes", async (provider, url, data, code) => {
    io.policy.mockResolvedValue(policy);
    io.proxy.mockResolvedValue(Response.json(data));
    const result = await (await check(provider)).json();
    expect(result).toMatchObject({ valid: true, error: null, code, verification: "metadata" });
    expect(result.skipped).toBeUndefined();
    expect(result.skipHealth).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain("private");
    expect(io.proxy).toHaveBeenCalledExactlyOnceWith(url, expect.objectContaining({
      method: "GET", redirect: "error", cache: "no-store", signal: expect.any(AbortSignal),
      headers: { Authorization: "Bearer private-proof", Accept: "application/json", "User-Agent": "kitsune-router" },
    }), policy);
    expect(io.proxy.mock.calls[0][1].body).toBeUndefined();
    for (const mock of [io.public, io.local, io.loopback, io.update]) expect(mock).not.toHaveBeenCalled();
  });

  it.each(["opencode-go", "opencode-zen"])("keeps %s ambiguous responses inconclusive", async provider => {
    const valid = provider === "opencode-go" ? { usage } : { opencode };
    for (const [response, statusCode] of [
      ...[403, 429, 503].map(status => [Response.json({ error: { message: "private-proof" } }, { status }), status]),
      [new Response(null, { status: 307, headers: { location: "https://private.invalid" } }), 502],
      [Response.json(valid, { headers: { "content-length": "99999" } }), 502],
      [Response.json(valid, { headers: { "content-range": "bytes 0-99/300" } }), 502],
      [catalog(["example"]), 502], [Response.json({}), 502],
    ]) {
      io.public.mockResolvedValueOnce(response);
      const report = await (await check(provider)).json();
      expect(report).toMatchObject({ valid: false, inconclusive: true, statusCode });
      expect(JSON.stringify(report)).not.toContain("private");
    }
    expect(io.public.mock.calls.every(([, , options]) => options.maxRedirects === 0)).toBe(true);
    for (const mock of [io.local, io.proxy, io.loopback, io.update]) expect(mock).not.toHaveBeenCalled();
  });

  it("cancels a pending metadata read without updating health", async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    io.public.mockResolvedValue(new Response(new ReadableStream({
      pull() { controller.abort(new Error("private-reason")); }, cancel,
    }, { highWaterMark: 0 }), { headers: { "content-type": "application/json" } }));
    expect((await check("opencode-go", controller.signal)).status).toBe(499);
    expect(cancel).toHaveBeenCalledOnce();
    expect(io.public.mock.calls[0][1].signal.aborted).toBe(true);
    expect(io.update).not.toHaveBeenCalled();
  });

  it("does not fall back to direct egress after a proxy failure", async () => {
    io.policy.mockResolvedValue(policy);
    io.proxy.mockRejectedValue(new Error("[ProxyFetch] private-proxy"));
    const report = await (await check("opencode-zen")).json();
    expect(report).toMatchObject({ valid: false, inconclusive: true, statusCode: 503 });
    expect(JSON.stringify(report)).not.toContain("private");
    expect(io.proxy).toHaveBeenCalledOnce();
    for (const mock of [io.public, io.local, io.loopback, io.update]) expect(mock).not.toHaveBeenCalled();
  });

  it("distinguishes an explicit invalid key from missing read permission", async () => {
    io.public.mockResolvedValue(Response.json({ error: { message: "private-proof" } }, { status: 401 }));
    const report = await (await check("opencode-zen")).json();
    expect(report).toMatchObject({ valid: false, statusCode: 401 });
    expect(report.inconclusive).toBeUndefined();
    expect(JSON.stringify(report)).not.toContain("private");
    if (handler === single) {
      expect(io.update).toHaveBeenCalledWith(selected.id, expect.objectContaining({ testStatus: "error", errorCode: 401 }), expect.anything());
    } else expect(io.update).not.toHaveBeenCalled();
  });

  it("does not release existing locks or backoff after a successful Go read", async () => {
    for (const fields of [{ backoffLevel: 3 }, { modelLock_example: "2099-01-01T00:00:00Z" }, { rateLimitedUntil: "2099-01-01T00:00:00Z" }]) {
      io.public.mockResolvedValueOnce(Response.json({ usage }));
      expect(await (await check("opencode-go", undefined, fields)).json()).toMatchObject({ valid: true, error: null });
    }
    expect(io.update).not.toHaveBeenCalled();
  });
});

describe("account-specific model tests", () => {
  it("tests exactly one selected chat model, with a proven public prefix and saved account pin (#5943, #6070)", async () => {
    io.public.mockResolvedValueOnce(catalog(["vendor/model", "legacy-model"]));
    io.chat.mockImplementation(answer);
    const report = await (await run(models, undefined, { modelId: "vendor/model" })).json();
    expect(report).toMatchObject({ connectionId: "conn", provider, results: [{ modelId: "vendor/model", kind: "llm", ok: true }],
      summary: { passed: 1, failed: 0, skipped: 0, inconclusive: 0, total: 1 } });
    expect(io.chat).toHaveBeenCalledOnce();
    const [request, , , options] = io.chat.mock.calls[0];
    expect((await request.json()).model).toBe("custom/vendor/model");
    expect(options).toMatchObject({ requiredConnectionId: "conn" });
    expect(request.headers.get("x-connection-id")).toBeNull();
    expect(JSON.stringify(report)).not.toMatch(/private|fixture output/);
    expect(io.loopback).not.toHaveBeenCalled();
    expect(io.update).not.toHaveBeenCalled();
  });

  it.each([null, { modelId: null }, { modelId: " " }, { modelId: "bad\ninput" }, { model: "vendor/model" }, { modelId: "vendor/model", headers: {} },
    { modelId: "disabled" }, { modelId: "hidden" }, { modelId: "not-approved" }])("cannot expand an invalid or disallowed single test to Test All (%j)", async body => {
    expect([400, 409]).toContain((await run(models, undefined, body)).status);
    for (const mock of [io.public, io.keys, io.loopback, io.chat, io.embedding]) expect(mock).not.toHaveBeenCalled();
  });

  it.each(["custom-embedding-fixture", provider])("keeps the operator's saved embedding kind for %s regardless of upstream labels", async id => {
    io.read.mockResolvedValue({ ...selected, provider: id });
    io.nodes.mockResolvedValue([{ id, prefix: "embed-fixture" }]);
    io.custom.mockResolvedValue([{ providerAlias: "embed-fixture", id: "vendor/vector", type: "embedding" }]);
    io.public.mockResolvedValueOnce(Response.json({ data: [{ id: "vendor/vector", kind: "llm" }, { id: "unwanted" }] }));
    io.embedding.mockImplementation(async () => Response.json({ data: [{ embedding: [0, 0.2] }] }));
    const { results } = await (await run(models)).json();
    expect(results.find(row => row.modelId === "vendor/vector")).toMatchObject({ kind: "embedding", ok: true });
    expect(io.embedding).toHaveBeenCalledOnce();
    const [request, opts] = io.embedding.mock.calls[0];
    expect(await request.json()).toEqual({ model: "embed-fixture/vendor/vector", input: "test" });
    expect(opts.requiredConnectionId).toBe("conn");
    expect(io.chat).not.toHaveBeenCalled();
  });

  it("retains skipped rows for missing and unavailable models without authorizing a paid fallback", async () => {
    io.read.mockResolvedValue({ ...selected, providerSpecificData: { baseUrl, enabledModels: ["chosen", "missing", "inactive", "hidden"] } });
    io.public.mockResolvedValueOnce(Response.json({ data: [{ id: "chosen" }, { id: "inactive", enabled: false }, { id: "hidden" }, "unwanted"] }));
    io.chat.mockImplementation(answer);
    const { results, summary } = await (await run(models)).json();
    expect(results.map(row => [row.modelId, row.ok, row.skipped])).toEqual([
      ["chosen", true, undefined], ["missing", false, true], ["inactive", false, true],
    ]);
    expect(summary).toEqual({ total: 3, passed: 1, skipped: 2, failed: 0, inconclusive: 0 });
    expect(io.chat).toHaveBeenCalledOnce();
  });

  it("does not start a paid test under a replacement grant that arrives during gateway-key lookup", async () => {
    io.public.mockResolvedValueOnce(catalog(["vendor/model"]));
    io.keys.mockImplementationOnce(() => {
      io.read.mockResolvedValue({ ...selected, credentialEpoch: "new-registration" });
      return [{ key: "private-gateway", isActive: true }];
    });
    const report = await (await run(models, undefined, { modelId: "vendor/model" })).json();
    expect(report.results).toMatchObject([{ ok: false, status: 409, skipped: true }]);
    expect(io.chat).not.toHaveBeenCalled();
    expect(io.loopback).not.toHaveBeenCalled();
  });

  it("does not send more model requests after a new disabled-model policy", async () => {
    io.public.mockResolvedValueOnce(catalog(["vendor/model", "legacy-model"]));
    io.chat.mockImplementation(() => { io.disabled.mockResolvedValue(["legacy-model"]); return answer(); });
    const data = await (await run(models)).json();
    expect(data.summary).toMatchObject({ total: 2, passed: 1, skipped: 1, failed: 0 });
    expect(io.chat).toHaveBeenCalledOnce();
  });

  it.each([{ key: "private\nkey", isActive: true }, { key: "private-雪", isActive: true }, { key: "private-inactive", isActive: false }])(
    "will not bypass disabled or malformed gateway keys (%j)", async key => {
      io.keys.mockResolvedValue([key]);
      io.public.mockResolvedValueOnce(catalog(["vendor/model"]));
      const report = await (await run(models, undefined, { modelId: "vendor/model" })).json();
      expect(report.results).toMatchObject([{ ok: false, status: 401 }]);
      expect(io.chat).not.toHaveBeenCalled();
      expect(io.loopback).not.toHaveBeenCalled();
      expect(JSON.stringify(report)).not.toContain("private");
    });

  it("serializes warmup and keeps ordered, sanitized mixed outcomes (#6135)", async () => {
    const ids = Array.from({ length: 9 }, (_, index) => `vendor/m${index}`);
    io.read.mockResolvedValue({ ...selected, providerSpecificData: { baseUrl, enabledModels: ids } });
    io.public.mockResolvedValue(catalog([...ids, ids[0]]));
    const warmup = Promise.withResolvers();
    const first = Promise.withResolvers();
    const full = Promise.withResolvers();
    const release = Promise.withResolvers();
    let active = 0;
    let peak = 0;
    io.chat.mockImplementation(async request => {
      const { model: name } = await request.json();
      active++;
      peak = Math.max(peak, active);
      try {
        if (name.endsWith("m0")) { first.resolve(); await warmup.promise; return answer(); }
        if (active === 4) full.resolve();
        await release.promise;
        if (name.endsWith("m1")) throw new DOMException("private-timeout", "TimeoutError");
        if (name.endsWith("m2")) return Response.json({ error: "private-billing" }, { status: 429 });
        if (name.endsWith("m3")) throw new Error("private-proof");
        if (name.endsWith("m4")) return Response.json({ choices: [{ message: {} }] });
        if (name.endsWith("m5")) return Response.json({ error: { message: "private reply" } });
        return answer();
      } finally { active--; }
    });
    const pending = run(models);
    await first.promise;
    expect(io.chat).toHaveBeenCalledOnce();
    warmup.resolve();
    await full.promise;
    release.resolve();
    const response = await pending;
    expect(response.status).toBe(200);
    const { results, summary } = await response.json();
    expect(summary).toEqual({ total: 9, passed: 4, failed: 0, skipped: 0, inconclusive: 5 });
    expect(peak).toBe(4);
    expect(results.map(row => row.modelId)).toEqual(ids);
    expect(results.map(row => row.status)).toEqual([200, 504, 429, 502, 502, 502, 200, 200, 200]);
    expect(JSON.stringify(results)).not.toContain("private");
    for (const [request, , , opts] of io.chat.mock.calls) {
      expect(opts.requiredConnectionId).toBe("conn");
      expect(request.headers.get("authorization")).toBe("Bearer private-gateway");
      expect(request.headers.has("x-kitsune-router-cli-token")).toBe(false);
    }
    expect(io.loopback).not.toHaveBeenCalled();
  });

  it("does not call an unsupported TTS model a failed chat check", async () => {
    io.read.mockResolvedValue({ ...selected, provider: "selfhosted-tts" });
    const data = await (await run(models)).json();
    expect(data.results).toMatchObject([{ modelId: "kokoro", kind: "tts", ok: false, skipped: true }]);
    expect(data.summary).toEqual({ total: 1, skipped: 1, passed: 0, failed: 0, inconclusive: 0 });
    for (const mock of [io.keys, io.public, io.proxy, io.loopback, io.chat, io.embedding]) expect(mock).not.toHaveBeenCalled();
  });

  it.each([401, 403])("does not turn metadata access into permission or rotate gateway keys on a DeepSeek %i", async status => {
    io.read.mockResolvedValue({ ...selected, provider: "deepseek", testStatus: "active" });
    io.keys.mockResolvedValue([{ isActive: true, key: "first" }, { isActive: true, key: "second" }]);
    io.chat.mockResolvedValueOnce(Response.json({ error: "private denial" }, { status }));
    const report = await (await run(models, undefined, { modelId: "deepseek-flash" })).json();
    expect(report.results).toMatchObject([{ modelId: "deepseek-flash", kind: "llm", ok: false, status }]);
    expect(report.summary).toEqual({ total: 1, passed: 0, failed: 1, skipped: 0, inconclusive: 0 });
    expect(io.chat).toHaveBeenCalledOnce();
    const [request, , , options] = io.chat.mock.calls[0];
    expect(request.headers.get("authorization")).toBe("Bearer first");
    expect(options).toMatchObject({ requiredConnectionId: "conn" });
    expect(JSON.stringify(report)).not.toContain("private");
    expect(io.loopback).not.toHaveBeenCalled();
  });

  it("never starts disabled, duplicate or catalog-selected media probes", async () => {
    io.read.mockResolvedValue({ ...selected, providerSpecificData: { baseUrl, enabledModels: ["chosen", "disabled"] } });
    io.public.mockResolvedValue(Response.json({ data: [{ id: "chosen", kind: "image" }, "chosen", "unwanted", "disabled"] }));
    io.chat.mockImplementation(answer);
    const { results } = await (await run(models)).json();
    expect(results.map(row => row.modelId)).toEqual(["chosen"]);
    expect(io.chat).toHaveBeenCalledOnce();
  });

  it("limits an unrestricted catalog to saved dashboard models and legacy declarations", async () => {
    io.public.mockResolvedValue(catalog(["hidden", "vendor/model", "provider-added", "legacy-model"]));
    io.chat.mockImplementation(answer);
    const { results } = await (await run(models)).json();
    expect(results.map(row => row.modelId)).toEqual(["vendor/model", "legacy-model"]);
    expect(io.chat).toHaveBeenCalledTimes(2);
  });

  it.each([{ apiKey: "replacement-proof" }, { pausedUntil: "2099-01-01T00:00:00Z" }])("stops queued dispatch after an account change (%j)", async patch => {
    io.public.mockResolvedValue(catalog(["vendor/model", "legacy-model"]));
    io.chat.mockImplementation(() => {
      io.read.mockResolvedValue({ ...selected, ...patch });
      return answer();
    });
    const { results } = await (await run(models)).json();
    expect(results.map(row => row.status)).toEqual([200, 409]);
    expect(io.chat).toHaveBeenCalledOnce();
  });

  it("retains useful HTTP status and never issues inference when the catalog is forbidden", async () => {
    io.public.mockResolvedValue(Response.json({ error: "private" }, { status: 403 }));
    const response = await run(models);
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain("private");
    expect(io.chat).not.toHaveBeenCalled();
  });

  it("requires a smaller selection for a large untrusted catalog before issuing any inference", async () => {
    io.read.mockResolvedValue({ ...selected, providerSpecificData: { baseUrl, enabledModels: Array.from({ length: 129 }, (_, i) => `model-${i}`) } });
    expect((await run(models)).status).toBe(413);
    expect(io.chat).not.toHaveBeenCalled();
  });

  it.each(["custom", "openai", "collision"])("normalizes storage labels only for an unambiguous custom prefix (%s) (#6070)", async prefix => {
    io.nodes.mockResolvedValue([{ id: provider, prefix }, { id: "other", prefix: "collision" }]);
    io.loopback.mockImplementation(answer);
    const response = await run(model, undefined, { model: `${provider}/vendor/nested` });
    expect((await response.json()).ok).toBe(true);
    const [url, init] = io.loopback.mock.calls[0];
    expect(new URL(url).hostname).toBe("127.0.0.1");
    expect(init.redirect).toBe("error");
    expect(JSON.parse(init.body).model).toBe(`${prefix === "custom" ? prefix : provider}/vendor/nested`);
  });

  it("disposes a late response when caller cancellation wins, even if transport ignores the signal", async () => {
    const started = Promise.withResolvers();
    const transport = Promise.withResolvers();
    const disposed = Promise.withResolvers();
    const controller = new AbortController();
    io.loopback.mockImplementation(() => { started.resolve(); return transport.promise; });
    const pending = run(model, controller.signal, { model: "openai/fixture" });
    await started.promise;
    controller.abort(new Error("private cancel"));
    const response = await pending;
    expect(response.status).toBe(499);
    expect(await response.text()).not.toContain("private");
    transport.resolve(new Response(new ReadableStream({ cancel: disposed.resolve })));
    await disposed.promise;
  });

  it("fails closed on credential storage errors without sending an anonymous model request", async () => {
    io.keys.mockRejectedValue(new Error("private database location"));
    const response = await run(model, undefined, { model: "openai/fixture" });
    const data = await response.json();
    expect(data.ok).toBe(false);
    expect(JSON.stringify(data)).not.toContain("private");
    expect(io.loopback).not.toHaveBeenCalled();
  });
});
