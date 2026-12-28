import { gzipSync, zstdCompressSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/index.js", () => ({ getSettings: async () => ({}), isApiKeyRequired: vi.fn(() => false) }));
vi.mock("@/sse/services/auth.js", () => ({
  extractApiKey: request => request.headers.get("x-api-key"), isValidApiKey: async () => false,
}));

import { isApiKeyRequired } from "@/lib/db/index.js";
import { RATE_LIMIT_RPM, resetRateLimiter } from "@/lib/rateLimit/v1Limiter.js";
import { OPTIONS, POST } from "../../src/app/api/v1/messages/count_tokens/route.js";

function request(body, headers) {
  return new Request("https://kitsunerouter.local/v1/messages/count_tokens?beta=true", {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body,
  });
}

async function countTokens(body) {
  const response = await POST(request(JSON.stringify(body)));
  expect(response.status).toBe(200);
  expect(response.headers.get("x-kitsune-router-token-count")).toBe("local-text-estimate");
  return response.json();
}

beforeEach(() => {
  resetRateLimiter();
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected provider request")));
});

afterEach(() => {
  const upstream = fetch;
  vi.unstubAllGlobals();
  resetRateLimiter();
  expect(upstream).not.toHaveBeenCalled();
});

describe("Anthropic count_tokens admission", () => {
  it("allows preflights for compressed Messages with API keys and no inference charge", async () => {
    const response = await OPTIONS();
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("access-control-allow-methods")).toBe("POST, OPTIONS");
    const allowed = response.headers.get("access-control-allow-headers").toLowerCase().split(", ");
    expect(allowed).toEqual(expect.arrayContaining(["content-encoding", "x-api-key", "anthropic-beta"]));
    expect(allowed).not.toContain("*");
    expect(response.headers.has("x-ratelimit-remaining")).toBe(false);
  });

  it.each([{}, { "x-api-key": "invalid-fixture" }])("authenticates before reading malformed compressed input: %j", async headers => {
    isApiKeyRequired.mockReturnValueOnce(true);
    const req = request("not compressed", { "Content-Encoding": "gzip", ...headers });
    const response = await POST(req);
    expect(response.status).toBe(401);
    expect(response.headers.has("x-ratelimit-remaining")).toBe(false);
    expect(req.bodyUsed).toBe(false);
  });

  it.each([["gzip", gzipSync], ["x-gzip", gzipSync], ["zstd", zstdCompressSync]])("counts %s content once", async (encoding, compress) => {
    const body = { messages: [{ role: "user", content: [{ type: "tool_result", content: "東京".repeat(512) }] }] };
    const response = await POST(request(compress(JSON.stringify(body)), { "Content-Encoding": encoding }));
    expect(response.headers.get("x-ratelimit-remaining")).toBe(String(RATE_LIMIT_RPM - 1));
    expect(await response.json()).toEqual({ input_tokens: 256 });
  });

  it.each([["gzip", 400], ["gzip, zstd", 415]])("refuses invalid or stacked %s encoding", async (encoding, status) => {
    const response = await POST(request("{}", { "Content-Encoding": encoding }));
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error: { type: "invalid_request_error" } });
  });

  it.each(["", "{", "null", "[]", "true", '{"messages":{}}', '{"messages":[null]}',
    '{"messages":[{"content":[{"type":"text","text":42}]}]}', '{"tools":[false]}'])("rejects invalid input %j", async payload => {
    const response = await POST(request(payload));
    expect(response.status).toBe(400);
    expect(response.headers.has("x-ratelimit-remaining")).toBe(true);
    expect(await response.json()).toMatchObject({ error: { request_id: response.headers.get("x-request-id") } });
  });
});

