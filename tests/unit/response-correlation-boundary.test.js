import { describe, expect, it, vi } from "vitest";
import { correlateResponse } from "@/sse/utils/requestCorrelation.js";
import { FORMATS } from "open-sse/translator/formats.js";

const privateHeaders = {
  connection: "X-Hop, keep-alive, x-transient",
  "x-hop": "hop-canary", "X-Transient": "private-canary", "Keep-Alive": "timeout=10",
  "set-cookie": "session=private-canary", "transfer-encoding": "chunked", upgrade: "websocket",
  "x-api_key": "key-canary", authorization: "Bearer token-canary",
  "x-request-id": "external-id", "x-trace-flag": "kept",
};

describe("final inference response metadata", () => {
  it.each([[400, "INVALID_ARGUMENT"], [401, "UNAUTHENTICATED"], [429, "RESOURCE_EXHAUSTED"], [502, "UNAVAILABLE"]])(
    "uses the Gemini RPC contract only after routing is complete for HTTP %i", async (status, expected) => {
      const response = await correlateResponse(Response.json({ error: { code: "provider_error", message: "Failure",
        debug: "private-canary" } }, { status, headers: { "retry-after": "17", "x-should-retry": "false" } }), "server-1", FORMATS.GEMINI);
      expect(response.headers.get("retry-after")).toBe("17");
      expect(response.headers.get("x-should-retry")).toBe("false");
      expect(response.headers.get("x-request-id")).toBe("server-1");
      expect(await response.json()).toEqual({ error: { code: status, message: "Failure", status: expected, request_id: "server-1" } });
    },
  );

  it.each(["model_retired", "usage_acceptance_failed", "usage_accounting_uncertain"])(
    "preserves terminal router code %s for an admitted native call", async code => {
      const response = await correlateResponse(Response.json({ error: { code } }, {
        status: code === "model_retired" ? 410 : 503, headers: { "x-should-retry": "false" },
      }), "server-1", FORMATS.GEMINI);
      expect((await response.json()).error.code).toBe(code);
      expect(response.headers.get("x-should-retry")).toBe("false");
    },
  );

  it.each([FORMATS.OPENAI, FORMATS.CLAUDE, FORMATS.OPENAI_RESPONSES])("filters rewritten %s headers without dropping retry instructions", async format => {
    const original = Response.json([null, { error: {
      message: "Wait before retrying", type: "rate_limit_error", code: "rate_limit_exceeded", request_id: "provider-id",
    } }], { status: 429, headers: {
      ...privateHeaders, "Retry-After": "17", "X-Should-Retry": "false", "content-encoding": "gzip",
      "content-length": "610", ETag: "private-canary", "content-range": "bytes 1-10/1000",
      "anthropic-ratelimit-input-tokens-remaining": "50",
    } });
    const result = await correlateResponse(original, "server-id", format);
    expect(result.status).toBe(429);
    expect(Object.fromEntries(result.headers)).toMatchObject({
      "x-request-id": "server-id", "retry-after": "17", "x-should-retry": "false", "x-trace-flag": "kept",
      "content-type": "application/json", "anthropic-ratelimit-input-tokens-remaining": "50",
    });
    for (const name of ["x-hop", "x-transient", "keep-alive", "connection", "transfer-encoding", "set-cookie", "upgrade",
      "x-api_key", "authorization", "content-length", "content-encoding", "content-range", "etag"]) expect(result.headers.has(name)).toBe(false);
    expect((await result.json()).error).toMatchObject({ code: "rate_limit_exceeded", request_id: "server-id", upstream_request_id: "provider-id" });
  });

  it("does not tee or consume a live success while stripping connection-nominated metadata", async () => {
    const pull = vi.fn(controller => { controller.enqueue(new TextEncoder().encode("data: ok\n\n")); controller.close(); });
    const source = new Response(new ReadableStream({ pull }, { highWaterMark: 0 }), { headers: { ...privateHeaders, "content-type": "text/event-stream" } });
    const response = await correlateResponse(source, "req-live");
    expect(pull).not.toHaveBeenCalled();
    expect(response.headers.get("x-request-id")).toBe("req-live");
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(JSON.stringify(Object.fromEntries(response.headers))).not.toContain("canary");
    expect(await response.text()).toBe("data: ok\n\n");
  });

  it.each(["messages.0.content.2.image_url", "input.1.output.0.source.url", "request.contents.0.parts.2.functionResponse.response.output.0.file_data.file_uri"])(
    "retains safe image location %s but not an upstream diagnostic or credential", async param => {
      const failure = value => correlateResponse(Response.json({ error: { code: "image_prefetch_failed", message: "private-canary", param: value } }, { status: 400 }));
      const error = (await (await failure(param)).json()).error;
      expect(error.param).toBe(param);
      expect(error.message).not.toContain("private-canary");
      expect((await (await failure(`${param}.token`)).json()).error).not.toHaveProperty("param");
    },
  );

  it("cancels oversized error bodies without surfacing a truncated prefix", async () => {
    const cancel = vi.fn();
    const source = new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode('{"error":{"message":"canary' + "x".repeat(65536)));
    }, cancel }), { status: 502 });
    const result = await correlateResponse(source, "req-oversize");
    expect(cancel).toHaveBeenCalledOnce();
    expect(result.status).toBe(502);
    const payload = await result.json();
    expect(payload.error.request_id).toBe("req-oversize");
    expect(JSON.stringify(payload)).not.toContain("canary");
  });
});
