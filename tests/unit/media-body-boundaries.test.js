import { afterEach, expect, it, vi } from "vitest";
import { readMediaBody } from "open-sse/utils/mediaBody.js";
import openRouterTts from "open-sse/handlers/ttsProviders/openrouter.js";

afterEach(() => vi.useRealTimers());

it("bounds fragmented media wire bytes and cancels without waiting for cleanup", async () => {
  const cancel = vi.fn(() => new Promise(() => {}));
  const response = new Response(new ReadableStream({ start(body) {
    body.enqueue(Uint8Array.of(1, 2));
    body.enqueue(Uint8Array.of(3, 4));
  }, cancel }));
  await expect(readMediaBody(response, { maxBytes: 3, timeoutMs: 1000 })).rejects.toMatchObject({ code: "media_body_too_large" });
  expect(cancel).toHaveBeenCalledOnce();
  expect(response.body.locked).toBe(false);
});

it("times out the stalled body after response headers", async () => {
  vi.useFakeTimers();
  const cancel = vi.fn(() => new Promise(() => {}));
  const response = new Response(new ReadableStream({ cancel }));
  const result = expect(readMediaBody(response, { maxBytes: 100, timeoutMs: 25 })).rejects.toMatchObject({ code: "media_body_timeout" });
  await vi.advanceTimersByTimeAsync(25);
  await result;
  expect(cancel).toHaveBeenCalledOnce();
  expect(response.body.locked).toBe(false);
});

it("keeps a failed upstream reader distinct from caller cancellation", async () => {
  const response = new Response(new ReadableStream({ pull(controller) {
    controller.error(new Error("Private transport diagnostic"));
  } }));
  await expect(readMediaBody(response, { maxBytes: 100, timeoutMs: 1000 })).rejects.toMatchObject({
    code: "media_body_unreadable", message: "Media body ended unexpectedly",
  });
  expect(response.body.locked).toBe(false);
});

function audioFrame(encoded) {
  return `data: ${JSON.stringify({ choices: [{ delta: { audio: { data: encoded } } }] })}\r\n\r\n`;
}

it("joins independently padded audio chunks in wire order", async () => {
  const wire = audioFrame("AQ==") + audioFrame("AgM=") + "data: [DONE]\r\n\r\n";
  const result = await openRouterTts.synthesize("Fixture audio", "alloy", { apiKey: "fixture" }, "json", {
    fetch: async () => new Response(wire),
  });
  expect(Buffer.from(result.base64, "base64")).toEqual(Buffer.from([1, 2, 3]));
  expect(result.format).toBe("wav");
});

it("rejects truncated audio SSE after partial audio", async () => {
  await expect(openRouterTts.synthesize("Fixture audio", "alloy", { apiKey: "fixture" }, "json", {
    fetch: async () => new Response(audioFrame("AQ==")),
  })).rejects.toMatchObject({ code: "invalid_media_body" });
});
