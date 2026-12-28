/**
 * Regression test for #1062:
 * Copilot's HTTP endpoints are model-specific.
 * Gemini/Claude models must never be escalated to /responses, otherwise they
 * fail with a misleading 400 "does not support Responses API".
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { GithubExecutor } from "../../open-sse/executors/github.js";
import { MAX_UPSTREAM_ERROR_BYTES } from "../../open-sse/utils/error.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { clearCopilotModelCache, resolveCopilotModels } from "../../open-sse/services/copilotModels.js";
import { refreshGitHubToken } from "../../open-sse/services/tokenRefresh/providers.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

const credentials = { accessToken: "test-token" };
async function catalog(model, endpoints) {
  proxyAwareFetch.mockResolvedValueOnce(Response.json({ data: [{
    id: model, capabilities: { type: "chat" }, supported_endpoints: endpoints,
  }] }));
  await resolveCopilotModels(credentials, { allowRefresh: false });
  proxyAwareFetch.mockClear();
}

afterEach(() => {
  clearCopilotModelCache();
  vi.useRealTimers();
  vi.restoreAllMocks();
  proxyAwareFetch.mockReset();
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
  it("never tries Responses for a Gemini Chat rejection even with a conflicting catalog entry", async () => {
    const model = "gemini-3.1-pro-preview";
    await catalog(model, ["/responses", "/chat/completions"]);
    proxyAwareFetch.mockResolvedValueOnce(Response.json({ error: { code: "unsupported_api_for_model" } }, { status: 400 }));
    const exec = new GithubExecutor();
    const result = await exec.execute({ model, body: { messages: [] }, credentials });
    expect(result.response.status).toBe(400);
    expect(proxyAwareFetch.mock.calls.map(([url]) => url)).toEqual([exec.config.baseUrl]);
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
    expect(await original.text()).toBe(prefix + "more".repeat(9));
    proxyAwareFetch.mockResolvedValueOnce(Response.json({}));
    expect((await executor.execute(options)).url).toBe(executor.config.baseUrl);
  });
});

describe("Copilot endpoint evidence", () => {
  const model = "gpt-6.2-astra";
  const options = { model, body: { messages: [{ role: "user", content: "test" }] }, credentials, stream: false };
  const endpointError = { error: { code: "unsupported_api_for_model", message: "Unsupported endpoint", param: "model" } };
  const chatError = (body, headers) => Response.json(body, { status: 400, headers });

  it.each([
    [{ error: { message: "The requested model is not supported.", code: "model_not_supported" } }],
    [{ error: { code: "unsupported_api_for_model", message: "This model does not support Responses API." } }],
    [{ error: { message: "Invalid value: 'not accessible via the /chat/completions endpoint'", code: "invalid_request_body" } }],
    [{ error: { message: "not accessible via the /chat/completions endpoint", code: "client_not_allowed" } }],
    [{ ...endpointError, usage: { input_tokens: 6 } }],
    [{ ...endpointError, output: [{ type: "message" }] }],
    [endpointError, { "x-should-retry": "false" }],
    [endpointError, { "x-should-retry": "true, FALSE" }],
    [{ ...endpointError, retryable: false }],
    [{ error: { ...endpointError.error, should_retry: false } }],
    [{ ...endpointError, response: { error: { noReplay: true } } }],
    [endpointError, { "content-length": "900" }],
    [endpointError, { "content-range": "bytes 0-10/20" }],
  ])("returns the original rejection without a second POST: %j", async (body, headers) => {
    const original = chatError(body, headers);
    proxyAwareFetch.mockResolvedValueOnce(original);
    const result = await new GithubExecutor().execute(options);
    expect(result.response).toBe(original);
    expect(await result.response.json()).toEqual(body);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("rechecks admission before the alternate wire rather than sending a second request on a stale account", async () => {
    const checkAdmission = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    proxyAwareFetch.mockResolvedValueOnce(chatError(endpointError));
    await expect(new GithubExecutor().execute({ ...options, checkAdmission })).rejects.toMatchObject({ code: "STALE_CONNECTION_WRITE" });
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("deduplicates equal Gemini declarations and enforces the final tool limit without truncation or mutation", async () => {
    const executor = new GithubExecutor();
    const tools = Array.from({ length: 512 }, (_, index) => ({ type: "function", function: { name: `lookup_${index}`, parameters: { type: "object" } } }));
    const body = { ...options.body, tools: [...tools, structuredClone(tools[0])] };
    proxyAwareFetch.mockResolvedValueOnce(Response.json({}));
    const selected = { ...options, body, model: "gemini-3.1-pro-preview" };
    await executor.execute(selected);
    expect(JSON.parse(proxyAwareFetch.mock.calls[0][1].body).tools).toEqual(tools);
    expect(body.tools).toHaveLength(513);
    body.tools[512].function.name = "one_more";
    for (const stream of [false, true]) await expect(executor.execute({ ...selected, stream }))
      .rejects.toMatchObject({ code: "unsupported_parameter", param: "tools", message: expect.stringMatching(/512.*513/) });
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
    proxyAwareFetch.mockResolvedValueOnce(Response.json({}));
    await executor.execute({ ...options, body });
    expect(JSON.parse(proxyAwareFetch.mock.calls[1][1].body).tools).toEqual(body.tools);
  });

  it("rejects contradictory Gemini schemas instead of silently redefining the tool", async () => {
    const body = { ...options.body, tools: ["string", "integer"].map(type =>
      ({ type: "function", function: { name: "lookup", parameters: { type: "object", properties: { key: { type } } } } })) };
    await expect(new GithubExecutor().execute({ ...options, body, model: "gemini-3.1-pro-preview" }))
      .rejects.toMatchObject({ code: "unsupported_parameter", param: "tools.1.function.name" });
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("does not contradict a Chat-only catalog or trust arbitrary endpoint URLs", async () => {
    await catalog(model, ["/chat/completions", "https://unexpected.invalid/responses"]);
    proxyAwareFetch.mockResolvedValueOnce(chatError(endpointError));
    const result = await new GithubExecutor().execute(options);
    expect(result.response.status).toBe(400);
    expect(proxyAwareFetch.mock.calls.map(([url]) => url)).toEqual(["https://api.githubcopilot.com/chat/completions"]);
  });

  it("keeps a literal parenthesized account ID distinct from the suffix-free candidate", async () => {
    const literal = "published-name(high)";
    await catalog(literal, ["/responses"]);
    proxyAwareFetch.mockImplementation(async () => Response.json({}));
    const executor = new GithubExecutor();
    await executor.execute({ ...options, model: literal });
    await executor.execute({ ...options, model: "published-name" });
    expect(proxyAwareFetch.mock.calls.map(([url, init]) => [url, JSON.parse(init.body).model])).toEqual([
      [executor.config.responsesUrl, literal], [executor.config.baseUrl, "published-name"],
    ]);
  });

  it("learns only successful endpoint switches, scoped to the account, token, egress and lifetime", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const executor = new GithubExecutor();
    const scoped = { ...options, credentials: { ...credentials, connectionId: "first", copilotToken: "service-fixture" } };
    proxyAwareFetch.mockResolvedValueOnce(chatError(endpointError))
      .mockResolvedValueOnce(chatError({ error: { code: "model_not_supported" } }))
      .mockResolvedValueOnce(chatError(endpointError))
      .mockImplementation(async () => Response.json({ object: "response" }));
    expect((await executor.execute(scoped)).response.status).toBe(400);
    expect((await executor.execute(scoped)).url).toBe(executor.config.responsesUrl);
    expect(proxyAwareFetch.mock.calls.map(([url]) => url)).toEqual([
      executor.config.baseUrl, executor.config.responsesUrl, executor.config.baseUrl, executor.config.responsesUrl,
    ]);
    expect((await executor.execute(scoped)).url).toBe(executor.config.responsesUrl);
    for (const patch of [{ connectionId: "second" }, { copilotToken: "another-service" }, { accessToken: "different" }]) {
      expect((await executor.execute({ ...scoped, credentials: { ...scoped.credentials, ...patch } })).url).toBe(executor.config.baseUrl);
    }
    expect((await executor.execute({ ...scoped, proxyOptions: { strictProxy: true } })).url).toBe(executor.config.baseUrl);
    vi.setSystemTime(Date.now() + 6 * 60_000);
    expect((await executor.execute(scoped)).url).toBe(executor.config.baseUrl);
  });

  it("switches a tool-specific rejection without weakening the schema, effort or subsequent Chat requests", async () => {
    const executor = new GithubExecutor();
    const body = {
      ...options.body, reasoning_effort: "high",
      tools: [{ type: "function", function: { name: "inspect", strict: false, parameters: {
        type: "object", properties: { optional: { type: "number" } }, additionalProperties: false,
      } } }],
    };
    const initial = structuredClone(body);
    proxyAwareFetch.mockResolvedValueOnce(chatError({ error: {
      message: `Function tools with reasoning_effort are not supported for ${model} in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'.`,
    } })).mockImplementation(async () => Response.json({}));
    const result = await executor.execute({ ...options, body });
    expect(result.url).toBe(executor.config.responsesUrl);
    const sent = JSON.parse(proxyAwareFetch.mock.calls[1][1].body);
    expect(sent.tools).toEqual([{ type: "function", ...body.tools[0].function, description: "" }]);
    expect(sent.reasoning.effort).toBe("high");
    expect(body).toEqual(initial);
    expect((await executor.execute(options)).url).toBe(executor.config.baseUrl);
  });

  it("inlines Grok tool constraints without changing literal output data or the borrowed schema", async () => {
    const model = "grok-4.7";
    await catalog(model, ["ws:/responses", "/responses"]);
    const parameters = {
      type: "object", $defs: { text: { type: "string" } },
      properties: { literal: { $ref: "#/$defs/text" }, required: { oneOf: [{ oneOf: [{ type: "boolean" }, { type: "number" }] }] } },
    };
    const body = {
      input: [
        { type: "reasoning", summary: [], content: null, encrypted_content: "opaque" },
        { type: "function_call_output", call_id: "example", output: '{"type":"reasoning","content":null}' },
        { type: "message", role: "user", content: "continue" },
      ],
      tools: [{ type: "function", name: "inspect", strict: false, parameters },
        { type: "web_search", external_web_access: true, filters: { allowed_domains: ["example.org"] } }],
    };
    const original = structuredClone(body);
    proxyAwareFetch.mockResolvedValueOnce(Response.json({}));
    const result = await new GithubExecutor().execute({ ...options, model, body });
    expect(result.url).toBe("https://api.githubcopilot.com/responses");
    const sent = JSON.parse(proxyAwareFetch.mock.calls[0][1].body);
    expect(sent.input[0]).toEqual({ type: "reasoning", summary: [], encrypted_content: "opaque" });
    expect(sent.input.slice(1)).toEqual(original.input.slice(1));
    expect(sent.tools).toEqual([
      { type: "function", name: "inspect", strict: false, parameters: { type: "object", properties: {
        literal: { type: "string" }, required: { oneOf: [{ type: "boolean" }, { type: "number" }] },
      } } },
      { type: "web_search", filters: original.tools[1].filters },
    ]);
    expect(body).toEqual(original);
  });

  it("joins only plain assistant text blocks and preserves annotations, user content and parallel tool calls", async () => {
    const text = [{ type: "text", text: "A" }, { type: "text", text: " B" }];
    const annotated = [{ type: "text", text: "cited", annotations: [{ type: "citation" }] }];
    const calls = [{ id: "first", type: "function", function: { name: "inspect", arguments: "{}" } }];
    const body = { messages: [
      { role: "assistant", content: text, tool_calls: calls },
      { role: "assistant", content: annotated }, { role: "user", content: text },
    ] };
    const original = structuredClone(body);
    proxyAwareFetch.mockResolvedValueOnce(Response.json({}));
    await new GithubExecutor().execute({ ...options, model: "gemini-helium", body });
    const sent = JSON.parse(proxyAwareFetch.mock.calls[0][1].body);
    expect(sent.messages).toEqual([{ role: "assistant", content: "A B", tool_calls: calls }, ...original.messages.slice(1)]);
    expect(body).toEqual(original);
  });
});

describe("Copilot service-grant integrity", () => {
  it("joins a scheduled OAuth rotation and parallel service exchanges without posting an empty proof", async () => {
    const executor = new GithubExecutor();
    const proof = "synthetic-one-use-fixture";
    proxyAwareFetch.mockImplementation(async url => url === "https://github.com/login/oauth/access_token"
      ? Response.json({ access_token: "synthetic-new-grant", refresh_token: "synthetic-replacement", expires_in: 3600 })
      : Response.json({ token: "synthetic-service", expires_at: "2000000000" }));
    const [scheduled, ...requests] = await Promise.all([
      refreshGitHubToken(proof),
      executor.refreshCredentials({ refreshToken: proof }),
      executor.refreshCredentials({ refreshToken: proof }),
    ]);
    expect(scheduled).toMatchObject({ accessToken: "synthetic-new-grant", refreshToken: "synthetic-replacement" });
    for (const grant of requests) expect(grant).toMatchObject({
      ...scheduled, copilotToken: "synthetic-service", copilotTokenExpiresAt: 2000000000,
    });
    expect(proxyAwareFetch.mock.calls.map(([url]) => url)).toEqual([
      "https://github.com/login/oauth/access_token", "https://api.github.com/copilot_internal/v2/token",
    ]);
    expect(proxyAwareFetch.mock.calls[1][1].headers.Authorization).toBe("token synthetic-new-grant");
  });

  it("does not accept partial, conflicting or malformed successful grant bodies", async () => {
    const executor = new GithubExecutor();
    const grant = { token: "synthetic", access_token: "synthetic" };
    for (const response of [
      Response.json(grant, { status: 206 }),
      Response.json(grant, { headers: { "content-length": "999" } }),
      Response.json({ ...grant, error: "invalid_grant" }),
      Response.json({ token: "multi\nline", access_token: {} }),
    ]) {
      proxyAwareFetch.mockResolvedValueOnce(response.clone()).mockResolvedValueOnce(response);
      expect(await executor.refreshCopilotToken("synthetic-access")).toBeNull();
      expect(await executor.refreshGitHubToken("synthetic-proof")).toBeNull();
    }
  });

  it("uses the service-token expiry rather than parsing a numeric string as an ISO date", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse("2026-09-01T12:00:00Z"));
    const executor = new GithubExecutor();
    const expires = offset => String((Date.now() + offset) / 1000);
    expect(executor.needsRefresh({ copilotToken: "opaque", copilotTokenExpiresAt: expires(1000) })).toBe(true);
    expect(executor.needsRefresh({ providerSpecificData: { copilotToken: "opaque", copilotTokenExpiresAt: expires(3600000) } })).toBe(false);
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
    if (route === "cached") await catalog(model, ["/responses"]);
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
