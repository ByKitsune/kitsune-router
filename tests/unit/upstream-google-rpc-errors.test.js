import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createErrorResult, parseUpstreamError, unavailableResponse } from "open-sse/utils/error.js";
import { AntigravityExecutor } from "open-sse/executors/antigravity.js";
import { DEFER_RETRY_TO_ROUTER } from "open-sse/executors/base.js";
import { assessGoogleEligibility, googlePolicyDenial } from "open-sse/services/googleEligibility.js";
import { checkFallbackError, extractResetsAtMs, needsOperatorReauth } from "open-sse/services/accountFallback.js";
import { extractResponseError, responseErrorToClient } from "open-sse/translator/concerns/responseError.js";
import { FORMATS } from "open-sse/translator/formats.js";
import { sanitizeErrorResponse } from "@/sse/utils/requestCorrelation.js";

const now = Date.parse("2026-12-20T11:00:00Z");
const executor = new AntigravityExecutor();
const info = (reason, metadata = {}) => ({ "@type": "type.googleapis.com/google.rpc.ErrorInfo",
  domain: "cloudcode-pa.googleapis.com", reason, metadata });
const retry = retry_delay => ({ "@type": "type.googleapis.com/google.rpc.RetryInfo", retry_delay });
const denial = (...details) => ({ code: 7, status: "PERMISSION_DENIED", message: "sensitive denial", details });
const batch = error => [{ candidates: [] }, { response: { error } }];
const failure = async (body, status, headers = {}) => {
  const source = new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });
  const observed = vi.fn();
  const parsed = await parseUpstreamError(source, executor, observed);
  const result = createErrorResult(parsed.statusCode, parsed.message, parsed.resetsAtMs, parsed);
  const response = await sanitizeErrorResponse(result.response, "fixture-request");
  const { error } = await response.json();
  return { parsed, error, response, accounting: observed.mock.calls[0] };
};

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now); });
afterEach(() => vi.useRealTimers());

