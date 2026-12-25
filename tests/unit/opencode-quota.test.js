import { afterEach, describe, expect, it, vi } from "vitest";
import { createErrorResult, parseUpstreamError } from "../../open-sse/utils/error.js";
import { OPENCODE_QUOTA } from "../../open-sse/utils/opencodeQuota.js";
import { extractResponseError } from "../../open-sse/translator/concerns/responseError.js";

const now = Date.parse("2026-11-18T02:00:00Z");
const free = { type: "error", error: { type: "FreeUsageLimitError", message: "Rate limit exceeded. Please try again later." } };
const parse = (provider, body, headers = {}, status = 429) => parseUpstreamError(
  new Response(JSON.stringify(body), { status, headers }), { provider },
);

afterEach(() => vi.restoreAllMocks());

describe("OpenCode upstream rate limits and quota", () => {
  it.each(["", "-1", "1e6", "2000junk", "99999999999999999999999"])("uses Retry-After if retry-after-ms is invalid (%j)", async (invalid) => {
    vi.spyOn(Date, "now").mockReturnValue(now);
    const result = await parse("opencode", free, { "retry-after-ms": invalid, "retry-after": "60" });
    expect(result).toMatchObject({ statusCode: 429, code: "free_usage_limit", resetsAtMs: now + 60_000 });
    const { response } = createErrorResult(result.statusCode, result.message, result.resetsAtMs, result);
    expect(response.headers.get("Retry-After")).toBe("60");
    expect((await response.json()).error).toMatchObject({ type: "rate_limit_error", code: "free_usage_limit" });
  });

  it("keeps a valid milliseconds delay and supports a standard HTTP date", async () => {
    vi.spyOn(Date, "now").mockReturnValue(now);
    const retryDate = new Date(now + 30_000).toUTCString();
    expect(await parse("opencode", free, { "retry-after-ms": "1500", "retry-after": retryDate })).toHaveProperty("resetsAtMs", now + 1500);
    expect(await parse("opencode", free, { "retry-after": retryDate })).toHaveProperty("resetsAtMs", now + 30_000);
  });

  it("retains distinct plan and model budget refusals without inventing a reset", async () => {
    const plan = await parse("opencode-go", { error: { type: "GoUsageLimitError" }, metadata: { limitName: "5 hour" } });
    expect(plan).toMatchObject({ code: "plan_usage_limit", resetsAtMs: null });
    expect(plan.message).toContain("5-hour plan");
    expect(createErrorResult(plan.statusCode, plan.message, plan.resetsAtMs, plan).response.headers.get("Retry-After")).toBeNull();
    const modelBudget = await parse("opencode-zen", { error: { type: "BudgetLimitError" }, metadata: { coverage: "models" } });
    expect(modelBudget).toMatchObject({ code: "model_budget_limit", resetsAtMs: null });
  });

  it("accepts the authenticated Google protocol's structured workspace budget deadline", async () => {
    vi.spyOn(Date, "now").mockReturnValue(now);
    const reset = "2026-12-01T00:00:00.000Z";
    const detail = {
      "@type": "type.googleapis.com/google.rpc.ErrorInfo",
      domain: "opencode.ai",
      reason: "BudgetLimitError",
      metadata: { coverage: "all", resetsAt: reset },
    };
    const payload = { error: { code: 429, status: "RESOURCE_EXHAUSTED", details: [detail] } };
    expect(await parse("opencode-zen", payload)).toMatchObject({ code: "workspace_budget_limit", resetsAtMs: Date.parse(reset) });
    detail.domain = "different.example";
    expect(await parse("opencode-zen", payload)).not.toHaveProperty("code", "workspace_budget_limit");
  });

  it("recognises OpenAI-shaped, bare-text, and subscribe-wording free-limit refusals without inventing a reset", async () => {
    vi.spyOn(Date, "now").mockReturnValue(now);
    const openAiShape = await parse("opencode", { error: { message: "Free usage limit reached. Wait for the allowance to reset or choose another provider.", type: "rate_limit_error", code: null } });
    expect(openAiShape).toMatchObject({ statusCode: 429, code: "free_usage_limit", resetsAtMs: null });
    expect(openAiShape.message).toContain("No reset time was provided");
    expect(createErrorResult(openAiShape.statusCode, openAiShape.message, openAiShape.resetsAtMs, openAiShape).response.headers.get("Retry-After")).toBeNull();

    const bareText = await parseUpstreamError(
      new Response("Free usage limit reached. Wait for the allowance to reset or choose another provider.", { status: 429, headers: { "retry-after-ms": "60000" } }),
      { provider: "opencode" },
    );
    expect(bareText).toMatchObject({ statusCode: 429, code: "free_usage_limit", resetsAtMs: now + 60_000 });
    expect(bareText.message).not.toContain("No reset time was provided");

    const subscribe = await parse("opencode-zen", { error: { message: "Free usage limit reached. Subscribe to OpenCode Go to keep going: https://opencode.ai/go", type: "rate_limit_error" } }, { "retry-after": "60" });
    expect(subscribe).toMatchObject({ code: "free_usage_limit", resetsAtMs: now + 60_000 });

    const generic = await parse("opencode", { error: { message: "Rate limit exceeded. Please try again later.", type: "rate_limit_error" } });
    expect(generic.code).toBeUndefined();
    expect(await parse("openai", { error: { message: "Free usage limit reached. Wait for the allowance to reset or choose another provider.", type: "rate_limit_error", code: null } }))
      .not.toHaveProperty("code", "free_usage_limit");
  });

  it.each([
    { type: "rate_limit_error", message: "Too many requests for 'FreeUsageLimitError'" },
    { type: "NotFreeUsageLimitError", message: "Busy" },
    { type: "rate_limit_error", code: "model_overloaded", message: "Free usage limit reached." },
    { type: "invalid_request_error", param: "messages", message: "Free usage limit reached." },
  ])("does not turn a quoted token or a different typed failure into a shared Free cooldown: %j", async error => {
    expect(await parse("opencode", { error })).not.toHaveProperty("code", "free_usage_limit");
  });

  it("prioritizes the provider quota type over generic text and handles a nested OpenAI code", async () => {
    const plan = { error: { type: "GoUsageLimitError", message: "Free usage limit reached." } };
    expect(await parse("opencode-go", plan)).toMatchObject({ code: "plan_usage_limit" });
    const upstream = { error: { type: "rate_limit_error", code: "FreeUsageLimitError", message: "Try later." } };
    expect(await parse("opencode", upstream)).toMatchObject({ code: "free_usage_limit", resetsAtMs: null });
  });

  it("does not use a diagnostic prefix of a larger accounting response as quota evidence", async () => {
    const response = new Response(JSON.stringify(free) + " ".repeat(9000) + "invalid", { status: 429 });
    expect(await parseUpstreamError(response, { provider: "opencode" }, () => {})).not.toHaveProperty("code", "free_usage_limit");
  });

  it.each([
    { message: "Free usage limit reached. Please try again in 35 seconds." },
    { error: "Free usage limit reached. Please try again in 35 seconds." },
    { error: { type: "FreeUsageLimitError", message: "Please retry after 35s." } },
  ])("recognizes complete quota wording and retains its reset before sanitization: %j", async body => {
    vi.spyOn(Date, "now").mockReturnValue(now);
    const parsed = await parse("opencode", body);
    expect(parsed[OPENCODE_QUOTA]).toBe("free_usage_limit");
    expect(parsed.resetsAtMs).toBe(now + 35_000);
  });

  it("separates a commercial-model suggestion from the shared Free deadline", async () => {
    const quota = await parse("opencode", { error: { type: "FreeLimitGoActiveError", message: "private" } });
    expect(quota).toMatchObject({ code: "free_limit_go_active", noReplay: true, requestScoped: true });
    expect(quota.message).not.toContain("private");
    expect(quota[OPENCODE_QUOTA]).not.toBe("free_usage_limit");
  });

  it("ignores an epoch mistaken for a relative retry interval, using valid alternatives", async () => {
    vi.spyOn(Date, "now").mockReturnValue(now);
    const headers = { "retry-after-ms": String(now + 15_000), "retry-after": "120" };
    expect((await parse("opencode", free, headers)).resetsAtMs).toBe(now + 120_000);
    const invalid = { "retry-after": String(now / 1000) };
    expect((await parse("opencode", free, invalid)).resetsAtMs).toBeNull();
    expect((await parse("opencode", { ...free, metadata: { resetsAt: new Date(now + 80_000).toISOString() } }, invalid)).resetsAtMs)
      .toBe(now + 80_000);
  });

  it("requires verified evidence before a shared quota write, even if an upstream copies the public code", async () => {
    const result = await parse("opencode", { error: {
      type: "invalid_request_error", param: "messages", code: "free_usage_limit", message: "Invalid value for 'FreeUsageLimitError'.",
    } });
    expect(result[OPENCODE_QUOTA]).toBeUndefined();
    expect(result.code).not.toBe("free_usage_limit");
  });

  it.each([
    [429, { error: { type: "rate_limit_error", message: "Rate limit exceeded. Retry after 99999999s." } }, {}],
    [503, { error: { message: "Upstream unavailable" } }, { "Retry-After": "99999999" }],
    [429, { error: { type: "invalid_request_error", param: "messages", message: "Invalid messages: retry after 7200s" } }, {}],
  ])("does not restore rejected deadlines in the public HTTP %s response (case %#)", async (status, body, headers) => {
    vi.spyOn(Date, "now").mockReturnValue(now);
    const result = await parse("opencode-go", body, headers, status);
    expect(result.resetsAtMs).toBeNull();
    const final = createErrorResult(result.statusCode, result.message, result.resetsAtMs, result);
    expect(final.resetsAtMs).toBeNull();
    expect(final.response.headers.has("retry-after")).toBe(false);
  });

  it.each([
    ["opencode", "FreeUsageLimitError", "free_usage_limit"],
    ["opencode-go", "GoUsageLimitError", "plan_usage_limit"],
    ["opencode-zen", "BudgetLimitError", "workspace_budget_limit"],
  ])("preserves %s typed HTTP and embedded quota failures (%s)", async (provider, type, code) => {
    vi.spyOn(Date, "now").mockReturnValue(now);
    const metadata = { resetsAt: new Date(now + 47_000).toISOString(), private_message: "secret" };
    const data = { type: "error", error: { type, message: "private" }, metadata };
    const wrapped = await parse(provider, data, {}, 503);
    expect(wrapped).toMatchObject({ statusCode: 429, code, resetsAtMs: now + 47_000 });
    for (const event of [data, { type: "response.failed", response: { status: "failed", error: data.error }, metadata }]) {
      const result = extractResponseError(event, provider);
      expect(result).toMatchObject({ status: 429, error: { type: "rate_limit_error", noReplay: true, code }, resetsAtMs: now + 47_000 });
      expect(result.error[OPENCODE_QUOTA]).toBe(code);
      expect(JSON.stringify(result)).not.toMatch(/secret|private/);
      expect(extractResponseError(event, "openai").error[OPENCODE_QUOTA]).toBeUndefined();
    }
  });

  it("ignores echoed Responses metadata for reset and budget scope, including on a real failure", () => {
    vi.spyOn(Date, "now").mockReturnValue(now);
    const metadata = { coverage: "models", resetsAt: new Date(now + 24 * 60 * 60 * 1000).toISOString() };
    const response = { object: "response", status: "failed", metadata, error: { type: "BudgetLimitError" } };
    for (const frame of [response, { type: "response.failed", response }]) {
      const failure = extractResponseError(frame, "opencode-zen");
      expect(failure).toMatchObject({ status: 429, resetsAtMs: null, error: { code: "workspace_budget_limit" } });
    }
    response.error = { type: "FreeUsageLimitError", metadata: { resetsAt: new Date(now + 1500).toISOString() } };
    expect(extractResponseError({ type: "response.failed", response }, "opencode").resetsAtMs).toBe(now + 1500);
  });

  it("treats generic 429s as throttles, and scopes quota types to the OpenCode transports", async () => {
    vi.spyOn(Date, "now").mockReturnValue(now);
    const throttle = await parse("opencode-zen", { error: { type: "server_error", message: "Upstream rate limit exceeded." } }, { "retry-after-ms": "3000" });
    expect(throttle).toMatchObject({ type: "server_error", resetsAtMs: now + 3000 });
    expect(throttle.code).toBeUndefined();
    expect(await parse("openai", free)).not.toHaveProperty("code", "free_usage_limit");
    expect(await parse("opencode-zen", { error: { type: "CreditLimitExceeded" } }, {}, 402)).toMatchObject({ code: "insufficient_credits" });
  });
});
