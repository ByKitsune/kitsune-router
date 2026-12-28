import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({
  settings: vi.fn(), post: vi.fn(), select: vi.fn(), check: vi.fn(), commit: vi.fn(), validate: vi.fn(), refresh: vi.fn(),
  mark: vi.fn(), clear: vi.fn(), usage: vi.fn(), access: vi.fn(), execute: vi.fn(), combo: null,
}));
vi.mock("@/lib/localDb", () => ({ getSettings: io.settings, isApiKeyRequired: () => false }));
vi.mock("@/lib/rateLimit/inferenceLimit.js", () => ({ withInferenceLimit: (_request, _key, run) => run() }));
vi.mock("@/lib/usageDb.js", () => ({ enqueueRequestUsage: io.usage }));
vi.mock("@/sse/services/auth.js", () => ({
  extractApiKey: () => null, isValidApiKey: async () => true, revalidateAccountAdmission: io.validate,
  getProviderCredentials: io.select, markAccountUnavailable: io.mark, clearAccountError: io.clear,
}));
vi.mock("@/sse/services/model.js", () => ({
  getComboModels: async () => io.combo,
  getModelInfo: async name => ({ provider: name.split("/")[0], model: name.split("/")[1] }),
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({ checkAndRefreshToken: io.check, updateProviderCredentials: io.commit }));
vi.mock("open-sse/services/projectId.js", () => ({ verifyGoogleAccess: io.access, blockGoogleAccess: vi.fn() }));
vi.mock("open-sse/executors/index.js", () => ({ getExecutor: () => ({ refreshCredentials: io.refresh, execute: io.execute }) }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.post }));
vi.mock("open-sse/config/mediaConfig.js", async original => ({ ...await original(), IMAGE_REQUEST_TIMEOUT_MS: 20_000 }));

import { POST as generate } from "@/app/api/v1/images/generations/route.js";
import { handleImageGenerationCore } from "open-sse/handlers/imageGenerationCore.js";
import { IMAGE_REQUEST_TIMEOUT_MS, IMAGE_CANCEL_GRACE_MS } from "open-sse/config/mediaConfig.js";

const model = "codex/gpt-image-2";
const account = { connectionId: "account-a", accessToken: "synthetic-token", providerSpecificData: {} };
const usage = { input_tokens: 3, output_tokens: 5, total_tokens: 8 };
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQWQAAAAASUVORK5CYII=";
const image = { created: 1, data: [{ b64_json: png }], usage };
const request = ({ signal, route = model, stream = false, binary = false } = {}) => new Request(
  `http://localhost/v1/images/generations${binary ? "?response_format=binary" : ""}`, {
    method: "POST", body: JSON.stringify({ model: route, prompt: "Draw a square", stream }), signal,
  });
const never = () => new Promise(() => {});
const advance = duration => vi.advanceTimersByTimeAsync(duration);
const rejection = (status, extra = {}) => Response.json({ error: { message: "request rejected" }, ...extra }, { status });

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  io.combo = null;
  io.settings.mockResolvedValue({});
  io.select.mockResolvedValue(account);
  io.check.mockImplementation(async (_provider, selected) => selected);
  io.validate.mockResolvedValue(true);
  io.commit.mockResolvedValue(true);
  io.usage.mockResolvedValue({ accepted: true });
  io.mark.mockResolvedValue({ shouldFallback: true });
  io.access.mockResolvedValue({ eligible: true, projectId: "synthetic-project" });
  io.post.mockImplementation(async () => Response.json(image));
  vi.stubGlobal("fetch", () => { throw new Error("Unexpected unguarded fetch"); });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function expectTimeout(response) {
  expect(response.status).toBe(504);
  expect(response.headers.get("x-should-retry")).toBe("false");
  expect((await response.json()).error.code).toBe("upstream_timeout");
}

describe("one image deadline for admission, refresh, model fallback and body delivery", () => {
  it.each(["settings", "select", "check", "post", "access", "execute"])("interrupts non-cooperative %s without accepting a late response", async phase => {
    const late = Promise.withResolvers();
    io[phase].mockReturnValueOnce(late.promise);
    const route = ["access", "execute"].includes(phase) ? "antigravity/gemini-3.1-flash-image" : model;
    const pending = generate(request({ route, binary: true }));
    await advance(IMAGE_REQUEST_TIMEOUT_MS);
    expect(io[phase]).toHaveBeenCalledOnce();
    await expectTimeout(await pending);
    const cancel = vi.fn(never);
    const response = new Response(new ReadableStream({ cancel }));
    late.resolve(phase === "execute" ? { response } : phase === "post" ? response : account);
    await advance(0);
    if (phase === "execute" || phase === "post") expect(cancel).toHaveBeenCalledOnce();
    expect(io.post).toHaveBeenCalledTimes(phase === "post" ? 1 : 0);
    expect(io.usage).not.toHaveBeenCalled();
    expect(io.mark).not.toHaveBeenCalled();
    expect(io.clear).not.toHaveBeenCalled();
  });

  it.each(["refresh", "commit"])("cannot start an OAuth resend after the shared budget expires in %s", async phase => {
    const late = Promise.withResolvers();
    io.post.mockResolvedValueOnce(rejection(401));
    io.refresh.mockResolvedValue({ accessToken: "rotated" });
    io[phase].mockReturnValueOnce(late.promise);
    const pending = generate(request({ stream: true }));
    await advance(IMAGE_REQUEST_TIMEOUT_MS);
    expect(io[phase]).toHaveBeenCalledOnce();
    await expectTimeout(await pending);
    late.resolve(phase === "refresh" ? { accessToken: "late" } : true);
    await advance(0);
    expect(io.post).toHaveBeenCalledOnce();
    expect(io.mark).not.toHaveBeenCalled();
    expect(io.clear).not.toHaveBeenCalled();
    expect(account.accessToken).toBe("synthetic-token");
  });

  it("counts earlier accounts and combo members against the final attempt's body budget", async () => {
    io.combo = [model, "openai/gpt-image-2"];
    io.select.mockResolvedValueOnce(account).mockResolvedValueOnce(null).mockResolvedValueOnce({ ...account, connectionId: "account-b" });
    const gate = Promise.withResolvers();
    const cancel = vi.fn(never);
    io.post.mockReturnValueOnce(gate.promise).mockResolvedValueOnce(new Response(new ReadableStream({ cancel })));
    const pending = generate(request({ route: "image-combo", binary: true }));
    await advance(IMAGE_REQUEST_TIMEOUT_MS - 10);
    gate.resolve(rejection(429));
    await advance(9);
    expect(io.post).toHaveBeenCalledTimes(2);
    expect(io.post.mock.calls[1][1].signal.aborted).toBe(false);
    await advance(1);
    await expectTimeout(await pending);
    expect(cancel).toHaveBeenCalledOnce();
    expect(io.post.mock.calls[1][1].signal.aborted).toBe(true);
    expect(io.mark).toHaveBeenCalledOnce();
    expect(io.mark.mock.calls[0][0]).toBe("account-a");
    expect(io.clear).not.toHaveBeenCalled();
    expect(io.usage).not.toHaveBeenCalled();
  });

  it.each(["native", "legacy"])("emits only an error after SSE commitment on a stalled %s body", async kind => {
    const cancel = vi.fn(never);
    const legacy = kind === "legacy";
    const source = new ReadableStream({ start(controller) {
      if (legacy) controller.enqueue(new TextEncoder().encode(`event: response.in_progress\ndata: ${JSON.stringify({ response: { usage } })}\n\n`));
    }, cancel });
    io.post.mockResolvedValueOnce(new Response(source, { headers: { "content-type": legacy ? "text/event-stream" : "application/json" } }));
    const response = await generate(request({ stream: true }));
    expect(response.status).toBe(200);
    const wire = response.text();
    await advance(IMAGE_REQUEST_TIMEOUT_MS);
    const text = await wire;
    expect(text.match(/event: error/g)).toHaveLength(1);
    expect(text).toContain('"code":"upstream_timeout"');
    expect(text).not.toContain("event: done");
    expect(cancel).toHaveBeenCalledOnce();
    expect(source.locked).toBe(false);
    expect(io.mark).not.toHaveBeenCalled();
    expect(io.clear).not.toHaveBeenCalled();
    if (legacy) expect(io.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error", tokens: expect.objectContaining({ total_tokens: 8 }) }));
    else expect(io.usage).not.toHaveBeenCalled();
  });

  it("cancels even an unpulled native stream and releases a non-cooperative body", async () => {
    const cancel = vi.fn(never);
    io.post.mockResolvedValueOnce(new Response(new ReadableStream({ cancel })));
    const response = await generate(request({ stream: true }));
    await advance(IMAGE_REQUEST_TIMEOUT_MS);
    expect(cancel).toHaveBeenCalledOnce();
    expect(await response.text()).toContain("upstream_timeout");
    expect(io.clear).not.toHaveBeenCalled();
  });

  it("does not hold downstream cancellation open behind a stalled usage sink", async () => {
    const acceptance = Promise.withResolvers();
    io.usage.mockReturnValueOnce(acceptance.promise);
    const cancel = vi.fn(never);
    const source = new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode(`event: response.in_progress\ndata: ${JSON.stringify({ response: { usage } })}\n\n`));
    }, cancel });
    io.post.mockResolvedValueOnce(new Response(source, { headers: { "content-type": "text/event-stream" } }));
    const reader = (await generate(request({ stream: true }))).body.getReader();
    await reader.read();
    const cancelled = reader.cancel("client left");
    await advance(IMAGE_CANCEL_GRACE_MS);
    await cancelled;
    expect(cancel).toHaveBeenCalledOnce();
    expect(source.locked).toBe(false);
    expect(io.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "aborted" }));
    acceptance.resolve({ accepted: true });
    await advance(0);
    expect(io.clear).not.toHaveBeenCalled();
    expect(io.mark).not.toHaveBeenCalled();
  });

  it("keeps committed whitespace-padded JSON valid on a late timeout", async () => {
    io.post.mockImplementationOnce(never);
    const pending = generate(request());
    await advance(15_000);
    const response = await pending;
    expect(response.status).toBe(200);
    const text = response.text();
    await advance(IMAGE_REQUEST_TIMEOUT_MS - 15_000);
    expect(JSON.parse(await text).error).toMatchObject({ code: "upstream_timeout", status: 504 });
    expect(io.post.mock.calls[0][1].signal.aborted).toBe(true);
    expect(io.mark).not.toHaveBeenCalled();
  });

  it("keeps a late typed failure and a single failed receipt after the JSON keepalive commits", async () => {
    const late = Promise.withResolvers();
    io.post.mockReturnValueOnce(late.promise);
    const pending = generate(request());
    await advance(15_000);
    const response = await pending;
    expect(response.status).toBe(200);
    expect(response.headers.get("x-should-retry")).toBe("false");
    const payload = response.json();
    late.resolve(Response.json({ error: { code: "unsupported_parameter", message: "Unsupported parameter", param: "size" }, usage }));
    expect((await payload).error).toMatchObject({ status: 400, code: "unsupported_parameter", param: "size" });
    expect(io.post).toHaveBeenCalledOnce();
    expect(io.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error" }));
    expect(io.clear).not.toHaveBeenCalled();
    expect(io.mark).not.toHaveBeenCalled();
  });

  it("propagates downstream keepalive cancellation to the outstanding provider request", async () => {
    io.post.mockImplementationOnce(never);
    const pending = generate(request());
    await advance(15_000);
    const reader = (await pending).body.getReader();
    await reader.read();
    await reader.cancel("client left");
    expect(io.post.mock.calls[0][1].signal.aborted).toBe(true);
    expect(io.mark).not.toHaveBeenCalled();
  });

  it("treats a caller-supplied TimeoutError as cancellation during paid dispatch", async () => {
    const caller = new AbortController();
    io.post.mockImplementationOnce(never);
    const pending = generate(request({ signal: caller.signal }));
    await advance(0);
    caller.abort(new DOMException("caller deadline", "TimeoutError"));
    const response = await pending;
    expect(response.status).toBe(499);
    expect((await response.json()).error.code).toBe("client_aborted");
    expect(io.post.mock.calls[0][1].signal.aborted).toBe(true);
    expect(io.mark).not.toHaveBeenCalled();
    expect(io.clear).not.toHaveBeenCalled();
  });

  it("closes a stalled async submission without initiating a poll even if source cleanup hangs", async () => {
    const cancel = vi.fn(never);
    io.post.mockResolvedValueOnce(new Response(new ReadableStream({ cancel })));
    const pending = handleImageGenerationCore({ modelInfo: { provider: "fal-ai", model: "synthetic-image" }, body: { prompt: "draw" }, credentials: account });
    await advance(IMAGE_REQUEST_TIMEOUT_MS);
    const result = await pending;
    await expectTimeout(result.response);
    expect(io.post).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
  });
});

