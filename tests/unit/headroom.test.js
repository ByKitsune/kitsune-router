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
          { role: "assistant", content: "compressed assistant" },
          { ...requestPayload.messages[2], content: "compressed current user" },
          { role: "tool", name: "read_file", content: [{ type: "text", text: "compressed tool output" }], tool_call_id: "tool_1" },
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
                  input: { path: "a.log" },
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
        { role: "assistant", content: "assistant response with a long commentary" },
        { role: "user", content: "current user request with additional details", name: expect.any(String) },
        { role: "tool", name: "read_file", content: "long tool output containing additional details", tool_call_id: "tool_1" },
      ],
    });
    expect(body.conversationState.history[0].userInputMessage.content).toBe("compressed earlier user");
    expect(body.conversationState.history[1].assistantResponseMessage.content).toBe("compressed assistant");
    expect(body.conversationState.currentMessage.userInputMessage.systemInstruction).toBe("native system instruction containing additional details");
    expect(body.conversationState.history[1].assistantResponseMessage.toolUses[0].input).toEqual({ path: "a.log" });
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
      compressUserMessages: true,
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
    ["retrieval hash", { metadata: { ccr_hash: "external" } }],
    ["retrieval part", { content: [{ type: "text", ccr_hash: "external", text: "short" }] }],
    ["failed tool", { status: "failed" }],
    ["error trace", { content: "[tool_error]\nno" }],
    ["unpaired surrogate", { content: "unusable \ud800" }],
    ["signed text", { content: [{ type: "text", text: "short", signature: "not ordinary text" }] }],
    ["extra tool metadata", { tool_calls: [{ id: "forged" }] }],
    ["injected parts", { content: [{ type: "text", text: "one" }, { type: "text", text: "two" }] }],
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
    { tokens_saved: 10, stats: { saved_tokens: 9 } },
    { tokens_before: 40, tokens_after: 10, original_tokens: 80 },
    { tokens_before: 40, tokens_after: 10, stats: { compressed_tokens: "10" } },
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
    expect(proxy).not.toHaveBeenCalled();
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

  it("releases a cancelled request before late proxy headers and discards the late body", async () => {
    const body = { messages: [{ role: "assistant", content: "preserve this text" }] };
    const controller = new AbortController();
    const diagnostics = {};
    const pending = Promise.withResolvers();
    const released = Promise.withResolvers();
    proxy.mockReturnValue(pending.promise);
    const response = compressWithHeadroom(body, {
      enabled: true, url: "https://compressor.invalid", signal: controller.signal, diagnostics,
    });
    controller.abort(new Error("left"));
    expect(await response).toBeNull();
    expect(diagnostics.reason).toBe("cancelled");
    pending.resolve(new Response(new ReadableStream({ cancel: released.resolve })));
    await released.promise;
    expect(body.messages[0].content).toBe("preserve this text");
  });

  it("bounds a stalled proxy header wait and retains the original body", async () => {
    const body = { messages: [{ role: "assistant", content: "preserve this text" }] };
    const diagnostics = {};
    const pending = Promise.withResolvers();
    proxy.mockReturnValue(pending.promise);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const response = compressWithHeadroom(body, { enabled: true, url: "https://compressor.invalid", timeoutMs: 100, diagnostics });
      await vi.advanceTimersByTimeAsync(100);
      expect(await response).toBeNull();
      expect(diagnostics.reason).toBe("compression timed out");
      expect(body.messages[0].content).toBe("preserve this text");
    } finally {
      pending.reject(new Error("late network failure"));
      vi.useRealTimers();
    }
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

  it.each(["detach", "rename", "failure", "swap"])("discards all proposals if the owner changes history: %s", async operation => {
    const first = { role: "tool", tool_call_id: "one", content: "long original result one" };
    const last = { role: "tool", tool_call_id: "two", content: "long original result two" };
    const body = { messages: [first, last] };
    const diagnostics = {};
    proxy.mockImplementation(async (_url, init) => {
      const { messages } = JSON.parse(init.body);
      if (operation === "detach") body.messages[1] = { ...last };
      if (operation === "rename") last.tool_call_id = "other";
      if (operation === "failure") last.is_error = true;
      if (operation === "swap") body.messages.reverse();
      return Response.json({ messages: messages.map(m => ({ ...m, content: "short" })) });
    });
    expect(await compressWithHeadroom(body, { enabled: true, url: "https://compressor.invalid", diagnostics })).toBeNull();
    expect(diagnostics.reason).toBe("message history changed");
    expect(first.content).toBe("long original result one");
    expect(last.content).toBe("long original result two");
  });

  it("does not replace tool text when the proxy edits a disabled user turn in the same response", async () => {
    const body = { messages: [
      { role: "user", content: "Do not change anything without approval." },
      { role: "tool", tool_call_id: "id", content: "long diagnostics ".repeat(50) },
    ] };
    const before = structuredClone(body);
    proxy.mockResolvedValue(Response.json({ messages: body.messages.map(m => ({ ...m, content: "short" })) }));
    expect(await compressWithHeadroom(body, { enabled: true, url: "https://compressor.invalid" })).toBeNull();
    expect(body).toEqual(before);
    expect(proxy).toHaveBeenCalledOnce();
  });

  it("discards an otherwise valid response with a truncated declared length", async () => {
    const body = { messages: [{ role: "assistant", content: "long original response" }] };
    const diagnostics = {};
    proxy.mockResolvedValue(Response.json({ messages: [{ role: "assistant", content: "short" }] },
      { headers: { "content-length": "400" } }));
    const result = await compressWithHeadroom(body, { enabled: true, url: "https://compressor.invalid", diagnostics });
    expect(result).toBeNull();
    expect(diagnostics.reason).toBe("incomplete proxy response");
    expect(body.messages[0].content).toBe("long original response");
  });

  it("does not leave successful size diagnostics on a later skipped request", async () => {
    const body = { messages: [{ role: "assistant", content: "long original response" }] };
    const diagnostics = {};
    const options = { enabled: true, url: "https://compressor.invalid", diagnostics };
    proxy.mockResolvedValueOnce(Response.json({ messages: [{ role: "assistant", content: "short" }] }));
    await compressWithHeadroom(body, options);
    expect(formatHeadroomSizeLog(diagnostics)).toContain("body=");
    proxy.mockResolvedValueOnce(Response.json({ compression_skipped: true }));
    expect(await compressWithHeadroom(body, options)).toEqual({ compression_skipped: true });
    expect(formatHeadroomSizeLog(diagnostics)).toBe("");
  });

  it("count-bounds many tiny parts before transmission", async () => {
    const body = { messages: [{ role: "assistant", content: Array.from({ length: 8200 }, () => ({ type: "text", text: "a" })) }] };
    const diagnostics = {};
    expect(await compressWithHeadroom(body, { enabled: true, url: "https://compressor.invalid", diagnostics })).toBeNull();
    expect(proxy).not.toHaveBeenCalled();
    expect(diagnostics.reason).toContain("size limit");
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
