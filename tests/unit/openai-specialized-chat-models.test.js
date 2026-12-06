import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { getReviewedModelMetadata } from "../../open-sse/providers/metadata/reviewed.js";
import { getPricingForModel } from "../../open-sse/providers/pricing.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestDetail: async () => {},
  enqueueRequestUsage: async entry => ({ accepted: true, eventId: entry.eventId }),
}));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));

async function chat(body, message) {
  proxyAwareFetch.mockResolvedValueOnce(Response.json({ id: "chatcmpl-fixture", model: body.model,
    object: "chat.completion", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", ...message } }] }));
  const result = await handleChatCore({ body, credentials: { apiKey: "fixture" },
    modelInfo: { provider: "openai", model: body.model }, sourceFormatOverride: "openai",
    clientRawRequest: { endpoint: "/v1/chat/completions", headers: { accept: "application/json" } } });
  expect(result.success).toBe(true);
  expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
  const [url, init] = proxyAwareFetch.mock.calls[0];
  expect(url).toBe("https://api.openai.com/v1/chat/completions");
  const wire = JSON.parse(init.body);
  expect(wire.stream).not.toBe(true);
  return { wire, response: await result.response.json() };
}

beforeEach(() => proxyAwareFetch.mockReset());

describe("native OpenAI audio and search Chat Completions", () => {
  it("round-trips typed audio and reports its two distinct billing meters", async () => {
    const audio = { id: "audio-fixture", data: "QUJD", transcript: "hello", expires_at: 1900000000 };
    const body = { model: "gpt-audio-1.5", max_tokens: 401, modalities: ["text", "audio"], audio: { voice: "alloy", format: "wav" },
      messages: [{ role: "user", content: [{ type: "input_audio", input_audio: { data: "RklYVFVSRQ==", format: "wav" } }] }] };
    const { wire, response } = await chat(body, { content: null, audio });
    expect(wire).toMatchObject(body);
    expect(response.choices[0].message.audio).toEqual(audio);
    expect(getCapabilitiesForModel("openai", body.model)).toMatchObject({ audioInput: true, audioOutput: true, contextWindow: 128000, maxInput: null, maxOutput: 16384 });
    expect(getReviewedModelMetadata("openai", body.model).billing.rates).toEqual({ text_input: 2.5, text_output: 10, audio_input: 32, audio_output: 64 });
    expect(getPricingForModel("openai", body.model)).toMatchObject({ input: null, output: null });
  });

  it("round-trips the Chat search options and provider URL citations", async () => {
    const annotations = [{ type: "url_citation", url_citation: { url: "https://example.org", title: "Source", start_index: 0, end_index: 3 } }];
    const body = { model: "gpt-5-search-api", max_tokens: 703, web_search_options: { search_context_size: "low" }, messages: [{ role: "user", content: "Find an example." }] };
    const { wire, response } = await chat(body, { content: "See source.", annotations });
    expect(wire.web_search_options).toEqual(body.web_search_options);
    expect(wire.max_completion_tokens).toBe(703);
    expect(response.choices[0].message.annotations).toEqual(annotations);
    expect(getCapabilitiesForModel("openai", body.model)).toMatchObject({ search: true, tools: false, contextWindow: 200000, maxInput: null, maxOutput: 100000 });
    expect(getPricingForModel("openai", body.model)).toMatchObject({ input: 1.25, cached: 0.125, output: 10 });
  });
});
