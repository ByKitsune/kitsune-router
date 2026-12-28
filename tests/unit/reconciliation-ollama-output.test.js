import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Keep the actual route/adapter. Substitute only the chat/auth boundary; all
// requests and responses below are real Web Request/Response objects, offline.
const chat = vi.hoisted(() => ({ handle: vi.fn() }));
vi.mock("@/sse/handlers/chat.js", () => ({ handleChat: (...args) => chat.handle(...args) }));
vi.mock("open-sse/translator/index.js", () => ({ initTranslators() {} }));
import { transformToOllama } from "../../open-sse/utils/ollamaTransform.js";
import { POST } from "../../src/app/api/v1/api/chat/route.js";

const encoder = new TextEncoder();
const headers = {
  "x-request-id": "req_ollama_fixture", "x-ratelimit-limit": "60", "x-ratelimit-remaining": "59",
  "x-ratelimit-reset": "1234567890", "access-control-allow-origin": "https://client.example",
};
const completion = (extra = {}) => ({
  id: "chat_fixture", object: "chat.completion", model: "upstream-model", created: 1792540800,
  choices: [{ index: 0, message: { role: "assistant", content: "Synthetic reply 🌍 中文" }, finish_reason: "stop" }],
  usage: { prompt_tokens: 17, completion_tokens: 5, total_tokens: 22 }, ...extra,
});
const chunk = (delta, finish_reason = null, extra = {}) => ({
  id: "chat_fixture", object: "chat.completion.chunk", model: "stream-model", choices: [{ index: 0, delta, finish_reason }], ...extra,
});
const frame = value => `data: ${JSON.stringify(value)}\r\n\r\n`;
const source = (text, width = 1, extraHeaders = {}) => {
  const bytes = encoder.encode(text);
  return new Response(new ReadableStream({ start(controller) {
    for (let offset = 0; offset < bytes.length; offset += width) controller.enqueue(bytes.slice(offset, offset + width));
    controller.close();
  } }), { headers: { ...headers, "content-type": "text/event-stream", ...extraHeaders } });
};
const lines = async response => (await response.text()).trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
beforeEach(() => { chat.handle.mockReset(); });
afterEach(() => { vi.restoreAllMocks(); });

