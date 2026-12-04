/**
 * Regression test for #1062:
 * GitHub Copilot's /responses endpoint only serves OpenAI (gpt/codex) models.
 * Gemini/Claude models must never be routed/escalated there, otherwise they
 * fail with a misleading 400 "does not support Responses API".
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { GithubExecutor } from "../../open-sse/executors/github.js";
import { MAX_UPSTREAM_ERROR_BYTES } from "../../open-sse/utils/error.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("GithubExecutor.supportsResponsesEndpoint", () => {
  const exec = new GithubExecutor();

  it("excludes Gemini models from the /responses endpoint", () => {
    expect(exec.supportsResponsesEndpoint("gemini-3.1-pro-preview")).toBe(false);
    expect(exec.supportsResponsesEndpoint("gemini-3.1-pro-low")).toBe(false);
  });

  it("excludes Claude models from the /responses endpoint", () => {
    expect(exec.supportsResponsesEndpoint("claude-sonnet-4.6")).toBe(false);
    expect(exec.supportsResponsesEndpoint("claude-opus-4.7")).toBe(false);
  });

  it("allows OpenAI/codex models on the /responses endpoint", () => {
    expect(exec.supportsResponsesEndpoint("gpt-5.5-codex")).toBe(true);
    expect(exec.supportsResponsesEndpoint("o4-mini")).toBe(true);
    expect(exec.supportsResponsesEndpoint("gpt-4.1")).toBe(true);
  });

  it("is null-safe", () => {
    expect(exec.supportsResponsesEndpoint(undefined)).toBe(true);
    expect(exec.supportsResponsesEndpoint("")).toBe(true);
  });
});

describe("GithubExecutor.execute cached-route guard (#1062)", () => {
  it("does NOT use /responses for a Gemini model even if it was wrongly cached as codex", async () => {
    const exec = new GithubExecutor();
    // Simulate a prior misclassification that cached the Gemini model.
    exec.knownCodexModels.add("gemini-3.1-pro-preview");

    const respSpy = vi
      .spyOn(exec, "executeWithResponsesEndpoint")
      .mockResolvedValue({ via: "responses" });
    // Short-circuit the /chat/completions path (BaseExecutor.execute).
    const baseSpy = vi
      .spyOn(Object.getPrototypeOf(Object.getPrototypeOf(exec)), "execute")
      .mockResolvedValue({ response: { status: 200 }, via: "chat" });

    const result = await exec.execute({ model: "gemini-3.1-pro-preview", body: { messages: [] }, log: null });

    expect(respSpy).not.toHaveBeenCalled();
    expect(baseSpy).toHaveBeenCalled();
    expect(result.via).toBe("chat");
  });
});

describe("GithubExecutor response ownership during route fallback", () => {
  const diagnostic = JSON.stringify({ error: { message: "not accessible via the /chat/completions endpoint" } });
  const options = {
    model: "gpt-5.4", body: { messages: [] }, credentials: { accessToken: "test-token" },
  };

  it("cancels the abandoned chat body before sending the Responses attempt", async () => {
    const executor = new GithubExecutor();
    const acknowledgment = Promise.withResolvers();
    const cancel = vi.fn(() => acknowledgment.promise);
    const original = new Response(new ReadableStream({ cancel }), { status: 400 });
    vi.spyOn(original, "clone").mockReturnValue(new Response(diagnostic, { status: 400 }));
    const retry = new Response("fallback", { status: 503 });
    proxyAwareFetch.mockResolvedValueOnce(original).mockImplementationOnce(async url => {
      expect(url).toBe(executor.config.responsesUrl);
      expect(cancel).toHaveBeenCalledOnce();
      return retry;
    });
    try {
      expect((await executor.execute(options)).response).toBe(retry);
    } finally {
      acknowledgment.resolve();
    }
  });

  it("bounds a chunked diagnostic and leaves the original 400 body readable", async () => {
    const executor = new GithubExecutor();
    const prefix = diagnostic.padEnd(MAX_UPSTREAM_ERROR_BYTES + 1, " ");
    const encoder = new TextEncoder();
    let pulls = 0;
    const original = new Response(new ReadableStream({
      pull(controller) {
        pulls++;
        if (pulls === 1) controller.enqueue(encoder.encode(prefix));
        else if (pulls <= 10) controller.enqueue(encoder.encode("more"));
        else controller.close();
      },
    }, { highWaterMark: 0 }), { status: 400 });
    proxyAwareFetch.mockResolvedValueOnce(original);
    const result = await executor.execute(options);
    expect(result.response).toBe(original);
    expect(original.bodyUsed).toBe(false);
    expect(pulls).toBeLessThan(11);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
    expect(executor.knownCodexModels.has(options.model)).toBe(false);
    expect(await original.text()).toBe(prefix + "more".repeat(9));
  });
});

// 9router #4706: the /responses route bypassed the unsupported-parameter
// filter, so temperature reached Copilot for gpt-5.4+/gpt-6.x and the request
// failed with HTTP 400.
describe("GithubExecutor unsupported params on upstream routes (#4706)", () => {
  const cases = ["gpt-5.4", "gpt-6.1-sol"].flatMap(model =>
    ["chat", "fallback", "cached"].map(route => ({ model, route }))
  );

  it.each(cases)("strips temperature for $model on the $route route", async ({ model, route }) => {
    const exec = new GithubExecutor();
    const body = {
      model,
      messages: [{ role: "user", content: "hello" }],
      temperature: 0.7,
    };
    if (route === "cached") exec.knownCodexModels.add(model);
    if (route === "fallback") {
      proxyAwareFetch.mockResolvedValueOnce(new Response(
        JSON.stringify({ error: { message: "not accessible via the /chat/completions endpoint" } }),
        { status: 400 }
      ));
    }
    proxyAwareFetch.mockResolvedValueOnce(new Response("data: [DONE]\n\n", { status: 200 }));

    const result = await exec.execute({
      model, body, stream: true, credentials: { accessToken: "test-token" },
    });

    expect(proxyAwareFetch).toHaveBeenCalledTimes(route === "fallback" ? 2 : 1);
    for (const call of proxyAwareFetch.mock.calls) {
      const sent = JSON.parse(call[1].body);
      expect(sent).not.toHaveProperty("temperature");
      expect(sent.model).toBe(model);
    }
    // The caller's body object is never mutated.
    expect(body.temperature).toBe(0.7);
    expect(result.url).toBe(route === "chat" ? exec.config.baseUrl : exec.config.responsesUrl);
  });

  it("filters an already-Responses-format request for a stripping model", async () => {
    const exec = new GithubExecutor();
    exec.knownCodexModels.add("gpt-6.1-sol");
    const body = {
      input: [{ role: "user", content: "hello" }],
      temperature: 0.7,
      max_output_tokens: 1024,
    };
    proxyAwareFetch.mockResolvedValueOnce(new Response("data: [DONE]\n\n", { status: 200 }));

    await exec.execute({ model: "gpt-6.1-sol", body, stream: true, credentials: { accessToken: "test-token" } });

    const sent = JSON.parse(proxyAwareFetch.mock.calls[0][1].body);
    expect(sent).not.toHaveProperty("temperature");
    expect(sent.input).toEqual(body.input);
    expect(sent.max_output_tokens).toBe(1024);
    expect(body.temperature).toBe(0.7);
  });

  it("keeps temperature for a model outside the strip range on the Responses route", async () => {
    const exec = new GithubExecutor();
    exec.knownCodexModels.add("gpt-5.3-codex");
    const body = {
      input: [{ role: "user", content: "hello" }],
      temperature: 0.7,
    };
    proxyAwareFetch.mockResolvedValueOnce(new Response("data: [DONE]\n\n", { status: 200 }));

    await exec.execute({ model: "gpt-5.3-codex", body, stream: true, credentials: { accessToken: "test-token" } });

    const sent = JSON.parse(proxyAwareFetch.mock.calls[0][1].body);
    expect(sent.temperature).toBe(0.7);
    expect(body.temperature).toBe(0.7);
  });
});
