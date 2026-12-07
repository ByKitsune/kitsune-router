import { describe, expect, it, vi } from "vitest";
import { getCapabilitiesForModel, setCatalogSource } from "../../open-sse/providers/capabilities.js";
import { AntigravityExecutor } from "../../open-sse/executors/antigravity.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { createSSEStream } from "../../open-sse/utils/stream.js";
import "../translator/registerAll.js";

setCatalogSource(null);

describe("Antigravity protocol and capability alignment", () => {
  it("delivers one typed policy denial and retains measured usage on a successful HTTP stream", async () => {
    const complete = vi.fn();
    const events = [
      { response: { error: { code: 7, status: "PERMISSION_DENIED", details: [
        { "@type": "type.googleapis.com/google.rpc.ErrorInfo", domain: "cloudcode-pa.googleapis.com", reason: "TOS_VIOLATION", metadata: { reference: "private-fixture" } },
      ] }, usage_metadata: { prompt_token_count: 3, candidates_token_count: 0, total_token_count: 3 } } },
      { response: { candidates: [{ content: { parts: [{ text: "unexpected data after denial" }] }, finishReason: "STOP" }] } },
    ];
    const upstream = new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""));
    const stream = createSSEStream({ provider: "antigravity", targetFormat: FORMATS.ANTIGRAVITY,
      sourceFormat: FORMATS.OPENAI, onStreamComplete: complete });
    const wire = await new Response(upstream.body.pipeThrough(stream)).text();
    expect(wire).toContain("upstream_account_policy_denied");
    expect(wire).not.toMatch(/private-fixture|unexpected data after denial/);
    expect(complete).toHaveBeenCalledOnce();
    expect(complete.mock.calls[0][1]).toMatchObject({ prompt_tokens: 3, completion_tokens: 0 });
    expect(complete.mock.calls[0][3]).toMatchObject({ failed: true, status: 403, errorCode: "upstream_account_policy_denied" });
  });

  it.each([{}, { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0 }])(
    "keeps observed usage through a terminal Antigravity placeholder %j", async usageMetadata => {
      const complete = vi.fn();
      const events = [
        { response: {
          responseId: "fixture", candidates: [{ content: { parts: [{ text: "answer" }] } }],
          usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 15, totalTokenCount: 135 },
        } },
        { response: { candidates: [{ finishReason: "STOP" }], usage_metadata: usageMetadata } },
      ];
      const upstream = new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""));
      const stream = createSSEStream({
        provider: "antigravity", targetFormat: FORMATS.ANTIGRAVITY, sourceFormat: FORMATS.OPENAI,
        body: { stream_options: { include_usage: true } }, onStreamComplete: complete,
      });
      const wire = await new Response(upstream.body.pipeThrough(stream)).text();
      const usage = { prompt_tokens: 120, completion_tokens: 15, total_tokens: 135 };
      expect(complete).toHaveBeenCalledTimes(1);
      expect(complete.mock.calls[0][1]).toMatchObject(usage);
      expect(wire.split("\n").filter(line => line.startsWith("data: {"))
        .map(line => JSON.parse(line.slice(6))).filter(chunk => chunk.usage).at(-1)?.usage).toMatchObject(usage);
    },
  );

  it("caps Claude models on Antigravity to Google's bridge limits (250k ctx, 64k out, no pdf)", () => {
    for (const model of ["claude-sonnet-4-6", "claude-opus-4-6-thinking"]) {
      const caps = getCapabilitiesForModel("antigravity", model);
      expect(caps).toMatchObject({
        contextWindow: 250000,
        maxOutput: 64000,
        pdf: false,
        vision: true,
      });
    }
  });

  it("reports gemini-3-flash on Antigravity as a thinking-capable model", () => {
    const caps = getCapabilitiesForModel("antigravity", "gemini-3-flash");
    expect(caps.reasoning).toBe(true);
  });

  it("places functionResponse under role: 'user' for Gemini models on Antigravity", () => {
    const ex = new AntigravityExecutor();
    const req = {
      request: {
        contents: [
          {
            role: "user",
            parts: [{ functionResponse: { name: "get_weather", response: { result: "sunny" } } }],
          },
        ],
      },
    };
    const transformed = ex.transformRequest("gemini-3.8-flash-high", req, false, {});
    const parts = transformed.request.contents[0];
    expect(parts.role).toBe("user");
  });

  it("ensures a request ending with a model turn receives a trailing user turn", () => {
    const ex = new AntigravityExecutor();
    const req = {
      request: {
        contents: [
          {
            role: "user",
            parts: [{ text: "Hello" }],
          },
          {
            role: "model",
            parts: [{ text: "Hi there" }],
          },
        ],
      },
    };
    const transformed = ex.transformRequest("gemini-3.8-flash-high", req, false, {});
    const contents = transformed.request.contents;
    expect(contents.at(-1).role).toBe("user");
    expect(contents.at(-1).parts[0].text).toBe("Continue.");
  });

  it("places functionResponse under role: 'user' for Claude models on Antigravity", () => {
    const ex = new AntigravityExecutor();
    const req = {
      request: {
        contents: [
          {
            role: "user",
            parts: [{ functionResponse: { name: "get_weather", response: { result: "sunny" } } }],
          },
        ],
      },
    };
    const transformed = ex.transformRequest("claude-sonnet-4-6", req, false, {});
    const parts = transformed.request.contents[0];
    expect(parts.role).toBe("user");
  });

  it("preserves Google's literal skip_thought_signature_validator sentinel untouched", () => {
    const ex = new AntigravityExecutor();
    const req = {
      request: {
        contents: [
          {
            role: "model",
            parts: [
              {
                functionCall: {
                  name: "bash",
                  args: { command: "ls" },
                  thoughtSignature: "skip_thought_signature_validator",
                },
              },
            ],
          },
        ],
      },
    };
    const transformed = ex.transformRequest("gemini-3.8-flash-high", req, false, {});
    const part = transformed.request.contents[0].parts[0];
    expect(part.thoughtSignature).toBe("skip_thought_signature_validator");
    expect(part.functionCall.thoughtSignature).toBeUndefined();
  });
});