describe("Ollama JSON response conversion", () => {
  it("returns the actual nonstreaming text, model and usage as one Ollama JSON object", async () => {
    const upstream = Response.json(completion(), { status: 201, statusText: "Created", headers: { ...headers, "content-length": "9999" } });
    const response = await transformToOllama(upstream, "request-fallback");
    expect(response.status).toBe(201);
    expect(response.statusText).toBe("Created");
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("content-length")).toBeNull();
    for (const [key, value] of Object.entries(headers)) expect(response.headers.get(key)).toBe(value);
    expect(await response.json()).toMatchObject({
      model: "upstream-model", message: { role: "assistant", content: "Synthetic reply 🌍 中文" },
      done: true, done_reason: "stop", prompt_eval_count: 17, eval_count: 5,
    });
  });

  it("lowers real JSON function arguments without inventing arguments or duration counters", async () => {
    const body = completion({ choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [
      { id: "call_a", type: "function", function: { name: "capture", arguments: '{"label":"🌍","enabled":false,"count":0}' } },
    ] }, finish_reason: "tool_calls" }], usage: { prompt_tokens: 0, completion_tokens: 0 } });
    const response = await transformToOllama(Response.json(body), "fallback");
    const result = await response.json();
    expect(result.message).toEqual({ role: "assistant", content: "", tool_calls: [
      { id: "call_a", type: "function", function: { index: 0, name: "capture", arguments: { label: "🌍", enabled: false, count: 0 } } },
    ] });
    expect(result.prompt_eval_count).toBe(0);
    expect(result.eval_count).toBe(0);
    expect(result).not.toHaveProperty("total_duration");
    expect(result).not.toHaveProperty("eval_duration");
  });

  it.each(["{broken", "", "[]", '"not an object"'])("returns an explicit error for malformed/unsupported JSON tool arguments %j", async argumentsText => {
    const body = completion({ choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [
      { type: "function", function: { name: "capture", arguments: argumentsText } },
    ] }, finish_reason: "tool_calls" }] });
    const result = await (await transformToOllama(Response.json(body), "fallback")).json();
    expect(result.error).toMatch(/tool.*arguments/i);
    expect(result.done).not.toBe(true);
    expect(result).not.toHaveProperty("message.tool_calls");
  });

  it.each([
    { choices: [] }, { unexpected: "not a completion" },
    { choices: [{ message: { role: "assistant", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] }, finish_reason: "stop" }] },
  ])("reports unrecognized or unsupported JSON output instead of an empty successful completion: %j", async body => {
    const result = await (await transformToOllama(Response.json(body), "fallback")).json();
    expect(result.error).toEqual(expect.any(String));
    expect(result.done).not.toBe(true);
  });

  it("does not silently discard malformed JSON or an HTML success page", async () => {
    for (const upstream of [
      new Response('{"choices":', { headers: { "content-type": "application/json" } }),
      new Response("<html>not model output</html>", { headers: { "content-type": "text/html" } }),
    ]) {
      const result = await (await transformToOllama(upstream, "fallback")).json();
      expect(result.error).toEqual(expect.any(String));
      expect(result.done).not.toBe(true);
    }
  });

  it("rejects a tool_calls finish with no actual tool call instead of fabricating an empty result", async () => {
    const body = completion({ choices: [{ index: 0, message: { role: "assistant", content: "", tool_calls: [] }, finish_reason: "tool_calls" }] });
    const result = await (await transformToOllama(Response.json(body), "fallback")).json();
    expect(result.error).toMatch(/tool/i);
    expect(result.done).not.toBe(true);
  });

  it("reports a measured total without manufacturing either leg or claiming estimates are measured", async () => {
    const total = await (await transformToOllama(Response.json(completion({ usage: { total_tokens: 12 } })))).json();
    expect(total.total_tokens).toBe(12);
    expect(total).not.toHaveProperty("prompt_eval_count");
    expect(total).not.toHaveProperty("eval_count");
    const estimate = await (await transformToOllama(Response.json(completion({ usage: { estimated: true, prompt_tokens: 99, completion_tokens: 9 } })))).json();
    expect(estimate).not.toHaveProperty("prompt_eval_count");
    expect(estimate).not.toHaveProperty("eval_count");
  });

  it("does not turn an in-band JSON failure into HTTP success or expose raw diagnostic fields", async () => {
    const response = await transformToOllama(Response.json(completion({
      error: { message: "Rejected", code: "busy", status: 503, private: "private fixture" },
      usage: { input_tokens: "14", output_tokens: 0, input_tokens_details: { cached_tokens: 0 }, messages: "private fixture" },
    }), { headers }));
    expect(response.status).toBe(503);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.json()).toEqual({ error: "Rejected", type: "server_error", code: "busy", request_id: headers["x-request-id"],
      prompt_eval_count: 14, prompt_eval_cached_count: 0, eval_count: 0 });
  });

  it("rejects a damaged UTF-8 byte inside a tool argument instead of delivering a repaired instruction", async () => {
    const bytes = encoder.encode(JSON.stringify(completion({ choices: [{ message: { tool_calls: [
      { id: "write", function: { name: "edit", arguments: '{"text":"X"}' } },
    ] }, finish_reason: "tool_calls" }] })));
    bytes[bytes.indexOf("X".charCodeAt(0))] = 255;
    const response = await transformToOllama(new Response(bytes, { headers: { "content-type": "application/json" } }));
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    const result = await response.json();
    expect(result.error).toEqual(expect.any(String));
    expect(result).not.toHaveProperty("message");
  });

  it.each([200, 503])("terminates an outstanding HTTP %i read when a caller leaves with an ordinary error reason", async status => {
    const ctl = new AbortController();
    const reason = new Error("private disconnect reason");
    const cancel = vi.fn();
    const source = new Response(new ReadableStream({ cancel }), { status, headers: { ...headers, "content-type": "application/json" } });
    const reading = transformToOllama(source, "model", { signal: ctl.signal });
    ctl.abort(reason);
    const response = await reading;
    expect(response.status).toBe(499);
    expect(cancel).toHaveBeenCalledWith(reason);
    expect(await response.json()).toMatchObject({ error: "Client Closed Request", code: "client_aborted", request_id: headers["x-request-id"] });
  });

  it("frames a buffered provider answer as one complete NDJSON event when streaming was requested", async () => {
    const response = await transformToOllama(Response.json(completion(), {
      headers: { ...headers, etag: "stale", "content-md5": "stale" },
    }), "model", { stream: true });
    expect(response.headers.get("content-type")).toContain("application/x-ndjson");
    expect(response.headers.has("etag")).toBe(false);
    expect(response.headers.has("content-md5")).toBe(false);
    const text = await response.text();
    expect(text.endsWith("\n")).toBe(true);
    expect(JSON.parse(text)).toMatchObject({ created_at: new Date(1792540800 * 1000).toISOString(), done: true, eval_count: 5 });
  });

  it("reports a missing successful response body instead of returning empty model output", async () => {
    const response = await transformToOllama(new Response(null, { status: 200, headers }), "fallback");
    expect(response.headers.get("x-request-id")).toBe("req_ollama_fixture");
    expect((await response.json()).error).toEqual(expect.any(String));
  });

  it.each([400, 401, 403, 429, 503])("returns an Ollama HTTP %i error with authentication, rate and correlation metadata", async status => {
    const body = { error: { message: "Synthetic upstream refusal", type: "invalid_request_error", code: "fixture_error" } };
    const response = await transformToOllama(Response.json(body, { status, headers: {
      ...headers, "retry-after": "60", "www-authenticate": 'Bearer realm="fixture"',
    } }), "fallback");
    expect(response.status).toBe(status);
    expect(response.headers.get("retry-after")).toBe("60");
    expect(response.headers.get("www-authenticate")).toBe('Bearer realm="fixture"');
    for (const [key, value] of Object.entries(headers)) expect(response.headers.get(key)).toBe(value);
    expect(await response.json()).toEqual({ error: "Synthetic upstream refusal", type: "invalid_request_error",
      code: "fixture_error", request_id: headers["x-request-id"] });
  });
});

