import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getEventListeners } from "node:events";
import { createServer } from "node:http2";
import { CursorExecutor } from "../../open-sse/executors/cursor.js";
import { decodeMessage } from "../../open-sse/utils/cursorProtobuf.js";
import { AttemptWindowExpired } from "../../open-sse/services/attemptBudget.js";
import { IMAGE_REFERENCE_CONCURRENCY, MAX_IMAGE_REFERENCES } from "../../open-sse/config/mediaConfig.js";
import { prefetchRemoteImages } from "../../open-sse/translator/concerns/prefetch.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
vi.mock("../../open-sse/config/mediaConfig.js", async original => ({
  ...await original(), MAX_IMAGE_REFERENCE_BYTES: 32,
}));
const imageFixture = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("../../open-sse/translator/concerns/image.js", async (original) => ({
  ...await original(), fetchImageAsBase64: (...args) => imageFixture.fetch(...args),
}));

const MODEL = "claude-sonnet-4.6";
const credentials = { accessToken: "offline-cursor-cancellation-fixture", providerSpecificData: { machineId: "a".repeat(64) } };
// Connect EndStreamResponse: the successful terminal frame is JSON {}, not protobuf.
const END_SUCCESS = Buffer.from("02000000027b7d", "hex");
const AGENT_TEXT = Buffer.from("00000000080a060a040a026f6b", "hex");

