import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));

import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { CommandCodeExecutor } from "../../open-sse/executors/commandcode.js";
import { COMMANDCODE_PEEK_LIMITS } from "../../open-sse/config/runtimeConfig.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { openaiToCommandCodeRequest } from "../../open-sse/translator/request/openai-to-commandcode.js";
import {
  buildCommandCodeHeaders,
  COMMAND_CODE_WORKING_DIR,
  slugifyPath,
  createCommandCodeSessionId,
} from "../../open-sse/shared/commandCodeHeaders.js";

const MODEL = "deepseek/deepseek-v4-pro";
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PNG_A = "iVBORw0KGgoAAAANSUhEUgAAAAE=";
const PNG_B = "iVBORw0KGgoAAAANSUhEUgAAAAI=";
const image = data => ({ type: "image_url", image_url: { url: `data:image/png;base64,${data}` } });
const reply = () => new Response('{"type":"text-delta","delta":"fixture"}\n{"type":"finish","finishReason":"stop"}\n');
const failureEvent = () => new Response('{"type":"error","error":{"statusCode":503,"message":"unavailable","code":"service_unavailable","isRetryable":true}}\n');
const wireCall = index => {
  const [url, init] = proxyAwareFetch.mock.calls[index];
  return { url, headers: new Headers(init.headers), body: JSON.parse(init.body) };
};

beforeEach(() => {
  proxyAwareFetch.mockReset();
  proxyAwareFetch.mockImplementation(async () => reply());
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected real network request"); }));
});
afterEach(() => vi.unstubAllGlobals());

describe("CommandCode CLI identity", () => {
  it.each([
    ["/home/user/My Project", "home-user-my-project"],
    ["/home/u/MyProject", "home-u-my-project"],
    ["Déjà Vu!", "deja-vu"],
    ["I ♥ Dogs & Cats", "i-love-dogs-and-cats"],
    ["útflækur", "utflaekur"],
    ["C:\\Users\\MyProject", "c-users-my-project"],
    ["", ""],
  ])("slugifies %s like the upstream CLI", (input, expected) => {
    expect(slugifyPath(input)).toBe(expected);
  });

  it("generates fresh session IDs without exposing or deriving from client values", () => {
    const id = createCommandCodeSessionId();
    expect(id).toMatch(UUID_V4);
    expect(id).not.toContain("private-session-fixture");
    expect(createCommandCodeSessionId()).not.toBe(createCommandCodeSessionId());
  });

  it("includes the CLI 1.88 headers without adding unrelated session headers", () => {
    const headers = new Headers(buildCommandCodeHeaders({
      apiKey: "fixture-key", sessionId: "fixture-thread", workingDir: "/My Work/Repo", accept: "application/json",
    }));
    expect(Object.fromEntries(headers)).toEqual({
      accept: "application/json",
      authorization: "Bearer fixture-key",
      "commandcode-session-id": "fixture-thread",
      "content-type": "application/json",
      "user-agent": "cli",
      "x-cli-environment": "production",
      "x-cli-surface": "cli",
      "x-command-code-version": "1.96.1",
      "x-project-slug": "my-work-repo",
      "x-session-id": "fixture-thread",
      "x-taste-learning": "false",
    });
    expect(headers.has("x-opencode-session")).toBe(false);
    expect(headers.has("x-session-affinity")).toBe(false);
    const unauthenticated = new Headers(buildCommandCodeHeaders());
    expect(unauthenticated.has("authorization")).toBe(false);
    expect(unauthenticated.get("x-session-id")).toMatch(UUID_V4);
    expect(unauthenticated.get("commandcode-session-id")).toBe(unauthenticated.get("x-session-id"));
  });
});