describe("Anthropic count_tokens estimator", () => {
  it.each([{}, { messages: [] }, { messages: [{ role: "user", content: "" }] }])("reports zero text for empty context %j", async body => {
    expect(await countTokens(body)).toEqual({ input_tokens: 0 });
  });

  it("preserves the existing plain text estimate", async () => {
    const result = await countTokens({
      messages: [
        {
          role: "user",
          content: "hello world",
        },
      ],
    });

    expect(result.input_tokens).toBe(3);
  });

  it("counts system turns in place, without a generated system prefix or a fictitious cache adjustment", async () => {
    const body = {
      model: "cx/gpt-5.5", system: "top", messages: [
        { role: "user", content: "one" },
        { role: "system", content: "count me" },
        { role: "assistant", content: "two" },
      ],
    };
    expect(await countTokens(body)).toEqual({ input_tokens: 5 });
  });

  const large = "YWJj".repeat(2048);
  const image = data => ({ type: "image", source: { type: "base64", media_type: "image/png", data } });
  const text = value => ({ type: "text", text: value });
  const turn = (...content) => ({ messages: [{ role: "user", content }] });
  const result = (...content) => ({ type: "tool_result", tool_use_id: "r", content });

  it.each([
    ["Messages image", image(large)],
    ["Chat image URL", { type: "image_url", image_url: { url: `data:image/png;base64,${large}` } }],
    ["PDF", { type: "document", source: { type: "base64", media_type: "application/pdf", data: large } }],
    ["file", { type: "file", file: { file_data: `data:application/pdf;base64,${large}` } }],
    ["audio", { type: "input_audio", input_audio: { format: "wav", data: large } }],
    ["video", { type: "video_url", video_url: `DATA:video/mp4;base64,${large}` }],
    ["redacted thinking", { type: "redacted_thinking", data: large }],
  ])("excludes opaque %s even inside an isolated tool result without losing its neighboring text", async (_, part) => {
    expect(await countTokens(turn(text("look"), part, result(part, text("contents"))))).toEqual({ input_tokens: 3 });
  });

  it("keeps file names, remote references and nested document text, not encoded payloads", async () => {
    const url = "https://example.invalid/diagram";
    const body = turn(
      { type: "image", source: { type: "url", url } },
      { type: "file", file: { filename: "a.pdf", file_data: large } },
      { type: "document", source: { type: "text", data: "some text" } },
      result({ type: "document", title: "book", source: { type: "content", content: [image(large), text("excerpt")] } }),
    );
    expect(await countTokens(body)).toEqual({ input_tokens: Math.ceil((url + "a.pdfsome textbookexcerpt").length / 4) });
  });

  it("retains literal data URLs, nested tool arguments, structured result records and schema examples", async () => {
    const example = image(large);
    const body = turn(
      text(`data:image/png;base64,${large}`),
      { type: "tool_use", name: "view", input: { cache_control: example } },
      result({ nested: example }, { type: "server_tool_use", name: "read", input: example }, image(large)),
    );
    body.tools = [{ name: "view", input_schema: { type: "object", examples: [example] } }];
    const { input_tokens } = await countTokens(body);
    expect(input_tokens).toBeGreaterThanOrEqual(5 * large.length / 4);
    expect(input_tokens).toBeLessThan(6 * large.length / 4);
  });

  it("excludes encrypted server search payloads but keeps the same fields inside literal JSON records", async () => {
    const hit = { type: "web_search_result", title: "found", url: "https://example.invalid/" };
    const search = value => ({ type: "web_search_tool_result", tool_use_id: "s", content: [value] });
    const opaque = { ...hit, encrypted_content: large };
    expect(await countTokens(turn(search(opaque)))).toEqual(await countTokens(turn(search(hit))));
    const literal = await countTokens(turn(result(opaque, [true, null, 0, image(large)])));
    expect(literal.input_tokens).toBeGreaterThanOrEqual(2 * large.length / 4);
  });

  it("counts signed thinking, system text and schemas once, independent of cache metadata and signature size", async () => {
    const prompt = text("guide");
    const tool = { name: "read", input_schema: { type: "object", description: large } };
    const thinking = { type: "thinking", thinking: "plan" };
    const baseline = await countTokens({ ...turn(thinking), system: [prompt], tools: [tool] });
    expect(baseline.input_tokens).toBeGreaterThan(large.length / 4);
    const cache_control = { type: "ephemeral", ttl: "1h" };
    expect(await countTokens({
      ...turn({ ...thinking, signature: large, cache_control }),
      system: [{ ...prompt, cache_control }], tools: [{ ...tool, cache_control }],
      cache_control, usage: { cache_read_input_tokens: 1000, cache_creation_input_tokens: 2000 },
    })).toEqual(baseline);
  });

  it("retains JSON structure and null-valued rows instead of counting only field names", async () => {
    const rows = Array(256).fill(null);
    const { input_tokens } = await countTokens(turn(result({ rows })));
    expect(input_tokens).toBeGreaterThanOrEqual(Math.ceil(JSON.stringify(rows).length / 4));
  });

  it("counts each context-bearing block even when Claude Code requests its group independently", async () => {
    expect(await countTokens(turn({ type: "thinking", thinking: "abcd".repeat(64) }))).toEqual({ input_tokens: 64 });
    expect(await countTokens(turn(result(text("line".repeat(1024)))))).toEqual({ input_tokens: 1024 });
    const { input_tokens } = await countTokens(turn({ type: "tool_use", name: "read", input: { file: "path".repeat(100) } }));
    expect(input_tokens).toBeGreaterThanOrEqual(100);
  });

  it("counts tool and thinking content blocks that carry context", async () => {
    const result = await countTokens({
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "toolu_01",
              name: "Read",
              input: { file_path: "/tmp/example.txt" },
            },
            {
              type: "thinking",
              thinking: "Need to inspect the file before answering.",
            },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_01",
              content: "line1 line2 line3 some file content here",
            },
          ],
        },
      ],
    });

    expect(result.input_tokens).toBeGreaterThan(0);
  });

  it("counts system prompts and tool definitions", async () => {
    const result = await countTokens({
      system: "You are a coding assistant.",
      tools: [
        {
          name: "Read",
          description: "Read a file",
          input_schema: {
            type: "object",
            properties: {
              file_path: { type: "string" },
            },
          },
        },
      ],
      messages: [],
    });

    expect(result.input_tokens).toBeGreaterThan(0);
  });
});
