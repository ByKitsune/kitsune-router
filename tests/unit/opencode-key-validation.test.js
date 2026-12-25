import { describe, expect, it, vi } from "vitest";
import { validateOpenCodeKey } from "../../open-sse/services/opencodeValidation.js";
import { MODEL_CATALOG_MAX_BYTES } from "../../open-sse/config/modelCatalog.js";

const key = "synthetic-private-key";
const meter = { status: "ok", percent: 12, resetsAt: "2027-02-01T00:00:00Z" };
const usage = { rolling: meter, weekly: meter, monthly: meter };
const model = { id: "example", name: "Example", type: "chat" };
const zen = { id: "opencode", name: "Workspace", models: { example: model } };

describe.each(["opencode-go", "opencode-zen"])("%s key validation", provider => {
  const valid = provider === "opencode-go" ? { usage } : { opencode: zen };
  it.each([302, 400, 401, 403, 429, 500])("rejects HTTP %i without replay or leaking details", async status => {
    const cancel = vi.fn();
    const fetch = vi.fn(async () => new Response(new ReadableStream({ cancel }), {
      status, headers: { location: "https://example.invalid/", "content-type": "application/json" },
    }));
    const result = await validateOpenCodeKey(provider, key, fetch);
    expect(result.valid).toBe(false);
    expect(result.error).not.toContain(key);
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][1]).toMatchObject({
      method: "GET", redirect: "error", cache: "no-store", signal: expect.any(AbortSignal),
    });
  });

  it("rejects incomplete, malformed, public, oversized and error-bearing successes", async () => {
    const json = { headers: { "content-type": "application/json" } };
    const limit = provider === "opencode-go" ? 16 * 1024 : MODEL_CATALOG_MAX_BYTES;
    for (const response of [
      new Response(null, { status: 204 }), Response.json(valid, { status: 206 }),
      new Response(JSON.stringify(valid), { headers: { "content-type": "text/html" } }),
      new Response('{"incomplete":', json), new Response(Uint8Array.of(0xff), json),
      Response.json({ object: "list", data: [model] }), Response.json({ ...valid, error: { message: key } }),
      Response.json({ ...valid, padding: " ".repeat(limit) }),
    ]) {
      const result = await validateOpenCodeKey(provider, key, async () => response);
      expect(result.valid).toBe(false);
      expect(result.error).not.toContain(key);
    }
  });

  it("cancels a stalled response body without waiting for upstream cleanup", async () => {
    const controller = new AbortController();
    const cancel = vi.fn(() => new Promise(() => {}));
    const response = new Response(new ReadableStream({
      pull() { if (response.body.locked) controller.abort(new Error(key)); },
      cancel,
    }, { highWaterMark: 0 }), { headers: { "content-type": "application/json" } });
    const result = await validateOpenCodeKey(provider, key, async () => response, { signal: controller.signal });
    expect(result).toMatchObject({ valid: false, inconclusive: true, error: expect.stringContaining("cancelled") });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("fails closed on cancellation and sanitizes transport exceptions", async () => {
    const fetch = vi.fn(async () => { throw new Error(key); });
    expect((await validateOpenCodeKey(provider, key, fetch, { signal: AbortSignal.abort() })).valid).toBe(false);
    expect((await validateOpenCodeKey(provider, "bad\r\nkey", fetch)).valid).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    const result = await validateOpenCodeKey(provider, key, fetch);
    expect(result.valid).toBe(false);
    expect(result.error).not.toContain(key);
    expect(fetch).toHaveBeenCalledOnce();
  });
});

it("requires complete Go meters and separates spent quota from credential validity", async () => {
  for (const weekly of [undefined, null, { ...meter, status: "unknown" }, { ...meter, percent: 101 },
    { ...meter, percent: 0.5 }, { ...meter, resetsAt: "2027-02-30T00:00:00Z" }]) {
    const result = await validateOpenCodeKey("opencode-go", key, async () => Response.json({ usage: { ...usage, weekly } }));
    expect(result.valid).toBe(false);
  }
  for (const name of Object.keys(usage)) {
    const result = await validateOpenCodeKey("opencode-go", key, async () => Response.json({
      usage: { ...usage, [name]: { ...meter, status: "rate-limited", percent: 100 } },
    }));
    expect(result).toEqual({ valid: true, error: null, code: "plan_usage_limit" });
  }
});

it("verifies Console read access even when no Zen models are accessible", async () => {
  for (const payload of [
    { "opencode-go": { ...zen, id: "opencode-go" } }, { opencode: { ...zen, models: {} } },
    { "console-example": { ...zen, id: "console-example" } },
  ]) {
    expect(await validateOpenCodeKey("opencode-zen", key, async () => Response.json(payload)))
      .toEqual({ valid: true, error: null, code: "no_accessible_models" });
  }
});

it("requires a documented provider map with matching provider and model IDs", async () => {
  for (const payload of [
    {}, { opencode: { ...zen, id: "other" } }, { opencode: { ...zen, models: [model] } },
    { opencode: { ...zen, models: { other: model } } }, { opencode: { ...zen, models: { example: {} } } },
  ]) {
    expect((await validateOpenCodeKey("opencode-zen", key, async () => Response.json(payload))).valid).toBe(false);
  }
});