describe("bounded Google RPC error envelopes", () => {
  it.each(["VALIDATION_REQUIRED", "TOS_VIOLATION", "SECURITY_POLICY_VIOLATED"])("stops a wrapped %s without exporting account or validation details", async reason => {
    const body = batch(denial(info(reason, { validation_url: "https://example.invalid/private", appeal_url: "https://example.invalid/?plt=private" })));
    const { parsed, error, response, accounting } = await failure(body, 403, { "retry-after": "45" });
    expect(googlePolicyDenial("antigravity", 403, body)).toMatchObject({ reason, shouldFallback: false });
    expect(assessGoogleEligibility({ provider: "gemini-cli", subscriptionInfo: body })).toMatchObject({ reason, eligible: false });
    expect(parsed).toMatchObject({ code: "upstream_account_policy_denied", statusCode: 403 });
    expect(response.status).toBe(403);
    expect(response.headers.get("retry-after")).toBeNull();
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(accounting[1]).toEqual({ complete: true, uncertain: false });
    expect(JSON.stringify([error, parsed, accounting])).not.toMatch(/sensitive|private|validation_url|appeal_url/);
    const streamed = extractResponseError({ data: body }, "gemini-cli");
    expect(streamed).toMatchObject({ status: 403, error: { code: "upstream_account_policy_denied" } });
    expect(JSON.stringify(responseErrorToClient(FORMATS.OPENAI_RESPONSES, streamed))).not.toMatch(/sensitive|private|details|noReplay/);
  });

  it.each(["UNSUPPORTED_CLIENT", "AI_POLICY_REQUIRED", "THIRD_PARTY_MODEL_ACCESS_RESTRICTED"])("keeps %s separate from account verification", async reason => {
    const body = batch(denial(info(reason)));
    const { error, response } = await failure(body, 403, { "retry-after": "45" });
    expect(error.code).toBe("upstream_request_blocked");
    expect(googlePolicyDenial("antigravity", 403, body)).toBeNull();
    expect(response.headers.get("retry-after")).toBeNull();
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(extractResponseError(body, "antigravity")).toMatchObject({ requestScoped: true, status: 403 });
    expect(extractResponseError(batch(denial(info(reason), info("TOS_VIOLATION"))), "antigravity").error.code)
      .toBe("upstream_account_policy_denied");
  });

  it.each([
    ["UNAUTHENTICATED", 16, 401], ["PERMISSION_DENIED", 7, 403], ["RESOURCE_EXHAUSTED", 8, 429],
    ["INVALID_ARGUMENT", 3, 400], ["UNAVAILABLE", 14, 503], ["DEADLINE_EXCEEDED", 4, 504],
  ])("retains %s from numeric, symbolic and wrapped in-band errors", (status, code, expected) => {
    for (const body of [{ status }, batch({ status }), batch({ code }), { data: { response: { data: { error: { code, status } } } } }]) {
      const parsed = extractResponseError(body, "vertex");
      expect(parsed.status).toBe(expected);
      expect(responseErrorToClient(FORMATS.GEMINI, parsed)).toMatchObject({ error: { status, code: expected } });
    }
  });

  it("does not search arbitrary input, candidate text, tool replies or native refusal metadata", () => {
    const error = denial(info("TOS_VIOLATION"));
    const body = [
      { candidates: [{ content: { parts: [{ functionResponse: { response: { error } } }, { text: JSON.stringify({ error }) }] } }] },
      { response: { status: "incomplete", incomplete_details: { reason: "content_filter" }, error } },
      { input: { error }, details: [{ error }] },
    ];
    expect(extractResponseError(body, "antigravity")).toBeNull();
    expect(googlePolicyDenial("antigravity", 403, body)).toBeNull();
    expect(extractResponseError(batch(error), "openai")).toBeNull();
    expect(extractResponseError({ type: "response.incomplete", response: { status: "incomplete", error } }, "codex")).toBeNull();
    expect(googlePolicyDenial("antigravity", 403, batch(denial({ ...info("VALIDATION_REQUIRED"), domain: "example.invalid" })))).toBeNull();
  });

  it("extracts a prefixed error summary without interpreting a quoted JSON example", async () => {
    const raw = `upstream error: ${JSON.stringify(batch({ code: 401, message: "Invalid credentials", debug: "private-value" }))}`;
    const { response, error } = await failure(raw, 401);
    expect(response.status).toBe(401);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(error.message).toBe("Invalid credentials");
    const nested = await failure({ error: { message: raw, request_id: "ya29.untrusted-token" } }, 401, { "x-request-id": "req_public" });
    expect(nested.error.message).toBe("Invalid credentials");
    expect(nested.error.upstream_request_id).toBe("req_public");
    expect(JSON.stringify(error)).not.toMatch(/private-value|\[\{|debug/);
    const quoted = { error: { message: `Rejected input: '${raw}'`, code: "invalid_parameter" } };
    expect((await failure(quoted, 400)).error.code).toBe("invalid_parameter");
  });

  it("recognizes only a complete Google token-count rejection as destination-specific overflow", async () => {
    const message = "The input token count (300000) exceeds the maximum number of tokens allowed (200000).";
    const body = batch({ code: 400, status: "INVALID_ARGUMENT", message });
    const { error, response } = await failure(body, 400, { "retry-after": "30" });
    expect(error).toMatchObject({ code: "context_length_exceeded", message: "Prompt is too long: 300000 input tokens exceed the maximum of 200000." });
    expect(response.headers.get("retry-after")).toBeNull();
    expect(checkFallbackError(400, error)).toEqual({ cooldownMs: 0, shouldFallback: false });
    expect(checkFallbackError(400, error, 0, response, "combo")).toEqual({ cooldownMs: 0, shouldFallback: true });
    for (const text of [`Invalid field: "${message}"`, `${message} debug: private`, message.replace("300000", "3")]) {
      const invalid = await failure(batch({ code: 400, status: "INVALID_ARGUMENT", message: text }), 400);
      expect(invalid.error.code).not.toBe("context_length_exceeded");
    }
  });
});

describe("Google error routing and billing evidence", () => {
  it.each(["QUOTA_EXHAUSTED", "QUOTA_PRODUCT_EXHAUSTED", "QUOTA_ENDPOINT_EXHAUSTED", "QUOTA_RECIPE_EXHAUSTED"])("does not silently retry %s without a deadline", async reason => {
    const body = batch({ code: 429, status: "UNAVAILABLE", details: [info(reason)] });
    const source = Response.json(body, { status: 429 });
    expect(await executor.computeRetryDelay(source, 1)).toBe(DEFER_RETRY_TO_ROUTER);
    const { parsed, response } = await failure(body, 429);
    expect(parsed.googleQuota).toBe(true);
    expect(response.headers.get("x-should-retry")).toBeNull();
    expect(response.headers.get("retry-after")).toBeNull();
    expect(checkFallbackError(429, parsed)).toMatchObject({ shouldFallback: true, newBackoffLevel: 1 });
    expect((await failure(batch({ code: 429, status: "UNAVAILABLE", message: `${reason} on model` }), 429)).parsed.googleQuota).toBe(true);
  });

  it.each(["quotaMetric", "quota_metric", "quotaLimit", "quota_limit"])("recognizes an explicit flat %s without treating prose as a quota identifier", async key => {
    const make = value => ({ code: 8, status: "RESOURCE_EXHAUSTED", details: [info("RATE_LIMIT_EXCEEDED", { [key]: value })] });
    const denied = make("example.googleapis.com/requests");
    expect(await executor.computeRetryDelay(Response.json(denied, { status: 429 }), 0)).toBe(DEFER_RETRY_TO_ROUTER);
    expect((await failure(denied, 429)).parsed.googleQuota).toBe(true);
    expect(extractResponseError(batch(denied), "antigravity")).toMatchObject({ googleQuota: true, status: 429 });
    for (const value of [null, {}, 0, "", "hint from a quoted diagnostic"]) {
      expect((await failure(make(value), 429)).parsed.googleQuota).not.toBe(true);
    }
  });

  it.each(["INSUFFICIENT_CREDITS", "CREDITS_EXHAUSTED", "PREPAID_BALANCE_EXCEEDED", "PREPAID_BALANCE_EXHAUSTED",
    "INSUFFICIENT_G1_CREDITS_BALANCE"])("does not replay, disclose or turn %s into an account restriction", async reason => {
    const error = { code: 429, status: "RESOURCE_EXHAUSTED", message: "private third-party note",
      details: [retry("2s"), info(reason, { email: "private@example.invalid" })] };
    const body = batch(error);
    expect(await executor.computeRetryDelay(Response.json(body, { status: 429 }), 0)).toBe(DEFER_RETRY_TO_ROUTER);
    const result = await failure(body, 429, { "retry-after": "3" });
    expect(result.response.status).toBe(503);
    expect(result.error.code).toBe("insufficient_credits");
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(result.response.headers.get("retry-after")).toBeNull();
    const streamed = extractResponseError(body, "antigravity");
    expect(streamed).toMatchObject({ status: 503, requestScoped: true, error: { code: "insufficient_credits", noReplay: true } });
    expect(JSON.stringify([result.error, responseErrorToClient(FORMATS.OPENAI, streamed)])).not.toMatch(/private|@example|retryDelay|details/);
    for (const detail of [{ ...info(reason), domain: "example.invalid" }, { ...info(reason), "@type": "example" }]) {
      expect(extractResponseError(batch({ ...error, details: [detail] }), "antigravity").status).toBe(429);
    }
  });

  it("treats the typed AICode model restriction as a request refusal without adopting an account penalty", async () => {
    const blocked = { ...info("ACCESS_DENIED", { aicode_error_reason: "THIRD_PARTY_MODEL_ACCESS_RESTRICTED" }), domain: "aicode.googleapis.com" };
    const result = await failure(batch(denial(blocked)), 403);
    expect(result.error.code).toBe("upstream_request_blocked");
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(googlePolicyDenial("antigravity", 403, batch(denial(blocked)))).toBeNull();
    expect(extractResponseError(batch(denial(blocked, info("VALIDATION_REQUIRED"))), "antigravity").error.code)
      .toBe("upstream_account_policy_denied");
    expect(extractResponseError(batch(denial({ ...blocked, domain: "untrusted.example" })), "antigravity").error.code)
      .not.toBe("upstream_request_blocked");
  });

  it("does not make a domain-less hard quota replayable or trust its unverified reset map", async () => {
    const error = { code: 429, status: "RESOURCE_EXHAUSTED", details: [
      { "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "QUOTA_EXHAUSTED", metadata: { quota_reset_delay: "60s" } },
    ] };
    expect(await executor.computeRetryDelay(Response.json(batch(error), { status: 429 }), 1)).toBe(DEFER_RETRY_TO_ROUTER);
    const { parsed, response } = await failure(batch(error), 429);
    expect(parsed.googleQuota).toBe(true);
    expect(response.headers.get("retry-after")).toBeNull();
  });

  it("preserves the later typed reset independently of detail ordering", async () => {
    const stamp = info("QUOTA_EXHAUSTED", { quota_reset_time_stamp: "2026-12-20T11:00:04Z" });
    const delay = retry("7s");
    for (const details of [[delay, stamp], [stamp, delay]]) {
      const body = batch({ code: 429, status: "RESOURCE_EXHAUSTED", details });
      const { response } = await failure(body, 429);
      expect(response.headers.get("retry-after")).toBe("7");
    }
  });

  it("rejects replay for conflicting authorization evidence without relabeling the response as a policy violation", async () => {
    const body = batch({ code: 403, status: "PERMISSION_DENIED", message: "Quota exceeded", details: [retry("1s")] });
    expect(await executor.computeRetryDelay(Response.json(body, { status: 429 }), 1)).toBe(DEFER_RETRY_TO_ROUTER);
    const { error, response } = await failure(body, 429);
    expect(response.status).toBe(429);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(error.code).not.toBe("upstream_account_policy_denied");
    const mixed = await failure(batch({ code: 7, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded", details: [retry("1s")] }), 403);
    expect(mixed.response.status).toBe(403);
    expect(mixed.response.headers.get("x-should-retry")).toBe("false");
    expect(mixed.response.headers.get("retry-after")).toBeNull();
    expect(mixed.parsed.googleQuota).not.toBe(true);
  });

  it("keeps the actual deadline and usage on a charged single-frame denial as well as on batches", async () => {
    const body = { data: { response: {
      usageMetadata: { promptTokenCount: 5, toolUsePromptTokenCount: 2, candidatesTokenCount: 1, totalTokenCount: 8 },
      error: { code: 429, status: "RESOURCE_EXHAUSTED", details: [retry("1s")] },
    } } };
    expect(await executor.computeRetryDelay(Response.json(body, { status: 429 }), 1)).toBe(DEFER_RETRY_TO_ROUTER);
    const { response, accounting } = await failure(body, 429);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(response.headers.get("retry-after")).toBe("1");
    expect(accounting[0].response.usageMetadata).toEqual(body.data.response.usageMetadata);
    expect(extractResponseError(body, "antigravity").usage).toMatchObject({ prompt_tokens: 7, completion_tokens: 1, total_tokens: 8 });
  });

  it("keeps an explicit individual window over a shorter front-door hint throughout transport and parsing", async () => {
    const body = batch({ code: 429, status: "RESOURCE_EXHAUSTED", details: [retry("12.2s"), {
      "@type": "type.googleapis.com/google.rpc.LocalizedMessage", message: "Individual quota reached. Resets in 1h19m6s.",
    }] });
    const headers = { "retry-after": "2", "x-request-id": "req_upstream", "set-cookie": "private", connection: "x-private", "x-private": "private" };
    const source = Response.json(body, { status: 429, headers });
    expect(await executor.computeRetryDelay(source, 1)).toBe(DEFER_RETRY_TO_ROUTER);
    expect(await source.json()).toEqual(body);
    const { response, error } = await failure(body, 429, headers);
    expect(response.headers.get("retry-after")).toBe("4746");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("x-private")).toBeNull();
    expect(error.request_id).toBe(response.headers.get("x-request-id"));
    expect(error.upstream_request_id).toBe("req_upstream");
    expect(JSON.stringify(error)).not.toMatch(/private|LocalizedMessage|RetryInfo|resetsAt/);
  });

  it("retains typed snake_case delays and a single measured usage snapshot on a charged failure", async () => {
    const body = [
      { response: { usage_metadata: { prompt_token_count: 9, candidates_token_count: 2, total_token_count: 11, private: "not retained" } } },
      { response: { usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0 },
        error: { code: 8, status: "RESOURCE_EXHAUSTED", details: [retry("2s"), info("QUOTA_EXHAUSTED", { quota_reset_delay: "45.01s", private: "not retained" })] } } },
    ];
    const original = structuredClone(body);
    const { response, accounting } = await failure(body, 429);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("46");
    expect(response.headers.get("x-should-retry")).toBe("false");
    const usage = { prompt_tokens: 9, completion_tokens: 2, total_tokens: 11 };
    expect(accounting[0].usage).toMatchObject(usage);
    expect(accounting[1]).toEqual({ complete: true, uncertain: false });
    expect(extractResponseError(body, "gemini")).toMatchObject({ status: 429, usage, resetsAtMs: now + 45010 });
    expect(JSON.stringify(accounting)).not.toContain("not retained");
    expect(body).toEqual(original);
  });

  it("keeps malformed batches uncertain instead of treating ordinary data as free inference", async () => {
    for (const body of [[{ data: "private" }], [{ error: { code: 401 } }, { error: { code: 429 } }], '[{"error":{"code":401}}']) {
      const { accounting } = await failure(body, 401);
      expect(accounting[1].uncertain).toBe(true);
    }
  });

  it("keeps payment errors distinct from policy stops and preserves HTTP 429 for genuine limits", async () => {
    const credit = await failure(batch({ code: 402, message: "Payment required" }), 402, { "retry-after": "15" });
    expect(credit.response.status).toBe(503);
    expect(credit.response.headers.get("retry-after")).toBe("15");
    expect(credit.response.headers.get("x-should-retry")).toBeNull();
    expect(checkFallbackError(503, credit.error).shouldFallback).toBe(true);
    const quota = await failure({ status: "RESOURCE_EXHAUSTED", details: [retry("42s")] }, 429);
    expect(quota.response.status).toBe(429);
    expect(quota.response.headers.get("retry-after")).toBe("42");
  });
});

describe("quoted evidence, timer units and proxy cooldowns", () => {
  it("does not derive revocation, quota or reset evidence from unrelated or unmatched quotes", async () => {
    const unrelated = { error: { message: "Permission denied", details: [{ description: "oauth_not_allowed" }], input: "token_revoked" } };
    expect(needsOperatorReauth(403, unrelated)).toBe(false);
    expect(needsOperatorReauth(403, { error: { message: "Denied", details: [{ error_code: "oauth_org_not_allowed" }] } })).toBe(true);
    for (const message of ['Bad input: "quota exceeded; reset after 7h', 'Bad input: “quota exceeded; reset after 7h”', 'Invalid value: `token_revoked; reset after 5m`']) {
      expect(needsOperatorReauth(403, message)).toBe(false);
      expect(extractResetsAtMs(null, message)).toBeNull();
      expect(checkFallbackError(400, message)).toEqual({ shouldFallback: false, cooldownMs: 0 });
    }
    const quoted = await failure({ error: { code: 429, message: 'Rejected value "quota will reset after 4h"' } }, 429);
    expect(quoted.response.headers.get("retry-after")).toBeNull();
  });

  it("recognizes real millisecond and UTC deadlines, not partial words, overflow or proxy schedules as quota", async () => {
    expect(extractResetsAtMs(null, "Retry in 1s250ms")).toBe(now + 1250);
    expect(extractResetsAtMs(null, "Please retry in 5 meetings")).toBeNull();
    expect(extractResetsAtMs(null, "Daily limit. Resets at 00:00 UTC.")).toBe(now + 13 * 3600000);
    expect(extractResetsAtMs(null, "Resets at 2026-12-20T15:30:00+02:00")).toBe(Date.parse("2026-12-20T13:30:00Z"));
    expect(extractResetsAtMs(new Response(null, { headers: { "retry-after": "999999999999999999999999999" } }))).toBeNull();
    const response = unavailableResponse(429, "Temporarily unavailable.", new Date(now + 5000).toISOString(), "reset after 5s");
    expect(response.headers.get("retry-after")).toBe("5");
    expect((await response.json()).error.message).toBe("Temporarily unavailable. (retry after 5s)");
  });
});