describe("Ollama SSE to NDJSON conversion", () => {
  it("decodes byte-fragmented UTF-8 and emits one terminal after finish, usage, DONE and flush", async () => {
    const wire = frame(chunk({ role: "assistant", content: "🌍 中文 café" }))
      + frame(chunk({}, "stop"))
      + frame({ choices: [], usage: { prompt_tokens: 17, completion_tokens: 5 } })
      + "data: [DONE]\r\n\r\ndata: [DONE]\r\n\r\n";
    const response = await transformToOllama(source(wire), "fallback");
    expect(response.headers.get("content-type")).toContain("application/x-ndjson");
    for (const [key, value] of Object.entries(headers)) expect(response.headers.get(key)).toBe(value);
    const output = await lines(response);
    expect(output.filter(item => item.done)).toHaveLength(1);
    expect(output.map(item => item.message?.content || "").join("")).toBe("🌍 中文 café");
    expect(output.at(-1)).toMatchObject({ model: "stream-model", done: true, prompt_eval_count: 17, eval_count: 5 });
  });

  it("reassembles parallel tool name/argument fragments exactly, retaining only one final tool payload", async () => {
    const wire = frame(chunk({ tool_calls: [
      { index: 0, id: "a", type: "function", function: { name: "cap", arguments: '{"label":"' } },
      { index: 1, id: "b", type: "function", function: { name: "read", arguments: '{"path":' } },
    ] })) + frame(chunk({ tool_calls: [
      { index: 1, function: { arguments: '"中文/file"}' } },
      { index: 0, function: { name: "ture", arguments: '🌍","count":0}' } },
    ] })) + frame(chunk({}, "tool_calls")) + "data: [DONE]\n\n";
    const output = await lines(await transformToOllama(source(wire), "fallback"));
    expect(output.filter(item => item.done)).toHaveLength(1);
    expect(output.at(-1).message.tool_calls).toEqual([
      { id: "a", type: "function", function: { index: 0, name: "capture", arguments: { label: "🌍", count: 0 } } },
      { id: "b", type: "function", function: { index: 1, name: "read", arguments: { path: "中文/file" } } },
    ]);
  });

  it.each(["\n", "\r\n", "\r"])("handles SSE multiline data, comments and an unterminated final line with %j delimiters", async delimiter => {
    const pretty = JSON.stringify(chunk({ content: "tail" }), null, 2).split("\n").map(line => `data: ${line}`).join(delimiter);
    const wire = `: keepalive${delimiter}${delimiter}${pretty}${delimiter}${delimiter}data: ${JSON.stringify(chunk({}, "length"))}`;
    const output = await lines(await transformToOllama(source(wire, 3), "fallback"));
    expect(output.map(item => item.message?.content || "").join("")).toBe("tail");
    expect(output.filter(item => item.done)).toHaveLength(1);
    expect(output.at(-1).done_reason).toBe("length");
  });

  it.each([
    'data: {bad json}\n\n',
    frame(chunk({ content: "unfinished" })),
    "data: [DONE]\n\n",
    frame({ unknown: "unrecognized event" }),
    frame(chunk({ tool_calls: [{ index: 0, type: "function", function: { name: "capture", arguments: "{broken" } }] })) + frame(chunk({}, "tool_calls")) + "data: [DONE]\n\n",
  ])("emits one explicit error, not a fabricated successful terminal, for malformed/truncated SSE %j", async wire => {
    const output = await lines(await transformToOllama(source(wire, 4), "fallback"));
    expect(output.filter(item => item.error)).toHaveLength(1);
    expect(output.some(item => item.done === true)).toBe(false);
  });

  it.each(["completed", "malformed"])("closes a %s source that stays open after its terminal event instead of keeping upstream work alive", async kind => {
    let input;
    const cancel = vi.fn();
    const upstream = new Response(new ReadableStream({ start(controller) { input = controller; }, cancel }), { headers: { "content-type": "text/event-stream" } });
    const response = await transformToOllama(upstream, "fallback");
    const execution = response.text();
    input.enqueue(encoder.encode(kind === "completed"
      ? frame(chunk({ content: "done" })) + frame(chunk({}, "stop")) + "data: [DONE]\n\n"
      : "data: {bad}\n\n"));
    let timer;
    const outcome = await Promise.race([
      execution.then(text => ({ text })),
      new Promise(resolve => { timer = setTimeout(() => resolve({ pending: true }), 100); }),
    ]);
    clearTimeout(timer);
    if (outcome.pending) input.close();
    await execution;
    expect(outcome.pending).not.toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
    const output = outcome.text.trim().split("\n").map(line => JSON.parse(line));
    if (kind === "completed") expect(output.filter(item => item.done)).toHaveLength(1);
    else expect(output.filter(item => item.error)).toHaveLength(1);
  });

  it("cancels the source when the downstream Ollama client cancels", async () => {
    let input;
    const cancel = vi.fn();
    const upstream = new Response(new ReadableStream({ start(controller) { input = controller; }, cancel }), { headers: { "content-type": "text/event-stream" } });
    const response = await transformToOllama(upstream, "fallback");
    const reader = response.body.getReader();
    input.enqueue(encoder.encode(frame(chunk({ content: "first" }))));
    expect(JSON.parse(new TextDecoder().decode((await reader.read()).value)).message.content).toBe("first");
    await reader.cancel("caller stopped");
    // Node 22 settles the readable cancellation before the upstream pipe's
    // cleanup task; require prompt propagation, not a newer-runtime ordering.
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1), { timeout: 500, interval: 1 });
  });

  it("projects buffered SSE as JSON with final text, thinking, one parallel call per identity and split counts", async () => {
    const wire = frame(chunk({ reasoning_content: "first", reasoning: "first", content: "start" }, null, { usage: { prompt_tokens: 18 } }))
      + frame(chunk({ reasoning_details: [{ type: "reasoning.text", text: " last" }], content: " end", tool_calls: [
        { id: "one", function: { name: "capture", arguments: '{"path":"a"}' } },
        { id: "two", function: { name: "capture", arguments: '{"path":"b"}' } },
      ] }, "tool_calls", { usage: { completion_tokens: 4 } }))
      + frame({ choices: [], usage: { prompt_tokens_details: { cached_tokens: 7 } } }) + "data: [DONE]";
    const response = await transformToOllama(source(wire, 11), "alias", { stream: false });
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toMatchObject({ done: true, done_reason: "tool_calls", prompt_eval_count: 18, prompt_eval_cached_count: 7, eval_count: 4,
      message: { content: "start end", thinking: "first last", tool_calls: [
        { id: "one", function: { index: 0, name: "capture", arguments: { path: "a" } } },
        { id: "two", function: { index: 1, name: "capture", arguments: { path: "b" } } },
      ] } });
  });

  it.each([true, false])("a late typed error invalidates the tentative tool finish (stream=%s)", async stream => {
    const wire = frame(chunk({ tool_calls: [{ id: "call_a", index: 0, function: { name: "edit", arguments: "{}" } }] }, "tool_calls"))
      + "event: error\r\n" + frame({ message: "Rejected", code: "blocked", usage: { prompt_tokens: 3 }, raw: "private fixture" }) + "data: [DONE]\n\n";
    const response = await transformToOllama(source(wire, 5), "alias", { stream });
    expect(response.status).toBe(stream ? 200 : 502);
    const output = await lines(response);
    expect(output).toEqual([{ error: "Rejected", code: "blocked", type: "server_error", request_id: headers["x-request-id"], prompt_eval_count: 3 }]);
  });

  it.each(["length", "content_filter"])("preserves the interrupted %s outcome without releasing executable calls", async reason => {
    const message = { role: "assistant", content: "partial", tool_calls: [{ id: "a", index: 4, function: { name: "edit", arguments: "{}" } }] };
    const json = await transformToOllama(Response.json(completion({ choices: [{ message, finish_reason: reason }] })));
    const buffered = await json.json();
    expect(buffered).toMatchObject({ done: true, done_reason: reason, message: { content: "partial" } });
    expect(buffered.message).not.toHaveProperty("tool_calls");
    const wire = frame(chunk(message, reason)) + "data: [DONE]\n\n";
    const output = await lines(await transformToOllama(source(wire, 31)));
    expect(output.at(-1)).toMatchObject({ done: true, done_reason: reason });
    expect(output.map(item => item.message.content).join("")).toBe("partial");
    expect(output.some(item => item.message.tool_calls)).toBe(false);
  });

  it("stops an idle SSE read on request abort, preserving the exact cancellation reason", async () => {
    const cancel = vi.fn();
    const ctl = new AbortController();
    const reason = new Error("client left");
    const upstream = new Response(new ReadableStream({ cancel }), { headers: { "content-type": "text/event-stream" } });
    const response = await transformToOllama(upstream, "alias", { signal: ctl.signal });
    const pending = response.body.getReader().read();
    ctl.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(cancel).toHaveBeenCalledExactlyOnceWith(reason);
  });

  it("propagates a failed accounting receipt on downstream cancellation", async () => {
    const denied = Object.assign(new Error("accounting unavailable"), { code: "usage_acceptance_failed" });
    const upstream = new Response(new ReadableStream({ cancel() { throw denied; } }), { headers: { "content-type": "text/event-stream" } });
    const response = await transformToOllama(upstream);
    await expect(response.body.cancel("disconnect")).rejects.toBe(denied);
  });

  it("reports accounting rejection after output as a single failed record, not a successful finish", async () => {
    let sent = false;
    const upstream = new Response(new ReadableStream({ pull(controller) {
      if (!sent) {
        sent = true;
        controller.enqueue(encoder.encode(frame(chunk({ content: "partial" }, "stop", { usage: { completion_tokens: 3 } }))));
      } else {
        controller.error(Object.assign(new Error("private storage details"), { code: "usage_acceptance_failed" }));
      }
    } }, { highWaterMark: 0 }), { headers: { ...headers, "content-type": "text/event-stream" } });
    const output = await lines(await transformToOllama(upstream));
    expect(output).toEqual([expect.objectContaining({ done: false, message: { role: "assistant", content: "partial" } }),
      { error: "Usage accounting could not be accepted", code: "usage_acceptance_failed", type: "server_error", request_id: headers["x-request-id"], eval_count: 3 }]);
  });

  it("retains an explicit sparse tool index and only the actual ID across blank continuation fields", async () => {
    const wire = frame(chunk({ tool_calls: [{ index: 7, id: "real", function: { name: "read", arguments: '{"value":' } }] }))
      + frame(chunk({ tool_calls: [{ index: 7, id: "", function: { arguments: "false}" } }] }, "tool_calls")) + "data: [DONE]\n\n";
    const output = await lines(await transformToOllama(source(wire, 9)));
    expect(output).toHaveLength(1);
    expect(output[0].message.tool_calls).toEqual([{ id: "real", type: "function", function: { index: 7, name: "read", arguments: { value: false } } }]);
  });

  it("does not release two calls claiming one identity or merge output from two choices", async () => {
    const call = index => ({ id: "reused", index, function: { name: "edit", arguments: "{}" } });
    for (const wire of [
      frame(chunk({ tool_calls: [call(0), call(1)] }, "tool_calls")),
      frame(chunk({ tool_calls: [{ ...call(0), status: "incomplete" }] }, "tool_calls")),
      frame(chunk({ tool_calls: [call(0)] })) + frame({ choices: [{ index: 1, delta: {}, finish_reason: "tool_calls" }] }),
      frame(chunk({ tool_calls: [call(0)] }, "tool_calls")) + frame(chunk({}, "length")),
    ]) {
      const output = await lines(await transformToOllama(source(wire, 9)));
      expect(output).toEqual([expect.objectContaining({ error: expect.any(String) })]);
      expect(output[0]).not.toHaveProperty("message");
    }
  });

  it("does not combine different tool identities that reuse one stream index", async () => {
    const wire = frame(chunk({ tool_calls: [{ index: 0, id: "a", type: "function", function: { name: "capture", arguments: '{"path":' } }] }))
      + frame(chunk({ tool_calls: [{ index: 0, id: "b", type: "function", function: { name: "other", arguments: '"other"}' } }] }))
      + frame(chunk({}, "tool_calls")) + "data: [DONE]\n\n";
    const output = await lines(await transformToOllama(source(wire, 8), "fallback"));
    expect(output.filter(item => item.error)).toHaveLength(1);
    expect(output.some(item => item.done)).toBe(false);
  });
});