beforeEach(() => {
  for (const key of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"]) vi.stubEnv(key, "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  imageFixture.fetch.mockReset();
});

async function observeSettlement(promise) {
  let timer;
  try {
    return await Promise.race([
      promise.then((value) => ({ state: "fulfilled", value }), (reason) => ({ state: "rejected", reason })),
      new Promise((resolve) => { timer = setTimeout(() => resolve({ state: "pending" }), 1000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function openLoopback(onRun) {
  const server = createServer();
  const sessions = new Set();
  const runs = [];
  let receivedRun;
  let closedSession;
  const firstRun = new Promise((resolve) => { receivedRun = resolve; });
  const sessionClosed = new Promise((resolve) => { closedSession = resolve; });
  server.on("session", (session) => {
    sessions.add(session);
    session.on("error", () => {});
    session.once("close", () => {
      sessions.delete(session);
      closedSession();
    });
  });
  server.on("stream", (stream) => {
    let pending = Buffer.alloc(0);
    stream.on("error", () => {});
    stream.on("data", (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 5 && pending.length >= 5 + pending.readUInt32BE(1)) {
        const size = 5 + pending.readUInt32BE(1);
        const frame = pending.subarray(0, size);
        pending = pending.subarray(size);
        if (frame[0] === 0 && frame[5] === 0x0a) {
          runs.push(frame);
          receivedRun();
          onRun(stream);
        }
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const executor = new CursorExecutor();
  executor.buildUrl = () => `http://127.0.0.1:${server.address().port}/agent.v1.AgentService/Run`;
  return {
    executor, runs, firstRun, sessionClosed,
    async close() {
      for (const session of sessions) session.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function execute(executor, signal, stream) {
  return executor.execute({ model: MODEL, body: { messages: [{ role: "user", content: "hi" }] }, credentials, signal, stream });
}

const imageBody = urls => ({ messages: [{ role: "user", content: urls.map(url => ({ type: "image_url", image_url: { url } })) }] });
const inline = data => ({ url: `data:image/png;base64,${Buffer.from(data).toString("base64")}` });

describe("Cursor admitted image preparation", () => {
  it("deduplicates a bounded parallel batch, preserves occurrence order and never mutates the source", async () => {
    const jobs = Array.from({ length: IMAGE_REFERENCE_CONCURRENCY + 1 }, (_, index) => ({
      url: `https://synthetic-image.test/${index}.png`, bytes: [137, 80, 78, 71, index],
      start: Promise.withResolvers(), reply: Promise.withResolvers(),
    }));
    imageFixture.fetch.mockImplementation(url => {
      const job = jobs.find(item => item.url === url);
      job.start.resolve();
      return job.reply.promise;
    });
    const fixture = await openLoopback(upstream => {
      upstream.respond({ ":status": 200, "content-type": "application/connect+proto" });
      upstream.end(Buffer.concat([AGENT_TEXT, END_SUCCESS]));
    });
    const entries = [jobs[0], ...jobs];
    const urls = entries.map(job => job.url);
    const body = imageBody(urls);
    const running = fixture.executor.execute({ model: MODEL, body, credentials, stream: false });
    try {
      const first = Promise.all(jobs.slice(0, -1).map(job => job.start.promise));
      expect((await observeSettlement(first)).state).toBe("fulfilled");
      expect(imageFixture.fetch).toHaveBeenCalledTimes(IMAGE_REFERENCE_CONCURRENCY);
      jobs[1].reply.resolve(inline(jobs[1].bytes));
      expect((await observeSettlement(jobs.at(-1).start.promise)).state).toBe("fulfilled");
      for (const job of jobs) job.reply.resolve(inline(job.bytes));
      expect((await running).response.status).toBe(200);
      expect(imageFixture.fetch).toHaveBeenCalledTimes(jobs.length);
      expect(body).toEqual(imageBody(urls));
      let message = decodeMessage(fixture.runs[0].subarray(5));
      for (const field of [1, 2, 1, 1, 3]) message = decodeMessage(message.get(field)[0].value);
      const images = message.get(1).map(entry => Array.from(decodeMessage(entry.value).get(8)[0].value));
      expect(images).toEqual(entries.map(job => job.bytes));
    } finally {
      for (const job of jobs) job.reply.resolve(null);
      await running.catch(() => {});
      await fixture.close();
    }
  });

  it.each([
    ["occurrences", MAX_IMAGE_REFERENCES + 1, 0],
    ["repeated decoded bytes", 3, 1],
  ])("refuses excessive %s before a Run is dispatched", async (_label, count, fetches) => {
    const executor = new CursorExecutor();
    executor.openAgentHttp2Stream = vi.fn();
    const urls = Array(count).fill("https://synthetic-image.test/a.png?untrusted");
    const body = imageBody(urls);
    imageFixture.fetch.mockResolvedValue(inline(Buffer.alloc(12)));
    const { response } = await executor.execute({ model: MODEL, body, credentials, stream: false });
    expect(response.status).toBe(400);
    const error = (await response.json()).error;
    expect(error).toMatchObject({ code: "image_prefetch_failed", type: "invalid_request_error" });
    expect(error.message).not.toMatch(/synthetic-image|untrusted/);
    expect(imageFixture.fetch).toHaveBeenCalledTimes(fetches);
    expect(executor.openAgentHttp2Stream).not.toHaveBeenCalled();
    expect(body).toEqual(imageBody(urls));
  });

  it("does not issue external image requests before a required egress policy rejects the Run", async () => {
    const executor = new CursorExecutor();
    executor.openAgentHttp2Stream = vi.fn();
    const body = imageBody(["https://synthetic-image.test/unused.png"]);
    await prefetchRemoteImages(body, FORMATS.OPENAI, FORMATS.CURSOR, { required: true });
    const { response } = await executor.execute({ model: MODEL, body, credentials, stream: true, proxyOptions: { strictProxy: true } });
    expect((await response.json()).error.message).toMatch(/proxy/i);
    expect(imageFixture.fetch).not.toHaveBeenCalled();
    expect(executor.openAgentHttp2Stream).not.toHaveBeenCalled();
  });

  it("rechecks the attempt window if preparation outlives admission", async () => {
    const executor = new CursorExecutor();
    executor.openAgentHttp2Stream = vi.fn();
    const body = imageBody(["https://synthetic-image.test/example.png"]);
    let expired = false;
    imageFixture.fetch.mockImplementationOnce(async () => { expired = true; return inline([137, 80, 78, 71]); });
    await expect(executor.execute({ model: MODEL, body, credentials, stream: true, attemptBudget: { expired: () => expired } }))
      .rejects.toBeInstanceOf(AttemptWindowExpired);
    expect(executor.openAgentHttp2Stream).not.toHaveBeenCalled();
  });
});

describe("Cursor native HTTP/2 cancellation", () => {
  it("preserves cancellation during image preparation without sending inference", async () => {
    const fixture = await openLoopback(() => {});
    const controller = new AbortController();
    let started;
    const fetching = new Promise(resolve => { started = resolve; });
    imageFixture.fetch.mockImplementation(async (_url, { signal }) => {
      started();
      await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
      return null;
    });
    try {
      const pending = fixture.executor.execute({ model: MODEL, credentials, stream: false, signal: controller.signal,
        body: { messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://synthetic-image.test/a.png" } }] }] } });
      await fetching;
      controller.abort();
      const outcome = await observeSettlement(pending);
      expect(outcome.state).toBe("rejected");
      expect(outcome.reason).toMatchObject({ name: "AbortError" });
      expect(fixture.runs).toHaveLength(0);
    } finally {
      await fixture.close();
    }
  });

  it.each([false, true])("rejects an already-cancelled request without sending a Run frame (stream=%s)", async (stream) => {
    const fixture = await openLoopback((upstream) => {
      upstream.respond({ ":status": 200, "content-type": "application/connect+proto" });
      upstream.end(END_SUCCESS);
    });
    const controller = new AbortController();
    controller.abort();
    try {
      const outcome = await observeSettlement(execute(fixture.executor, controller.signal, stream));
      expect(outcome.state, "already-cancelled execution must reject promptly").toBe("rejected");
      expect(outcome.reason).toMatchObject({ name: "AbortError" });
      expect(fixture.runs, "an already-cancelled caller must never start inference").toHaveLength(0);
      expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    } finally {
      await fixture.close();
    }
  });

  it.each([false, true])("settles cancellation before headers and closes the owned HTTP/2 session (stream=%s)", async (stream) => {
    // Deliberately never send response headers, even after receiving the Run.
    const fixture = await openLoopback(() => {});
    const controller = new AbortController();
    const execution = execute(fixture.executor, controller.signal, stream);
    const outcomePromise = observeSettlement(execution);
    try {
      expect((await observeSettlement(fixture.firstRun)).state).toBe("fulfilled");
      controller.abort();
      const outcome = await outcomePromise;
      expect(outcome.state, "pre-header abort must not orphan executeAgent's pending header await").toBe("rejected");
      expect(outcome.reason).toMatchObject({ name: "AbortError" });
      expect((await observeSettlement(fixture.sessionClosed)).state, "cancellation must close the connection without fixture cleanup").toBe("fulfilled");
      expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    } finally {
      controller.abort();
      await fixture.close();
    }
  });

  it("rejects and releases the owned session when the peer closes before headers without an error", async () => {
    const fixture = await openLoopback((upstream) => upstream.close());
    const controller = new AbortController();
    try {
      const outcome = await observeSettlement(fixture.executor.executeAgent({ model: MODEL, body: { messages: [{ role: "user", content: "hi" }] }, credentials, signal: controller.signal, stream: false }));
      expect(outcome.state, "a clean pre-header close must settle the header promise").toBe("rejected");
      expect(outcome.reason.message).toMatch(/clos|end|EOF/i);
      expect((await observeSettlement(fixture.sessionClosed)).state).toBe("fulfilled");
      expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    } finally {
      controller.abort();
      await fixture.close();
    }
  });

  it.each([200, 429])("keeps an ordinary cancellation reason during a stalled HTTP %s body", async status => {
    let wrote;
    const writing = new Promise(resolve => { wrote = resolve; });
    const fixture = await openLoopback(upstream => {
      upstream.respond({ ":status": status, "content-type": status === 200 ? "application/connect+proto" : "application/json" });
      upstream.write(status === 200 ? AGENT_TEXT : '{"code":"resource_exhausted",');
      wrote();
    });
    const controller = new AbortController();
    try {
      const outcomePromise = observeSettlement(execute(fixture.executor, controller.signal, false));
      await writing;
      await new Promise(resolve => setImmediate(resolve));
      const reason = new Error("stopped after headers");
      controller.abort(reason);
      expect(await outcomePromise).toEqual({ state: "rejected", reason });
      expect((await observeSettlement(fixture.sessionClosed)).state).toBe("fulfilled");
      expect(fixture.runs).toHaveLength(1);
    } finally {
      controller.abort();
      await fixture.close();
    }
  });

  it.each(["reader", "caller"])("releases a paused HTTP/2 response on %s cancellation without waiting on another frame", async kind => {
    const fixture = await openLoopback(upstream => {
      upstream.respond({ ":status": 200, "content-type": "application/connect+proto" });
      upstream.write(AGENT_TEXT);
    });
    const controller = new AbortController();
    try {
      const { response } = await execute(fixture.executor, controller.signal, true);
      const reader = response.body.getReader();
      const first = await reader.read();
      expect(new TextDecoder().decode(first.value)).toContain('"content":"ok"');
      const reason = new Error("stop after content");
      if (kind === "reader") await reader.cancel(reason);
      else {
        controller.abort(reason);
        await expect(reader.read()).rejects.toBe(reason);
      }
      expect((await observeSettlement(fixture.sessionClosed)).state).toBe("fulfilled");
      expect(fixture.runs).toHaveLength(1);
      expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    } finally {
      controller.abort();
      await fixture.close();
    }
  });

  it("detaches caller cancellation after a completed native Run", async () => {
    const fixture = await openLoopback((upstream) => {
      upstream.respond({ ":status": 200, "content-type": "application/connect+proto" });
      upstream.end(Buffer.concat([AGENT_TEXT, END_SUCCESS]));
    });
    const controller = new AbortController();
    try {
      const outcome = await observeSettlement(execute(fixture.executor, controller.signal, false));
      expect(outcome.state).toBe("fulfilled");
      expect(outcome.value.response.status).toBe(200);
      expect(getEventListeners(controller.signal, "abort"), "completed requests must not retain their request controller on the caller signal").toHaveLength(0);
      expect((await observeSettlement(fixture.sessionClosed)).state).toBe("fulfilled");
    } finally {
      controller.abort();
      await fixture.close();
    }
  });
});
