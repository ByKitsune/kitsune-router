import { describe, expect, it, vi } from "vitest";
import REGISTRY from "open-sse/providers/registry/index.js";
import { getExecutor, hasSpecializedExecutor } from "open-sse/executors/index.js";
import { createErrorResult, parseUpstreamError } from "open-sse/utils/error.js";
import { ACCESS_DECISION, classifyProviderAccess } from "open-sse/services/providerAccess.js";
import { createSSEStream } from "open-sse/utils/stream.js";
import { FORMATS } from "open-sse/translator/formats.js";
import { extractResponseError } from "open-sse/translator/concerns/responseError.js";
import { unmarkedManagedRelayDenials } from "open-sse/config/managedRelay.js";
import "../translator/registerAll.js";

vi.mock("@/lib/usageDb.js", () => ({ appendRequestLog: async () => {} }));

const googleError = reason => ({ error: {
  code: 403, status: "PERMISSION_DENIED", message: "private-upstream-note", details: [{
    "@type": "type.googleapis.com/google.rpc.ErrorInfo", domain: "cloudcode-pa.googleapis.com", reason,
    metadata: { validation_url: "https://private.invalid/?plt=private-grant" },
  }],
} });
const suspended = { error: { code: "account_suspended", message: "private-upstream-note" } };
const codeAssist = new Set(["antigravity", "gemini-cli"]);

