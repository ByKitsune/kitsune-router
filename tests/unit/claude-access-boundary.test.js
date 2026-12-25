import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBunSqliteAdapter } from "@/lib/db/adapters/bunSqliteAdapter.js";
import { TABLES, buildCreateTableSql } from "@/lib/db/schema.js";
import { createProviderConnection, getProviderConnectionById, updateProviderConnection } from "@/lib/db/repos/connectionsRepo.js";
import { recordClaudeAccessFailure } from "@/sse/services/claudeConnectionState.js";
import { CLAUDE_ACCESS, classifyClaudeRefreshDenial, classifyClaudeRequestDenial, savedClaudeAccessRestriction } from "open-sse/services/claudeAccountPolicy.js";
import { getClaudeUsage } from "open-sse/services/usage/claude.js";
import { parseUpstreamError } from "open-sse/utils/error.js";
import { createSSEStream } from "open-sse/utils/stream.js";
import { canonicalizeUsage } from "open-sse/utils/usageTracking.js";

const io = vi.hoisted(() => ({ db: null, read: vi.fn(), write: vi.fn(), fetch: vi.fn(), warn: vi.fn() }));
vi.mock("@/lib/db/driver.js", () => ({ getAdapter: async () => io.db, getAdapterSync: () => io.db }));
vi.mock("@/lib/localDb", () => ({ getProviderConnectionById: io.read, updateProviderConnection: io.write }));
vi.mock("@/lib/usageDb.js", () => ({ appendRequestLog: async () => {} }));
vi.mock("@/sse/utils/logger.js", () => ({ warn: io.warn }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.fetch }));

const denied = error => ({ type: "error", error });
const privateNote = "private-fixture-note";
const hold = { type: "permission_error", details: { error_code: "account_on_hold" }, message: privateNote };
const organization = { type: "permission_error", message: "OAuth authentication is currently not allowed for this organization." };
const restricted = { type: "permission_error", message: "Request not allowed" };
const extraUsage = "Third-party apps now draw from your extra usage, not your plan limits. Add more at claude.ai/settings/usage and keep going.";
const workspace = "Third-party apps now draw from extra usage, not plan limits. Ask your workspace admin to add more and keep going.";

beforeEach(() => { vi.resetAllMocks(); });
afterEach(() => { vi.restoreAllMocks(); });

describe("first-party Claude authorization evidence", () => {
  it.each(["Refresh token not found or invalid", "Refresh token expired.", "refresh_token_revoked"])('treats invalid_grant %s as reauthentication, not a suspension', description => {
    expect(classifyClaudeRefreshDenial(400, { error: "invalid_grant", error_description: description })).toBe(CLAUDE_ACCESS.reauth);
  });

  it("only accepts a typed grant or the actual restriction page", () => {
    expect(classifyClaudeRefreshDenial(400, { error: "refresh_token_reused" })).toBe(CLAUDE_ACCESS.reauth);
    expect(classifyClaudeRefreshDenial(400, { error: "invalid_grant", error_uri: "https://claude.ai/restricted?ref=private-fixture" })).toBe(CLAUDE_ACCESS.hold);
    for (const error_uri of ["https://claude.ai/redirect/../restricted", "https:claude.ai/restricted", "https://claude.ai/restricted/help",
      "https://someone@claude.ai/restricted", "https://claude.ai.invalid/restricted", "https://claude.ai/example?next=/restricted"]) {
      expect(classifyClaudeRefreshDenial(400, { error: "invalid_grant", error_uri })).toBeNull();
    }
    expect(classifyClaudeRefreshDenial(400, { error: "invalid_grant", error_description: "Rejected field: account_on_hold" })).toBeNull();
    expect(savedClaudeAccessRestriction({ provider: "claude", claudeAccessFailure: [CLAUDE_ACCESS.hold] })).toBeNull();
  });

  it.each([
    [403, hold, CLAUDE_ACCESS.hold], [403, organization, CLAUDE_ACCESS.policy],
    [403, { ...restricted, details: [{ error_code: "oauth_org_not_allowed" }] }, CLAUDE_ACCESS.policy],
    [401, { type: "authentication_error", details: { error_code: "refresh_token_expired" } }, CLAUDE_ACCESS.reauth],
    [401, { type: "authentication_error", message: "CORS requests are not allowed for this Organization because of its settings." }, CLAUDE_ACCESS.refused],
    [400, { type: "invalid_request_error", message: extraUsage }, CLAUDE_ACCESS.refused],
    [400, { type: "invalid_request_error", message: workspace }, CLAUDE_ACCESS.refused],
  ])("classifies complete Claude HTTP %s errors without returning private diagnostics: %j", async (status, error, reason) => {
    const result = await parseUpstreamError(Response.json(denied(error), { status }), { provider: "claude" });
    expect(result.claudeAccessFailure).toBe(reason);
    expect(JSON.stringify(result)).not.toMatch(/private-fixture|claude\.ai\/settings|workspace admin/);
    expect(classifyClaudeRequestDenial(200, denied(error))).toBe(reason);
  });

  it.each([
    [403, denied({ ...hold, type: "invalid_request_error" })],
    [403, denied({ ...hold, type: "rate_limit_error" })],
    [403, denied({ ...hold, param: "messages.0.content" })],
    [403, denied({ ...hold, code: "invalid_parameter" })],
    [403, denied({ ...hold, status: 429 })],
    [401, denied({ type: "authentication_error", code: "token_revoked" })],
    [403, denied({ type: "permission_error", message: `Invalid argument: ${organization.message}` })],
    [403, denied({ details: { rejected_input: hold.details } })],
    [400, denied({ type: "invalid_request_error", message: `Bad argument: ${extraUsage}` })],
    [400, denied({ type: "invalid_request_error", message: extraUsage, param: "system" })],
    [400, denied({ type: "invalid_request_error", message: "You're out of extra usage." })],
    [200, { type: "message", role: "assistant", error: hold }],
    [200, { role: "assistant", error: hold }],
    [200, denied({ ...hold, status: 200 })],
    [200, { type: "tool_result", content: denied(hold) }],
    [200, { type: "content_block_delta", error: hold }],
    [200, { code: "account_on_hold" }],
    [429, denied(hold)],
  ])("does not turn validation, quota or content into credential evidence: %s %j", (status, body) => {
    expect(classifyClaudeRequestDenial(status, body)).toBeNull();
  });
});