describe("pre-work rejection and billing boundaries", () => {
  it.each([{ usage: { input_tokens: 2 } }, { data: [{ b64_json: png }] }, { result: { job_id: "accepted" } }, { task_id: 123 }, { status: "queued" }])(
    "never refreshes or replays an ambiguous rejection carrying work evidence %#", async evidence => {
      io.post.mockResolvedValueOnce(rejection(401, evidence));
      io.combo = [model, "openai/gpt-image-2"];
      io.refresh.mockResolvedValue({ accessToken: "replacement" });
      const response = await generate(request());
      expect(response.status).toBe(401);
      expect(response.headers.get("x-should-retry")).toBe("false");
      expect(io.post).toHaveBeenCalledOnce();
      expect(io.refresh).not.toHaveBeenCalled();
      expect(io.usage).not.toHaveBeenCalled();
    });

  it("does not repeat an accepted queue job identified by the provider request ID alone", async () => {
    io.combo = ["fal-ai/draw", model];
    io.post.mockResolvedValueOnce(rejection(429, { request_id: "queue-job" }));
    io.select.mockResolvedValueOnce(account).mockResolvedValueOnce(null);
    const res = await generate(request({ route: "image-combo" }));
    expect(res.status).toBe(429);
    expect(res.headers.get("x-should-retry")).toBe("false");
    expect(io.select).toHaveBeenCalledOnce();
    expect(io.post).toHaveBeenCalledOnce();
    expect(io.usage).not.toHaveBeenCalled();
  });

  it.each(["openai", "codex"])("retains a fully received %s receipt if the caller leaves before the final read settles", async provider => {
    const caller = new AbortController();
    const upstream = Response.json(image);
    const getReader = upstream.body.getReader.bind(upstream.body);
    upstream.body.getReader = () => {
      const reader = getReader();
      const read = reader.read.bind(reader);
      reader.read = async () => {
        const chunk = await read();
        if (!chunk.done) {
          await reader.closed;
          caller.abort(new Error("caller left after the complete body"));
        }
        return chunk;
      };
      return reader;
    };
    io.post.mockResolvedValueOnce(upstream);
    const onUsage = vi.fn();
    const result = await handleImageGenerationCore({ body: { prompt: "Draw" }, modelInfo: { provider, model: "gpt-image-2" },
      clientSignal: caller.signal, credentials: account, onUsage, onRequestSuccess: io.clear });
    expect(result.status).toBe(499);
    expect(onUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ total_tokens: 8 }), { status: "aborted" });
    expect(io.clear).not.toHaveBeenCalled();
    expect(io.post).toHaveBeenCalledOnce();
  });

  it("rejects an explicitly unsuccessful native result even with a valid image in its stream", async () => {
    io.post.mockResolvedValueOnce(Response.json({ ...image, success: false }));
    const response = await generate(request({ stream: true }));
    const text = await response.text();
    expect(text).toContain("image_not_returned");
    expect(text).not.toContain("event: done");
    expect(io.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error", tokens: expect.objectContaining({ total_tokens: 8 }) }));
    expect(io.clear).not.toHaveBeenCalled();
    expect(io.post).toHaveBeenCalledOnce();
  });

  it("does not reopen a paid image request when account state fails after an ambiguous HTTP response", async () => {
    io.combo = [model, "openai/gpt-image-2"];
    io.post.mockResolvedValueOnce(rejection(502));
    io.mark.mockRejectedValueOnce(new Error("synthetic private state failure"));
    const response = await generate(request());
    expect(response.status).toBe(503);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.text()).not.toContain("private state");
    expect(io.post).toHaveBeenCalledOnce();
  });

  it.each([false, true])("keeps a post-generation account write failure local (stream=%s)", async stream => {
    io.combo = [model, "openai/gpt-image-2"];
    io.clear.mockRejectedValueOnce(new Error("private storage details"));
    const response = await generate(request({ route: "image-combo", stream }));
    const text = await response.text();
    expect(response.status).toBe(stream ? 200 : 503);
    expect(text).toContain("image_account_state_failed");
    expect(text).not.toMatch(/event: done|private storage details/);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(io.post).toHaveBeenCalledOnce();
    expect(io.usage).toHaveBeenCalledOnce();
    expect(io.mark).not.toHaveBeenCalled();
  });

  it("turns a plain unsupported Codex model detail into a terminal machine-readable error", async () => {
    io.post.mockResolvedValueOnce(Response.json({
      detail: "The 'gpt-image-2' model is not supported when using Codex with a ChatGPT account.",
    }, { status: 400 }));
    const response = await generate(request());
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("model_not_supported");
    expect(io.mark).not.toHaveBeenCalled();
    expect(io.post).toHaveBeenCalledOnce();
  });

  it("does not rotate credentials or downgrade the image model on a version requirement", async () => {
    io.post.mockResolvedValueOnce(Response.json({
      detail: "The 'gpt-image-2' model requires a newer version of Codex. Please upgrade to the latest app or CLI and try again.",
    }, { status: 400 }));
    const response = await generate(request());
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("client_upgrade_required");
    expect(response.headers.has("retry-after")).toBe(false);
    expect(io.mark).not.toHaveBeenCalled();
    expect(io.post).toHaveBeenCalledOnce();
  });

  it.each([false, true])("retains in-band quota evidence without resubmitting paid work (stream=%s)", async stream => {
    const reset = Math.floor(Date.now() / 1000) + 3600;
    io.post.mockResolvedValueOnce(Response.json({ error: { type: "usage_limit_reached", message: "Usage limit reached", resets_at: reset }, usage }));
    const response = await generate(request({ stream }));
    if (stream) {
      const wire = await response.text();
      expect(wire).not.toContain("event: done");
      expect(JSON.parse(wire.split("event: error\ndata: ")[1])).toMatchObject({ code: "usage_limit_reached", quota_reset_at: reset });
    } else {
      expect(response.status).toBe(429);
      expect(response.headers.get("x-quota-reset-at")).toBe(String(reset));
      expect((await response.json()).error.code).toBe("usage_limit_reached");
    }
    expect(io.post).toHaveBeenCalledOnce();
    expect(io.clear).not.toHaveBeenCalled();
    expect(io.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error" }));
  });

  it("does not accept a ranged body as a complete native response even when it parses", async () => {
    io.post.mockResolvedValueOnce(Response.json(image, { status: 206, headers: { "content-range": "bytes 1-100/200" } }));
    const response = await generate(request());
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(io.usage).not.toHaveBeenCalled();
    expect(io.clear).not.toHaveBeenCalled();
    expect(io.post).toHaveBeenCalledOnce();
  });

  it("rejects legacy multi-image binary output before recording terminal success", async () => {
    const output = [png, "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="].map(result => ({ type: "image_generation_call", result }));
    io.post.mockResolvedValueOnce(new Response(`event: response.completed\ndata: ${JSON.stringify({ response: { output, usage } })}\n\n`,
      { headers: { "content-type": "text/event-stream" } }));
    const res = await generate(request({ binary: true }));
    expect(res.status).toBe(502);
    expect((await res.json()).error.code).toBe("image_not_returned");
    expect(io.clear).not.toHaveBeenCalled();
    expect(io.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error", tokens: expect.objectContaining({ total_tokens: 8 }) }));
    expect(io.post).toHaveBeenCalledOnce();
  });

  it("treats an explicit request-scoped rate rejection as non-rotatable", async () => {
    io.post.mockResolvedValueOnce(rejection(429, { error: { code: "request_rate_limited", message: "Request limit" } }));
    const response = await generate(request());
    expect(response.status).toBe(429);
    expect((await response.json()).error.code).toBe("request_rate_limited");
    expect(io.mark).not.toHaveBeenCalled();
    expect(io.post).toHaveBeenCalledOnce();
  });

  it.each(["body", "header", "header-ms"])("preserves a typed Codex %s quota reset separately from the local retry time", async source => {
    const reset = Math.floor(Date.now() / 1000) + 86000;
    const error = { message: "Usage limit reached", type: "usage_limit_reached" };
    const headers = {};
    if (source === "body") error.resets_at = reset;
    else headers["x-codex-primary-reset-at"] = String(source === "header-ms" ? reset * 1000 : reset);
    io.post.mockResolvedValueOnce(Response.json({ error }, { status: 429, headers }));
    io.select.mockResolvedValueOnce(account).mockResolvedValueOnce({ allRateLimited: true, retryAfter: new Date(Date.now() + 5000).toISOString() });
    const response = await generate(request());
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("5");
    expect(response.headers.get("x-quota-reset-at")).toBe(String(reset));
    expect((await response.json()).error.code).toBe("usage_limit_reached");
    expect(io.mark.mock.calls[0][5]).toBe(reset * 1000);
    expect(io.post).toHaveBeenCalledOnce();
  });

  it.each(["proactive", "before refresh", "reactive"])("stops %s stale credential admission before dispatching a replacement", async phase => {
    io.combo = [model, "openai/gpt-image-2"];
    const selected = { ...account, refreshToken: "synthetic-grant", _healthWriteFence: { synthetic: true } };
    io.select.mockResolvedValueOnce(selected);
    // Admission runs after selection and again before every send. Only the
    // original grant is current; a rotated token must pass its own recheck.
    let active = phase !== "proactive";
    io.validate.mockImplementation(async (_selection, credentials) => active && credentials.accessToken === account.accessToken);
    io.post.mockImplementationOnce(async () => {
      if (phase === "before refresh") active = false;
      return rejection(401);
    });
    io.refresh.mockResolvedValueOnce({ accessToken: "rotated" });
    const response = await generate(request({ route: "image-combo" }));
    expect(response.status).toBe(503);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect((await response.json()).error.code).toBe("STALE_CONNECTION_WRITE");
    expect(io.post).toHaveBeenCalledTimes(phase === "proactive" ? 0 : 1);
    expect(io.refresh).toHaveBeenCalledTimes(phase === "reactive" ? 1 : 0);
    expect(io.commit).toHaveBeenCalledTimes(phase === "reactive" ? 1 : 0);
    expect(io.select).toHaveBeenCalledOnce();
    expect(io.usage).not.toHaveBeenCalled();
    expect(io.mark).not.toHaveBeenCalled();
    expect(io.clear).not.toHaveBeenCalled();
  });

  it("withholds success and never retries when durable accounting remains pending", async () => {
    const gate = Promise.withResolvers();
    io.usage.mockReturnValueOnce(gate.promise);
    const pending = generate(request({ binary: true }));
    await advance(IMAGE_REQUEST_TIMEOUT_MS);
    await expectTimeout(await pending);
    expect(io.usage).toHaveBeenCalledOnce();
    gate.resolve({ accepted: true });
    await advance(0);
    expect(io.clear).not.toHaveBeenCalled();
    expect(io.mark).not.toHaveBeenCalled();
    expect(io.post).toHaveBeenCalledOnce();
  });
});
