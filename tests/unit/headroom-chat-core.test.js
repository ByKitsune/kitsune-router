import { describe, it, expect, vi, beforeEach } from "vitest";
import { dedupLog } from "../../open-sse/rtk/filters/dedupLog.js";

const { executeMock, proxy } = vi.hoisted(() => ({
  executeMock: vi.fn(), proxy: vi.fn(),
}));

vi.mock("@/shared/utils/ssrfGuard.js", async importOriginal => ({
  ...await importOriginal(), fetchTrustedLocal: proxy, fetchPublic: proxy,
}));

vi.mock("../../open-sse/executors/index.js", () => ({
  getExecutor: () => ({
    noAuth: true,
    execute: executeMock,
  }),
}));

vi.mock("../../open-sse/utils/requestLogger.js", () => ({
  createRequestLogger: async () => ({
    logClientRawRequest: vi.fn(),
    logRawRequest: vi.fn(),
    logTargetRequest: vi.fn(),
    logProviderResponse: vi.fn(),
    logConvertedResponse: vi.fn(),
    logError: vi.fn(),
  }),
}));

vi.mock("../../open-sse/utils/stream.js", () => ({
  COLORS: { red: "", reset: "" },
  createPassthroughStreamWithLogger: vi.fn(() => new TransformStream()),
}));

vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(),
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  enqueueRequestUsage: vi.fn(async entry => ({ accepted: true, eventId: entry.eventId })),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

