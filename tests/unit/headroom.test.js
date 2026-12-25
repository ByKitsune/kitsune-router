import { describe, it, expect, vi, afterEach } from "vitest";
import { compressWithHeadroom, formatHeadroomLog, formatHeadroomSizeLog, isHeadroomPhantomSavings } from "../../open-sse/rtk/headroom.js";

const proxy = vi.hoisted(() => vi.fn());
vi.mock("@/shared/utils/ssrfGuard.js", async importOriginal => ({
  ...await importOriginal(), fetchPublic: proxy, fetchTrustedLocal: proxy,
}));

afterEach(() => {
  proxy.mockReset();
});

describe("compressWithHeadroom", () => {
  it("no-ops when disabled", async () => {
    const body = { messages: [{ role: "user", content: "hello" }] };

    const stats = await compressWithHeadroom(body, { enabled: false, url: "http://localhost:8787" });

    expect(stats).toBeNull();
    expect(proxy).not.toHaveBeenCalled();
    expect(body.messages[0].content).toBe("hello");
  });

  it("compresses messages in-place", async () => {
    proxy.mockImplementation(async () => new Response(JSON.stringify({
      messages: [{ role: "user", content: "short" }],
      tokens_before: 100,
      tokens_after: 20,
      tokens_saved: 80,
    }), { status: 200 }));
    const body = { messages: [{ role: "user", content: "long original context" }] };

    const stats = await compressWithHeadroom(body, { enabled: true, url: "http://headroom:8787/", model: "gpt-4o", compressUserMessages: true });

    expect(body.messages[0].content).toBe("short");
    expect(stats.tokens_saved).toBe(80);
    expect(proxy).toHaveBeenCalledWith("http://headroom:8787/v1/compress", expect.objectContaining({ method: "POST" }), { maxRedirects: 0 });
    expect(JSON.parse(proxy.mock.calls[0][1].body)).toMatchObject({
      model: "gpt-4o",
      messages: [{ role: "user", content: "long original context" }],
    });
  });

  it("compresses responses input in-place", async () => {
    proxy.mockImplementation(async () => new Response(JSON.stringify({
      messages: [{ role: "user", content: "short" }],
    }), { status: 200 }));
    const body = { input: [{ role: "user", content: "long original context" }] };

    await compressWithHeadroom(body, { enabled: true, url: "http://localhost:8787", compressUserMessages: true });

    expect(body.input[0].content).toBe("short");
  });

  it("compresses Kiro conversationState history/currentMessage in-place", async () => {
    let requestPayload;
    proxy.mockImplementation(async (_url, init) => {
      requestPayload = JSON.parse(init.body);
      return new Response(JSON.stringify({
        messages: [
          { role: "user", content: "compressed earlier user" },
          { role: "assistant", content: "compressed assistant", tool_calls: [{ id: "tool_1", type: "function", function: { name: "read_file", arguments: "{\"path\":\"a.js\"}" } }] },
          { role: "system", content: "compressed system instruction" },
          { ...requestPayload.messages[3], content: "compressed current user" },
          { role: "tool", content: [{ type: "text", text: "compressed tool output" }], tool_call_id: "tool_1" },
        ],
        tokens_before: 100,
        tokens_after: 40,
        tokens_saved: 60,
      }), { status: 200 });
    });
    const body = {
      profileArn: "arn:test",
      conversationState: {
        chatTriggerType: "MANUAL",
        conversationId: "conv-1",
        history: [
          {
            userInputMessage: {
              content: "earlier user requires exact correlation",
              modelId: "claude-sonnet-4.5",
            },
          },
          {
            assistantResponseMessage: {
              content: "assistant response with a long commentary",
              toolUses: [
                {
                  toolUseId: "tool_1",
                  name: "read_file",
                  input: { path: "a.js" },
                },
              ],
            },
          },
        ],
        currentMessage: {
          userInputMessage: {
            content: "current user request with additional details",
            modelId: "claude-sonnet-4.5",
            systemInstruction: "native system instruction containing additional details",
            userInputMessageContext: {
              tools: [{ toolSpecification: { name: "read_file" } }],
              toolResults: [
                {
                  toolUseId: "tool_1",
                  status: "success",
                  content: [{ text: "long tool output containing additional details" }],
                },
              ],
            },
          },
        },
      },
    };

    const stats = await compressWithHeadroom(body, {
      enabled: true,
      url: "http://localhost:8787",
      model: "claude-sonnet-4.5",
      format: "kiro",
      compressUserMessages: true,
    });

    expect(stats.tokens_saved).toBe(60);
    expect(requestPayload).toEqual({
      model: "claude-sonnet-4.5",
      config: { compress_user_messages: true },
      messages: [
        { role: "user", content: "earlier user requires exact correlation" },
        {
          role: "assistant",
          content: "assistant response with a long commentary",
          tool_calls: [
            {
              id: "tool_1",
              type: "function",
              function: { name: "read_file", arguments: "{\"path\":\"a.js\"}" },
            },
          ],
        },
        { role: "system", content: "native system instruction containing additional details" },
        { role: "user", content: "current user request with additional details", name: expect.any(String) },
        { role: "tool", content: "long tool output containing additional details", tool_call_id: "tool_1" },
      ],
    });
    expect(body.conversationState.history[0].userInputMessage.content).toBe("compressed earlier user");
    expect(body.conversationState.history[1].assistantResponseMessage.content).toBe("compressed assistant");
    expect(body.conversationState.currentMessage.userInputMessage.systemInstruction).toBe("compressed system instruction");
    expect(body.conversationState.currentMessage.userInputMessage.content).toBe("compressed current user");
    expect(body.conversationState.currentMessage.userInputMessage.userInputMessageContext.toolResults[0].content[0].text)
      .toBe("compressed tool output");
    expect(body.profileArn).toBe("arn:test");
    expect(body.conversationState.currentMessage.userInputMessage.userInputMessageContext.tools)
      .toEqual([{ toolSpecification: { name: "read_file" } }]);
  });

  it("fails open when Kiro Headroom output does not preserve message order", async () => {
    proxy.mockImplementation(async () => new Response(JSON.stringify({
      messages: [{ role: "assistant", content: "wrong role" }],
      tokens_saved: 10,
    }), { status: 200 }));
    const body = {
      conversationState: {
        currentMessage: {
          userInputMessage: {
            content: "original",
            modelId: "claude-sonnet-4.5",
          },
        },
        history: [],
      },
    };
    const original = structuredClone(body);
    const diagnostics = {};

    const stats = await compressWithHeadroom(body, {
      enabled: true,
      url: "http://localhost:8787",
      model: "claude-sonnet-4.5",
      format: "kiro",
      diagnostics,
    });

    expect(stats).toBeNull();
    expect(body).toEqual(original);
    expect(diagnostics.reason).toBe("proxy response did not preserve Kiro message order");
  });

  it("fails open on bad response", async () => {
    proxy.mockImplementation(async () => new Response(JSON.stringify({ error: "bad" }), { status: 500 }));
    const body = { messages: [{ role: "user", content: "long" }] };

    const stats = await compressWithHeadroom(body, { enabled: true, url: "http://localhost:8787" });

    expect(stats).toBeNull();
    expect(body.messages[0].content).toBe("long");
  });

  it.each([
    ["empty text", { content: "  " }],
    ["CCR pointer", { content: "<<ccr:abc123,string,300B>>" }],
    ["mixed media", { content: [{ type: "text", text: "ok" }, { type: "image_url", image_url: "invalid" }] }],
    ["role change", { role: "assistant" }],
    ["mismatched ID", { tool_call_id: "a" }],
    ["expanded UTF-8", { content: "界".repeat(40) }],
    ["expanded JSON escapes", { content: "\\\\".repeat(40) }],
  ])("applies no edits when a late proxy result has %s", async (_name, replacement) => {
    const body = { messages: [
      { role: "tool", tool_call_id: "a", content: "a".repeat(100) },
      { role: "tool", tool_call_id: "b", content: "b".repeat(100) },
    ] };
    const original = structuredClone(body);
    proxy.mockResolvedValue(Response.json({ messages: [
      { role: "tool", tool_call_id: "a", content: "valid reduction" },
      { role: "tool", tool_call_id: "b", content: "short", ...replacement },
    ] }));
    expect(await compressWithHeadroom(body, { enabled: true, url: "https://compressor.invalid" })).toBeNull();
    expect(body).toEqual(original);
    expect(proxy).toHaveBeenCalledOnce();
  });

  it.each([
    { tokens_before: 100, tokens_after: 90, tokens_saved: 60 },
    { tokens_saved: "message content from the proxy" },
    { tokens_saved: 0 },
    { ccr_hashes: ["hash"] },
    { error: "compression failed" },
  ])("rejects inconsistent statistics and retrieval metadata: %j", async metadata => {
    const body = { messages: [{ role: "assistant", content: "long original content" }] };
    proxy.mockResolvedValue(Response.json({ ...metadata, messages: [{ role: "assistant", content: "short" }] }));
    expect(await compressWithHeadroom(body, { enabled: true, url: "https://compressor.invalid" })).toBeNull();
    expect(body.messages[0].content).toBe("long original content");
  });

  it("discards proxy edits to user text unless explicitly enabled", async () => {
    const body = { messages: [{ role: "user", content: "Imagine a world of light" }] };
    proxy.mockResolvedValue(Response.json({ messages: [{ role: "user", content: "Imagine" }] }));
    expect(await compressWithHeadroom(body, { enabled: true, url: "https://compressor.invalid" })).toBeNull();
    expect(body.messages[0].content).toBe("Imagine a world of light");
  });

  it("never reports phantom savings on a no-op or an explicitly skipped operation", async () => {
    for (const flags of [{}, { compression_skipped: true }, { compressed: false }]) {
      const body = { messages: [{ role: "assistant", content: "full response" }] };
      proxy.mockResolvedValue(Response.json({
        ...flags, tokens_saved: 100, messages: [{ role: "assistant", content: Object.keys(flags).length ? "short" : "full response" }],
      }));
      const stats = await compressWithHeadroom(body, { enabled: true, url: "https://compressor.invalid" });
      expect(body.messages[0].content).toBe("full response");
      expect(formatHeadroomLog(stats)).toContain("no change");
      expect(stats.tokens_saved).toBeUndefined();
    }
  });

  it("does not misclassify real history reductions under a much larger fixed tool schema", async () => {
    const body = { messages: [{ role: "assistant", content: "a".repeat(1000) }], tools: [{ description: "b".repeat(50_000) }] };
    const diagnostics = {};
    proxy.mockResolvedValue(Response.json({ messages: [{ role: "assistant", content: "short" }], tokens_saved: 180 }));
    const stats = await compressWithHeadroom(body, { enabled: true, url: "https://compressor.invalid", diagnostics });
    expect(diagnostics.after.bodyBytes).toBe(Buffer.byteLength(JSON.stringify(body)));
    expect(diagnostics.after.messageBytes).toBeLessThan(diagnostics.before.messageBytes / 2);
    expect(isHeadroomPhantomSavings(stats, diagnostics)).toBe(false);
  });

  it("cancels a pending body read on caller abort without changing the request", async () => {
    const body = { messages: [{ role: "assistant", content: "long original response" }] };
    const cancel = vi.fn();
    const controller = new AbortController();
    const response = new Response(new ReadableStream({
      pull() { controller.abort(new Error("client left")); }, cancel,
    }, { highWaterMark: 0 }));
    proxy.mockResolvedValue(response);
    const diagnostics = {};
    const result = await compressWithHeadroom(body, { signal: controller.signal, enabled: true, url: "https://compressor.invalid", diagnostics });
    expect(result).toBeNull();
    expect(diagnostics.reason).toBe("cancelled");
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.messages[0].content).toBe("long original response");
  });

  it("discards stale candidates and leaves earlier text unchanged when a late target is not writable", async () => {
    for (const frozen of [false, true]) {
      const first = { role: "tool", tool_call_id: "a", content: "long original result a" };
      const last = { role: "tool", tool_call_id: "b", content: "long original result b" };
      if (frozen) Object.freeze(last);
      proxy.mockImplementation(async () => {
        if (!frozen) last.content = "changed by the owner";
        return Response.json({ messages: [{ ...first, content: "short" }, { ...last, content: "short" }] });
      });
      const result = await compressWithHeadroom({ messages: [first, last] }, { enabled: true, url: "https://compressor.invalid" });
      expect(result).toBeNull();
      expect(first.content).toBe("long original result a");
      expect(last.content).toBe(frozen ? "long original result b" : "changed by the owner");
    }
  });

  it("rejects truncated UTF-8 and advertised excessive response sizes", async () => {
    for (const response of [
      new Response(new Uint8Array([123, 34, 238])),
      new Response("{}", { headers: { "content-length": "20000000" } }),
    ]) {
      const body = { messages: [{ role: "assistant", content: "long original response" }] };
      const diagnostics = {};
      proxy.mockResolvedValue(response);
      expect(await compressWithHeadroom(body, { enabled: true, url: "https://compressor.invalid", diagnostics })).toBeNull();
      expect(diagnostics.reason).toBe("invalid proxy response");
      expect(body.messages[0].content).toBe("long original response");
    }
  });

  it("skips unknown shapes", async () => {
    const body = { unknownField: "long text that has no messages, input, or contents" };

    const stats = await compressWithHeadroom(body, { enabled: true, url: "http://localhost:8787" });

    expect(stats).toBeNull();
    expect(proxy).not.toHaveBeenCalled();
  });
});

describe("formatHeadroomLog", () => {
  it("formats reported token deltas without implying provider billing savings", () => {
    expect(formatHeadroomLog({ tokens_before: 100, tokens_after: 25, tokens_saved: 75 }))
      .toBe("reported token delta=75 before=100 after=25 (75.0%)");
  });

  it("reports effective payload, tool-schema, and tool-history sizes", () => {
    expect(formatHeadroomSizeLog({
      before: { bodyBytes: 1000, messageBytes: 800, toolSchemaBytes: 100, toolHistoryBytes: 500 },
      after: { bodyBytes: 900, messageBytes: 700, toolSchemaBytes: 100, toolHistoryBytes: 400 },
    })).toContain("tools=100B→100B toolHistory=500B→400B effective=10.0%");
  });
});