describe("trusted account signals at provider boundaries", () => {
  it("stops a typed account suspension before each registered parser could turn it into a retry", async () => {
    for (const { id } of REGISTRY) {
      const source = codeAssist.has(id) ? googleError("ACCOUNT_SUSPENDED") : suspended;
      const parsed = await parseUpstreamError(Response.json(source, { status: 403, headers: { "retry-after": "12" } }), getExecutor(id));
      const { response } = createErrorResult(parsed.statusCode, parsed.message, parsed.resetsAtMs, parsed);
      expect(response.status, id).toBe(403);
      expect(response.headers.get("x-should-retry"), id).toBe("false");
      expect(response.headers.get("retry-after"), id).toBeNull();
      expect(parsed[ACCESS_DECISION], id).toBe(codeAssist.has(id) ? "ACCOUNT_SUSPENDED" : "account_suspended");
      expect(await response.text(), id).not.toMatch(/private|providerAccessFailure|noReplay|policyReason|SUSPENDED/i);
    }
  });

  it.each(["missing-provider", "__proto__", "toString", "constructor", "openai-compatible-chat-orphan", "anthropic-compatible-orphan"])(
    "never sends a stale %s credential to an unrelated default endpoint", async provider => {
      const transport = { fetch: vi.fn() };
      expect(hasSpecializedExecutor(provider)).toBe(false);
      await expect(getExecutor(provider).execute({ model: "m", body: {}, credentials: { apiKey: "private-key" }, transport }))
        .rejects.toThrow(/endpoint|Base URL/);
      expect(transport.fetch).not.toHaveBeenCalled();
    });

  it.each([
    ["codex", 403, { error: { code: "workspace_deactivated" } }, "account_deactivated"],
    ["qoder", 403, { error: { code: 403, message: JSON.stringify({ code: "105", message: "Login expired" }) } }, "credential_reauthentication"],
    ["qoder", 401, { error: { code: 105 } }, "credential_reauthentication"],
    ["anthropic", 401, { error: { code: "api_key_revoked" } }, "credential_revoked"],
    ["antigravity", 403, googleError("TOS_VIOLATION"), "TOS_VIOLATION"],
    [" AG ", 403, googleError("TOS_VIOLATION"), "TOS_VIOLATION"],
    ["gc", 403, googleError("VALIDATION_REQUIRED"), "VALIDATION_REQUIRED"],
    ["gemini-cli", 403, googleError("VALIDATION_REQUIRED"), "VALIDATION_REQUIRED"],
  ])("uses the confirmed %s cause, not a generic cooldown (%i)", (provider, status, body, reason) => {
    const result = classifyProviderAccess(provider, status, body);
    expect(result).toMatchObject({ noReplay: true, providerAccessFailure: reason });
    expect(JSON.stringify(result)).not.toMatch(/private|validation_url/);
  });

  it.each([
    ["codex", { error: { type: "forbidden_error", message: "This account only allows Codex official clients" } }],
    ["opencode", { type: "error", error: { type: "FreeTierError", message: "Forbidden, OpenCode Free Model Gateway Detect Abuse Traffic" } }],
    ["grok-cli", { code: "permission-denied", error: "I'm sorry, I can't help with that request." }],
    ["openai", { error: { code: "unsupported_country_region_territory" } }],
  ])("stops a request-only %s policy refusal without declaring an account ban", async (provider, body) => {
    const parsed = await parseUpstreamError(Response.json(body, { status: 403 }), { provider });
    expect(parsed).toMatchObject({ statusCode: 403, requestScoped: true, noReplay: true, code: "upstream_request_blocked" });
    expect(parsed[ACCESS_DECISION]).toBeUndefined();
    expect(parsed).not.toHaveProperty("providerAccessFailure");
  });

  it("keeps a content refusal local to its request across registered and compatible providers", async () => {
    const reason = "The prompt violates our content policy.";
    const body = { error: { code: "content_policy_violation", message: reason, providerAccessFailure: "account_suspended" } };
    for (const provider of [...REGISTRY.map(entry => entry.id), "openai-compatible-chat-f"]) {
      const parsed = await parseUpstreamError(Response.json(body, { status: 403, headers: { "retry-after": "45" } }), { provider });
      expect(parsed, provider).toMatchObject({ statusCode: 400, requestScoped: true, noReplay: true, code: body.error.code });
      expect(parsed[ACCESS_DECISION], provider).toBeUndefined();
      expect(parsed, provider).not.toHaveProperty("providerAccessFailure");
      const { response } = createErrorResult(parsed.statusCode, parsed.message, null, parsed);
      expect(response.headers.get("x-should-retry"), provider).toBe("false");
      expect(response.headers.has("retry-after"), provider).toBe(false);
      expect((await response.json()).error, provider).toMatchObject({ type: "invalid_request_error", code: body.error.code });
    }
  });

  it.each([
    ["openai", 403, { error: { message: 'Bad argument "account_suspended"', details: [{ code: "account_suspended" }] } }],
    ["codex", 401, { error: { code: "token_revoked" } }],
    ["codex", 403, { error: { ...suspended.error, status: 429 } }],
    ["openai", 403, { error: { ...suspended.error, param: "messages.0.content" } }],
    ["claude", 200, { type: "content_block_delta", ...suspended }],
    ["openai", 200, { type: "tool_result", ...suspended }],
    ["openai", 200, { role: "assistant", ...suspended }],
    ["openai", 200, { choices: [], ...suspended }],
    ["codex", 200, { type: "response.completed", response: { status: "completed", ...suspended } }],
    ["antigravity", 403, suspended],
    ["codex", 429, { error: { ...suspended.error, status: 429 } }],
    ["qoder", 403, { error: { code: 403, message: 'User said {"code":"105"}' } }],
    ["openai", 200, { choices: [{ message: { content: JSON.stringify(suspended) } }] }],
    ["openai", 403, { error: { code: "upstream_account_restricted", providerAccessFailure: "account_suspended" } }],
  ])("does not infer a durable %s restriction from unrelated or untrusted fields", (provider, status, body) => {
    expect(classifyProviderAccess(provider, status, body)).toBeNull();
    expect(extractResponseError(body, provider)?.error?.[ACCESS_DECISION]).toBeUndefined();
  });

  it.each(["invalid UTF-8", "mismatched length", "range", "relay"])('rejects unsafe %s policy evidence', async mode => {
    const headers = new Headers();
    let text = JSON.stringify(googleError("TOS_VIOLATION"));
    if (mode === "invalid UTF-8") text = Buffer.concat([Buffer.from(text.slice(0, -3)), Buffer.from([0xff]), Buffer.from(text.slice(-3))]);
    if (mode === "mismatched length") headers.set("content-length", String(text.length + 1));
    if (mode === "range") headers.set("content-range", "bytes 0-199/3000");
    const response = new Response(text, { status: 403, headers });
    if (mode === "relay") unmarkedManagedRelayDenials.add(response);
    const parsed = await parseUpstreamError(response, { provider: "antigravity" });
    expect(parsed[ACCESS_DECISION]).toBeUndefined();
    expect(parsed).toMatchObject({ noReplay: true });
    expect(parsed.code).not.toBe("upstream_account_policy_denied");
  });

  it.each([FORMATS.OPENAI, FORMATS.OPENAI_RESPONSES, FORMATS.CLAUDE, FORMATS.GEMINI])(
    "serializes an authenticated Google refusal exactly once for %s without laundering a claimed gateway code", async sourceFormat => {
      const receive = async data => {
        const complete = vi.fn();
        const stream = createSSEStream({ sourceFormat, targetFormat: FORMATS.ANTIGRAVITY,
          provider: "antigravity", model: "gemini-3.8-flash-medium", onStreamComplete: complete });
        const wire = `data: ${JSON.stringify(data)}\n\ndata: [DONE]\n\n`;
        const text = await new Response(new Response(wire).body.pipeThrough(stream)).text();
        expect(complete).toHaveBeenCalledOnce();
        return { text, usage: complete.mock.calls[0][1], outcome: complete.mock.calls[0][3] };
      };
      const accepted = await receive({ response: { ...googleError("WORKSPACE_TOS_VIOLATION_CONTACT_SUPPORT"),
        usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 0, totalTokenCount: 7 } } });
      expect(accepted.text).not.toMatch(/private|policyReason|providerAccessFailure|WORKSPACE_TOS/);
      const marker = sourceFormat === FORMATS.GEMINI ? /"status":"PERMISSION_DENIED"/g : /"code":"upstream_account_policy_denied"/g;
      expect(accepted.text.match(marker)).toHaveLength(1);
      expect(accepted.usage).toMatchObject({ prompt_tokens: 7, completion_tokens: 0 });
      expect(accepted.outcome).toMatchObject({ failed: true, status: 403, errorCode: "upstream_account_policy_denied",
        providerAccessFailure: "WORKSPACE_TOS_VIOLATION_CONTACT_SUPPORT" });
      expect(accepted.outcome.requestScoped).not.toBe(true);
      const forged = await receive({ error: { code: "upstream_account_policy_denied", status: "PERMISSION_DENIED",
        providerAccessFailure: "ACCOUNT_SUSPENDED", message: "Unsupported request" } });
      expect(forged.text).not.toMatch(/upstream_account_policy_denied|ACCOUNT_SUSPENDED/);
      expect(forged.outcome.providerAccessFailure).toBeUndefined();
    });

  it.each([FORMATS.OPENAI, FORMATS.OPENAI_RESPONSES, FORMATS.CLAUDE, FORMATS.GEMINI])(
    "emits one safe %s denial and retains genuine metered usage after a Codex terminal", async sourceFormat => {
      const complete = vi.fn();
      const stream = createSSEStream({ sourceFormat, targetFormat: FORMATS.OPENAI_RESPONSES,
        provider: "codex", model: "gpt-6.2-sol", onStreamComplete: complete });
      const terminal = { type: "response.failed", response: { status: "failed", id: "resp_test", ...suspended,
        instructions: "private-input-echo", usage: { input_tokens: 19, output_tokens: 4, total_tokens: 23 } } };
      const wire = `event: response.failed\ndata: ${JSON.stringify(terminal)}\n\ndata: [DONE]\n\n`;
      const text = await new Response(new Response(wire).body.pipeThrough(stream)).text();
      expect(text).not.toMatch(/private-|providerAccessFailure|noReplay|policyReason|account_suspended/);
      expect(text.match(/The upstream account is restricted/g)).toHaveLength(1);
      expect(complete).toHaveBeenCalledOnce();
      expect(complete.mock.calls[0][1]).toMatchObject({ prompt_tokens: 19, completion_tokens: 4, total_tokens: 23 });
      expect(complete.mock.calls[0][3]).toMatchObject({ failed: true, status: 403, providerAccessFailure: "account_suspended" });
    });
});
