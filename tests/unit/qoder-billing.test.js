import { afterEach, describe, expect, it, vi } from "vitest";

const { fetchUpstream } = vi.hoisted(() => ({ fetchUpstream: vi.fn() }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: fetchUpstream }));
vi.mock("../../open-sse/services/qoderModels.js", () => ({
  getQoderModelConfig: async () => ({ key: "ultimate", max_output_tokens: 4096 }),
  resolveQoderModels: vi.fn(),
  isQoderPat: () => false,
  resolveQoderCredentials: vi.fn(),
}));

import { QoderExecutor } from "../../open-sse/executors/qoder.js";
import { QODER_SSE_PEEK_TIMEOUT_MS, QODER_SSE_PEEK_MAX_BYTES } from "../../open-sse/config/runtimeConfig.js";

const encoder = new TextEncoder();
const frame = (body, statusCodeValue = 200) => `data: ${JSON.stringify({ statusCodeValue, body })}\n\n`;
const answer = { choices: [{ delta: { content: "first 🌍 delta\nsecond line" } }] };

function upstream(chunks, options = {}) {
  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
      if (!options.keepOpen) controller.close();
      options.capture?.(controller);
    },
    cancel: options.cancel,
  }), { headers: { "Content-Type": options.contentType || "text/event-stream" } });
}

async function execute(response, signal) {
  fetchUpstream.mockResolvedValueOnce(response);
  return new QoderExecutor().execute({
    model: "ultimate",
    body: { messages: [{ role: "user", content: "hello" }] },
    stream: true,
    credentials: { accessToken: "dt-test", providerSpecificData: { userId: "test-user", machineId: "test-machine" } },
    signal,
  });
}

afterEach(() => {
  fetchUpstream.mockReset();
  vi.useRealTimers();
});

describe("Qoder upstream errors", () => {
  it.each([
    [10605, false], ["10605", false], [10605, true], ["10605", true],
  ])("returns queue code %s (string body: %s) as 429 with precise retry timing", async (code, stringBody) => {
    vi.spyOn(Date, "now").mockReturnValue(1_900_000_000_000);
    try {
      const error = { code, message: "Queue limit", retryAfterSeconds: 30 };
      const result = await execute(upstream([": heartbeat\r\n\r\n", frame(stringBody ? JSON.stringify(error) : error, 403)]));
      expect(result.response.status).toBe(429);
      expect(result.response.headers.get("retry-after")).toBe("30");
      const text = await result.response.text();
      expect(JSON.parse(text).error).toMatchObject({ message: "Queue limit", code });
      expect(new QoderExecutor().parseError(result.response, text)).toMatchObject({ status: 429, resetsAtMs: 1_900_000_030_000 });
    } finally {
      vi.restoreAllMocks();
    }
  });

  it.each([110, "110", 112, "112"])("keeps quota code %s as 403", async (code) => {
    const result = await execute(upstream([frame(JSON.stringify({ code, message: "Quota exhausted" }), 403)]));
    expect(result.response.status).toBe(403);
    expect(result.response.headers.get("retry-after")).toBeNull();
    expect((await result.response.json()).error).toMatchObject({ code, message: "Quota exhausted" });
  });

  it("returns non-billing errors before output as structured HTTP errors", async () => {
    const result = await execute(upstream([frame("service unavailable", 503)]));
    expect(result.response.status).toBe(503);
    expect(await result.response.json()).toMatchObject({ error: { message: "service unavailable" } });
  });

  it("recognizes a raw structured error event without fabricating answer text", async () => {
    const raw = { error: { code: "10605", message: "Queue limit", retryAfterSeconds: "30" } };
    const result = await execute(upstream([`data: ${JSON.stringify(raw)}\n\n`]));
    expect(result.response.status).toBe(429);
    expect(result.response.headers.get("retry-after")).toBe("30");
    expect((await result.response.json()).error).toMatchObject(raw.error);
  });

  it("emits late errors in-band without fabricated assistant content or another request", async () => {
    const result = await execute(upstream([frame(answer), frame({ code: 10605, message: "Queue limit" }, 429), frame({ choices: [{ delta: { content: "must not leak" } }] })]));
    expect(result.response.status).toBe(200);
    const events = (await result.response.text()).split("\n\n").filter((event) => event.startsWith("data: ")).map((event) => event.slice(6));
    expect(JSON.parse(events[0])).toEqual(answer);
    expect(JSON.parse(events[1])).toMatchObject({ error: { message: "Queue limit", code: 10605 } });
    expect(events[2]).toBe("[DONE]");
    expect(events).toHaveLength(3);
    expect(fetchUpstream).toHaveBeenCalledTimes(1);
  });
});