describe("handleChatCore Headroom diagnostics", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    proxy.mockImplementation(async (url) => {
      if (String(url).includes("/v1/compress")) {
        throw Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:8787"), { code: "ECONNREFUSED" });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    executeMock.mockResolvedValue({
      response: new Response(JSON.stringify({
        id: "chatcmpl-test",
        object: "chat.completion",
        choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop", index: 0 }],
      }), { status: 200, headers: { "content-type": "application/json" } }),
      url: "https://api.openai.com/v1/chat/completions",
      headers: {},
      transformedBody: null,
    });
  });

  it("does not start a new generation after the attempt window closes during preparation", async () => {
    const result = await handleChatCore({
      body: { model: "gpt-4o", stream: false, messages: [{ role: "user", content: "hello" }] },
      modelInfo: { provider: "openai", model: "gpt-4o" },
      credentials: { apiKey: "test-key", providerSpecificData: {} },
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      attemptBudget: { expired: () => true },
    });
    expect(result).toMatchObject({ status: 503, localRoutingFailure: true });
    expect(result.response.headers.get("x-should-retry")).not.toBe("false");
    expect(executeMock).not.toHaveBeenCalled();
  });

  it("logs why Headroom was skipped on chat completions", async () => {
    const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() };

    await handleChatCore({
      body: { model: "gpt-4o", stream: false, messages: [{ role: "user", content: "hello" }] },
      modelInfo: { provider: "openai", model: "gpt-4o" },
      credentials: { apiKey: "test-key", providerSpecificData: {} },
      log,
      connectionId: "test-conn",
      headroomEnabled: true,
      headroomTrustedLocal: true,
      headroomUrl: "http://localhost:8787",
      headroomCompressUserMessages: true,
      rtkEnabled: false,
      cavemanEnabled: false,
      ponytailEnabled: false,
      clientRawRequest: {
        endpoint: "/v1/chat/completions",
        body: {},
        headers: { accept: "application/json" },
      },
    });

    expect(log.warn).toHaveBeenCalledWith(
      "HEADROOM",
      expect.stringContaining("skipped: request failed")
    );
    expect(log.warn).toHaveBeenCalledWith(
      "HEADROOM",
      expect.stringContaining("ECONNREFUSED")
    );
    expect(log.warn).toHaveBeenCalledWith(
      "HEADROOM",
      expect.stringContaining("http://localhost:8787/v1/compress")
    );
  });

    it("defaults an omitted stream field to a JSON response", async () => {
      const result = await handleChatCore({
        body: { model: "gpt-4o", messages: [{ role: "user", content: "hello" }] },
        modelInfo: { provider: "openai", model: "gpt-4o" },
        credentials: { apiKey: "test-key", providerSpecificData: {} },
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
        connectionId: "test-conn",
        headroomEnabled: false,
        rtkEnabled: false,
        cavemanEnabled: false,
        ponytailEnabled: false,
        pxpipeEnabled: false,
      });

      expect(result.success).toBe(true);
      expect(result.response.headers.get("content-type")).toContain("application/json");
      expect(await result.response.json()).toMatchObject({ object: "chat.completion" });
    });

  it("scrubs credentials and query strings from Headroom fetch errors", async () => {
    const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() };

    proxy.mockImplementation(async () => {
      throw new Error("failed to fetch https://user:secret@example.com:8787/proxy/v1/compress?token=abc123");
    });

    await handleChatCore({
      body: { model: "gpt-4o", stream: false, messages: [{ role: "user", content: "hello" }] },
      modelInfo: { provider: "openai", model: "gpt-4o" },
      credentials: { apiKey: "test-key", providerSpecificData: {} },
      log,
      connectionId: "test-conn",
      headroomEnabled: true,
      headroomTrustedLocal: true,
      headroomUrl: "https://example.com:8787/proxy?token=abc123",
      headroomCompressUserMessages: true,
      rtkEnabled: false,
      cavemanEnabled: false,
      ponytailEnabled: false,
      clientRawRequest: {
        endpoint: "/v1/chat/completions",
        body: {},
        headers: { accept: "application/json" },
      },
    });

    const logs = JSON.stringify(log.warn.mock.calls);
    expect(logs).toContain("https://example.com:8787/v1/compress");
    expect(logs).not.toContain("user");
    expect(logs).not.toContain("secret");
    expect(logs).not.toContain("abc123");
  });

  it("masks credentials and query strings in Headroom endpoint diagnostics", async () => {
    const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() };

    await handleChatCore({
      body: { model: "gpt-4o", stream: false, messages: [{ role: "user", content: "hello" }] },
      modelInfo: { provider: "openai", model: "gpt-4o" },
      credentials: { apiKey: "test-key", providerSpecificData: {} },
      log,
      connectionId: "test-conn",
      headroomEnabled: true,
      headroomTrustedLocal: true,
      headroomUrl: "https://example.com:8787/proxy?token=abc123",
      headroomCompressUserMessages: true,
      rtkEnabled: false,
      cavemanEnabled: false,
      ponytailEnabled: false,
      clientRawRequest: {
        endpoint: "/v1/chat/completions",
        body: {},
        headers: { accept: "application/json" },
      },
    });

    const logs = JSON.stringify(log.warn.mock.calls);
    expect(proxy).toHaveBeenCalledWith(
      "https://example.com:8787/proxy/v1/compress?token=abc123",
      expect.any(Object), { maxRedirects: 0 }
    );
    expect(logs).toContain("https://example.com:8787/v1/compress");
    expect(logs).not.toContain("user");
    expect(logs).not.toContain("secret");
    expect(logs).not.toContain("abc123");
  });

  it("sends Headroom-compressed messages to the provider executor", async () => {
    const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const original = "very large context that should be replaced";
    const compressed = "compressed context";

    proxy.mockImplementation(async (url) => {
      if (String(url).includes("/v1/compress")) {
        return new Response(JSON.stringify({
          messages: [{ role: "user", content: compressed }],
          tokens_before: 100,
          tokens_after: 10,
          tokens_saved: 90,
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });

    await handleChatCore({
      body: { model: "gpt-4o", stream: false, messages: [{ role: "user", content: original }] },
      modelInfo: { provider: "openai", model: "gpt-4o" },
      credentials: { apiKey: "test-key", providerSpecificData: {} },
      log,
      connectionId: "test-conn",
      headroomEnabled: true,
      headroomTrustedLocal: true,
      headroomUrl: "http://localhost:8787",
      headroomCompressUserMessages: true,
      rtkEnabled: false,
      cavemanEnabled: false,
      ponytailEnabled: false,
      clientRawRequest: {
        endpoint: "/v1/chat/completions",
        body: {},
        headers: { accept: "application/json" },
      },
    });

    expect(executeMock).toHaveBeenCalledWith(expect.objectContaining({
      body: expect.objectContaining({
        messages: [{ role: "user", content: compressed }],
      }),
    }));
    expect(JSON.stringify(executeMock.mock.calls[0][0].body)).not.toContain(original);
    expect(log.info).toHaveBeenCalledWith("HEADROOM", expect.stringContaining("reported token delta=90 before=100 after=10"));
    expect(log.info).toHaveBeenCalledWith("HEADROOM", expect.stringContaining("body="));
    expect(log.info).toHaveBeenCalledWith("HEADROOM", expect.stringContaining("messages="));

    const logs = JSON.stringify([...log.info.mock.calls, ...log.warn.mock.calls]);
    expect(logs).not.toContain("saved");
    expect(logs).not.toContain(original);
  });

  it("warns when Headroom reports savings but outbound body barely shrinks", async () => {
    const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const original = "x".repeat(1000);
    const nearlySame = "x".repeat(990);

    proxy.mockImplementation(async (url) => {
      if (String(url).includes("/v1/compress")) {
        return new Response(JSON.stringify({
          messages: [{ role: "user", content: nearlySame }],
          tokens_before: 1000,
          tokens_after: 100,
          tokens_saved: 900,
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });

    await handleChatCore({
      body: { model: "gpt-4o", stream: false, messages: [{ role: "user", content: original }] },
      modelInfo: { provider: "openai", model: "gpt-4o" },
      credentials: { apiKey: "test-key", providerSpecificData: {} },
      log,
      connectionId: "test-conn",
      headroomEnabled: true,
      headroomTrustedLocal: true,
      headroomUrl: "http://localhost:8787",
      headroomCompressUserMessages: true,
      rtkEnabled: false,
      cavemanEnabled: false,
      ponytailEnabled: false,
      clientRawRequest: {
        endpoint: "/v1/chat/completions",
        body: {},
        headers: { accept: "application/json" },
      },
    });

    expect(log.warn).toHaveBeenCalledWith(
      "HEADROOM",
      expect.stringContaining("reported token delta, but outbound JSON shrank <5%; provider may bill near-original payload")
    );
  });

  it("passes a compressed native Responses tool result to Codex without modifying borrowed history", async () => {
    const original = "long diagnostics ".repeat(100);
    const input = [
      { type: "message", role: "user", content: [{ type: "input_text", text: "inspect this" }] },
      { type: "reasoning", id: "rs_prior", encrypted_content: "opaque", summary: [] },
      { type: "function_call", call_id: "call_read", name: "read", arguments: "{}" },
      { type: "function_call_output", call_id: "call_read", output: original },
    ];
    const body = { model: "gpt-5.4", stream: false, input, instructions: "operator instruction" };
    const before = structuredClone(body);
    proxy.mockImplementation(async (_url, init) => {
      const { messages } = JSON.parse(init.body);
      return Response.json({ messages: messages.map(message => message.role === "tool"
        ? { ...message, content: "compact diagnostics" } : message), tokens_saved: 80 });
    });
    await handleChatCore({
      body, sourceFormatOverride: "openai-responses",
      modelInfo: { provider: "codex", model: body.model },
      credentials: { accessToken: "synthetic", providerSpecificData: {} },
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      headroomEnabled: true, headroomTrustedLocal: true, headroomUrl: "http://127.0.0.1:8787",
      clientRawRequest: { endpoint: "/v1/responses", body, headers: {} },
    });
    expect(body).toEqual(before);
    expect(proxy).toHaveBeenCalledOnce();
    expect(JSON.stringify(proxy.mock.calls)).not.toContain("opaque");
    const sent = executeMock.mock.calls[0][0].body;
    expect(sent.input).toContainEqual(expect.objectContaining({
      type: "function_call_output", call_id: "call_read", output: "compact diagnostics",
    }));
    expect(sent.input).toContainEqual(expect.objectContaining({ type: "reasoning", encrypted_content: "opaque", summary: [] }));
    expect(JSON.stringify(sent)).not.toContain(original);
  });

  it("delivers compressed CommandCode tool text through the native params envelope", async () => {
    const original = "long trace ".repeat(100);
    const body = { model: "test-model", stream: false, messages: [
      { role: "user", content: "inspect this" },
      { role: "assistant", content: null, tool_calls: [{ type: "function", id: "call_read", function: { name: "read", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "call_read", content: original },
    ] };
    proxy.mockImplementation(async (_url, init) => {
      const { messages } = JSON.parse(init.body);
      return Response.json({ messages: messages.map(message => message.role === "tool"
        ? { ...message, content: "compact trace" } : message), tokens_saved: 90 });
    });
    await handleChatCore({
      body, sourceFormatOverride: "openai", modelInfo: { provider: "commandcode", model: body.model },
      credentials: { apiKey: "synthetic", providerSpecificData: {} },
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      headroomEnabled: true, headroomTrustedLocal: true, headroomUrl: "http://127.0.0.1:8787",
      clientRawRequest: { endpoint: "/v1/chat/completions", body, headers: {} },
    });
    expect(proxy).toHaveBeenCalledOnce();
    const sent = executeMock.mock.calls[0][0].body;
    expect(sent.params.messages).toContainEqual(expect.objectContaining({
      role: "tool", content: [expect.objectContaining({
        type: "tool-result", toolCallId: "call_read", output: { type: "text", value: "compact trace" },
      })],
    }));
    expect(JSON.stringify(sent)).not.toContain(original);
    expect(body.messages[2].content).toBe(original);
  });

  it.each(["rtk", "headroom"])("reduces actual executor JSON with %s on vs off, preserving a late diagnostic and the tool pairing", async saver => {
    const line = "scan: unchanged directory and permissions";
    const last = "unique failure on the final line: build 493";
    const output = `${Array(80).fill(line).join("\n")}\n${last}`;
    const messages = [
      { role: "user", content: "Report the failing build; do not change it." },
      { role: "assistant", content: null, tool_calls: [{ type: "function", id: "run", function: { name: "shell", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "run", content: output },
    ];
    proxy.mockImplementation(async (_url, init) => {
      const { messages } = JSON.parse(init.body);
      return Response.json({ messages: messages.map(message => message.role === "tool"
        ? { ...message, content: dedupLog(message.content) } : message) });
    });
    const sent = [];
    for (const enabled of [false, true]) {
      executeMock.mockResolvedValueOnce({
        response: Response.json({ id: "chatcmpl-fixture", object: "chat.completion", choices: [
          { message: { role: "assistant", content: "ok" }, finish_reason: "stop", index: 0 },
        ] }),
        url: "https://provider.invalid/v1/chat/completions", headers: {}, transformedBody: null,
      });
      const result = await handleChatCore({
        body: { model: "gpt-4o", stream: false, messages }, modelInfo: { provider: "openai", model: "gpt-4o" },
        credentials: { apiKey: "synthetic", providerSpecificData: {} },
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
        rtkEnabled: enabled && saver === "rtk", headroomEnabled: enabled && saver === "headroom",
        headroomUrl: "https://compressor.invalid", headroomCompressUserMessages: false,
      });
      expect(result.success).toBe(true);
      sent.push(executeMock.mock.calls.at(-1)[0].body.messages);
    }
    expect(sent[0][2].content).toBe(output);
    expect(sent[1]).toEqual([sent[0][0], sent[0][1], {
      ...sent[0][2], content: `${line}\n  ... (79 duplicate lines)\n${last}`,
    }]);
    expect(Buffer.byteLength(JSON.stringify(sent[1]))).toBeLessThan(Buffer.byteLength(JSON.stringify(sent[0])) / 2);
    expect(messages[2].content).toBe(output);
    expect(proxy).toHaveBeenCalledTimes(saver === "headroom" ? 1 : 0);
  });

  it("bypasses token savers when requested by the client", async () => {
    const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const pxpipeTransform = vi.fn();
    const onPxpipeEvent = vi.fn();
    const messages = [{ role: "user", content: "Write polished prose." }];

    proxy.mockImplementation(async (url) => {
      throw new Error(`unexpected fetch: ${url}`);
    });

    await handleChatCore({
      body: { model: "gpt-4o", stream: false, messages },
      modelInfo: { provider: "openai", model: "gpt-4o" },
      credentials: { apiKey: "test-key", providerSpecificData: {} },
      log,
      connectionId: "test-conn",
      headroomEnabled: true,
      headroomTrustedLocal: true,
      headroomUrl: "http://localhost:8787",
      headroomCompressUserMessages: true,
      rtkEnabled: true,
      cavemanEnabled: true,
      cavemanLevel: "full",
      ponytailEnabled: true,
      ponytailLevel: "full",
      pxpipeEnabled: true,
      pxpipeTransform,
      onPxpipeEvent,
      clientRawRequest: {
        endpoint: "/v1/chat/completions",
        body: {},
        headers: {
          accept: "application/json",
          "x-kitsune-router-token-saver": "off",
        },
      },
    });

    expect(proxy).not.toHaveBeenCalled();
    expect(pxpipeTransform).not.toHaveBeenCalled();
    expect(onPxpipeEvent).not.toHaveBeenCalled();
    expect(executeMock).toHaveBeenCalledWith(expect.objectContaining({
      body: expect.objectContaining({
        messages: [{ role: "user", content: "Write polished prose." }],
      }),
    }));
  });
});