describe("Ollama public route", () => {
  it("converts actual JSON output without cloning/parsing a second request body or dropping auth/correlation/rate headers", async () => {
    const request = new Request("http://localhost/v1/api/chat", { method: "POST", headers: {
      authorization: "Bearer synthetic-client-key", "content-type": "application/json",
    }, body: JSON.stringify({ model: "request-alias", stream: false, messages: [{ role: "user", content: "hi" }] }) });
    const clone = vi.spyOn(request, "clone");
    chat.handle.mockImplementation(async received => {
      expect(received).toBe(request);
      expect(received.headers.get("authorization")).toBe("Bearer synthetic-client-key");
      expect(await received.json()).toMatchObject({ model: "request-alias", stream: false });
      return Response.json(completion(), { headers });
    });
    const response = await POST(request);
    expect(clone).not.toHaveBeenCalled();
    expect(response.headers.get("x-request-id")).toBe("req_ollama_fixture");
    expect(response.headers.get("x-ratelimit-remaining")).toBe("59");
    expect((await response.json()).message.content).toBe("Synthetic reply 🌍 中文");
  });

  it("lets authentication reject a real request without any adapter-side body read", async () => {
    const request = new Request("http://localhost/v1/api/chat", { method: "POST", body: "not even valid JSON" });
    const clone = vi.spyOn(request, "clone");
    chat.handle.mockImplementation(async received => {
      expect(received.bodyUsed).toBe(false);
      return Response.json({ error: { message: "Missing API key" } }, { status: 401, headers: { ...headers, "www-authenticate": "Bearer" } });
    });
    const response = await POST(request);
    expect(response.status).toBe(401);
    expect(clone).not.toHaveBeenCalled();
    expect(request.bodyUsed).toBe(false);
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
    expect(await response.json()).toEqual({ error: "Missing API key", code: "invalid_api_key",
      type: "authentication_error", request_id: headers["x-request-id"] });
  });

  it("uses a stable legacy model fallback if the mapped response has no model", async () => {
    chat.handle.mockResolvedValue(Response.json(completion({ model: undefined })));
    const response = await POST(new Request("http://localhost/v1/api/chat", { method: "POST", body: "{}" }));
    expect((await response.json()).model).toBe("llama3.2");
  });

  it("preserves successful HTTP status and advisory headers on real streaming route requests", async () => {
    chat.handle.mockImplementation(async request => {
      expect(await request.json()).toMatchObject({ stream: true });
      const input = source(frame(chunk({ content: "route stream 🌍" })) + frame(chunk({}, "stop")) + "data: [DONE]\n\n");
      return new Response(input.body, { status: 203, headers: input.headers });
    });
    const response = await POST(new Request("http://localhost/v1/api/chat", { method: "POST", body: JSON.stringify({ stream: true }) }));
    expect(response.status).toBe(203);
    expect(response.headers.get("x-ratelimit-limit")).toBe("60");
    expect(response.headers.get("x-request-id")).toBe("req_ollama_fixture");
    const output = await lines(response);
    expect(output.map(item => item.message?.content || "").join("")).toBe("route stream 🌍");
    expect(output.filter(item => item.done)).toHaveLength(1);
  });
});
