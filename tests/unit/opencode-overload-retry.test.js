import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Exercise the real BaseExecutor admission, inspection and replay policy.
// Only the network and clock wait are synthetic.
const io = vi.hoisted(() => ({ fetch: vi.fn(), delay: vi.fn() }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.fetch }));
vi.mock("node:timers/promises", async original => ({ ...await original(), setTimeout: io.delay }));

import { OpenCodeExecutor } from "../../open-sse/executors/opencode.js";
import { getAttemptBudget } from "../../open-sse/services/attemptBudget.js";
import { parseUpstreamError } from "../../open-sse/utils/error.js";

const overload = { error: { type: "server_error", message: "The inference service is overloaded. Please try again later." } };
const freeLimit = { error: { type: "FreeUsageLimitError", message: "Rate limit exceeded." } };
const success = () => new Response("data: fixture\n\n", { headers: { "content-type": "text/event-stream" } });
const rejected = (body = overload, headers = {}, status = 429) => Response.json(body, { status, headers });
const model = "deepseek-v4.1-flash-free";
const executor = new OpenCodeExecutor();
const request = extra => executor.execute({
  model, body: { messages: [{ role: "user", content: "fixture" }] }, stream: false, credentials: {}, ...extra,
});

beforeEach(() => {
  io.delay.mockReset().mockResolvedValue(undefined);
  io.fetch.mockReset().mockImplementation(async () => success());
  vi.spyOn(Math, "random").mockReturnValue(0);
});
afterEach(() => vi.restoreAllMocks());