describe("CommandCode bounded NDJSON preamble", () => {
  const encode = value => new TextEncoder().encode(value);
  const metadata = encode('{"type":"provider-metadata"}\n');
  const run = (source, signal) => {
    proxyAwareFetch.mockResolvedValueOnce(new Response(source, { headers: { "content-type": "application/x-ndjson" } }));
    return new CommandCodeExecutor().execute({ model: MODEL, body: { params: { messages: [] } }, stream: true, credentials: {}, signal });
  };
  afterEach(() => vi.useRealTimers());

  it("hands off a pending read at the deadline and preserves split UTF-8, all following lines and usage exactly once", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const waiting = Promise.withResolvers();
    const packet = encode('{"type":"start"}\r\ndata: {"type":"text-delta","text":"café"}\r\n'
      + '{"type":"text-delta","text":" next"}\n{"type":"finish","totalUsage":{"inputTokens":7,"outputTokens":2,"totalTokens":9}}');
    const split = packet.indexOf(0xc3) + 1;
    let upstream;
    const source = new ReadableStream({
      start(controller) { upstream = controller; controller.enqueue(packet.subarray(0, split)); },
      pull() { waiting.resolve(); },
    }, { highWaterMark: 0 });
    const pending = run(source);
    await waiting.promise;
    await vi.advanceTimersByTimeAsync(COMMANDCODE_PEEK_LIMITS.timeoutMs);
    const { response } = await pending;
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    const output = response.text();
    upstream.enqueue(packet.subarray(split));
    upstream.close();
    const frames = (await output).trim().split("\n\n");
    expect(frames.pop()).toBe("data: [DONE]");
    const chunks = frames.map(line => JSON.parse(line.slice(6)));
    expect(chunks.map(chunk => chunk.choices[0].delta.content)).toEqual(["café", " next", undefined]);
    expect(chunks.at(-1).usage).toEqual({ prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 });
    expect(source.locked).toBe(false);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("does not classify an error extending beyond the byte budget as a retryable initial failure", async () => {
    const prefix = '{"type":"start"}\n'.padEnd(COMMANDCODE_PEEK_LIMITS.bytes - 9, " ");
    const { response } = await run(prefix + '{"type":"error","error":{"message":"late overload","statusCode":503}}\n');
    expect(response.status).toBe(200);
    expect(response.headers.get("x-should-retry")).toBe("false");
    const text = await response.text();
    expect(text.match(/late overload/g)).toHaveLength(1);
    expect(text.match(/data: \[DONE\]/g)).toHaveLength(1);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it.each(["metadata", "empty"])("bounds endless synchronous %s reads and lets cancellation interrupt a silent stream", async kind => {
    const caller = new AbortController();
    const reason = new Error("stop silent stream");
    const cancel = vi.fn(() => new Promise(() => {}));
    let pulls = 0;
    const source = new ReadableStream({
      pull(controller) {
        if (++pulls > COMMANDCODE_PEEK_LIMITS.chunks + 2048) throw new Error("synchronous producer starved the event loop");
        controller.enqueue(kind === "metadata" ? metadata : new Uint8Array(0));
      },
      cancel,
    }, { highWaterMark: 0 });
    const { response } = await run(source, caller.signal);
    expect(pulls).toBe(COMMANDCODE_PEEK_LIMITS.chunks);
    expect(response.headers.get("x-should-retry")).toBe("false");
    const read = response.body.getReader().read();
    const rejected = expect(read).rejects.toBe(reason);
    setImmediate(() => caller.abort(reason));
    await rejected;
    expect(cancel).toHaveBeenCalledExactlyOnceWith(reason);
    expect(source.locked).toBe(false);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it.each(["caller", "downstream"])("releases a stalled reader on %s cancellation even if transport cleanup never settles", async kind => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const caller = new AbortController();
    const reason = new Error("stop waiting");
    const waiting = Promise.withResolvers();
    const cancel = vi.fn(() => new Promise(() => {}));
    const source = new ReadableStream({ pull() { waiting.resolve(); }, cancel }, { highWaterMark: 0 });
    const pending = run(source, caller.signal);
    await waiting.promise;
    if (kind === "caller") {
      const rejected = expect(pending).rejects.toBe(reason);
      caller.abort(reason);
      await rejected;
    } else {
      await vi.advanceTimersByTimeAsync(COMMANDCODE_PEEK_LIMITS.timeoutMs);
      const { response } = await pending;
      await response.body.cancel(reason);
      caller.abort(new Error("late abort"));
    }
    expect(cancel).toHaveBeenCalledExactlyOnceWith(reason);
    expect(source.locked).toBe(false);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("reports a broken preamble without returning the disturbed response, retrying or disclosing diagnostics", async () => {
    const source = new ReadableStream({
      start(controller) { controller.enqueue(metadata); },
      pull(controller) { controller.error(new Error("private transport detail")); },
    }, { highWaterMark: 0 });
    const { response } = await run(source);
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.text()).not.toContain("private transport detail");
    expect(source.locked).toBe(false);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });
});

describe("CommandCode actual outbound requests", () => {
  it("does not infer an unscoped conversation ID through the public translator", () => {
    const source = { messages: [{ role: "user", content: "fixture" }] };
    const before = structuredClone(source);
    const credentials = { apiKey: "fixture-key", rawHeaders: { "x-session-id": "private-session-a" } };
    const translate = () => translateRequest(FORMATS.OPENAI, FORMATS.COMMANDCODE, MODEL, source, true, credentials, "commandcode", null, [], "fixture-connection");
    const first = translate();
    const second = translate();
    credentials.rawHeaders["x-session-id"] = "private-session-b";
    const third = translate();
    expect(first.threadId).toMatch(UUID_V4);
    expect(second.threadId).not.toBe(first.threadId);
    expect(third.threadId).not.toBe(first.threadId);
    expect(JSON.stringify([first, second, third])).not.toContain("private-session");
    expect(source).toEqual(before);
  });

  it("preserves text, tool results and typed user/tool images across the public translation and transport", async () => {
    const source = {
      messages: [
        { role: "system", content: "Compacted context." },
        { role: "user", content: [{ type: "text", text: "Inspect" }, image(PNG_A)] },
        { role: "assistant", content: null, tool_calls: [
          { id: "call_1", type: "function", function: { name: "read", arguments: '{"path":"a.png"}' } },
          { id: "call_2", type: "function", function: { name: "read", arguments: '{"path":"b.png"}' } },
        ] },
        { role: "tool", tool_call_id: "call_1", name: "read", content: [{ type: "text", text: "first image" }, image(PNG_A)] },
        { role: "tool", tool_call_id: "call_2", name: "read", content: [image(PNG_B)] },
        { role: "user", content: "Compare them." },
      ],
      tools: [{ type: "function", function: { name: "read", description: "Read an image", parameters: { type: "object" } } }],
      max_completion_tokens: 384000,
      temperature: 0.7,
      top_p: 0.9,
    };
    const original = structuredClone(source);
    const credentials = {
      apiKey: "fixture-api-secret", accessToken: "fixture-other-secret",
      rawHeaders: { "x-session-id": "fixture-client-session-secret", "x-private": "fixture-private-header" },
    };
    const translated = translateRequest(FORMATS.OPENAI, FORMATS.COMMANDCODE, MODEL, source, true, credentials, "commandcode", null, [], "fixture-connection");
    const translatedBefore = structuredClone(translated);
    const log = { debug: vi.fn() };
    const result = await new CommandCodeExecutor().execute({ model: MODEL, body: translated, stream: true, credentials, log });
    const { url, headers, body } = wireCall(0);

    expect(url).toBe("https://api.commandcode.ai/alpha/generate");
    expect(headers.get("authorization")).toBe("Bearer fixture-api-secret");
    expect(headers.get("accept")).toBe("text/event-stream");
    expect(headers.get("x-session-id")).toBe(body.threadId);
    expect(headers.get("commandcode-session-id")).toBe(body.threadId);
    expect(body.threadId).toMatch(UUID_V4);
    expect(headers.get("x-project-slug")).toBe(slugifyPath(body.config.workingDir));
    expect(body.params).toMatchObject({ system: "Compacted context.", model: MODEL, stream: true, max_tokens: 200000, temperature: 0.7, top_p: 0.9 });
    expect(body.params.tools[0]).toMatchObject({ name: "read", description: "Read an image", input_schema: { type: "object" } });
    const messages = body.params.messages;
    expect(messages.map(m => m.role)).toEqual(["user", "assistant", "tool", "tool", "user", "user"]);
    expect(messages[0].content[1]).toEqual({ type: "image", source: { type: "base64", media_type: "image/png", data: PNG_A } });
    expect(messages[1].content.filter(b => b.type === "tool-call").map(b => [b.toolCallId, b.input.path])).toEqual([["call_1", "a.png"], ["call_2", "b.png"]]);
    expect(messages[2].content[0].output).toEqual({ type: "text", value: "first image" });
    expect(messages[3].content[0].output).toEqual({ type: "text", value: "" });
    expect(messages[4].content.map(b => b.source?.data)).toEqual([PNG_A, PNG_B]);
    expect(JSON.stringify(body.params.messages.filter(m => m.role === "tool"))).not.toContain(PNG_A);
    expect(JSON.stringify(body.params.messages.filter(m => m.role === "tool"))).not.toContain(PNG_B);
    expect(source).toEqual(original);
    expect(translated).toEqual(translatedBefore);
    for (const secret of ["fixture-api-secret", "fixture-other-secret", "fixture-client-session-secret", "fixture-private-header"]) {
      expect(JSON.stringify(body)).not.toContain(secret);
      expect(JSON.stringify(log.debug.mock.calls)).not.toContain(secret);
      expect(JSON.stringify([...headers].filter(([name]) => name !== "authorization"))).not.toContain(secret);
    }
    expect(result.responseFormat).toBe(FORMATS.OPENAI);
    expect(await result.response.text()).toContain("data: [DONE]");
  });

  it("keeps concurrent sessions, workspaces and credentials isolated on the shared executor", async () => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    proxyAwareFetch.mockImplementation(async () => {
      if (proxyAwareFetch.mock.calls.length === 2) release();
      await gate;
      return reply();
    });
    const executor = new CommandCodeExecutor();
    const credentialsA = { apiKey: "fixture-key-a", _clientSessionId: "private-session-a" };
    const credentialsB = { apiKey: "fixture-key-b", _clientSessionId: "private-session-b" };
    const source = { messages: [{ role: "user", content: "fixture" }] };
    const a = openaiToCommandCodeRequest(MODEL, source, true, credentialsA);
    const b = openaiToCommandCodeRequest(MODEL, source, true, credentialsB);
    a.config.workingDir = "/Workspace Alpha";
    b.config.workingDir = "/Workspace Beta";
    const results = await Promise.all([
      executor.execute({ model: MODEL, body: a, stream: true, credentials: credentialsA }),
      executor.execute({ model: MODEL, body: b, stream: true, credentials: credentialsB }),
    ]);
    const calls = [wireCall(0), wireCall(1)];
    for (const [index, id, slug, key] of [[0, a.threadId, "workspace-alpha", "fixture-key-a"], [1, b.threadId, "workspace-beta", "fixture-key-b"]]) {
      expect(calls[index].headers.get("x-session-id")).toBe(id);
      expect(calls[index].headers.get("x-session-id")).toBe(calls[index].body.threadId);
      expect(calls[index].headers.get("x-project-slug")).toBe(slug);
      expect(calls[index].headers.get("authorization")).toBe(`Bearer ${key}`);
    }
    expect(a.threadId).not.toBe(b.threadId);
    await Promise.all(results.map(result => result.response.text()));
  });

  it("uses the existing native thread and actual working directory without mutating the input", async () => {
    const body = { threadId: "native-thread", config: { workingDir: "/AnotherProject", custom: true }, params: { model: MODEL, messages: [], max_tokens: 300000 } };
    const before = structuredClone(body);
    const result = await new CommandCodeExecutor().execute({ model: MODEL, body, stream: false, credentials: { accessToken: "fixture-access" } });
    const call = wireCall(0);
    expect(call.headers.get("x-session-id")).toBe("native-thread");
    expect(call.headers.get("x-project-slug")).toBe("another-project");
    expect(call.headers.get("authorization")).toBe("Bearer fixture-access");
    expect(call.headers.has("accept")).toBe(false);
    expect(call.body).toMatchObject({ threadId: "native-thread", stream: true, config: { workingDir: "/AnotherProject", custom: true }, params: { max_tokens: 200000 } });
    expect(body).toEqual(before);
    await result.response.text();
  });

  it("overrides case-variant configured session headers and accepts frozen caller inputs", async () => {
    const executor = new CommandCodeExecutor();
    executor.config = { ...executor.config, headers: {
      ...executor.config.headers, "X-Session-Id": "wrong", "X-Project-Slug": "wrong", authorization: "Bearer wrong",
      "coMMandCode-sessION-id": "wrong", "CommandCode-Session-Id": "wrong", "SESSION_ID": "wrong",
    } };
    const body = Object.freeze({
      threadId: "native-thread",
      config: Object.freeze({ workingDir: "/Frozen Workspace" }),
      params: Object.freeze({ model: MODEL, messages: Object.freeze([]), max_tokens: 300000 }),
    });
    const result = await executor.execute({ model: MODEL, body, stream: true, credentials: { apiKey: "fixture-key" } });
    const call = wireCall(0);
    expect(call.headers.get("x-session-id")).toBe(call.body.threadId);
    expect(call.headers.get("commandcode-session-id")).toBe(call.body.threadId);
    expect(call.headers.has("session_id")).toBe(false);
    expect(call.headers.get("x-project-slug")).toBe(slugifyPath(call.body.config.workingDir));
    expect(call.headers.get("authorization")).toBe("Bearer fixture-key");
    expect(call.body.params.max_tokens).toBe(200000);
    expect(body.params.max_tokens).toBe(300000);
    await result.response.text();
  });

  it.each([" bad-thread", "bad\nthread", "bad\u007fthread", "café", "x".repeat(257), 123])("rejects an invalid native thread without emitting it or making a request", async threadId => {
    const executor = new CommandCodeExecutor();
    const error = await executor.execute({ model: MODEL, body: { threadId }, stream: true, credentials: {} }).catch(err => err);
    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toBe("CommandCode threadId must be a header-safe string");
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("creates missing native IDs once and keeps them aligned through an HTTP retry", async () => {
    proxyAwareFetch.mockImplementationOnce(async () => new Response("retry", { status: 503 }));
    const executor = new CommandCodeExecutor();
    executor.config = { ...executor.config, retry: { 503: { attempts: 1, delayMs: 0 } } };
    const body = { params: { model: MODEL, messages: [] } };
    const before = structuredClone(body);
    const result = await executor.execute({ model: MODEL, body, stream: false, credentials: {} });
    expect(proxyAwareFetch).toHaveBeenCalledTimes(2);
    const first = wireCall(0);
    const second = wireCall(1);
    expect(first.body.threadId).toMatch(UUID_V4);
    expect(first.body.config.workingDir).toBe(COMMAND_CODE_WORKING_DIR);
    for (const call of [first, second]) {
      expect(call.headers.get("x-session-id")).toBe(first.body.threadId);
      expect(call.headers.get("commandcode-session-id")).toBe(first.body.threadId);
      expect(call.body.threadId).toBe(first.body.threadId);
      expect(call.headers.get("x-project-slug")).toBe(slugifyPath(call.body.config.workingDir));
      expect(call.headers.has("authorization")).toBe(false);
    }
    expect(body).toEqual(before);
    await result.response.text();
  });

  it.each([{ retry: false }, { maxWindowMs: 900 }])("bounds NDJSON retries with %j", async policy => {
    const { getAttemptBudget } = await import("../../open-sse/services/attemptBudget.js");
    const attemptBudget = getAttemptBudget({ settings: { providerAttemptBudget: { commandcode: policy } } }, "commandcode", MODEL);
    proxyAwareFetch.mockImplementationOnce(async () => failureEvent());
    const result = await new CommandCodeExecutor().execute({ model: MODEL, body: { params: { model: MODEL, messages: [] } },
      stream: true, credentials: { apiKey: "fixture-key" }, attemptBudget });
    expect(result.response.status).toBe(503);
    expect(result.skipAccountRetry).toBe(true);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it.each(["usage", "header"])("never retries an initial NDJSON error with terminal %s evidence", async evidence => {
    const measured = { inputTokens: 10, outputTokens: 3, totalTokens: 13 };
    const failure = { type: "error", error: { statusCode: 503, message: "unavailable" },
      ...(evidence === "usage" ? { totalUsage: measured } : {}) };
    proxyAwareFetch.mockResolvedValueOnce(new Response(`${JSON.stringify(failure)}\n`, {
      headers: evidence === "header" ? { "x-should-retry": "false" } : {},
    }));
    const result = await new CommandCodeExecutor().execute({ model: MODEL, body: { params: { messages: [] } },
      stream: true, credentials: { apiKey: "fixture-key" } });
    expect(result.response.status).toBe(503);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    const payload = await result.response.json();
    if (evidence === "usage") expect(payload.usage).toEqual({ prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 });
    else expect(payload).not.toHaveProperty("usage");
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("keeps the same ID and headers when an NDJSON error frame triggers an executor retry", async () => {
    proxyAwareFetch.mockImplementationOnce(async () => failureEvent());
    const body = { params: { model: MODEL, messages: [] } };
    const before = structuredClone(body);
    const result = await new CommandCodeExecutor().execute({ model: MODEL, body, stream: true, credentials: { apiKey: "fixture-key" } });
    expect(proxyAwareFetch).toHaveBeenCalledTimes(2);
    const first = wireCall(0);
    const second = wireCall(1);
    expect(first.body.threadId).toMatch(UUID_V4);
    expect(second.body.threadId).toBe(first.body.threadId);
    for (const call of [first, second]) {
      expect(call.headers.get("x-session-id")).toBe(call.body.threadId);
      expect(call.headers.get("commandcode-session-id")).toBe(call.body.threadId);
      expect(call.headers.get("x-project-slug")).toBe(slugifyPath(call.body.config.workingDir));
      expect(call.headers.get("authorization")).toBe("Bearer fixture-key");
    }
    expect(body).toEqual(before);
    expect(await result.response.text()).toContain("data: [DONE]");
  });

  it("does not dial again when the caller aborts during an NDJSON retry", async () => {
    proxyAwareFetch.mockImplementation(async () => failureEvent());
    const controller = new AbortController();
    const reason = new Error("fixture cancellation");
    const log = { debug: vi.fn(() => controller.abort(reason)) };
    await expect(new CommandCodeExecutor().execute({ model: MODEL, body: { params: { messages: [] } }, stream: true, credentials: {}, signal: controller.signal, log })).rejects.toBe(reason);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
  });

  it("propagates caller cancellation while inspecting the first NDJSON frame", async () => {
    let peekStarted;
    const started = new Promise(resolve => { peekStarted = resolve; });
    proxyAwareFetch.mockImplementation(async (_url, init) => new Response(new ReadableStream({
      start(streamController) {
        init.signal.addEventListener("abort", () => streamController.error(init.signal.reason), { once: true });
      },
      pull() { peekStarted(); },
    }, { highWaterMark: 0 })));
    const controller = new AbortController();
    const reason = new Error("fixture cancelled during peek");
    const execution = new CommandCodeExecutor().execute({ model: MODEL, body: { params: { messages: [] } }, stream: true, credentials: {}, signal: controller.signal });
    await started;
    controller.abort(reason);
    await expect(execution).rejects.toBe(reason);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
  });
});
