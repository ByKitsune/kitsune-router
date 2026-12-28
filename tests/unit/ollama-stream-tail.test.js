import { afterEach, describe, expect, it, vi } from "vitest";
import { OllamaLocalExecutor } from "../../open-sse/executors/ollama-local.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";

import { FORMATS } from "../../open-sse/translator/formats.js";
import { ollamaBodyToOpenAI, ollamaJsonFailure } from "../../open-sse/translator/response/ollama-to-openai.js";
import { parseSSEToOpenAIResponse } from "../../open-sse/handlers/chatCore/sseToJsonHandler.js";
import { createSSETransformStreamWithLogger } from "../../open-sse/utils/stream.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
afterEach(() => proxyAwareFetch.mockReset());

describe("Ollama accepted-response integrity", () => {
  const options = { model: "fixture", body: { stream: true, messages: [] }, stream: true, credentials: {} };

  it.each([
    { status: 206 }, { headers: { "content-range": "bytes 0-3/42" } }, { headers: { "content-length": "999" } },
  ])("does not turn an HTTP fragment into a complete tool handoff: %j", async init => {
    const body = { done: true, message: { tool_calls: [{ id: "c", function: { name: "edit", arguments: {} } }] } };
    proxyAwareFetch.mockResolvedValueOnce(Response.json(body, init));
    const { response } = await new OllamaLocalExecutor().execute(options);
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.text()).not.toContain("edit");
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("keeps native counts beside a charge-only report when the accepted JSON generation fails", async () => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json({ done: true, done_reason: "failed", message: { content: "private" },
      usage: { cost: 0 }, prompt_eval_count: 9, eval_count: 0 }));
    const { response } = await new OllamaLocalExecutor().execute(options);
    expect(response.status).toBe(502);
    expect((await response.json()).usage).toEqual({ prompt_tokens: 9, completion_tokens: 0, total_tokens: 9, cost: 0 });
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });
});

// Ollama streams NDJSON — one raw JSON object per line, no "data: " prefix.
// Whatever arrives without a closing newline stays in the line buffer and is
// only parsed when the transform flushes.
async function runOllamaStream(input) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(input));
      controller.close();
    },
  });

  const output = stream.pipeThrough(
    createSSETransformStreamWithLogger(FORMATS.OLLAMA, FORMATS.OPENAI, "ollama", null, null, "gpt-oss:120b"),
  );

  const reader = output.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

const chunk = (content, done = false) => JSON.stringify({
  model: "gpt-oss:120b",
  created_at: "2026-08-25T00:00:00Z",
  message: { role: "assistant", content },
  done,
  ...(done ? { done_reason: "stop", prompt_eval_count: 11, eval_count: 7 } : {}),
});

const deltas = (sse) => sse
  .split("\n")
  .filter((l) => l.startsWith("data: ") && l !== "data: [DONE]")
  .map((l) => JSON.parse(l.slice(6)));

