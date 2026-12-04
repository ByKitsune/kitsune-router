import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestDetail: async () => {},
  enqueueRequestUsage: async entry => ({ accepted: true, eventId: entry.eventId }),
}));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));

import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { KITSUNE_API_USER_AGENT } from "../../open-sse/config/clientVersions.js";
import { CLAUDE_FEATURE_BETAS } from "../../open-sse/config/claudeBetaCapabilities.js";

const beta = "mid-conversation-output-config-2026-07-01";
const model = "claude-opus-5-5";
const makeBody = () => ({
  model, max_tokens: 2048,
  messages: [
    { role: "user", content: "Solve this task." },
    { role: "system", content: [], output_config: { effort: "high" } },
  ],
});
const headerShapes = [
  { "AnThRoPiC-BeTa": `${beta},${beta},claude-code-20250219,oauth-2025-04-20,bad flag` },
  new Headers({ "anthropic-beta": `${beta},claude-code-20250219,oauth-2025-04-20` }),
  { "anthropic-beta": [beta, "claude-code-20250219", "oauth-2025-04-20"] },
];
beforeEach(() => {
  proxyAwareFetch.mockReset();
  proxyAwareFetch.mockResolvedValue(Response.json({ id: "msg_fixture", type: "message", role: "assistant", content: [{ type: "text", text: "answer" }] }));
});

describe("native Anthropic API-key body/header capability pairing", () => {
  it.each(headerShapes)("sends the requested feature beta with its native system body: %j", async rawHeaders => {
    const source = makeBody();
    const original = structuredClone(source);
    const credentials = { apiKey: "fixture-key", accessToken: "unused-stale-oauth", rawHeaders };
    const body = translateRequest(FORMATS.CLAUDE, FORMATS.CLAUDE, model, source, false, credentials, "anthropic");
    await new DefaultExecutor("anthropic").execute({ model, body, stream: false, credentials });
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    const [url, init] = proxyAwareFetch.mock.calls[0];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    const headers = new Headers(init.headers);
    const flags = headers.get("anthropic-beta").split(",");
    expect(flags.filter(flag => flag === beta)).toEqual([beta]);
    expect(flags).toContain("interleaved-thinking-2025-05-14");
    expect(flags).not.toContain("claude-code-20250219");
    expect(flags).not.toContain("oauth-2025-04-20");
    expect(flags).not.toContain("bad flag");
    expect(headers.get("x-api-key")).toBe("fixture-key");
    expect(headers.get("user-agent")).toBe(KITSUNE_API_USER_AGENT);
    for (const name of ["authorization", "x-app", "x-claude-code-session-id"]) expect(headers.has(name)).toBe(false);
    expect(JSON.parse(init.body).messages[1]).toEqual(original.messages[1]);
    expect(source).toEqual(original);
  });

  it.each([
    "https://api.anthropic.com.attacker.example/v1/messages",
    "http://api.anthropic.com/v1/messages",
    "https://api.anthropic.com:8443/v1/messages",
    "https://api.anthropic.com/v1/messages/count_tokens",
  ])("keeps Messages capability flags off %s", baseUrl => {
    const executor = new DefaultExecutor("anthropic");
    const credentials = { apiKey: "fixture-key", rawHeaders: { "anthropic-beta": beta },
      runtimeTransport: { baseUrl, format: "claude", headers: {} } };
    const headers = new Headers(executor.buildHeaders(credentials, false, undefined, model, makeBody()));
    expect(headers.get("anthropic-beta") || "").not.toContain(beta);
  });

  it("returns native beta rejections unchanged instead of replaying required body fields without their header", async () => {
    const payload = { type: "error", error: { type: "invalid_request_error",
      message: `Unexpected value(s) \`${beta}\` for the \`anthropic-beta\` header` } };
    proxyAwareFetch.mockResolvedValueOnce(Response.json(payload, { status: 400 }));
    const credentials = { apiKey: "fixture-key", rawHeaders: { "anthropic-beta": beta } };
    const body = translateRequest(FORMATS.CLAUDE, FORMATS.CLAUDE, model, makeBody(), false, credentials, "anthropic");
    const result = await new DefaultExecutor("anthropic").execute({ model, body, stream: false, credentials });
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(result.response.status).toBe(400);
    expect(await result.response.json()).toEqual(payload);
    expect(new Headers(proxyAwareFetch.mock.calls[0][1].headers).get("anthropic-beta").split(",")).toContain(beta);
  });
});

