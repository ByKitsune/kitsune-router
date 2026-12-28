import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodexExecutor } from "../../open-sse/executors/codex.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { createErrorResult, parseUpstreamError } from "../../open-sse/utils/error.js";
import { retryVetoed } from "../../open-sse/config/accountTransport.js";
import { checkFallbackError, classifyAvailabilityError } from "../../open-sse/services/accountFallback.js";
import { convertResponsesStreamToJson } from "../../open-sse/transformer/streamToJsonConverter.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));

const model = "gpt-6.1-sol";
const now = 1_900_000_000_000;
const event = value => `data: ${JSON.stringify(value)}\r\n\r\n`;
const sse = (body, headers) => new Response(body, { headers: { "Content-Type": "text/event-stream", ...headers } });
const busy = { code: "server_is_overloaded", message: "Busy" };
const turn = { code: "turn_rate_limit_exceeded", type: "rate_limit_error", message: "Codex is at capacity, please try again later" };
const opening = { id: "resp_opening", status: "in_progress", output: [], usage: null };
const handshake = event({ type: "response.created", response: opening }) + event({ type: "response.in_progress", response: opening });
const encoder = new TextEncoder();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(now);
  proxyAwareFetch.mockReset().mockImplementation(async () => Response.json({ status: "completed" }));
});
afterEach(() => vi.useRealTimers());

async function send(response, options = {}) {
  const executor = new CodexExecutor();
  executor.config = { ...executor.config, retry: { 503: { attempts: 1, delayMs: 1 } } };
  proxyAwareFetch.mockResolvedValueOnce(response);
  return executor.execute({ model, body: { input: "Hello" }, stream: true, credentials: { accessToken: "fixture" }, ...options });
}

async function parse(response) {
  const { statusCode, message, resetsAtMs, ...diagnostics } = await parseUpstreamError(response, new CodexExecutor());
  return createErrorResult(statusCode, message, resetsAtMs, diagnostics);
}

