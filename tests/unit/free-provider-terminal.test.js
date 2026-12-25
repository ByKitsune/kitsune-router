import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenCodeExecutor } from "../../open-sse/executors/opencode.js";
import { PerplexityWebExecutor } from "../../open-sse/executors/perplexity-web.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { parseUpstreamError } from "../../open-sse/utils/error.js";
import { retryVetoed } from "../../open-sse/config/accountTransport.js";
import { extractResponseError } from "../../open-sse/translator/concerns/responseError.js";
import { createSSEParser } from "../../open-sse/utils/sse.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
beforeEach(() => proxyAwareFetch.mockReset());
const input = { messages: [{ role: "user", content: "hello" }] };
const options = { model: "pplx-auto", body: input, credentials: { apiKey: "synthetic" }, stream: false };
const encode = value => new TextEncoder().encode(value);
const sse = (...events) => events.map(e => `data: ${JSON.stringify(e)}\r\n\r\n`).join("");
const frames = wire => wire.split("\n\n").filter(row => row.startsWith("data: {")).map(row => JSON.parse(row.slice(6)));
const usage = { prompt_tokens: 100, completion_tokens: 4, total_tokens: 104, prompt_tokens_details: { cached_tokens: 7 } };
const markdown = (text, done) => ({ blocks: [{ intended_usage: "markdown", markdown_block: { chunks: [text], progress: done ? "DONE" : "IN_PROGRESS" } }] });
const web = new PerplexityWebExecutor();

async function ask(source, stream = false, extra = {}) {
  proxyAwareFetch.mockResolvedValueOnce(new Response(source, { headers: { "content-type": "text/event-stream" } }));
  const result = await web.execute({ ...options, stream, ...extra });
  expect(result.responseFormat).toBe("openai");
  expect(retryVetoed(result.response)).toBe(true);
  return result.response;
}

