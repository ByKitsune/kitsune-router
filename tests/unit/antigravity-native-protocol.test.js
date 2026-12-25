import { describe, expect, it, vi } from "vitest";
import { getCapabilitiesForModel, setCatalogSource } from "../../open-sse/providers/capabilities.js";
import { AntigravityExecutor } from "../../open-sse/executors/antigravity.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { createSSEStream } from "../../open-sse/utils/stream.js";
import "../translator/registerAll.js";

setCatalogSource(null);

describe("native Antigravity thought replay", () => {
  const claude = "claude-sonnet-5-5-medium";
  const first = Buffer.from("first synthetic signature").toString("base64");
  const second = Buffer.from("second synthetic signature").toString("base64");

  async function wire(contents, model = claude, envelopeModel) {
    const body = { model: envelopeModel, request: { contents } };
    const before = structuredClone(body);
    let sent;
    await new AntigravityExecutor().execute({
      model, body, stream: true,
      credentials: { projectId: "offline-project", accessToken: "offline-token" },
      transport: {
        async fetch(_url, request) {
          sent = JSON.parse(request.body);
          return new Response(null);
        },
      },
    });
    expect(body).toEqual(before);
    return sent.request.contents;
  }

  it("reassembles Claude thoughts through their own signed final fragment without trimming the text", async () => {
    const contents = [
      { role: "user", parts: [{ text: " \n " }, { text: "Start" }] },
      { role: "model", parts: [
        { text: "" }, { thought: true, text: " First" }, { thought: true, text: " \n " },
        { thought: true }, { thought: true, text: "step " }, { thought: true, thought_signature: first },
        { thought: true, text: "Second" }, { thought: true, text: "", thoughtSignature: second },
        { thought: true, text: "Third " }, { thought: true, text: "step", thoughtSignature: first },
        { thought: true, thoughtSignature: second }, { text: "Done" }, { text: "\t" }, { thoughtSignature: first },
      ] },
      { role: "user", parts: [{ text: "Next" }] },
    ];
    expect(await wire(contents, "route-alias", claude)).toEqual([
      { role: "user", parts: [{ text: "Start" }] },
      { role: "model", parts: [
        { thought: true, text: " First \n step ", thoughtSignature: first },
        { thought: true, text: "Second", thoughtSignature: second },
        { thought: true, text: "Third step", thoughtSignature: first },
        { text: "Done" },
      ] },
      contents[2],
    ]);
  });

  it("keeps tools, media and unrelated signed text in place, even when marked as thoughts", async () => {
    const unsigned = { thought: true, text: "Unsigned" };
    const orphan = { thought: true, thoughtSignature: second };
    const visible = { text: "Visible", thoughtSignature: first };
    const call = { id: "one", name: "lookup", args: {} };
    const inline = { thought: true, inline_data: { mime_type: "image/png", data: "AQID" }, thoughtSignature: first };
    const file = { fileData: { mimeType: "image/png", fileUri: "gs://fixture/image" } };
    const response = { id: "one", name: "lookup", response: { result: "ok" } };
    const contents = [
      { role: "model", parts: [
        unsigned, visible, orphan, unsigned, { text: "" }, orphan,
        unsigned, inline, orphan, unsigned, file, orphan,
        unsigned, { thought: true, function_call: { ...call, thought_signature: first } }, orphan,
      ] },
      { role: "user", parts: [{ function_response: response }, { text: " " }, { text: "Next" }] },
    ];
    expect(await wire(contents)).toEqual([
      { role: "model", parts: [
        unsigned, visible, unsigned, unsigned, inline, unsigned, file,
        unsigned, { thought: true, functionCall: call, thoughtSignature: first },
      ] },
      { role: "user", parts: [{ functionResponse: response }, { text: "Next" }] },
    ]);
  });

  it("does not join thoughts across original turns and removes all-blank Claude turns", async () => {
    const contents = [
      { role: "model", parts: [{ thought: true, text: "Prior" }] },
      { role: "model", parts: [{ thought: true, thoughtSignature: first }, { text: "Answer" }] },
      { role: "user", parts: [{ text: "Again" }] },
      { role: "model", parts: [{ thought: true, text: " " }, { thought: true, thoughtSignature: second }, { text: null }] },
      { role: "user", parts: [{ text: "Please" }] },
    ];
    expect(await wire(contents)).toEqual([
      { role: "model", parts: [{ thought: true, text: "Prior" }, { text: "Answer" }] },
      { role: "user", parts: [{ text: "Again" }, { text: "Please" }] },
    ]);
  });

  it.each(["thought_signature", "thoughtSignature"])("rejects malformed %s at its original position before dropping empty parts", async field => {
    await expect(wire([{ role: "model", parts: [
      { text: "" }, { thought: true, [field]: "not*base64" },
    ] }])).rejects.toMatchObject({
      code: "invalid_thought_signature", param: `request.contents[0].parts[1].${field}`,
      message: expect.not.stringContaining("not*base64"),
    });
  });

  it.each(["gemini-3.8-flash-high", "gpt-oss-120b-medium", "gemini-3.1-flash-image"])(
    "leaves empty signed parts and split fragments intact on %s", async model => {
      const contents = [
        { role: "model", parts: [
          { thought: true, text: "Original" }, { thought: true, thoughtSignature: first },
          { text: "", thoughtSignature: second }, { text: " \n " },
        ] },
        { role: "user", parts: [{ text: "Next" }] },
      ];
      expect(await wire(contents, model)).toEqual(contents);
    },
  );
});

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
      sourceFormat: FORMATS.OPENAI, body: { stream_options: { include_usage: true } }, onStreamComplete: complete });
    const wire = await new Response(upstream.body.pipeThrough(stream)).text();
    const frames = wire.split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
    const usage = { prompt_tokens: 3, completion_tokens: 0, total_tokens: 3 };
    expect(frames).toMatchObject([{ error: { code: "upstream_account_policy_denied", type: "permission_error" }, usage }]);
    expect(wire).not.toMatch(/TOS_VIOLATION|providerAccessFailure|policyReason|noReplay|private-fixture|unexpected data after denial/);
    expect(complete).toHaveBeenCalledOnce();
    const [, tokens, , outcome] = complete.mock.calls[0];
    expect(tokens).toMatchObject(usage);
    expect(outcome).toMatchObject({
      failed: true, status: 403, errorCode: "upstream_account_policy_denied", providerAccessFailure: "TOS_VIOLATION",
    });
    expect(outcome.requestScoped).not.toBe(true);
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