describe("Codex admission versus exhausted allowance", () => {
  it.each([
    ["turn HTTP", () => Response.json({ error: turn }, { status: 429, headers: { "Retry-After": "214" } })],
    ["turn SSE", () => sse(event({ type: "error", error: { ...turn, headers: { "ReTrY-AfTeR-Ms": "214000" } } }))],
    ["overload HTTP", () => Response.json({ error: { ...busy, type: "service_unavailable_error" } }, { status: 429, headers: { "Retry-After": "214" } })],
    ["detail-only HTTP", () => Response.json({ detail: "Rate limit exceeded" }, { status: 429, headers: { "Retry-After": "214" } })],
    ["wrapped detail-only HTTP", () => Response.json({ body: { error: { detail: "Rate limit exceeded", headers: { "Retry-After": 214 } } } }, { status: 429 })],
  ])("returns temporary overload rather than a plan cooldown on %s", async (_name, upstream) => {
    const result = await parse((await send(upstream())).response);
    expect(result.status).toBe(503);
    expect(result.response.headers.get("retry-after")).toBe("214");
    expect(result.resetsAtMs).toBe(now + 214000);
    expect(classifyAvailabilityError(result.status, result.error, result.diagnostics).kind).toBe("capacity");
    const decision = checkFallbackError(result.status, { ...result.diagnostics, message: result.error });
    expect(decision.shouldFallback).toBe(true);
    expect(decision.newBackoffLevel).toBeUndefined();
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it.each([
    { code: "rate_limit_exceeded", detail: "Rate limit exceeded" },
    { detail: "Rate limit exceeded", resets_in_seconds: 86400 },
    { type: "usage_limit_reached", detail: "Rate limit exceeded" },
    { detail: "Rate limit exceeded for the week" },
  ])("does not infer a transient turn from conflicting or partial evidence: %j", async error => {
    const result = await parse(Response.json({ error }, { status: 429 }));
    expect(result.status).toBe(429);
  });

  it.each([429, 503])("keeps a typed request rejection out of the %s cooldown and retry paths", async status => {
    const error = { code: "invalid_parameter", param: "input", type: "invalid_request_error",
      message: "Invalid parameter: 'Codex is at capacity'", headers: { "Retry-After": "120" } };
    const result = await parse((await send(Response.json({ error }, { status }))).response);
    expect(result.status).toBe(400);
    expect(result.diagnostics).toMatchObject({ code: "invalid_parameter", param: "input" });
    expect(result.response.headers.has("retry-after")).toBe(false);
    expect(checkFallbackError(result.status, result.diagnostics)).toMatchObject({ shouldFallback: false, cooldownMs: 0 });
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("retains a wrapped quota deadline without discarding a 503 for a second POST", async () => {
    const { response } = await send(Response.json({ body: { error: {
      type: "usage_limit_reached", resets_in_seconds: 27000, message: "Usage limit reached",
    } } }, { status: 503 }));
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
    const result = await parse(response);
    expect(result.status).toBe(429);
    expect(result.diagnostics.code).toBe("usage_limit_reached");
    expect(result.response.headers.get("retry-after")).toBe("27000");
  });

  it.each(["HTTP", "SSE"])("keeps nested retry timing and safe correlation on %s, without exposing upstream headers", async transport => {
    const headers = { "x-request-id": "req_fixture", "Set-Cookie": "private-session", "x-private": "secret" };
    const body = { type: "error", error: { ...busy, headers: { "retry-after": "303", "Retry-After-Ms": "326000", "x-private": "other-secret" } } };
    const source = transport === "HTTP" ? Response.json(body, { status: 503, headers }) : sse(handshake + event(body), headers);
    const { response } = await send(source);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
    const result = await parse(response);
    expect(result.status).toBe(503);
    expect(result.response.headers.get("retry-after")).toBe("326");
    expect(result.diagnostics.request_id).toBe("req_fixture");
    expect(result.response.headers.has("x-private")).toBe(false);
    expect(result.response.headers.has("set-cookie")).toBe(false);
    expect(await result.response.text()).not.toMatch(/secret|private-session/);
  });

  it.each([
    { retryable: false }, { isRetryable: false }, { noReplay: true }, { should_retry: false },
    { headers: { "X-Should-Retry": "true, false" } }, { headers: { "x-retry-metadata": "NO_MORE_RETRY" } },
  ])("honors a terminal HTTP quota %j even when a long Retry-After is present", async veto => {
    const { response } = await send(Response.json({ error: { ...veto, type: "usage_limit_reached", resets_in_seconds: 80000 } },
      { status: 429, headers: { "Retry-After": "80000" } }));
    const result = await parse(response);
    expect(result.status).toBe(429);
    expect(result.diagnostics).toMatchObject({ code: "usage_limit_reached", noReplay: true });
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(result.response.headers.has("retry-after")).toBe(false);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it.each([
    { error: { ...busy, headers: { "x-retry-metadata": "NO_MORE_RETRY" } } },
    { body: { error: { ...busy, headers: { "x-should-retry": false } } } },
    { response: { id: "resp_maybe", status: "in_progress", output: [] }, error: busy },
    { id: "resp_maybe", object: "response", status: "in_progress", output: [], error: busy },
    { type: "response.web_search_call.in_progress", item_id: "search", error: busy },
    { body: { usage: { input_tokens: 19 }, error: busy } },
  ])("does not redial a vetoed or potentially incurred HTTP rejection: %j", async payload => {
    const { response } = await send(Response.json(payload, { status: 503 }));
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
    expect(retryVetoed(response)).toBe(true);
    expect(await response.json()).toEqual(payload);
  });
});

describe("Codex bounded SSE handoff", () => {
  it.each([true, false])("turns an observed handshake-only EOF into an explicit non-replayable failure (native: %s)", async native => {
    const { response } = await send(sse(handshake), native ? { sourceFormat: "openai-responses", clientWantsStream: true } : {});
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect((await response.json()).error.code).toBe("upstream_delivery_unconfirmed");
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it.each([
    { type: "response.output_text.delta", delta: "partial" },
    { type: "response.completed", response: { ...opening, status: "completed", usage: { input_tokens: 10, output_tokens: 1 } } },
  ])("leaves $type on the original response stream", async frame => {
    const wire = handshake + event(frame);
    const { response } = await send(sse(wire));
    expect(await response.text()).toBe(wire);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("keeps rate-limit telemetry distinct from a rejected or completed generation", async () => {
    const wire = event({ type: "codex.rate_limits", rate_limits: { allowed: false, limit_reached: true } }) +
      handshake + event({ type: "response.completed", response: { ...opening, status: "completed",
        output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] }] } });
    const { response } = await send(sse(wire));
    expect(await response.text()).toBe(wire);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("does not repeat an overload paired with a different generation", async () => {
    const wire = handshake + event({ type: "error", error: busy }) + event({ type: "response.failed",
      response: { id: "resp_other", status: "failed", error: busy } });
    const { response } = await send(sse(wire));
    expect(await response.text()).toBe(wire);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("carries a per-frame replay veto across queue handshakes and overload", async () => {
    const wire = handshake + ": keep-alive\r\n\r\n" + event({ type: "keepalive" }) +
      event({ type: "codex.response.metadata" }) + event({ type: "response.metadata", headers: { "X-Retry-Metadata": "NO_MORE_RETRY" } }) +
      event({ type: "error", error: { ...busy, headers: { "Retry-After": "315" } } });
    const { response } = await send(sse(wire));
    expect(response.status).toBe(503);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(response.headers.has("retry-after")).toBe(false);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("preserves an already-started paired usage receipt split mid-character across asynchronous reads", async () => {
    const error = { ...busy, message: "Overload, 已结束" };
    const usage = { input_tokens: 31, output_tokens: 4, total_tokens: 35 };
    const first = event({ type: "error", error });
    const last = encoder.encode(event({ type: "response.failed", response: { status: "failed", error, usage } }));
    const split = last.indexOf(0xe5) + 1;
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(first));
        controller.enqueue(last.slice(0, split));
      },
      async pull(controller) {
        await new Promise(resolve => setImmediate(resolve));
        controller.enqueue(last.slice(split));
        controller.close();
      },
    });
    const { response } = await send(sse(body));
    expect(response.status).toBe(200);
    expect(await convertResponsesStreamToJson(response.body)).toMatchObject({ status: "failed", usage, error });
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it.each([
    "unknown-field: content\r\n\r\n",
    event({ type: "response.output_text.delta", delta: "", part: { type: "output_text", text: "written" } }),
  ])("does not infer a replayable rejection past an unknown or active fragment", async prefix => {
    const wire = prefix + event({ type: "error", error: busy });
    const { response } = await send(sse(wire));
    expect(await response.text()).toBe(wire);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });
});
