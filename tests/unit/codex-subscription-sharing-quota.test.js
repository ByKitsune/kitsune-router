import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(), appendRequestLog: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {}), saveRequestDetail: vi.fn(async () => {}),
}));

import { CODEX_SUBSCRIPTION_SHARING_QUOTA_CODE } from "../../open-sse/config/errorConfig.js";
import { BaseExecutor } from "../../open-sse/executors/base.js";
import { CodexExecutor } from "../../open-sse/executors/codex.js";
import { classifyAvailabilityError } from "../../open-sse/services/accountFallback.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { extractResponseError } from "../../open-sse/translator/concerns/responseError.js";
import { createSSEStream } from "../../open-sse/utils/stream.js";

const quotaError = {
  type: "invalid_request_error",
  code: CODEX_SUBSCRIPTION_SHARING_QUOTA_CODE,
  message: "The ChatGPT user has reached their Subscription Sharing usage limit.",
};
const frame = data => `data: ${JSON.stringify(data)}\n\n`;
const fault = frame({ type: "error", error: quotaError });

afterEach(() => vi.restoreAllMocks());

describe("Codex Subscription Sharing quota", () => {
  it("returns a typed 429 and preserves Retry-After for a definitive pre-output SSE error", async () => {
    const upstream = vi.spyOn(BaseExecutor.prototype, "execute").mockResolvedValue({
      response: new Response(fault, { headers: { "Content-Type": "text/event-stream", "Retry-After": "90" } }),
    });
    const result = await new CodexExecutor().execute({ body: { input: [] }, sourceFormat: FORMATS.OPENAI });
    expect(result.response.status).toBe(429);
    expect(result.response.headers.get("retry-after")).toBe("90");
    expect(await result.response.json()).toEqual({ error: { ...quotaError, type: "rate_limit_error" } });
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it("records late quota failures without replaying emitted Responses output", async () => {
    const complete = vi.fn();
    const stream = createSSEStream({
      provider: "codex", targetFormat: FORMATS.OPENAI_RESPONSES, sourceFormat: FORMATS.OPENAI_RESPONSES,
      onStreamComplete: complete,
    });
    const prefix = frame({ type: "response.output_text.delta", delta: "partial" });
    const body = new Response(prefix + fault).body.pipeThrough(stream);
    const wire = await new Response(body).text();
    expect(wire).toContain("partial");
    expect(wire).toContain(CODEX_SUBSCRIPTION_SHARING_QUOTA_CODE);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete.mock.calls[0][3]).toMatchObject({ failed: true, status: 429 });
  });

  it("keeps a code string quoted in an unrelated validation failure request-scoped", () => {
    const invalidInput = {
      type: "invalid_request_error", code: "invalid_value",
      message: `Invalid value '${CODEX_SUBSCRIPTION_SHARING_QUOTA_CODE}'`,
    };
    expect(extractResponseError({ type: "error", error: invalidInput }).status).toBe(400);
    expect(classifyAvailabilityError(400, invalidInput)).toEqual({ statusCode: 400, kind: null });
    expect(classifyAvailabilityError(400, quotaError)).toMatchObject({ statusCode: 429, kind: "quota" });
  });
});
