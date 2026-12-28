import { describe, it, expect } from "vitest";

import { CursorExecutor } from "../../open-sse/executors/cursor.js";
import { encodeField, wrapConnectRPCFrame } from "../../open-sse/utils/cursorProtobuf.js";

const LEN = 2;

function cursorResponseFrame({ text = "", thinking = "" }) {
  const responseFields = [];

  if (text) {
    responseFields.push(encodeField(1, LEN, text));
  }

  if (thinking) {
    const thinkingMessage = encodeField(1, LEN, thinking);
    responseFields.push(encodeField(25, LEN, thinkingMessage));
  }

  const response = Buffer.concat(responseFields.map((field) => Buffer.from(field)));
  const envelope = encodeField(2, LEN, response);
  return Buffer.from(wrapConnectRPCFrame(envelope));
}

function parseSSE(text) {
  return text
    .split("\n\n")
    .filter((chunk) => chunk.startsWith("data: "))
    .map((chunk) => chunk.slice("data: ".length))
    .filter((data) => data !== "[DONE]")
    .map((data) => JSON.parse(data));
}

describe("CursorExecutor Composer thinking-field responses", () => {
  it("uses visible content after </think> for non-streaming Composer responses", async () => {
    const executor = new CursorExecutor();
    const buffer = cursorResponseFrame({
      thinking: "private reasoning that must not leak</think>OK",
    });

    const response = executor.transformProtobufToJSON(buffer, "cu/composer-2.5", {
      messages: [{ role: "user", content: "reply OK" }],
    });
    const payload = await response.json();

    expect(payload.choices[0].message.content).toBe("OK");
    expect(JSON.stringify(payload)).not.toContain("private reasoning");
    expect(payload.usage).toEqual({ prompt_tokens: 13, completion_tokens: 1, total_tokens: 14, estimated: true });
  });

  it.each(["｜", "|"])("unwraps a split legacy Composer final marker with %s delimiters only at the answer boundary", async pipe => {
    const executor = new CursorExecutor();
    const opening = `<${pipe}final${pipe}>`;
    const buffer = Buffer.concat([
      cursorResponseFrame({ thinking: `private</think>${opening.slice(0, 4)}` }),
      cursorResponseFrame({ thinking: `${opening.slice(4)}Keep ${opening} as an example.<${pipe}/fi` }),
      cursorResponseFrame({ thinking: `nal${pipe}>` }),
    ]);
    const answer = `Keep ${opening} as an example.`;
    const json = await executor.transformProtobufToJSON(buffer, "composer-2.5", {}).json();
    expect(json.choices[0].message.content).toBe(answer);
    const chunks = parseSSE(await executor.transformProtobufToSSE(buffer, "composer-2.5", {}).text());
    expect(chunks.map(chunk => chunk.choices[0].delta.content).join("")).toBe(answer);
    const literal = cursorResponseFrame({ text: `${opening}literal` });
    expect((await executor.transformProtobufToJSON(literal, "composer-2.5", {}).json()).choices[0].message.content).toBe(`${opening}literal`);
  });

  it("streams only visible content after </think> for Composer responses", async () => {
    const executor = new CursorExecutor();
    const buffer = Buffer.concat([
      cursorResponseFrame({ thinking: "private reasoning" }),
      cursorResponseFrame({ thinking: " that must not leak</think>O" }),
      cursorResponseFrame({ thinking: "K" }),
    ]);

    const response = executor.transformProtobufToSSE(buffer, "composer-2.5-fast", {
      messages: [{ role: "user", content: "reply OK" }],
    });
    const events = parseSSE(await response.text());
    const content = events
      .map((event) => event.choices?.[0]?.delta?.content || "")
      .join("");

    expect(content).toBe("OK");
    expect(JSON.stringify(events)).not.toContain("private reasoning");
    expect(events.at(-1).usage).toEqual({ prompt_tokens: 13, completion_tokens: 1, total_tokens: 14, estimated: true });
  });

  it.each(["transformProtobufToJSON", "transformProtobufToSSE"])("rejects a late terminal failure in %s instead of finalizing a prefix", async method => {
    const executor = new CursorExecutor();
    const failure = Buffer.from(wrapConnectRPCFrame(Buffer.from('{"error":{"code":"unavailable","message":"routing interrupted"}}')));
    failure[0] = 2;
    const response = executor[method](Buffer.concat([cursorResponseFrame({ text: "unfinished" }), failure]), "composer-2.5", {});
    expect(response.status).toBe(503);
    expect(response.headers.get("x-should-retry")).toBe("false");
    const payload = await response.json();
    expect(payload.error.code).toBe("unavailable");
    expect(payload.choices).toBeUndefined();
  });

  it("retains tool declaration order and emits each fragmented identity only once", async () => {
    const call = (id, name, part, last) => {
      const payload = Buffer.concat([
        encodeField(3, LEN, id), encodeField(9, LEN, name), encodeField(10, LEN, part), encodeField(11, 0, last ? 1 : 0),
      ]);
      return Buffer.from(wrapConnectRPCFrame(encodeField(1, LEN, payload)));
    };
    const buffer = Buffer.concat([
      call("first", "lookup", '{"q":', false), call("second", "read", "{}", true), call("first", "", '"a"}', true),
    ]);
    const executor = new CursorExecutor();
    const response = executor.transformProtobufToSSE(buffer, "composer-2.5", {});
    const events = parseSSE(await response.text());
    const calls = events.flatMap(item => item.choices[0].delta.tool_calls || []);
    expect(calls.map(item => [item.index, item.id, item.function.name, item.function.arguments])).toEqual([
      [0, "first", "lookup", '{"q":"a"}'], [1, "second", "read", "{}"],
    ]);
    const json = await executor.transformProtobufToJSON(buffer, "composer-2.5", {}).json();
    expect(json.choices[0].message.tool_calls).toEqual(calls.map(({ index, ...item }) => item));
    const partial = executor.transformProtobufToSSE(call("incomplete", "lookup", '{"q":', false), "composer-2.5", {});
    expect(partial.status).toBe(502);
    expect((await partial.json()).error.code).toBe("protocol_error");
    // A parseable JSON prefix is still provisional without the last flag.
    const uncommitted = executor.transformProtobufToJSON(call("partial", "read", "{}", false), "composer-2.5", {});
    expect(uncommitted.status).toBe(502);
    expect((await uncommitted.json()).error.code).toBe("protocol_error");
  });

  it("does not treat thinking as visible output for non-Composer models", async () => {
    const executor = new CursorExecutor();
    const buffer = cursorResponseFrame({
      thinking: "private reasoning</think>SHOULD_NOT_APPEAR",
    });

    const response = executor.transformProtobufToJSON(buffer, "gpt-5.3-codex", {
      messages: [{ role: "user", content: "hi" }],
    });
    const payload = await response.json();

    expect(response.status).toBe(502);
    expect(payload.error.code).toBe("empty_response");
    expect(payload.choices).toBeUndefined();
    expect(JSON.stringify(payload)).not.toContain("SHOULD_NOT_APPEAR");
  });
});
