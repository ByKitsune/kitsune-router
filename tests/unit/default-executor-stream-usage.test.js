// Regression (9router #4633): streaming requests to OpenAI-compatible chat
// providers must ask the upstream for usage (stream_options.include_usage).
// Without it, Alibaba MaaS and similar gateways omit the final usage chunk,
// the stream path falls back to chars/4 estimation (inflating prompt_tokens
// ~45%) and cached_tokens is lost entirely — cache hits get billed at the
// full input rate.
import { describe, expect, it } from "vitest";

const PROVIDER = "openai-compatible-chat-69218f2f-2d75-4b7e-8cb2-f220b73153b0";

describe("DefaultExecutor stream_options injection (#4633)", () => {
  it("injects include_usage for streaming chat requests", async () => {
    const { DefaultExecutor } = await import("../../open-sse/executors/default.js");
    const ex = new DefaultExecutor(PROVIDER);
    const body = { model: "kimi/kimi-k3", messages: [{ role: "user", content: "hi" }] };
    const out = ex.transformRequest("kimi/kimi-k3", body, true, { providerSpecificData: { apiType: "chat" } });
    expect(out.stream_options).toEqual({ include_usage: true });
  });

  it("does not inject for non-streaming requests", async () => {
    const { DefaultExecutor } = await import("../../open-sse/executors/default.js");
    const ex = new DefaultExecutor(PROVIDER);
    const body = { model: "kimi/kimi-k3", messages: [{ role: "user", content: "hi" }] };
    const out = ex.transformRequest("kimi/kimi-k3", body, false, null);
    expect(out.stream_options).toBeUndefined();
  });

  it("does not inject for responses-api nodes", async () => {
    const { DefaultExecutor } = await import("../../open-sse/executors/default.js");
    const ex = new DefaultExecutor("openai-compatible-chat-responses-test");
    const body = { model: "x", messages: [{ role: "user", content: "hi" }] };
    const out = ex.transformRequest("x", body, true, { providerSpecificData: { apiType: "responses" } });
    expect(out.stream_options).toBeUndefined();
  });

  it("keeps a caller-provided stream_options untouched", async () => {
    const { DefaultExecutor } = await import("../../open-sse/executors/default.js");
    const ex = new DefaultExecutor(PROVIDER);
    const body = { model: "x", messages: [{ role: "user", content: "hi" }], stream_options: { include_usage: false } };
    const out = ex.transformRequest("x", body, true, null);
    expect(out.stream_options).toEqual({ include_usage: false });
  });

  it("requests measured counts only on native OpenAI Chat SSE and honors an explicit opt-out", async () => {
    const { DefaultExecutor } = await import("../../open-sse/executors/default.js");
    const ex = new DefaultExecutor("openai");
    const options = Object.freeze({ include_obfuscation: false });
    const body = Object.freeze({ model: "gpt-6-sol", messages: [{ role: "user", content: "hi" }], stream_options: options });
    const send = (stream, format, input = body) => ex.transformRequest(body.model, input, stream, { runtimeTransport: { format } });
    expect(send(true, "openai").stream_options).toEqual({ include_obfuscation: false, include_usage: true });
    expect(send(false, "openai").stream_options).toBe(options);
    expect(send(true, "openai-responses").stream_options).toBe(options);
    expect(send(true, "openai", { ...body, stream_options: { include_usage: false } }).stream_options.include_usage).toBe(false);
    expect(new DefaultExecutor("groq").transformRequest(body.model, body, true).stream_options).toBe(options);
  });
});