describe("public Anthropic Fast preview request", () => {
  const fastBeta = CLAUDE_FEATURE_BETAS.fastMode;

  const request = (model, speed, headers = {}) => handleChatCore({
    modelInfo: { provider: "anthropic", model },
    body: { model, speed, max_tokens: 64, messages: [{ role: "user", content: "Reply briefly." }] },
    credentials: { apiKey: "first-party-fixture" }, sourceFormatOverride: FORMATS.CLAUDE,
    clientRawRequest: { endpoint: "/v1/messages", headers: { "anthropic-version": "2026-10-21", ...headers } },
    log: { debug() {}, info() {}, warn() {} },
  });

  it.each([
    ["claude-opus-5", "fast", {}, true],
    ["claude-opus-5", "fast", { "anthropic-beta": fastBeta }, true],
    ["claude-opus-5", "standard", {}, false],
    ["claude-opus-5-5", "fast", {}, false],
    ["claude-fable-5-2", "fast", {}, false],
    ["claude-mythos-5-2", "fast", {}, false],
  ])("pairs %s speed %s and headers %j with its documented beta", async (id, speed, received, expected) => {
    expect((await request(id, speed, received)).success).toBe(true);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    const [url, init] = proxyAwareFetch.mock.calls[0];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(JSON.parse(init.body)).toMatchObject({ model: id, speed });
    const headers = new Headers(init.headers);
    expect(headers.get("anthropic-version")).toBe("2026-10-21");
    expect(headers.get("anthropic-beta").split(",").filter(flag => flag === fastBeta)).toEqual(expected ? [fastBeta] : []);
  });

  it("returns a preview rejection with a single upstream attempt", async () => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json({ type: "error", error: { type: "invalid_request_error",
      message: `Unexpected value(s) \`${fastBeta}\` for the \`anthropic-beta\` header` } }, { status: 400 }));
    const result = await request("claude-opus-5", "fast");
    expect(result.response.status).toBe(400);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(new Headers(proxyAwareFetch.mock.calls[0][1].headers).get("anthropic-beta")).toContain(fastBeta);
  });
});

describe("first-party Anthropic Messages API version selection", () => {
  const dispatch = (provider, version, credentials) => {
    const body = { model, max_tokens: 64, messages: [{ role: "user", content: "Reply briefly." }] };
    return handleChatCore({
      modelInfo: { provider, model }, body, credentials, sourceFormatOverride: FORMATS.CLAUDE,
      clientRawRequest: { endpoint: "/v1/messages", headers: version == null ? {} : { "AnThRoPiC-VeRsIoN": version } },
      log: { debug() {}, info() {}, warn() {} },
    });
  };

  it.each([[null, "2023-06-01"], ["2023-06-01", "2023-06-01"], ["2026-10-21", "2026-10-21"]])(
    "uses %s only on the selected first-party API-key request", async (requested, expected) => {
      expect((await dispatch("anthropic", requested, { apiKey: "first-party-fixture" })).success).toBe(true);
      expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
      const [url, options] = proxyAwareFetch.mock.calls[0];
      expect(url).toBe("https://api.anthropic.com/v1/messages");
      const headers = new Headers(options.headers);
      expect(headers.get("anthropic-version")).toBe(expected);
      expect(headers.get("x-api-key")).toBe("first-party-fixture");
      expect(headers.has("authorization")).toBe(false);
    },
  );

  it.each(["2026-10-22", "2026-10-21, 2023-06-01"])("rejects unsupported version %j before the upstream call", async version => {
    const result = await dispatch("anthropic", version, { apiKey: "first-party-fixture" });
    expect(result.response.status).toBe(400);
    expect((await result.response.json()).error).toMatchObject({ code: "unsupported_parameter", param: "anthropic-version" });
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("retains the deployed OAuth contract even when the caller asks for the new API-key version", async () => {
    expect((await dispatch("claude", "2026-10-21", { accessToken: "oauth-fixture" })).success).toBe(true);
    const headers = new Headers(proxyAwareFetch.mock.calls[0][1].headers);
    expect(headers.get("anthropic-version")).toBe("2023-06-01");
    expect(headers.get("authorization")).toBe("Bearer oauth-fixture");
    expect(headers.has("x-api-key")).toBe(false);
  });

  it("does not forward the requested version to a custom Anthropic-compatible endpoint", () => {
    const headers = new Headers(new DefaultExecutor("anthropic-compatible-fixture").buildHeaders({
      apiKey: "compatible-fixture", rawHeaders: { "anthropic-version": "2026-10-21" },
    }, false, "https://compatible.invalid/v1/messages"));
    expect(headers.get("anthropic-version")).toBe("2023-06-01");
  });
});