describe("Claude quota denial ownership", () => {
  it("does not cache a 200 error as an available quota or expose its diagnostic", async () => {
    io.fetch.mockResolvedValueOnce(Response.json(denied(hold)))
      .mockResolvedValueOnce(Response.json({ five_hour: { utilization: 11 } }));
    const first = await getClaudeUsage("in-band-fixture");
    expect(first.claudeAccessFailure).toBe(CLAUDE_ACCESS.hold);
    expect(first).not.toHaveProperty("quotas");
    expect(JSON.stringify(first)).not.toContain(privateNote);
    expect((await getClaudeUsage("in-band-fixture")).quotas["session (5h)"].used).toBe(11);
  });

  it.each(["settings", "organization"])("surfaces the authorized %s fallback's denial even after a quota-service throttle", async stage => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    io.fetch.mockResolvedValueOnce(new Response(null, { status: 429 }));
    if (stage === "organization") io.fetch.mockResolvedValueOnce(Response.json({ organization_id: "fixture" }));
    io.fetch.mockResolvedValueOnce(Response.json(denied(hold), { status: 403 }));
    const result = await getClaudeUsage(`fallback-${stage}`);
    expect(result.claudeAccessFailure).toBe(CLAUDE_ACCESS.hold);
    expect(JSON.stringify([result, warning.mock.calls])).not.toContain(privateNote);
    expect(io.fetch).toHaveBeenCalledTimes(stage === "settings" ? 2 : 3);
  });
});

