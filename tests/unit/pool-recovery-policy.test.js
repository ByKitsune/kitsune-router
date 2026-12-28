import { describe, expect, it } from "vitest";
import { chooseStickyAccount } from "@/sse/services/accountLoad.js";
import { evaluateQuotaCaps } from "@/sse/services/quotaAwareSelection.js";
import { checkFallbackError, classifyAvailabilityError, createModelLockReader } from "open-sse/services/accountFallback.js";
import { FALLBACK_SCOPE } from "open-sse/config/errorConfig.js";
import { createErrorResult, parseUpstreamError } from "open-sse/utils/error.js";

const now = Date.parse("2026-12-27T00:00:00Z");
const until = seconds => new Date(now + seconds * 1000).toISOString();

describe("recovery is scoped to the requested model and all applicable windows", () => {
  it("uses the longer exhausted allowance even when the operator caps only the shorter session", () => {
    const usage = { quotas: {
      session: { used: 50, total: 100, resetAt: until(60) },
      weekly: { used: 100, total: 100, resetAt: until(900) },
      review_weekly: { used: 100, total: 100, resetAt: until(1800) },
      spark_weekly: { used: 100, total: 100, resetAt: until(2700) },
    } };
    const gate = model => evaluateQuotaCaps("codex", { session: 50 }, usage, model, now);
    expect(gate("gpt-6.2-sol-fast(high)")).toMatchObject({ blocked: true, resetAt: until(900) });
    expect(gate("gpt-6.2-sol-review(high)")).toMatchObject({ blocked: true, resetAt: until(1800) });
    expect(gate("gpt-5.3-codex-spark")).toMatchObject({ blocked: true, resetAt: until(2700) });
    delete usage.quotas.session.resetAt;
    expect(gate("gpt-6.2-sol")).toMatchObject({ blocked: true, resetAt: null });
  });

  it("resolves registered wire aliases without combining Codex review or Antigravity thinking tiers", () => {
    const row = {
      modelLock___all: until(15),
      "modelLock_gpt-6.2-sol-fast(high)": until(300),
      "modelLock_gpt-6.2-sol-review(max)": until(400),
      "modelLock_unknown-review(max)": until(500),
      "modelLock_gemini-3.7-flash-medium": until(600),
      "modelLock_gemini-3.7-flash-high": until(700),
    };
    expect(createModelLockReader("codex", "gpt-6.2-sol")(row, now)).toBe(until(300));
    expect(createModelLockReader("codex", "gpt-6.2-sol-review")(row, now)).toBe(until(400));
    expect(createModelLockReader("codex", "unknown")(row, now)).toBe(until(15));
    expect(createModelLockReader("codex", "unknown-review")(row, now)).toBe(until(500));
    expect(createModelLockReader("antigravity", "gemini-3.7-flash-tiered(medium)")(row, now)).toBe(until(600));
    expect(createModelLockReader("antigravity", "gemini-3.7-flash-tiered(high)")(row, now)).toBe(until(700));
  });
});

describe("two distinct HTTP 400 fallback scopes", () => {
  const combo = (error, response) => checkFallbackError(400, error, 0, response, FALLBACK_SCOPE.COMBO);
  it.each([
    "Usage credits too low",
    "Your credit balance is too low to access the Anthropic API",
    "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.",
  ])("recognizes an exact billing denial: %s", async message => {
    const body = { type: "error", error: { type: "invalid_request_error", message } };
    expect(checkFallbackError(400, body).cooldownMs).toBeGreaterThan(0);
    expect(combo(body).shouldFallback).toBe(true);
    expect(classifyAvailabilityError(400, message)).toMatchObject({ statusCode: 503, kind: "billing" });
    const parsed = await parseUpstreamError(Response.json(body, { status: 400, headers: { "retry-after": "90" } }));
    const result = createErrorResult(parsed.statusCode, parsed.message, parsed.resetsAtMs, parsed);
    expect(result.status).toBe(503);
    expect(result.diagnostics.code).toBe("insufficient_credits");
    expect(Number(result.response.headers.get("retry-after"))).toBeGreaterThanOrEqual(89);
  });

  it.each([
    { code: "invalid_model_id" },
    { reason: "INVALID_MODEL_ID", message: "Invalid model. Please select a different model to continue." },
    { reason: "INVALID_MODEL_ID", message: "Invalid model ID. Please select a different model to continue." },
  ])("advances only the configured destination on a typed model rejection %j", async body => {
    expect(checkFallbackError(400, body)).toEqual({ shouldFallback: false, cooldownMs: 0 });
    expect(combo(body)).toEqual({ shouldFallback: true, cooldownMs: 0 });
    const parsed = await parseUpstreamError(Response.json(body, { status: 400, headers: { "retry-after": "11" } }));
    expect(parsed).toMatchObject({ statusCode: 400, code: "model_not_found", requestScoped: true });
    expect(parsed.resetsAtMs).toBeFalsy();
  });

  it.each([
    { message: "Rejected value: 'Usage credits too low'" },
    { message: "Usage credits too low", param: "messages.0.content" },
    { message: "Usage credits too low", code: "invalid_parameter" },
    { message: "Usage credits too low", type: "permission_error" },
    { message: "Usage credits too low", retryable: false },
    { reason: "INVALID_MODEL_ID", message: "Invalid field messages" },
    { code: "invalid_value", message: "Invalid model", reason: "INVALID_MODEL_ID" },
    { message: "Invalid model", details: { reason: "INVALID_MODEL_ID" } },
    { message: "Invalid model", reason: "INVALID_MODEL_ID", noReplay: true },
    { message: "Invalid model. Please select a different model to continue." },
  ])("does not promote a validation, veto, conflicting or quoted diagnostic: %j", async body => {
    expect(checkFallbackError(400, body)).toEqual({ shouldFallback: false, cooldownMs: 0 });
    expect(combo(body).shouldFallback).toBe(false);
    const parsed = await parseUpstreamError(Response.json(body, { status: 400, headers: { "retry-after": "11" } }));
    expect(parsed.code).not.toBe("model_not_found");
    expect(createErrorResult(parsed.statusCode, parsed.message, parsed.resetsAtMs, parsed).status).toBe(400);
  });

  it("never rotates a vetoed low-credit response", async () => {
    const response = new Response("Usage credits too low", { status: 400, headers: { "x-should-retry": "false" } });
    expect(combo("Usage credits too low", response)).toEqual({ shouldFallback: false, cooldownMs: 0 });
    expect((await parseUpstreamError(response)).type).not.toBe("billing_error");
  });
});

describe("stable session-sticky fallback", () => {
  it("does not move unaffected conversations when account order or membership changes in a large pool", () => {
    const pool = Array.from({ length: 1100 }, (_, index) => ({ id: `credential-${index}` }));
    const smaller = pool.slice(0, 1000).reverse();
    const winners = new Set();
    const survivors = new Set(smaller);
    for (let index = 0; index < 96; index++) {
      const session = `conversation-${index}`;
      const main = chooseStickyAccount(pool, session);
      winners.add(main);
      if (survivors.has(main)) expect(chooseStickyAccount(smaller, session)).toBe(main);
      const fallback = pool.filter(account => account !== main);
      const next = chooseStickyAccount(fallback, session);
      expect(chooseStickyAccount(fallback.reverse(), session)).toBe(next);
    }
    expect(winners.size).toBeGreaterThan(60);
    expect([...winners].some(row => !survivors.has(row))).toBe(true);
    expect(chooseStickyAccount(smaller, "")).toBe(smaller[0]);
  });
});
