import { describe, expect, it } from "vitest";
import { translateRequest } from "open-sse/translator/index.js";
import { anchorClaudeCache, normalizeClaudePassthrough } from "open-sse/translator/formats/claude.js";
import { injectSystemPrompt } from "open-sse/rtk/systemInject.js";

const model = "claude-opus-5-5";
const short = { type: "ephemeral", ttl: "5m" };
const hour = { type: "ephemeral", ttl: "1h" };
const text = (text, cache_control) => ({ type: "text", text, ...(cache_control && { cache_control }) });
const credentials = { accessToken: "sk-ant-oat-fixture" };
const send = body => translateRequest("claude", "claude", model, body, false, credentials, "claude");
const native = body => normalizeClaudePassthrough(structuredClone(body), model, null, "claude");

it("preserves a supplied four-block system, its cache scope, attribution and ordered safeguards on OAuth", () => {
  const input = {
    model, max_tokens: 512,
    system: [text("x-anthropic-billing-header: caller-owned"), text("Caller identity"),
      text("Pinned policy", { ...hour, scope: "global" }), text("Security rules\n\nWorkspace root folder: /project", short)],
    metadata: { user_id: JSON.stringify({ session_id: "session", cc_entrypoint: "caller", extension: true }) },
    safeguards: [{ type: "prompt_injection", action: "block" }],
    tools: [{ name: "mcp_read", defer_loading: true, input_schema: { type: "object", properties: {} } }],
    messages: [{ role: "user", content: "Read" }],
  };
  const original = structuredClone(input);
  const result = anchorClaudeCache(send(input), true);
  expect(result.system).toEqual(original.system);
  expect(result.metadata).toEqual(original.metadata);
  expect(result.safeguards).toEqual(original.safeguards);
  expect(result.tools).toEqual(original.tools);
  expect(input).toEqual(original);
});

it("leaves a single caller-owned cached identity first and adds no second system breakpoint after a saver", () => {
  const identity = text("You are Claude Code, Anthropic's official CLI for Claude.", short);
  const input = { model, system: [identity], messages: [{ role: "user", content: "Next" }] };
  const wire = send(input);
  injectSystemPrompt(wire, "claude", "Keep answers concise.");
  anchorClaudeCache(wire, true);
  expect(wire.system).toEqual([identity, text("Keep answers concise.")]);
  expect(input.system).toEqual([identity]);
});

describe.each([["passthrough", native], ["prepared", send]])("automatic caching on %s", (_path, prepare) => {
  const message = { role: "user", content: [text("Pinned", hour)] };
  const temporary = { role: "system", clear_at: "next_user_message", content: [text("Turn-only")] };
  it("rejects a conflicting automatic TTL behind a noncacheable final system turn", () => {
    const input = { model, cache_control: short, messages: [message, temporary] };
    expect(() => prepare(input)).toThrow(expect.objectContaining({ code: "unsupported_parameter", param: "cache_control.ttl" }));
  });
  it("keeps matching TTLs, but will not skip an unmarked newer user prompt", () => {
    const input = { model, cache_control: hour, messages: [message, temporary] };
    expect(prepare(input).messages).toEqual(input.messages);
    const wire = prepare({ model, cache_control: short, messages: [message, temporary, { role: "user", content: "Continue" }] });
    expect(wire.messages[0].content[0].cache_control).toEqual(hour);
    expect(wire.cache_control).toEqual(short);
  });
});

it("drops only the foreign server reply, not client results with reused IDs on either side", () => {
  const use = { role: "assistant", content: [{ type: "tool_use", name: "lookup", id: "shared", input: {} }] };
  const foreign = { role: "assistant", content: [{ type: "server_tool_use", name: "other", id: "shared", input: {} }] };
  const result = (content, is_error) => ({ role: "user", content: [{ type: "tool_result", tool_use_id: "shared", content, is_error }] });
  const before = result("first", false);
  const after = result("last", true);
  const wire = native({ model, messages: [use, before, foreign, result("foreign output", false), use, after] });
  expect(wire.messages).toEqual([use, before, use, after]);
  const reopened = native({ model, messages: [foreign, use, after] });
  expect(reopened.messages).toEqual([use, after]);
});
