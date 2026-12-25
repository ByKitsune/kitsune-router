/**
 * Media keepalive response wrapper (decolua/9router#6032).
 *
 * Fast dispatches pass through untouched (status preserved). Slow ones get
 * an early 200 whose body is JSON whitespace padding followed by the final
 * JSON payload, so proxied hosts do not kill the request at ~100s.
 */
import { describe, expect, it } from "vitest";
import { withMediaKeepalive } from "../../src/sse/handlers/mediaKeepalive.js";

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "Content-Type": "application/json" },
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe("withMediaKeepalive", () => {
  it("passes fast-settling responses through untouched", async () => {
    const fast = jsonResponse({ created: 1 }, 202);
    const result = await withMediaKeepalive(Promise.resolve(fast), { headersDelayMs: 50, intervalMs: 10 });
    expect(result.status).toBe(202);
    expect(await result.json()).toEqual({ created: 1 });
  });

  it("rethrows fast-settling dispatch errors", async () => {
    await expect(withMediaKeepalive(Promise.reject(new Error("boom")), { headersDelayMs: 50 }))
      .rejects.toThrow("boom");
  });

  it("answers early with keepalive whitespace, then streams the final JSON", async () => {
    const slow = (async () => { await sleep(120); return jsonResponse({ data: [{ url: "https://example.invalid/img.png" }] }); })();
    const started = Date.now();
    const result = await withMediaKeepalive(slow, { headersDelayMs: 30, intervalMs: 15 });
    expect(Date.now() - started).toBeLessThan(110);
    expect(result.status).toBe(200);
    const text = await result.text();
    expect(text.startsWith(" ")).toBe(true);
    expect(JSON.parse(text)).toEqual({ data: [{ url: "https://example.invalid/img.png" }] });
  });

  it("streams a structured error body when a slow dispatch rejects", async () => {
    const slow = (async () => { await sleep(80); throw new Error("upstream exploded"); })();
    const result = await withMediaKeepalive(slow, { headersDelayMs: 20, intervalMs: 10 });
    const text = await result.text();
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect(text).not.toContain("upstream exploded");
    expect(JSON.parse(text).error).toMatchObject({
      message: "Upstream media generation failed", status: 502, type: "server_error", code: "upstream_unavailable",
    });
  });

  it("stops keepalive timers when the consumer cancels", async () => {
    const never = new Promise(() => {});
    const result = await withMediaKeepalive(never, { headersDelayMs: 10, intervalMs: 1000 });
    const reader = result.body.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    await reader.cancel();
    // No dangling interval keeps the process alive: cancel is synchronous
    // cleanup, and a second read settles immediately as done.
    expect((await reader.read()).done).toBe(true);
  });
});
