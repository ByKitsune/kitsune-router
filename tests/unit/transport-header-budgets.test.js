import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const network = vi.hoisted(() => {
  vi.stubEnv("FETCH_CONNECT_TIMEOUT_MS", "150");
  vi.stubEnv("KITSUNE_ROUTER_STREAM_HEADERS_TIMEOUT_MS", "40");
  vi.stubEnv("KITSUNE_ROUTER_MINIMAX_CODE_HEADERS_TIMEOUT_MS", "250");
  vi.stubEnv("UPSTREAM_CONNECT_TIMEOUT_MS", "10");
  vi.stubEnv("STREAM_FIRST_CHUNK_TIMEOUT_MS", "20");
  return vi.fn();
});
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: network }));
import { BaseExecutor } from "../../open-sse/executors/base.js";
import { AntigravityExecutor } from "../../open-sse/executors/antigravity.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  network.mockReset();
});
afterEach(() => vi.useRealTimers());
afterAll(() => vi.unstubAllEnvs());

async function headers(executor, { stream, body, model = "fixture" }, delay) {
  executor.config = { ...executor.config, retry: { 502: 0 } };
  network.mockImplementationOnce((_url, { signal }) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(new Response("answer")), delay);
    signal.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  }));
  const pending = executor.execute({
    model, body, stream, credentials: { apiKey: "fixture", projectId: "fixture-project", accessToken: "fixture" },
  }).catch(error => ({ error }));
  await vi.advanceTimersByTimeAsync(delay + 500);
  const result = await pending;
  expect(network).toHaveBeenCalledOnce();
  return result;
}

describe("executor response-header budgets follow the upstream wire", () => {
  it.each([false, undefined])("does not shorten non-stream requests (wire stream=%s) for a streaming client", async stream => {
    const executor = new BaseExecutor("fixture", { baseUrl: "https://fixture.invalid/chat?next=:streamGenerateContent" });
    executor.transformRequest = () => stream === undefined ? {} : { stream };
    const result = await headers(executor, { body: { stream: true }, stream: true }, 100);
    expect(await result.response.text()).toBe("answer");
    expect(network.mock.calls[0][1].signal.aborted).toBe(false);
  });

  it("bounds forced streams even for a JSON client, without confusing the socket or first-body deadlines", async () => {
    const executor = new BaseExecutor("fixture", { baseUrl: "https://fixture.invalid/chat" });
    executor.transformRequest = () => ({ stream: true });
    const result = await headers(executor, { body: { stream: false }, stream: false }, 100);
    expect(result.error).toMatchObject({ code: "UND_ERR_HEADERS_TIMEOUT", message: "Upstream response headers timed out after 40 ms" });
    expect(network.mock.calls[0][1].upstreamHeadersTimeoutMs).toBe(40);
  });

  it("uses Google's streaming RPC even though the provider wire omits stream", async () => {
    const result = await headers(new DefaultExecutor("gemini"), {
      stream: true, body: { contents: [{ role: "user", parts: [{ text: "hi" }] }] },
    }, 100);
    expect(result.error?.code).toBe("UND_ERR_HEADERS_TIMEOUT");
    expect(network.mock.calls[0][0]).toContain(":streamGenerateContent?alt=sse");
  });

  it("does not shorten an Antigravity image's unary RPC to the client's streaming budget", async () => {
    const result = await headers(new AntigravityExecutor(), {
      model: "gemini-3-pro-image", stream: true, body: { contents: [{ role: "user", parts: [{ text: "hi" }] }] },
    }, 100);
    expect(network.mock.calls[0][0]).toMatch(/:generateContent$/);
    expect(await result.response.text()).toBe("answer");
  });

  it.each(["minimax", "minimax-cn"])("honors a longer MiniMax header wait without extending unrelated routes: %s", async provider => {
    const result = await headers(new DefaultExecutor(provider), {
      model: "MiniMax-M3", stream: true, body: { messages: [], stream: true },
    }, 200);
    expect(await result.response.text()).toBe("answer");
    expect(network.mock.calls[0][1].upstreamHeadersTimeoutMs).toBe(250);
  });

  it("honors the explicit provider deadline first", async () => {
    const result = await headers(new BaseExecutor("minimax", { baseUrl: "https://fixture.invalid/chat", timeoutMs: 70 }), {
      stream: true, body: { stream: true },
    }, 100);
    expect(result.error?.message).toContain("70 ms");
    expect(network.mock.calls[0][1].upstreamHeadersTimeoutMs).toBe(70);
  });

  it("ignores malformed and overflowing timer values instead of scheduling immediate expiry", async () => {
    vi.stubEnv("KITSUNE_ROUTER_STREAM_HEADERS_TIMEOUT_MS", "300seconds");
    vi.stubEnv("KITSUNE_ROUTER_MINIMAX_CODE_HEADERS_TIMEOUT_MS", "2147483648");
    vi.stubEnv("UPSTREAM_CONNECTIONS_PER_ORIGIN", "3");
    vi.stubEnv("KITSUNE_ROUTER_MAX_CONNECTING_PER_ORIGIN", "17");
    vi.resetModules();
    const config = await import("../../open-sse/config/runtimeConfig.js");
    expect(config.STREAM_HEADERS_TIMEOUT_MS).toBe(150);
    expect(config.MINIMAX_CODE_HEADERS_TIMEOUT_MS).toBeNull();
    expect(config.UPSTREAM_TRANSPORT_CONFIG.maxConnectingPerOrigin).toBe(3);
  });
});
