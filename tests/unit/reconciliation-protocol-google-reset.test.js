import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createErrorResult, parseUpstreamError } from "../../open-sse/utils/error.js";
import { AntigravityExecutor } from "../../open-sse/executors/antigravity.js";
import { DEFER_RETRY_TO_ROUTER } from "../../open-sse/executors/base.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { GeminiCLIExecutor } from "../../open-sse/executors/gemini-cli.js";

// Upstream candidate a07ed95beae8ce295907082220c386e8e7db138b was
// untyped/unbounded. ProtoJSON types are pinned to googleapis/googleapis
// ebd1d23ac613b177828dad42ad8dfb13ba498279 google/rpc/error_details.proto.
// quotaResetTimeStamp is provider metadata, not a protobuf Timestamp field.
const now = Date.parse("2026-10-21T00:00:00Z");
const executor = new AntigravityExecutor();
const timestamp = (value = "2026-10-21T01:30:00Z", extra = {}) => ({
  "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "QUOTA_EXHAUSTED", domain: "cloudcode-pa.googleapis.com",
  metadata: { quotaResetTimeStamp: value }, ...extra,
});
const retry = (value = "31.125s", extra = {}) => ({ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: value, ...extra });
const response = (details, status = 429, extra = {}) => Response.json({ error: { code: status, status: status === 409 ? "ABORTED" : "RESOURCE_EXHAUSTED", message: "Resource exhausted", details, ...extra } }, { status });
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(now); });
afterEach(() => { vi.useRealTimers(); });