describe("Qoder SSE preheader inspection", () => {
  it("advances comments and blank lines, assembles multiline frames, and preserves split UTF-8", async () => {
    const envelope = JSON.stringify({ statusCodeValue: 200, body: JSON.stringify(answer) });
    const comma = envelope.indexOf(",");
    const bytes = encoder.encode(`: heartbeat\r\n\r\nevent: message\r\ndata: ${envelope.slice(0, comma + 1)}\r\ndata: ${envelope.slice(comma + 1)}\r\n\r\n`);
    const emojiStart = bytes.findIndex((byte) => byte === 0xf0);
    const cancel = vi.fn();
    const result = await execute(upstream([bytes.slice(0, emojiStart + 1), bytes.slice(emojiStart + 1)], { keepOpen: true, cancel }));
    const reader = result.response.body.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe(`data: ${JSON.stringify(answer)}\n\n`);
    await reader.cancel();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("hands off a silent pending read at the deadline without dropping its eventual answer", async () => {
    vi.useFakeTimers();
    let controller;
    const pending = execute(upstream([": heartbeat\n\n"], { keepOpen: true, capture: (value) => { controller = value; } }));
    await vi.advanceTimersByTimeAsync(QODER_SSE_PEEK_TIMEOUT_MS + 1);
    const result = await pending;
    controller.enqueue(encoder.encode(frame(answer)));
    controller.close();
    expect(await result.response.text()).toBe(`data: ${JSON.stringify(answer)}\n\ndata: [DONE]\n\n`);
  });

  it("hands off a byte-limited unterminated comment and replays the entire prefix", async () => {
    let controller;
    const prefix = `:${"h".repeat(QODER_SSE_PEEK_MAX_BYTES)}`;
    const result = await execute(upstream([prefix], { keepOpen: true, capture: (value) => { controller = value; } }));
    controller.enqueue(encoder.encode(`\n\n${frame(answer)}`));
    controller.close();
    expect(await result.response.text()).toBe(`data: ${JSON.stringify(answer)}\n\ndata: [DONE]\n\n`);
  });

  it("cancels the upstream reader when the request aborts during a pending peek", async () => {
    const abort = new AbortController();
    const cancel = vi.fn();
    const pending = execute(upstream([], { keepOpen: true, cancel }), abort.signal);
    await vi.waitFor(() => expect(fetchUpstream).toHaveBeenCalledTimes(1));
    abort.abort(new DOMException("cancelled", "AbortError"));
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("bypasses successful JSON responses without reading or rewriting their body", async () => {
    const json = upstream([JSON.stringify(answer)], { contentType: "application/json" });
    const result = await execute(json);
    expect(result.response).toBe(json);
    expect(await result.response.json()).toEqual(answer);
  });
});

describe("Qoder SSE stream ownership", () => {
  const nextTurn = () => new Promise(resolve => setImmediate(resolve));
  const usage = { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 };
  const trailer = { choices: [], usage };
  const data = body => `data: ${JSON.stringify(body)}\n\n`;
  const done = "data: [DONE]\n\n";

  it("does not read ahead of demand, even with multiple events per packet and a stalled consumer", async () => {
    const cleanup = Promise.withResolvers();
    const cancel = vi.fn(() => cleanup.promise);
    const packets = [frame(answer) + frame(trailer), frame("[DONE]") + frame({ choices: [{ delta: { content: "late" } }] })];
    let pulls = 0;
    const source = new ReadableStream({
      pull(controller) {
        if (pulls === packets.length) throw new Error("read past terminal");
        controller.enqueue(encoder.encode(packets[pulls++]));
      },
      cancel,
    }, { highWaterMark: 0 });
    try {
      const { response } = await execute(new Response(source));
      await nextTurn();
      expect(pulls).toBe(1);
      const reader = response.body.getReader();
      for (const event of [answer, trailer]) {
        const chunk = await reader.read();
        expect(new TextDecoder().decode(chunk.value)).toBe(data(event));
        await nextTurn();
        expect(pulls).toBe(1);
      }
      expect(new TextDecoder().decode((await reader.read()).value)).toBe(done);
      expect((await reader.read()).done).toBe(true);
      expect(cancel).toHaveBeenCalledOnce();
      expect(source.locked).toBe(false);
      expect(fetchUpstream).toHaveBeenCalledOnce();
    } finally {
      cleanup.resolve();
    }
  });

  it("releases an observed terminal without waiting for buffered metadata to be consumed", async () => {
    const metadata = { request_id: "initial" };
    const cancel = vi.fn();
    const original = upstream([frame(metadata) + done + frame(answer)], { keepOpen: true, cancel });
    const { response } = await execute(original);
    expect(original.body.locked).toBe(false);
    expect(cancel).toHaveBeenCalledOnce();
    expect(await response.text()).toBe(data(metadata) + done);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("stops an active pull on downstream disconnect without waiting on cleanup or a second abort", async () => {
    const caller = new AbortController();
    const reason = new Error("downstream disconnected");
    const waiting = Promise.withResolvers();
    const cleanup = Promise.withResolvers();
    const cancel = vi.fn(() => cleanup.promise);
    const source = new ReadableStream({
      start(controller) { controller.enqueue(encoder.encode(frame(answer))); },
      pull() { waiting.resolve(); },
      cancel,
    }, { highWaterMark: 0 });
    try {
      const { response } = await execute(new Response(source), caller.signal);
      const reader = response.body.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toBe(data(answer));
      const next = reader.read();
      await waiting.promise;
      const cancelled = reader.cancel(reason).then(() => true);
      expect(await Promise.race([cancelled, nextTurn()])).toBe(true);
      expect((await next).done).toBe(true);
      caller.abort(new Error("late abort"));
      expect(cancel).toHaveBeenCalledExactlyOnceWith(reason);
      expect(source.locked).toBe(false);
    } finally {
      cleanup.resolve();
    }
  });

  it("returns the initial queue rejection and unlocks while cancellation is still pending", async () => {
    const cleanup = Promise.withResolvers();
    const cancel = vi.fn(() => cleanup.promise);
    const error = { code: 10605, message: "Queue limit", retryAfterSeconds: 17 };
    const original = upstream([frame({ request_id: "initial" }) + frame(error, 403)], { keepOpen: true, cancel });
    try {
      const result = await Promise.race([execute(original), nextTurn()]);
      expect(result?.response.status).toBe(429);
      expect(result.response.headers.get("retry-after")).toBe("17");
      expect(result.response.headers.get("x-should-retry")).toBeNull();
      expect(await result.response.json()).toEqual({ error });
      expect(original.body.locked).toBe(false);
      expect(cancel).toHaveBeenCalledOnce();
      expect(fetchUpstream).toHaveBeenCalledOnce();
    } finally {
      cleanup.resolve();
    }
  });

  it.each(["usage", "header"])("preserves terminal %s evidence on an initial provider denial", async evidence => {
    const error = { code: "112", message: "Quota exhausted" };
    const payload = evidence === "usage" ? { error, usage } : { error };
    const original = upstream([frame(JSON.stringify(payload), 403)]);
    if (evidence === "header") original.headers.set("x-should-retry", "false");
    const { response } = await execute(original);
    expect(response.status).toBe(403);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.json()).toEqual(payload);
    expect(fetchUpstream).toHaveBeenCalledOnce();
  });

  it.each(["empty", "tiny"])("bounds synchronous %s packets and yields to caller cancellation after handoff", async kind => {
    const caller = new AbortController();
    const reason = new Error("stop silent stream");
    const chunk = encoder.encode(kind === "tiny" ? "\n" : "");
    const cancel = vi.fn();
    let pulls = 0;
    const source = new ReadableStream({
      pull(controller) {
        if (++pulls > 4096) throw new Error("silent producer starved cancellation");
        controller.enqueue(chunk);
      },
      cancel,
    }, { highWaterMark: 0 });
    const { response } = await execute(new Response(source), caller.signal);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(pulls).toBeLessThan(4096);
    const reader = response.body.getReader();
    const rejected = expect(reader.read()).rejects.toBe(reason);
    setImmediate(() => caller.abort(reason));
    await rejected;
    expect(cancel).toHaveBeenCalledExactlyOnceWith(reason);
    expect(source.locked).toBe(false);
    expect(fetchUpstream).toHaveBeenCalledOnce();
  });

  it.each(["peek", "idle", "pull", "downstream"])("releases a stalled %s read without waiting for transport cleanup", async stage => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const caller = new AbortController();
    const reason = new Error("client left");
    const waiting = Promise.withResolvers();
    const cleanup = Promise.withResolvers();
    const cancel = vi.fn(() => cleanup.promise);
    const source = new ReadableStream({
      pull() { waiting.resolve(); },
      cancel,
    }, { highWaterMark: 0 });

    try {
      const pending = execute(new Response(source), caller.signal);
      await waiting.promise;
      if (stage === "peek") {
        const rejected = expect(pending).rejects.toBe(reason);
        caller.abort(reason);
        await rejected;
      } else {
        await vi.advanceTimersByTimeAsync(QODER_SSE_PEEK_TIMEOUT_MS);
        const { response } = await pending;
        const reader = response.body.getReader();
        if (stage === "downstream") {
          const settled = reader.cancel(reason).then(() => true);
          expect(await Promise.race([settled, nextTurn()])).toBe(true);
          caller.abort(new Error("late abort"));
        } else {
          const read = stage === "pull" ? reader.read() : null;
          caller.abort(reason);
          await expect(read ?? reader.read()).rejects.toBe(reason);
        }
      }
      expect(cancel).toHaveBeenCalledExactlyOnceWith(reason);
      expect(source.locked).toBe(false);
      expect(fetchUpstream).toHaveBeenCalledOnce();
    } finally {
      cleanup.resolve();
    }
  });

  it("keeps split UTF-8, CRLF, trailing usage and the same pending read across the peek deadline", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const waiting = Promise.withResolvers();
    const packet = encoder.encode((frame(JSON.stringify(answer)) + frame(trailer) + done + frame(answer)).replaceAll("\n", "\r\n"));
    const split = packet.indexOf(0xf0) + 1;
    let upstreamController;
    let pulls = 0;
    const source = new ReadableStream({
      start(controller) { upstreamController = controller; controller.enqueue(packet.subarray(0, split)); },
      pull() { pulls++; waiting.resolve(); },
    }, { highWaterMark: 0 });
    const pending = execute(new Response(source));
    await waiting.promise;
    await vi.advanceTimersByTimeAsync(QODER_SSE_PEEK_TIMEOUT_MS);
    const { response } = await pending;
    expect(response.headers.get("x-should-retry")).toBe("false");
    upstreamController.enqueue(packet.subarray(split));
    await nextTurn();
    expect(pulls).toBe(1);
    expect(await response.text()).toBe(data(answer) + data(trailer) + done);
    expect(source.locked).toBe(false);
    expect(fetchUpstream).toHaveBeenCalledOnce();
  });

  it("keeps errors crossing the byte limit in-band, with measured usage but no invented completion", async () => {
    const prefix = `:${"h".repeat(QODER_SSE_PEEK_MAX_BYTES - 12)}\n\n`;
    const error = { code: "110", message: "Quota exhausted" };
    const original = upstream([prefix + frame({ error, usage }, 403) + frame(answer)]);
    const { response } = await execute(original);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.text()).toBe(data({ error, usage }) + done);
    expect(original.body.locked).toBe(false);
    expect(fetchUpstream).toHaveBeenCalledOnce();
  });

  it("stops on a named SSE error after output rather than forwarding a subsequent success", async () => {
    const error = { message: "Upstream generation failed" };
    const original = upstream([frame(answer) + "event: error\n" + data(error) + frame(trailer) + done]);
    const { response } = await execute(original);
    expect(await response.text()).toBe(data(answer) + data({ error }) + done);
    expect(original.body.locked).toBe(false);
    expect(fetchUpstream).toHaveBeenCalledOnce();
  });

  it("does not replace a truncated error envelope with a successful terminal", async () => {
    const original = upstream([frame(answer) + 'data: {"statusCodeValue":503,"body":']);
    const { response } = await execute(original);
    const reader = response.body.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(data(answer));
    await expect(reader.read()).rejects.toThrow("Malformed Qoder SSE event");
    expect(original.body.locked).toBe(false);
    expect(fetchUpstream).toHaveBeenCalledOnce();
  });

  it("does not replay or disclose a transport failure during inspection", async () => {
    const source = new ReadableStream({
      start(controller) { controller.enqueue(encoder.encode(": keepalive\n\n")); },
      pull(controller) { controller.error(new Error("private transport detail")); },
    }, { highWaterMark: 0 });
    const { response } = await execute(new Response(source));
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.text()).not.toContain("private transport detail");
    expect(source.locked).toBe(false);
    expect(fetchUpstream).toHaveBeenCalledOnce();
  });

  it("propagates a rejected handed-off read instead of synthesizing a successful terminal", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const waiting = Promise.withResolvers();
    const failure = new Error("interrupted stream");
    let upstreamController;
    const source = new ReadableStream({
      pull(controller) { upstreamController = controller; waiting.resolve(); },
    }, { highWaterMark: 0 });
    const pending = execute(new Response(source));
    await waiting.promise;
    await vi.advanceTimersByTimeAsync(QODER_SSE_PEEK_TIMEOUT_MS);
    const { response } = await pending;
    upstreamController.error(failure);
    await nextTurn();
    await expect(response.text()).rejects.toBe(failure);
    expect(source.locked).toBe(false);
    expect(fetchUpstream).toHaveBeenCalledOnce();
  });
});