describe("OpenCode Free request refusals", () => {
  it.each(["big-pickle", "tinsel-alpha-free"])("keeps the exact abuse refusal on %s without another identity or egress", async model => {
    const body = Object.freeze(model === "big-pickle" ? input : { input: "hello", max_tokens: 30 });
    const response = Response.json({ type: "error", error: { type: "FreeTierError", message: "Forbidden, OpenCode Free Model Gateway Detect Abuse Traffic" } }, { status: 403 });
    proxyAwareFetch.mockResolvedValueOnce(response);
    const executor = new OpenCodeExecutor();
    const result = await executor.execute({ model, body, stream: false, credentials: {} });
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
    const [url, init] = proxyAwareFetch.mock.calls[0];
    expect(new URL(url).pathname.endsWith(model === "big-pickle" ? "/chat/completions" : "/responses")).toBe(true);
    expect(new Headers(init.headers).has("x-opencode-session-id")).toBe(false);
    expect(retryVetoed(result.response)).toBe(true);
    const denial = await parseUpstreamError(result.response, executor);
    expect(denial).toMatchObject({ statusCode: 403, code: "upstream_request_blocked", requestScoped: true, noReplay: true });
    expect(denial.providerAccessFailure).toBeUndefined();
  });

  it("does not turn an ordinary official-client restriction into a ban or a new public-session attempt", async () => {
    const executor = new OpenCodeExecutor();
    proxyAwareFetch.mockResolvedValueOnce(Response.json({ type: "error", error: {
      type: "FreeTierError", message: "OpenCode's free tier can only be used from within OpenCode.",
    } }, { status: 403 }));
    const { response } = await executor.execute({ ...options, model: "big-pickle" });
    expect(retryVetoed(response)).toBe(true);
    const error = await parseUpstreamError(response, executor);
    expect(error).toMatchObject({ statusCode: 403, code: "upstream_request_blocked", noReplay: true, requestScoped: true });
    expect(error.message).toContain("official client");
    expect(error.providerAccessFailure).toBeUndefined();
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("preserves a real quota and its reset without converting it into a ban", async () => {
    const response = Response.json({ type: "error", error: { type: "FreeUsageLimitError", message: "Rate limit exceeded." } },
      { status: 429, headers: { "retry-after": "60" } });
    const executor = new OpenCodeExecutor();
    proxyAwareFetch.mockResolvedValueOnce(response);
    const result = await executor.execute({ ...options, model: "big-pickle" });
    const diagnostic = await parseUpstreamError(result.response, executor);
    expect(diagnostic).toMatchObject({ statusCode: 429, code: "free_usage_limit" });
    expect(diagnostic.resetsAtMs).toBeGreaterThan(Date.now());
    expect(diagnostic.providerAccessFailure).toBeUndefined();
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });
});

describe("Perplexity web transport ownership and SSE", () => {
  it.each([
    { ...input, tool_choice: "required" },
    { messages: [{ role: "tool", tool_call_id: "f", content: "real result" }, ...input.messages] },
  ])("refuses unsupported client tool semantics before web dispatch", async body => {
    const result = await web.execute({ ...options, body });
    expect(result.response.status).toBe(400);
    expect(await result.response.json()).toMatchObject({ error: { code: "unsupported_parameter" } });
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("keeps the selected route and admission fence on the only POST", async () => {
    const proxyOptions = { connectionProxyEnabled: true, connectionProxyUrl: "http://example.invalid:9", strictProxy: true };
    await expect(web.execute({ ...options, proxyOptions, checkAdmission: async () => false })).rejects.toMatchObject({ code: "STALE_CONNECTION_WRITE" });
    expect(proxyAwareFetch).not.toHaveBeenCalled();
    proxyAwareFetch.mockRejectedValueOnce(new Error("private transport diagnostics"));
    const failure = await web.execute({ ...options, proxyOptions }).catch(error => error);
    expect(failure.code).toBe("UPSTREAM_DELIVERY_UNCONFIRMED");
    expect(failure.message).not.toContain("private");
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
    expect(proxyAwareFetch.mock.calls[0][1].redirect).toBe("manual");
    expect(proxyAwareFetch.mock.calls[0][2]).toMatchObject(proxyOptions);
  });

  it.each([false, true])("emits a DONE-only markdown answer and only measured tokens (stream=%s)", async stream => {
    const answer = "first  second\n    indented";
    const response = await ask(sse({ ...markdown(answer, true), status: "COMPLETED", usage }), stream);
    if (stream) {
      const wire = await response.text();
      const chunks = frames(wire);
      expect(chunks[0].choices[0].delta.content).toBe(answer);
      expect(chunks.at(-1)).toMatchObject({ usage, choices: [{ finish_reason: "stop" }] });
      expect(wire.match(/data: \[DONE\]/g)).toHaveLength(1);
    } else {
      expect(await response.json()).toMatchObject({ usage, choices: [{ message: { content: answer } }] });
    }
  });

  it("recognizes a bare web terminal without changing the default SSE data-field contract", async () => {
    const end = "event: end_of_stream\r\n\r\n";
    expect([...createSSEParser().feed(end)]).toEqual([]);
    const source = sse({ text: "complete" }) + end + sse({ text: "ignored", final: true });
    const response = await ask(source);
    expect(await response.json()).toMatchObject({ choices: [{ message: { content: "complete" }, finish_reason: "stop" }] });
    const rejected = await ask(sse({ text: "partial" }) + "event: error\n\n" + end);
    expect(rejected.status).toBe(502);
  });

  it("preserves usage and a typed denial when the web endpoint returns HTTP 200 JSON instead of SSE", async () => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json({
      status: "FAILED", error_code: "content_policy_violation", error_message: "private", usage,
    }, { headers: { "retry-after": "20" } }));
    const { response } = await web.execute(options);
    expect(response.status).toBe(400);
    expect(retryVetoed(response)).toBe(true);
    expect(response.headers.has("retry-after")).toBe(false);
    const body = await response.json();
    expect(body.usage).toEqual(usage);
    expect(extractResponseError(body, "perplexity-web")).toMatchObject({ status: 400, requestScoped: true,
      error: { type: "invalid_request_error", code: "content_policy_violation" } });
    expect(JSON.stringify(body)).not.toContain("private");
  });

  it("keeps split UTF-8 and emits only the missing suffix of a final snapshot", async () => {
    const data = encode(sse(markdown("café", false), { ...markdown("café menu", true), final: true }));
    const source = new ReadableStream({ start(controller) {
      for (const byte of data) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    } });
    const response = await ask(source, true);
    const chunks = frames(await response.text());
    expect(chunks.map(chunk => chunk.choices[0].delta.content).filter(Boolean)).toEqual(["café", " menu"]);
    expect(chunks.at(-1)).not.toHaveProperty("usage");
  });

  it("does not infer backend session authority from matching history or invent usage for the last question", async () => {
    const response = await ask(sse({ text: "first", backend_uuid: "another-users-thread", final: true }));
    expect(await response.json()).not.toHaveProperty("usage");
    const body = { messages: [...input.messages, { role: "assistant", content: "first" }, { role: "user", content: "follow-up" }],
      tools: [{ type: "function", function: { name: "disabled" } }], tool_choice: "none" };
    await ask(sse({ text: "next", final: true }), false, { body, credentials: { apiKey: "other" } });
    const sent = JSON.parse(proxyAwareFetch.mock.calls[1][1].body);
    expect(sent.params.last_backend_uuid).toBeNull();
    expect(JSON.parse(sent.query_str)).toMatchObject({ history: body.messages.slice(0, 2), query: "follow-up" });
    expect(sent.query_str).not.toContain("disabled");
  });

  it.each([false, true])("keeps a late denial terminal and metered without echoing private metadata (stream=%s)", async stream => {
    const source = sse({ text: "written", usage }, { error_code: "account_suspended", error_message: "private diagnostic" }, { text: "never", final: true });
    const response = await ask(source, stream);
    const wire = await response.text();
    expect(wire).not.toMatch(/private|never|finish_reason":"stop|\[Error:/);
    const body = stream ? frames(wire).at(-1) : JSON.parse(wire);
    expect(body.usage).toEqual(usage);
    expect(extractResponseError(body, "perplexity-web").error.providerAccessFailure).toBe("account_suspended");
    if (!stream) expect(response.status).toBe(403);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it.each([false, true])("does not treat EOF after partial text as success (stream=%s)", async stream => {
    const response = await ask(sse({ text: "partial", usage }), stream);
    const wire = await response.text();
    const failure = stream ? frames(wire).at(-1) : JSON.parse(wire);
    expect(failure).toMatchObject({ error: { statusCode: 502 }, usage });
    expect(wire).not.toContain('"finish_reason":"stop"');
  });

  it("does not buffer an idle stream, and stops the reader on downstream cancel even if cleanup hangs", async () => {
    const pulled = vi.fn();
    const cancel = vi.fn(() => new Promise(() => {}));
    const source = new ReadableStream({ pull(controller) { pulled(); controller.enqueue(encode(sse(markdown("delta", false)))); }, cancel }, { highWaterMark: 0 });
    const response = await ask(source, true);
    expect(pulled).not.toHaveBeenCalled();
    const reader = response.body.getReader();
    const chunk = await reader.read();
    expect(new TextDecoder().decode(chunk.value)).toContain("delta");
    expect(pulled).toHaveBeenCalledOnce();
    await reader.cancel("stop");
    expect(cancel).toHaveBeenCalledExactlyOnceWith("stop");
    expect(source.locked).toBe(false);
  });

  it.each([false, true])("interrupts an outstanding read with the caller's own abort reason (stream=%s)", async stream => {
    const caller = new AbortController();
    const reason = new Error("caller left");
    const waiting = Promise.withResolvers();
    const cancel = vi.fn(() => new Promise(() => {}));
    const source = new ReadableStream({ pull() { waiting.resolve(); }, cancel }, { highWaterMark: 0 });
    const response = ask(source, stream, { signal: caller.signal });
    const result = response.then(r => r.text());
    const rejected = expect(result).rejects.toBe(reason);
    await waiting.promise;
    caller.abort(reason);
    await rejected;
    expect(cancel).toHaveBeenCalledExactlyOnceWith(reason);
    expect(source.locked).toBe(false);
  });
});
