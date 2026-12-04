import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(), appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}), saveRequestUsage: vi.fn(async () => {}),
  enqueueRequestUsage: vi.fn(async entry => ({ accepted: true, eventId: entry.eventId })),
}));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {}, logOpenAIRequest() {},
  logProviderResponse() {}, logConvertedResponse() {}, logError() {},
}) }));

import { CodexExecutor } from "../../open-sse/executors/codex.js";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";

const model = "gpt-6.2-sol";
const input = [
  { type: "message", role: "user", content: [{ type: "input_text", text: "Prior question" }] },
  { type: "message", role: "assistant", content: [{ type: "output_text", text: "Prior answer" }] },
  { type: "message", role: "user", content: [{ type: "input_text", text: "Continue" }] },
];

function dispatch(provider, controls, { stream = false, compact = false, native = false } = {}) {
  const body = { model, input, stream, ...(compact ? { _compact: true } : {}), ...controls };
  return handleChatCore({
    body, modelInfo: { provider, model }, sourceFormatOverride: FORMATS.OPENAI_RESPONSES,
    credentials: provider === "codex" ? { accessToken: "synthetic-token" } : { apiKey: "synthetic-key" },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    clientRawRequest: { body, endpoint: compact ? "/v1/responses/compact" : "/v1/responses",
      headers: native ? { "user-agent": "codex-cli/fixture" } : {} },
  });
}

beforeEach(() => {
  proxyAwareFetch.mockReset();
  proxyAwareFetch.mockResolvedValue(Response.json({ id: "resp_fixture", object: "response", status: "completed", model, output: [] }));
});

describe("Codex HTTP continuation", () => {
  it.each([
    ["previous_response_id", "resp_saved", { native: true, stream: true }],
    ["previous_response_id", "resp_saved", { compact: true }],
    ["conversation", "conv_saved", { native: true }],
    ["conversation", { id: "conv_saved" }, {}],
  ])("returns typed 400 for %s even when the request also includes explicit input", async (param, value, options) => {
    const result = await dispatch("codex", { [param]: value }, options);
    expect(result.status).toBe(400);
    expect(await result.response.json()).toMatchObject({ error: {
      type: "invalid_request_error", code: "unsupported_parameter", param,
      message: expect.stringContaining("Resend the full conversation"),
    } });
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("rejects before the executor's provider-media prefetch", async () => {
    const executor = new CodexExecutor();
    const prefetch = vi.spyOn(executor, "prefetchImages");
    await expect(executor.execute({ model, body: { model, input, previous_response_id: "resp_saved" } }))
      .rejects.toMatchObject({ code: "unsupported_parameter", param: "previous_response_id" });
    expect(prefetch).not.toHaveBeenCalled();
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("sends complete replay and omits nullable state fields", async () => {
    const executor = new CodexExecutor();
    await executor.execute({ model, body: { model, input, previous_response_id: null, conversation: null }, stream: true, credentials: { accessToken: "synthetic-token" } });
    const [url, options] = proxyAwareFetch.mock.calls[0];
    expect(new URL(url).pathname).toBe("/backend-api/codex/responses");
    const sent = JSON.parse(options.body);
    expect(sent).toMatchObject({ input, store: false });
    expect(sent).not.toHaveProperty("previous_response_id");
    expect(sent).not.toHaveProperty("conversation");
  });

  it.each([
    { previous_response_id: "resp_saved" },
    { conversation: { id: "conv_saved" } },
  ])("preserves saved-state fields on the official OpenAI Responses route", async controls => {
    const result = await dispatch("openai", controls);
    expect(result.success).toBe(true);
    const [url, options] = proxyAwareFetch.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(JSON.parse(options.body)).toMatchObject(controls);
  });
});