describe("Ollama NDJSON stream: the tail left in the line buffer", () => {
  const call = (id, args = { x: 1 }) => ({ id, function: { index: 0, name: "write", arguments: args } });
  const terminal = tool_calls => ({ done: true, done_reason: "stop", message: { role: "assistant", content: "tail", tool_calls },
    prompt_eval_count: 7, eval_count: 2 });

  it("delivers repeated native snapshots once by ID while retaining parallel calls, the final token and usage", async () => {
    const first = { done: false, message: { tool_calls: [call("a")] } };
    const last = terminal([call("a", '{ "x": 1 }'), call("b")]);
    const wire = `${JSON.stringify(first)}\n${JSON.stringify(last)}`;
    const frames = deltas(await runOllamaStream(wire));
    expect(frames.flatMap(frame => frame.choices[0].delta.tool_calls ?? []).map(entry => [entry.id, entry.index]))
      .toEqual([["a", 0], ["b", 1]]);
    expect(frames.at(-1)).toMatchObject({ choices: [{ delta: { content: "tail" }, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 } });
    const aggregate = parseSSEToOpenAIResponse(wire, "local", FORMATS.OLLAMA);
    expect(aggregate.choices[0].message.tool_calls.map(entry => entry.id)).toEqual(["a", "b"]);
    const json = ollamaBodyToOpenAI(terminal([call("a"), call("a"), call("b")]));
    expect(json.choices[0].message.tool_calls.map(entry => entry.id)).toEqual(["a", "b"]);
  });

  it("never invents an argument object for a nameless or unfinished invocation", async () => {
    const body = terminal([{ id: "unfinished", function: { name: "write" } }]);
    expect(ollamaJsonFailure(body)).toMatchObject({ status: 502, error: { noReplay: true } });
    const wire = await runOllamaStream(JSON.stringify(body));
    expect(wire).not.toMatch(/"name":"write"|"finish_reason":"tool_calls"/);
    expect(wire).toContain("error");
  });

  it("fails conflicting snapshots without a tool completion in live, buffered and JSON replies", async () => {
    const initial = call("same");
    const other = call("same", { x: 2 });
    const wire = `${JSON.stringify({ done: false, message: { tool_calls: [initial] } })}\n${JSON.stringify(terminal([other]))}`;
    expect(await runOllamaStream(wire)).not.toContain('"finish_reason":"tool_calls"');
    expect(parseSSEToOpenAIResponse(wire, "local", FORMATS.OLLAMA).error.code).toBe("invalid_stream");
    expect(ollamaJsonFailure(terminal([initial, other]))).toMatchObject({ status: 502, error: { noReplay: true } });
  });

  it.each(["aborted", "canceled", "failed", "timeout", "server_error", "tool_calls"])(
    "does not convert a failed or missing-tool terminal %s into stop", async done_reason => {
      const body = { ...terminal([]), done_reason };
      expect(ollamaJsonFailure(body)).toMatchObject({ status: 502, error: { noReplay: true } });
      const wire = await runOllamaStream(JSON.stringify(body));
      expect(wire).not.toMatch(/"finish_reason":"(?:stop|tool_calls)"/);
      expect(wire).toContain("error");
    });

  it("delivers a content chunk that arrived without its newline", async () => {
    const out = await runOllamaStream([chunk("hello"), chunk(" world")].join("\n"));
    const content = deltas(out).map((c) => c.choices?.[0]?.delta?.content || "").join("");
    expect(content).toBe("hello world");
  });

  it("delivers the final chunk — finish_reason and usage — when it arrives without its newline", async () => {
    const out = await runOllamaStream([chunk("hello"), chunk("", true)].join("\n"));
    const last = deltas(out).at(-1);
    expect(last.choices[0].finish_reason).toBe("stop");
    expect(last.usage).toEqual({ prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 });
  });

  it("is unchanged when every line is newline-terminated", async () => {
    const out = await runOllamaStream(`${[chunk("hello"), chunk(" world"), chunk("", true)].join("\n")}\n`);
    const parsed = deltas(out);
    expect(parsed.map((c) => c.choices?.[0]?.delta?.content || "").join("")).toBe("hello world");
    expect(parsed.at(-1).choices[0].finish_reason).toBe("stop");
    expect(parsed.at(-1).usage.total_tokens).toBe(18);
  });
});

describe("SSE providers keep their sentinel handling", () => {
  it("does not translate a trailing data: [DONE]", async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(
          `data: ${JSON.stringify({ choices: [{ delta: { content: "hi" } }] })}\n\ndata: [DONE]`,
        ));
        controller.close();
      },
    });
    const out = stream.pipeThrough(
      createSSETransformStreamWithLogger(FORMATS.OPENAI, FORMATS.OPENAI, "openai", null, null, "gpt-4o"),
    );
    const reader = out.getReader();
    const decoder = new TextDecoder();
    let text = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    expect(text).toContain('"content":"hi"');
    // The sentinel is a framing marker, not a chunk — it must not be translated.
    expect(text).not.toContain('"done":true');
    expect(text).toContain('"finish_reason":"stop"');
    expect(text).not.toContain('"finish_reason":"network_error"');
    expect(text.match(/data: \[DONE\]/g)).toHaveLength(1);
  });

  it("does not split adjacent data fields into independent successful events", async () => {
    const wire = `data: ${JSON.stringify({ choices: [{ delta: { content: "hi" }, finish_reason: "stop" }] })}\ndata: [DONE]`;
    const stream = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(wire)); controller.close(); } });
    const text = await new Response(stream.pipeThrough(createSSETransformStreamWithLogger(FORMATS.OPENAI, FORMATS.OPENAI))).text();
    expect(text).not.toContain('"content":"hi"');
    expect(text).not.toContain('"finish_reason":"stop"');
    expect(text).not.toContain('"done":true');
    expect(text).toContain('"finish_reason":"network_error"');
    expect(text.match(/data: \[DONE\]/g)).toHaveLength(1);
  });

  it("terminates translated OpenAI-compatible streams with data: [DONE]", async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(
          `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "hi" }] } }] })}\n`,
        ));
        controller.close();
      },
    });
    const output = stream.pipeThrough(
      createSSETransformStreamWithLogger(FORMATS.GEMINI, FORMATS.OPENAI, "gemini", null, null, "gemini-3.8-flash"),
    );
    const reader = output.getReader();
    const decoder = new TextDecoder();
    let text = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();

    expect(text.match(/data: \[DONE\]/g)).toHaveLength(1);
    expect(text.endsWith("data: [DONE]\n\n")).toBe(true);
  });
});