describe("OpenCode Free overload backoff (9Router v0.6.5)", () => {
  it("recovers with one session, proxy, payload and admission check per send", async () => {
    const rawHeaders = new Headers({
      "User-Agent": "opencode/latest/2.0.26/cli", "x-opencode-session": "ses_conversation",
      "x-opencode-request": "v1-header", authorization: "Bearer downstream-key", cookie: "secret",
    });
    const proxyOptions = Object.freeze({ strictProxy: true, connectionProxyEnabled: true, connectionProxyUrl: "http://proxy.invalid" });
    const checkAdmission = vi.fn(async () => true);
    const credentials = Object.freeze({ rawHeaders, apiKey: "not-upstream" });
    const body = Object.freeze({ messages: [{ role: "user", content: "fixture" }], stream: false, reasoning_effort: "auto" });
    io.fetch.mockResolvedValueOnce(rejected()).mockResolvedValueOnce(rejected());
    io.delay.mockImplementationOnce(async () => rawHeaders.set("x-opencode-session", "other"));
    const result = await request({ credentials, body, proxyOptions, checkAdmission });
    expect(await result.response.text()).toBe("data: fixture\n\n");
    expect(io.delay.mock.calls.map(([ms]) => ms)).toEqual([800, 1600]);
    expect(checkAdmission).toHaveBeenCalledTimes(3);
    expect(io.fetch).toHaveBeenCalledTimes(3);
    for (const [url, options, proxy] of io.fetch.mock.calls) {
      expect(url).toBe("https://opencode.ai/inference/openai/v1/chat/completions");
      expect(proxy).toBe(proxyOptions);
      expect(options.redirect).toBe("manual");
      expect(options.headers).toEqual({
        "User-Agent": "opencode/latest/2.0.26/cli", Authorization: "Bearer public",
        "Content-Type": "application/json", Accept: "text/event-stream",
        "x-opencode-client": "cli", "x-opencode-project": "global",
        "x-opencode-session-id": "ses_conversation", "x-opencode-session": "ses_conversation",
        "x-session-affinity": "ses_conversation", "x-session-id": "ses_conversation",
      });
      expect(JSON.parse(options.body)).toEqual({ messages: body.messages, model, stream: true });
    }
    expect(body).toMatchObject({ stream: false, reasoning_effort: "auto" });
  });

  it("bounds attempts, caps the delay and leaves the final diagnostic readable", async () => {
    io.fetch.mockImplementation(async () => rejected());
    const result = await request();
    expect(io.fetch).toHaveBeenCalledTimes(8);
    expect(io.delay.mock.calls.map(([ms]) => ms)).toEqual([800, 1600, 2400, 3200, 4000, 4000, 4000]);
    expect(result.response.status).toBe(429);
    expect(await parseUpstreamError(result.response, executor)).toMatchObject({
      statusCode: 429, code: "inference_overloaded", message: overload.error.message,
    });
  });

  it.each([
    ["free quota", freeLimit],
    ["plan quota", { error: { type: "GoUsageLimitError", message: overload.error.message } }],
    ["generic throttle", { error: { message: "Rate limit exceeded. Please try again later." } }],
    ["explicit code", { error: { ...overload.error, code: "free_usage_limit" } }],
    ["request example", { error: { message: "Invalid input: 'overloaded'" }, example: overload }],
    ["incurred usage", { ...overload, usage: { input_tokens: 1 } }],
    ["generated work", { ...overload, choices: [{ message: { content: "partial" } }] }],
    ["explicit veto", { ...overload, retryable: false }],
    ["metadata deadline", { ...overload, metadata: { resetsAt: "2027-01-02T00:00:00Z" } }],
    ["header deadline", overload, { "Retry-After": "120" }],
    ["distant header deadline", overload, { "Retry-After": new Date(Date.now() + 40 * 86400_000).toUTCString() }],
    ["conflicting outer quota type", { ...overload, type: "FreeUsageLimitError" }],
    ["millisecond deadline", overload, { "retry-after-ms": "2500" }],
    ["header veto", overload, { "x-should-retry": "true, false" }],
    ["partial representation", overload, { "content-range": "bytes 0-50/90" }],
    ["typed quota wrapped as 503", freeLimit, {}, 503],
    ["eligibility denial wrapped as 503", { error: { type: "FreeTierError", message: "OpenCode's free tier can only be used from within OpenCode." } }, {}, 503],
    ["generic quota wrapped as 502", { error: { message: "Quota exceeded" } }, {}, 502],
    ["client refusal", { error: { type: "FreeTierError", message: overload.error.message } }, {}, 403],
  ])("does not submit another POST on %s", async (_description, payload, headers, status) => {
    const response = rejected(payload, headers, status);
    io.fetch.mockResolvedValueOnce(response);
    const result = await request();
    expect(result.response).toBe(response);
    expect(await result.response.json()).toEqual(payload);
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.delay).not.toHaveBeenCalled();
  });

  it("honors an operator window that cannot accommodate the delay", async () => {
    const attemptBudget = getAttemptBudget({ settings: { providerAttemptBudget: { opencode: { maxWindowMs: 500 } } } }, "opencode", model);
    io.fetch.mockResolvedValueOnce(rejected());
    const result = await request({ attemptBudget });
    expect(result.skipAccountRetry).toBe(true);
    expect(await result.response.json()).toEqual(overload);
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.delay).not.toHaveBeenCalled();
  });

  it("rechecks admission and stops if eligibility changed during the wait", async () => {
    const checkAdmission = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    io.fetch.mockResolvedValueOnce(rejected());
    await expect(request({ checkAdmission })).rejects.toMatchObject({ code: "STALE_CONNECTION_WRITE" });
    expect(checkAdmission).toHaveBeenCalledTimes(2);
    expect(io.fetch).toHaveBeenCalledOnce();
  });

  it("stops before dispatch and during backoff with the original caller reason", async () => {
    const controller = new AbortController();
    const reason = new Error("caller stopped");
    await expect(request({ signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    expect(io.fetch).not.toHaveBeenCalled();
    io.fetch.mockResolvedValueOnce(rejected());
    io.delay.mockImplementationOnce(async (_ms, _value, { signal }) => {
      expect(signal).toBe(controller.signal);
      controller.abort(reason);
      signal.throwIfAborted();
    });
    await expect(request({ signal: controller.signal })).rejects.toBe(reason);
    expect(io.fetch).toHaveBeenCalledOnce();
  });
});