describe("Claude credential writes under the SQLite health fence", () => {
  let row, controller, expected;
  beforeEach(async () => {
    io.db = await createBunSqliteAdapter(":memory:");
    for (const table of ["_meta", "providerConnections", "connectionRuntime"]) io.db.exec(buildCreateTableSql(table, TABLES[table]));
    io.read.mockImplementation(getProviderConnectionById);
    io.write.mockImplementation(updateProviderConnection);
    const created = await createProviderConnection({ provider: "claude", authType: "oauth", accessToken: "initial", refreshToken: "initial-grant" });
    row = await getProviderConnectionById(created.id);
    controller = new AbortController();
    expected = { ...row._writeFence, signal: controller.signal };
  });
  afterEach(() => { io.db.close(); io.db = null; });

  it.each(["before read", "during read", "while awaiting the write lock"])("ignores cancellation %s without persisting a restriction", async phase => {
    const reason = new Error("cancelled quota read");
    if (phase === "before read") controller.abort(reason);
    if (phase === "during read") io.read.mockImplementationOnce(async id => {
      const current = await getProviderConnectionById(id);
      controller.abort(reason);
      return current;
    });
    if (phase === "while awaiting the write lock") io.write.mockImplementationOnce((...args) => {
      const pending = updateProviderConnection(...args);
      controller.abort(reason);
      return pending;
    });
    await recordClaudeAccessFailure(row.id, CLAUDE_ACCESS.hold, expected);
    expect(controller.signal.reason).toBe(reason);
    expect(await getProviderConnectionById(row.id)).toEqual(row);
    expect(io.warn).not.toHaveBeenCalled();
  });

  it("never cools the account for a refused request, or writes without the selected registration", async () => {
    await recordClaudeAccessFailure(row.id, CLAUDE_ACCESS.refused, expected);
    await recordClaudeAccessFailure(row.id, CLAUDE_ACCESS.hold, { ...expected, connection: { ...row, id: "other" } });
    await recordClaudeAccessFailure(row.id, CLAUDE_ACCESS.hold, { connection: row });
    expect(await getProviderConnectionById(row.id)).toEqual(row);
  });

  it("cannot impose an old denial on a replacement grant", async () => {
    await updateProviderConnection(row.id, { accessToken: "replacement", refreshToken: "replacement-grant" });
    const fresh = await getProviderConnectionById(row.id);
    await recordClaudeAccessFailure(row.id, CLAUDE_ACCESS.hold, expected);
    expect(await getProviderConnectionById(row.id)).toEqual(fresh);
  });

  it.each([[CLAUDE_ACCESS.reauth, "needs_reauth", 401], [CLAUDE_ACCESS.policy, "restricted", 403], [CLAUDE_ACCESS.hold, "restricted", 403]])(
    "records only the first confirmed decision for the selected credential: %s", async (reason, testStatus, errorCode) => {
      await recordClaudeAccessFailure(row.id, reason, expected);
      await recordClaudeAccessFailure(row.id, CLAUDE_ACCESS.reauth, expected);
      expect(await getProviderConnectionById(row.id)).toMatchObject({ claudeAccessFailure: reason, isActive: false, testStatus, errorCode });
    });

  it.each([
    ["claude", { details: { error_code: "account_on_hold" }, message: privateNote }, CLAUDE_ACCESS.hold, "upstream_account_restricted", 403],
    ["openai", hold, CLAUDE_ACCESS.hold, "upstream_account_restricted", 403],
    ["claude", organization, CLAUDE_ACCESS.policy, "upstream_oauth_access_denied", 403],
    ["openai", { type: "authentication_error", code: "refresh_token_expired" }, CLAUDE_ACCESS.reauth, "upstream_reauthentication_required", 401],
    ["claude", restricted, CLAUDE_ACCESS.refused, "upstream_request_refused", 403],
    ["openai", { type: "invalid_request_error", message: extraUsage }, CLAUDE_ACCESS.refused, "upstream_request_refused", 403],
  ])("keeps a late %s denial %j terminal, with one metered attempt", async (sourceFormat, error, reason, clientCode, status) => {
    const complete = vi.fn(async (_output, _usage, _ttft, outcome) => {
      await recordClaudeAccessFailure(row.id, outcome.claudeAccessFailure, expected);
    });
    const input = [
      { type: "message_start", message: { type: "message", role: "assistant", id: "msg_fixture", content: [],
        usage: { input_tokens: 8, cache_read_input_tokens: 12, cache_creation_input_tokens: 4, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "partial answer" } },
      { type: "content_block_stop", index: 0 },
      denied(error),
      { type: "message_stop" },
    ].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
    const transform = createSSEStream({ provider: "claude", model: "claude-sonnet-4-6", targetFormat: "claude", sourceFormat,
      mode: sourceFormat === "claude" ? "passthrough" : "translate", onStreamComplete: complete });
    const output = await new Response(new Response(input).body.pipeThrough(transform)).text();
    expect(output).toContain("partial answer");
    expect(output).toContain(clientCode);
    expect(output).not.toMatch(/message_stop|private-fixture|account_on_hold|refresh_token_expired|claude\.ai\/settings/);
    expect(complete).toHaveBeenCalledOnce();
    expect(complete.mock.calls[0][3]).toMatchObject({ failed: true, status, claudeAccessFailure: reason });
    expect(canonicalizeUsage(complete.mock.calls[0][1])).toMatchObject({ prompt_tokens: 24, cached_tokens: 12, cache_creation_input_tokens: 4 });
    const current = await getProviderConnectionById(row.id);
    if (reason === CLAUDE_ACCESS.refused) expect(current).toEqual(row);
    else expect(current).toMatchObject({ isActive: false, testStatus: status === 401 ? "needs_reauth" : "restricted", claudeAccessFailure: reason });
  });
});
