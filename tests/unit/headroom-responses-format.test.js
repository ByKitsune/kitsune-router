// #1998 — Headroom compression treated a Codex (openai-responses) body.input
// array as OpenAI messages: it sent Responses items to /v1/compress and then
// assigned the returned OpenAI messages back to body.input, violating the
// Responses format contract. body.input must stay Responses-shaped.
import { describe, it, expect, vi, afterEach } from "vitest";
import { compressWithHeadroom } from "../../open-sse/rtk/headroom.js";

const proxy = vi.hoisted(() => vi.fn());
vi.mock("@/shared/utils/ssrfGuard.js", async importOriginal => ({
  ...await importOriginal(), fetchPublic: proxy,
}));

describe("compressWithHeadroom openai-responses format (#1998)", () => {
  afterEach(() => {
    proxy.mockReset();
  });

  it("keeps body.input in Responses format after compressing an openai-responses request", async () => {
    // Headroom always returns compressed OpenAI-style messages.
    proxy.mockResolvedValue(Response.json({
        messages: [{ role: "user", content: "compressed text" }],
        tokens_before: 100,
        tokens_after: 90,
        tokens_saved: 10,
    }));

    const body = {
      input: [
        {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "a long original message ".repeat(20) }],
        },
      ],
    };

    const data = await compressWithHeadroom(body, {
      enabled: true, compressUserMessages: true,
      url: "http://headroom.test",
      model: "gpt-5",
      format: "openai-responses",
    });

    expect(data).not.toBeNull();
    // body.input must remain Responses items (type:"message" + content array),
    // NOT the raw OpenAI messages ({ role, content: "<string>" }) the bug produced.
    expect(Array.isArray(body.input)).toBe(true);
    expect(body.input[0]).toMatchObject({ type: "message", role: "user" });
    expect(Array.isArray(body.input[0].content)).toBe(true);
    expect(typeof body.input[0].content).not.toBe("string");
    expect(body.input[0].content[0].text).toBe("compressed text");
  });

  it("compresses message and tool output text in-place while preserving non-message items (#3571)", async () => {
    proxy.mockResolvedValue(Response.json({
        messages: [
          { role: "user", content: "investigate bug (compressed)" },
          { role: "tool", content: "ok (compressed)", tool_call_id: "call_apply_patch_123", name: "apply_patch" },
        ],
        tokens_saved: 20,
    }));

    const input = [
      {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "investigate bug with extensive diagnostic context" }],
      },
      {
        type: "function_call",
        call_id: "call_apply_patch_123",
        name: "apply_patch",
        arguments: "*** Begin Patch\n*** End Patch",
      },
      {
        type: "function_call_output",
        call_id: "call_apply_patch_123",
        output: "ok followed by extensive diagnostic context",
      },
      {
        type: "reasoning",
        summary: [{ type: "summary_text", text: "Need a plan" }],
      },
    ];
    const body = {
      input: structuredClone(input),
      tools: [
        {
          type: "custom",
          name: "apply_patch",
          format: { type: "grammar", syntax: "lark", definition: "start: /.+/" },
        },
      ],
    };
    const diagnostics = {};

    const data = await compressWithHeadroom(body, {
      enabled: true, compressUserMessages: true,
      url: "http://headroom.test",
      model: "gpt-5",
      format: "openai-responses",
      diagnostics,
    });

    expect(data).not.toBeNull();
    expect(proxy).toHaveBeenCalledTimes(1);
    // User message content was compressed
    expect(body.input[0].content[0].text).toBe("investigate bug (compressed)");
    // Function call and reasoning remain 100% intact
    expect(body.input[1]).toEqual(input[1]);
    expect(body.input[3]).toEqual(input[3]);
    // Function call output was compressed in-place
    expect(body.input[2].output).toBe("ok (compressed)");
    expect(body.input[2].call_id).toBe("call_apply_patch_123");
  });

  it("fails open if proxy response count does not match projected message count (#2132)", async () => {
    proxy.mockResolvedValue(Response.json({
        messages: [{ role: "user", content: "collapsed summary" }],
        tokens_saved: 10,
    }));

    const input = [
      {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "investigate bug with extensive diagnostic context" }],
      },
      {
        type: "function_call_output",
        call_id: "call_apply_patch_123",
        output: "ok followed by extensive diagnostic context",
      },
    ];
    const body = { input: structuredClone(input) };
    const diagnostics = {};

    const data = await compressWithHeadroom(body, {
      enabled: true, compressUserMessages: true,
      url: "http://headroom.test",
      model: "gpt-5",
      format: "openai-responses",
      diagnostics,
    });

    expect(data).toBeNull();
    expect(body.input).toEqual(input);
    expect(diagnostics.reason).toBe("proxy response did not match Responses message count");
  });
});
