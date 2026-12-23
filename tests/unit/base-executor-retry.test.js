// Locks BaseExecutor.execute retry/fallback behavior (docs 04 GAP #1, docs 11 §7).
import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock the network layer so we can script upstream responses.
const fetchMock = vi.fn();
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => fetchMock(...args),
}));

const { BaseExecutor } = await import("../../open-sse/executors/base.js");
const { AntigravityExecutor } = await import("../../open-sse/executors/antigravity.js");

function res(status) {
  return { status, headers: { get: () => "" } };
}

function makeExec(config) {
  const ex = new BaseExecutor("test", config);
  // make headers trivial; credentials empty
  return ex;
}

const creds = { apiKey: "k" };

beforeEach(() => fetchMock.mockReset());

describe("BaseExecutor.execute — retry by status (config-driven)", () => {
  it("returns an OpenCode retry deadline without replaying the request before it", async () => {
    const ex = new BaseExecutor("opencode-zen", { baseUrl: "https://x/api", retry: { 503: { attempts: 1, delayMs: 0 } } });
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503, headers: { "retry-after-ms": "", "retry-after": "60" } }));
    const out = await ex.execute({ model: "m", body: {}, stream: false, credentials: creds });
    expect(out.response.status).toBe(503);
    expect(out.response.headers.get("retry-after")).toBe("60");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries 502 `attempts` times then succeeds", async () => {
    const ex = makeExec({ baseUrl: "https://x/api", retry: { 502: { attempts: 3, delayMs: 0 } } });
    fetchMock
      .mockResolvedValueOnce(res(502))
      .mockResolvedValueOnce(res(502))
      .mockResolvedValueOnce(res(200));
    const out = await ex.execute({ model: "m", body: {}, stream: false, credentials: creds });
    expect(out.response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("stops after exhausting 502 attempts on a single url and throws", async () => {
    const ex = makeExec({ baseUrl: "https://x/api", retry: { 502: { attempts: 2, delayMs: 0 } } });
    fetchMock.mockResolvedValue(res(502));
    // single url: 1 initial + 2 retries = 3 calls, then returns the 502 response (no fallback url)
    const out = await ex.execute({ model: "m", body: {}, stream: false, credentials: creds });
    expect(out.response.status).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe("BaseExecutor.execute — baseUrls fallback", () => {
  it.each([
    { name: "long deadline", deadlines: ["37s"] },
    { name: "new short deadline after consuming the retry budget", deadlines: ["0.000001s", "1s"] },
  ])("defers Antigravity $name before dialing another origin with the same account", async ({ deadlines }) => {
    const ex = new AntigravityExecutor();
    ex.config = { ...ex.config, baseUrls: ["https://a.example.test", "https://b.example.test"], retry: { 429: { attempts: 1 } } };
    for (const retry_delay of deadlines) {
      fetchMock.mockResolvedValueOnce(Response.json({ error: { code: 429, status: "RESOURCE_EXHAUSTED", details: [
        { "@type": "type.googleapis.com/google.rpc.RetryInfo", retry_delay },
      ] } }, { status: 429 }));
    }
    const out = await ex.execute({ model: "gemini-3.1-pro", body: { request: { contents: [{ role: "user", parts: [{ text: "fixture" }] }] } },
      stream: false, credentials: { projectId: "synthetic-project", accessToken: "synthetic-token" } });
    expect(out.response.status).toBe(429);
    expect((await out.response.json()).error.details[0].retry_delay).toBe(deadlines.at(-1));
    expect(fetchMock).toHaveBeenCalledTimes(deadlines.length);
    expect(fetchMock.mock.calls.map(([url]) => new URL(url).origin)).toEqual(deadlines.map(() => "https://a.example.test"));
  });

  it("falls over to the next url on 429 (shouldRetry)", async () => {
    const ex = makeExec({ baseUrls: ["https://a/api", "https://b/api"], retry: { 429: { attempts: 0 } } });
    fetchMock
      .mockResolvedValueOnce(res(429)) // url[0] → fallback
      .mockResolvedValueOnce(res(200)); // url[1] ok
    const out = await ex.execute({ model: "m", body: {}, stream: false, credentials: creds });
    expect(out.response.status).toBe(200);
    expect(out.url).toBe("https://b/api");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("BaseExecutor.execute — network error retry/fallback", () => {
  it("maps network exception to 502 retry config", async () => {
    const ex = makeExec({ baseUrl: "https://x/api", retry: { 502: { attempts: 1, delayMs: 0 } } });
    fetchMock
      .mockImplementationOnce(async () => { throw new Error("ECONNRESET"); })
      .mockResolvedValueOnce(res(200));
    const out = await ex.execute({ model: "m", body: {}, stream: false, credentials: creds });
    expect(out.response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("throws when the only url fails with network error and no retries left", async () => {
    const ex = makeExec({ baseUrl: "https://x/api", retry: { 502: { attempts: 0 } } });
    // mockImplementationOnce (not persistent) avoids vitest flagging a reused rejection.
    fetchMock.mockImplementationOnce(async () => { throw new Error("boom"); });
    let thrown = null;
    try {
      await ex.execute({ model: "m", body: {}, stream: false, credentials: creds });
    } catch (e) {
      thrown = e;
    }
    expect(thrown?.message).toBe("boom");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("BaseExecutor.execute — computeRetryDelay hook veto", () => {
  it("only invokes computeRetryDelay when status has retry config", async () => {
    const ex = makeExec({ baseUrl: "https://x/api", retry: { 503: { attempts: 1, delayMs: 0 } } });
    ex.computeRetryDelay = vi.fn().mockResolvedValue(0);
    fetchMock.mockResolvedValueOnce(res(500));
    const out = await ex.execute({ model: "m", body: {}, stream: false, credentials: creds });
    expect(out.response.status).toBe(500);
    expect(ex.computeRetryDelay).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("hook returning false skips retry (uses fallback path)", async () => {
    const ex = makeExec({ baseUrl: "https://x/api", retry: { 429: { attempts: 5, delayMs: 0 } } });
    ex.computeRetryDelay = vi.fn().mockResolvedValue(false);
    fetchMock.mockResolvedValueOnce(res(429));
    const out = await ex.execute({ model: "m", body: {}, stream: false, credentials: creds });
    // hook vetoes retry → no fallback url → returns the 429 response as-is
    expect(out.response.status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("per-request retry overrides (#6203)", () => {
  it.each([
    { retry: false }, { retry: { 503: { attempts: 0 } } }, { maxWindowMs: 900 },
  ])("returns the original response before retry delays or URL fallback for %j", async policy => {
    const { getAttemptBudget } = await import("../../open-sse/services/attemptBudget.js");
    const attemptBudget = getAttemptBudget({ settings: { providerAttemptBudget: { test: policy } } }, "test", "m");
    const ex = makeExec({ baseUrls: ["https://first", "https://next"] });
    const response = new Response("original", { status: 503 });
    fetchMock.mockResolvedValueOnce(response).mockResolvedValueOnce(res(200));
    const out = await ex.execute({ model: "m", body: {}, credentials: creds, attemptBudget });
    expect(out.skipAccountRetry).toBe(true);
    expect(await out.response.text()).toBe("original");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([429, 503])("does not retry or change URLs after an explicit HTTP %i no-retry decision", async status => {
    const ex = makeExec({ baseUrls: ["https://first", "https://next"], retry: { [status]: { attempts: 1, delayMs: 0 } } });
    const response = new Response("terminal", { status, headers: { "x-should-retry": "false" } });
    fetchMock.mockResolvedValueOnce(response).mockResolvedValueOnce(res(200));
    const result = await ex.execute({ model: "m", body: {}, credentials: creds });
    expect(result.response).toBe(response);
    expect(await result.response.text()).toBe("terminal");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("does not enter transport when preparing the body consumed the window", async () => {
    const { getAttemptBudget, AttemptWindowExpired } = await import("../../open-sse/services/attemptBudget.js");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const attemptBudget = getAttemptBudget({ settings: { providerAttemptBudget: { test: { maxWindowMs: 10 } } } }, "test", "m");
      const ex = makeExec({ baseUrls: ["https://first", "https://next"] });
      const body = { toJSON() { vi.setSystemTime(Date.now() + 10); return { messages: [] }; } };
      fetchMock.mockResolvedValue(res(200));
      await expect(ex.execute({ model: "m", body, credentials: creds, attemptBudget })).rejects.toBeInstanceOf(AttemptWindowExpired);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("does not leak a disabled retry setting into a shared executor", async () => {
    const { getAttemptBudget } = await import("../../open-sse/services/attemptBudget.js");
    const attemptBudget = getAttemptBudget({ settings: { providerAttemptBudget: { test: { retry: false } } } }, "test", "m");
    const ex = makeExec({ baseUrl: "https://first", retry: { 502: { attempts: 1, delayMs: 0 } } });
    fetchMock.mockRejectedValueOnce(Error("offline")).mockResolvedValueOnce(res(502)).mockResolvedValueOnce(res(200));
    const args = { model: "m", body: {}, credentials: creds };
    await expect(ex.execute({ ...args, attemptBudget })).rejects.toThrow("offline");
    expect((await ex.execute(args)).response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