describe("Antigravity structured reset metadata through public error parsing", () => {
  it.each([false, true])("honors an individual quota window with or without a LocalizedMessage (%s)", async localized => {
    const message = "Individual quota reached. Resets in 1h19m6s.";
    const detail = { "@type": "type.googleapis.com/google.rpc.LocalizedMessage", locale: "en-US", message, private: "unpublished" };
    const upstream = response(localized ? [detail] : undefined, 429, localized ? {} : { message });
    upstream.headers.set("retry-after", "8");
    expect(await executor.computeRetryDelay(upstream, 1, 0)).toBe(DEFER_RETRY_TO_ROUTER);
    const parsed = await parseUpstreamError(upstream, executor);
    expect(parsed).toMatchObject({
      statusCode: 429, resetsAtMs: now + 4746000, googleQuota: true,
      resetsAtSource: localized ? "google.rpc.LocalizedMessage.message" : "google.rpc.Status.message",
    });
    expect(parsed.message).toBe(localized ? "Resource exhausted" : message);
    expect(createErrorResult(parsed.statusCode, parsed.message, parsed.resetsAtMs, parsed).response.headers.get("Retry-After")).toBe("4746");
    expect(JSON.stringify(parsed)).not.toContain("unpublished");
  });

  it("keeps a later header and ignores a quota phrase from unrelated details", async () => {
    const message = "Individual quota reached. Resets in 5s.";
    const header = response([], 429, { message });
    header.headers.set("retry-after", "8");
    expect(await executor.computeRetryDelay(header, 1, 0)).toBe(8000);
    expect((await parseUpstreamError(header, executor)).resetsAtMs).toBe(now + 8000);
    const invalid = response([{ "@type": "type.googleapis.com/google.rpc.DebugInfo", message: "Individual quota reached. Resets in 2h." }]);
    invalid.headers.set("retry-after", "8");
    expect(await executor.computeRetryDelay(invalid, 1, 0)).toBe(8000);
    expect((await parseUpstreamError(invalid, executor)).resetsAtMs).toBe(now + 8000);
  });

  it.each([403, 409, 429])("preserves typed ErrorInfo reset instants on HTTP %i without serializing private metadata", async status => {
    const parsed = await parseUpstreamError(response([timestamp(undefined, { metadata: { quotaResetTimeStamp: "2026-10-21T01:30:00Z", secret: "private-reset-fixture" } })], status), executor);
    expect(parsed).toMatchObject({ statusCode: status, resetsAtMs: now + 5400000, resetsAtSource: "google.rpc.ErrorInfo.metadata.quotaResetTimeStamp" });
    expect(JSON.stringify(parsed)).not.toContain("private-reset-fixture");
  });

  it("decodes a complete ProtoJSON fractional Duration, rounded up to avoid an early retry", async () => {
    const parsed = await parseUpstreamError(response([retry("31.123456789s")]), executor);
    expect(parsed.resetsAtMs).toBe(now + 31124);
    expect(parsed.resetsAtSource).toBe("google.rpc.RetryInfo.retryDelay");
  });

  it.each([executor, new GeminiCLIExecutor(), new DefaultExecutor("gemini"), new DefaultExecutor("vertex")])("uses the longest positive alias for $provider", async googleExecutor => {
    const upstream = response([retry("2s", { retry_delay: "31.123456789s" })], 429, { message: "quota will reset after 1s" });
    expect(await parseUpstreamError(upstream, googleExecutor)).toMatchObject({
      resetsAtMs: now + 31124, resetsAtSource: "google.rpc.RetryInfo.retryDelay",
    });
  });

  it("uses recognized quota_reset_delay metadata and retains the longer valid relative deadline", async () => {
    const detail = timestamp(undefined, { metadata: { quota_reset_delay: "65s" } });
    expect(await parseUpstreamError(response([detail, retry("bad")]), executor)).toMatchObject({
      resetsAtMs: now + 65000, resetsAtSource: "google.rpc.ErrorInfo.metadata.quotaResetDelay",
    });
    expect((await parseUpstreamError(response([detail, retry("12s")]), executor)).resetsAtMs).toBe(now + 65000);
    expect((await parseUpstreamError(response([detail, retry("80s")]), executor)).resetsAtMs).toBe(now + 80000);
    expect((await parseUpstreamError(response([{ ...detail, domain: "example.test" }]), executor)).resetsAtMs).toBeFalsy();
  });

  it("carries a 503 structured deadline without moving an existing Retry-After or interpreting unrelated HTTP statuses", async () => {
    const delay = retry(null, { retry_delay: "37s" });
    const unavailable = response([delay], 503, { status: "UNAVAILABLE" });
    expect((await parseUpstreamError(unavailable, executor)).resetsAtMs).toBe(now + 37000);
    const withHeader = response([delay], 503, { status: "UNAVAILABLE" });
    withHeader.headers.set("Retry-After", "60");
    expect((await parseUpstreamError(withHeader, executor)).resetsAtMs).toBe(now + 60000);
    expect((await parseUpstreamError(response([delay], 500, { status: "UNAVAILABLE" }), executor)).resetsAtMs).toBeFalsy();

    const legacyHeader = response([delay], 503, { status: "UNAVAILABLE" });
    legacyHeader.headers.set("x-ratelimit-reset-after", "60.125");
    expect((await parseUpstreamError(legacyHeader, executor)).resetsAtMs).toBe(now + 60125);
  });

  it("preserves typed ABORTED quota deadlines in the public error result", async () => {
    const detail = timestamp(undefined, { metadata: { quota_reset_delay: "37s" } });
    const parsed = await parseUpstreamError(response([detail], 409, { message: "Request unavailable" }), executor);
    const outcome = createErrorResult(parsed.statusCode, parsed.message, parsed.resetsAtMs, parsed);
    expect(outcome).toMatchObject({ status: 429, resetsAtMs: now + 37000 });
    expect(outcome.response.headers.get("retry-after")).toBe("37");
  });

  it("prefers a valid absolute quota reset independent of detail ordering", async () => {
    for (const details of [[retry(), timestamp()], [timestamp(), retry()]]) {
      expect((await parseUpstreamError(response(details), executor)).resetsAtMs).toBe(now + 5400000);
    }
  });

  it.each([
    { details: [timestamp("2026-11-01T00:00:00Z")] }, { details: [retry("315576000000s")] },
  ])("bounds new structured hints to six hours without uncapping quota policy: %j", async ({ details }) => {
    const parsed = await parseUpstreamError(response(details), executor);
    expect(parsed.resetsAtMs).toBe(now + 21600000);
  });

  it.each([
    "31 seconds", "31s trailing", "31", 31, { seconds: "31", nanos: 0 },
    "-1s", "0s", "1e9s", "Infinitys", "1.1234567890s", " 31s", "+31s", "01s",
  ])("ignores malformed or unsupported retryDelay %j", async value => {
    expect((await parseUpstreamError(response([retry(value)]), executor)).resetsAtMs).toBeFalsy();
  });

  it.each([
    "2026-10-20T23:59:59Z", "2026-10-21 01:30:00", "2026-02-30T01:30:00Z", "2026-10-21T24:00:00Z",
    "2026-10-21T01:30:00Z junk", 1792546200000, {}, null,
  ])("ignores expired/non-RFC3339 quota timestamps %j", async value => {
    expect((await parseUpstreamError(response([timestamp(value)]), executor)).resetsAtMs).toBeFalsy();
  });

  it.each([
    timestamp(undefined, { "@type": "type.example/google.rpc.ErrorInfo" }),
    timestamp(undefined, { "@type": undefined }),
    timestamp(undefined, { domain: "example.test" }),
    timestamp(undefined, { reason: "ACCESS_DENIED" }),
    retry(undefined, { "@type": "type.googleapis.com/google.rpc.DebugInfo" }),
    { details: [retry()] },
  ])("does not mine quota-looking keys from untrusted or unrelated details %j", async detail => {
    expect((await parseUpstreamError(response([detail]), executor)).resetsAtMs).toBeFalsy();
  });

  it.each([400, 401, 404, 422, 499])("never adds quota cooldown to HTTP %i request/auth/cancellation errors", async status => {
    expect((await parseUpstreamError(response([timestamp(), retry()], status), executor)).resetsAtMs).toBeFalsy();
  });

  it("requires the Antigravity executor as well as the typed Google envelope", async () => {
    for (const provider of [null, new DefaultExecutor("openai")]) {
      expect((await parseUpstreamError(response([timestamp(), retry()]), provider)).resetsAtMs).toBeFalsy();
    }
    expect((await parseUpstreamError(response([timestamp(), retry()], 403, { status: "PERMISSION_DENIED" }), executor)).resetsAtMs).toBeFalsy();
  });

  it("retains legacy header and provider-specific reset precedence instead of globally recapping trusted windows", async () => {
    const headers = response([timestamp()]);
    headers.headers.set("retry-after", "120");
    expect((await parseUpstreamError(headers, executor)).resetsAtMs).toBe(now + 120000);
    const trustedReset = now + 7 * 86400000;
    expect((await parseUpstreamError(response([]), { provider: "codex", parseError: () => ({ status: 429, message: "Quota exhausted", resetsAtMs: trustedReset }) })).resetsAtMs).toBe(trustedReset);
  });

  it("uses a valid typed RetryInfo if a quota timestamp is invalid rather than parsing its numeric prefix", async () => {
    const parsed = await parseUpstreamError(response([timestamp("2026-10-21T01:30:00Z trailing"), retry("0.000000001s")]), executor);
    expect(parsed.resetsAtMs).toBe(now + 1);
    expect(parsed.resetsAtSource).toBe("google.rpc.RetryInfo.retryDelay");
  });

  it("does not attach quota reset metadata to a mismatched numeric error code", async () => {
    const parsed = await parseUpstreamError(response([timestamp(), retry()], 429, { code: 403 }), executor);
    expect(parsed.resetsAtMs).toBeFalsy();
  });

  it("does not leak structured metadata through the legacy Antigravity message expansion when a reset header exists", async () => {
    const upstream = response([timestamp(undefined, { metadata: { quotaResetTimeStamp: "2026-10-21T01:30:00Z", secret: "private-reset-fixture" } })]);
    upstream.headers.set("retry-after", "120");
    const parsed = await parseUpstreamError(upstream, executor);
    expect(parsed.resetsAtMs).toBe(now + 120000);
    expect(parsed.message).toBe("Resource exhausted");
    expect(JSON.stringify(parsed)).not.toContain("private-reset-fixture");
  });

  it.each([403, 503])("retains a generic HTTP %i Retry-After even when an executor has no custom reset parser", async status => {
    const upstream = Response.json({ error: { message: "Temporarily unavailable" } }, { status, headers: { "retry-after": "60" } });
    const parsed = await parseUpstreamError(upstream, new DefaultExecutor("gemini"));
    expect(parsed.resetsAtMs).toBe(now + 60000);
  });
});
