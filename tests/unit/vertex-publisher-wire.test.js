import { generateKeyPairSync } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import { VertexExecutor } from "../../open-sse/executors/vertex.js";
import { validateVertexConnection } from "../../open-sse/services/vertexProject.js";
import { FORMATS as F } from "../../open-sse/translator/formats.js";
import { TOOL_ERROR_PREFIX } from "../../open-sse/translator/schema/index.js";
import { buildToolCallId } from "../../open-sse/translator/concerns/thoughtSignature.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { unconfirmedDelivery } from "../../open-sse/config/accountTransport.js";

const network = vi.hoisted(() => vi.fn());
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: network, getEnvProxyUrl: () => null }));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestDetail: async () => {}, saveRequestUsage: async () => {},
  enqueueRequestUsage: async entry => ({ accepted: true, eventId: entry.eventId }),
}));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {}, logOpenAIRequest() {},
  logProviderResponse() {}, logConvertedResponse() {}, logError() {},
}) }));

const bearer = { accessToken: "offline-token", projectId: "fixture-project" };
const chat = { messages: [{ role: "user", content: "hello" }], max_tokens: 27 };
const usageMetadata = { promptTokenCount: 7, candidatesTokenCount: 3, totalTokenCount: 10 };
const generate = { candidates: [{ content: { role: "model", parts: [{ text: "done" }] }, finishReason: "STOP" }], usageMetadata };
const signature = Buffer.from("synthetic opaque bytes").toString("base64");
const response = { id: "chatcmpl-test", model: "fixture", choices: [{ index: 0, message: { role: "assistant", content: "done" }, finish_reason: "stop" }],
  usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } };
const grant = () => Response.json({ access_token: "verified-cloud-grant", expires_in: 3600, token_type: "Bearer" });
const project = () => Response.json({ error: { code: 404, status: "NOT_FOUND",
  message: "Publisher Model projects/123456789012/locations/global/publishers/google/models/__probe__ was not found." } }, { status: 404 });
const sse = frames => new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
const parse = wire => wire.split(/\r?\n/).filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
const sent = () => JSON.parse(network.mock.calls.at(-1)[1].body);
const executor = new VertexExecutor();
const tokenUrl = "https://oauth2.googleapis.com/token";
const root = "https://aiplatform.googleapis.com/v1/projects/fixture-project/locations/global";
const policy = Object.freeze({ strictProxy: true, connectionProxyEnabled: true, connectionProxyUrl: "http://offline-proxy.invalid" });
let key;
function serviceAccount(separator, email) {
  key ??= generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" } }).privateKey;
  return JSON.stringify({ type: "service_account", private_key: key.replaceAll("\n", separator), project_id: "fixture-project",
    client_email: `${email}@fixture.invalid`, token_uri: "https://unused.invalid/token" });
}

beforeEach(() => network.mockReset().mockImplementation(async () => Response.json(generate)));

async function dispatch(model, body, sourceFormatOverride = F.OPENAI, credentials = bearer, provider = "vertex", extra = {}) {
  const before = structuredClone(body);
  const result = await handleChatCore({ body: { model, stream: false, ...body }, sourceFormatOverride,
    modelInfo: { provider, model }, credentials, connectionId: "offline-vertex", proxyOptions: policy,
    log: { debug() {}, info() {}, warn() {} }, ...extra });
  expect(body).toEqual(before);
  return result.response;
}

describe("Documented Vertex destinations", () => {
  it.each(["gemini-3-flash-preview", "gemini-3.1-pro-preview", "gemini-3.1-flash-lite", "gemini-3.5-flash", "gemini-3.5-flash-lite",
    "gemini-3.6-flash", "gemini-3.7-flash", "gemini-3.8-flash", "gemini-4-neon"])("uses a global PayGo default only without a selected location for %s", model => {
    expect(executor.buildUrl(`${model}(high)`, false, 0, bearer)).toBe(`${root}/publishers/google/models/${model}:generateContent`);
    const configured = { ...bearer, providerSpecificData: { location: "us-central1" } };
    expect(executor.buildUrl(model, true, 0, configured)).toBe(`https://us-central1-aiplatform.googleapis.com/v1/projects/fixture-project/locations/us-central1/publishers/google/models/${model}:streamGenerateContent?alt=sse`);
  });

  it.each([["us", "aiplatform.us.rep.googleapis.com"], ["eu", "aiplatform.eu.rep.googleapis.com"], ["europe-west4", "europe-west4-aiplatform.googleapis.com"]])(
    "uses explicit account region and project_id for %s without importing routing fields from the request", async (region, hostname) => {
      const literal = { project_id: "user-data", key: "example" };
      const credentials = { apiKey: "raw-key", providerSpecificData: { project_id: "route-project", region } };
      const result = await executor.execute({ model: "gemini-3.8-flash", credentials, stream: true, body: { request: {
        contents: [{ role: "user", parts: [{ text: "hello" }] }], labels: literal, project_id: "foreign", location: "global",
        proxyOptions: { vercelRelayUrl: "https://unused.invalid" }, credentials: { accessToken: "untrusted" }, headers: { authorization: "foreign" },
      } } });
      expect(result.url).toBe(`https://${hostname}/v1/projects/route-project/locations/${region}/publishers/google/models/gemini-3.8-flash:streamGenerateContent?alt=sse`);
      expect(sent()).toEqual({ contents: [{ role: "user", parts: [{ text: "hello" }] }], labels: literal });
      expect(network.mock.calls[0][1].headers).toEqual({ "Content-Type": "application/json", "x-goog-api-key": "raw-key", Accept: "text/event-stream" });
      expect(result.headers["x-goog-api-key"]).toBe("[REDACTED]");
    });

  it.each([{ region: "us", location: "eu" }, { project_id: "other-project", projectId: "fixture-project" }, { region: "unknown-region9" },
    { strictProxy: "false" }, { connectionProxyEnabled: 1 }, { vercelRelayUrl: ["https://unused.invalid"] }])(
    "rejects ambiguous or untyped account policies before a probe or exchange (%#)", async providerSpecificData => {
      const credentials = { apiKey: "offline-probe", providerSpecificData };
      await expect(new VertexExecutor("vertex-partner").execute({ model: "zai-org/glm-5.2-maas", body: chat, credentials })).rejects.toThrow();
      expect(await validateVertexConnection("vertex-partner", credentials.apiKey, providerSpecificData, null, new AbortController().signal)).toBe(false);
      expect(network).not.toHaveBeenCalled();
    });

  it.each(["deepseek-ai/deepseek-v4.1-flash-maas", "zai-org/glm-5.2-maas", "openai/gpt-oss-120b-maas", "xai/grok-4.20-reasoning"])(
    "translates Responses to the Chat wire for the exact publisher %s", async model => {
      network.mockResolvedValueOnce(Response.json(response));
      const res = await dispatch(model, { input: "hello", max_output_tokens: 21 }, F.OPENAI_RESPONSES);
      expect(await res.json()).toMatchObject({ object: "response", output: [{ content: [{ text: "done" }] }] });
      expect(network).toHaveBeenCalledOnce();
      expect(network.mock.calls[0][0]).toBe(`${root}/endpoints/openapi/chat/completions`);
      expect(sent()).toMatchObject({ model, stream: false, max_tokens: 21, messages: [{ role: "user", content: "hello" }] });
      expect(sent()).not.toHaveProperty("contents");
    });

  it("chooses Llama's documented regional RPC without rewriting a selected region or arbitrary publisher", () => {
    const model = "meta/llama-4-maverick-17b-128e-instruct-maas";
    expect(executor.buildUrl(model, false, 0, bearer)).toBe("https://us-east5-aiplatform.googleapis.com/v1beta1/projects/fixture-project/locations/us-east5/endpoints/openapi/chat/completions");
    expect(executor.buildUrl(model, true, 0, { ...bearer, providerSpecificData: { location: "eu" } })).toBe("https://aiplatform.eu.rep.googleapis.com/v1beta1/projects/fixture-project/locations/eu/endpoints/openapi/chat/completions");
    for (const id of ["other/claude-opus-5-5", "anthropic/claude-future", "foreign/glm-5.2-maas", "zai-org/unknown-maas", "google/gemini-unknown"]) {
      expect(() => executor.buildUrl(id, false, 0, bearer)).toThrow(expect.objectContaining({ code: "unsupported_parameter", param: "model" }));
    }
  });
});

describe("Cloud OAuth publisher RPCs", () => {
  it.each(["\\r\\n", "\\r", "\\n", "\r\n"])("honors escaped service-account PEM separators and sends a real signed grant via the selected proxy (%#)", async separator => {
    const apiKey = serviceAccount(separator, `service-${Buffer.from(separator).toString("hex")}`);
    const credentials = Object.freeze({ apiKey });
    network.mockResolvedValueOnce(grant()).mockResolvedValueOnce(Response.json({ id: "msg_fixture", type: "message", role: "assistant",
      content: [{ type: "text", text: "Claude reply" }], stop_reason: "end_turn", usage: { input_tokens: 7, output_tokens: 3 } }));
    const res = await dispatch("anthropic/claude-sonnet-5-5", chat, F.OPENAI, credentials);
    expect((await res.json()).choices[0].message.content).toBe("Claude reply");
    expect(network.mock.calls.map(([url]) => url)).toEqual([tokenUrl, `${root}/publishers/anthropic/models/claude-sonnet-5-5:rawPredict`]);
    const [[, grantRequest, grantPolicy], [, request, inferencePolicy]] = network.mock.calls;
    expect(grantPolicy).toBe(policy);
    expect(inferencePolicy).toBe(policy);
    expect(grantRequest.body.get("assertion").split(".")).toHaveLength(3);
    expect(grantRequest.redirect).toBe("error");
    expect(request.headers).toEqual({ "Content-Type": "application/json", Authorization: "Bearer verified-cloud-grant" });
    expect(sent()).toMatchObject({ anthropic_version: "vertex-2023-10-16", max_tokens: 27, stream: false, messages: [{ role: "user" }] });
    expect(request.body).not.toMatch(/private_key|fixture.invalid|accessToken|verified-cloud-grant|"model"|"contents"/);
    expect(credentials).toEqual({ apiKey });
  });

  it("uses native Messages SSE, preserving the response and pinning the transport fields for a bare Claude model", async () => {
    const frames = [
      { type: "message_start", message: { id: "msg_offline", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], usage: { input_tokens: 3, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "streamed" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } }, { type: "message_stop" },
    ];
    network.mockResolvedValueOnce(sse(frames));
    const res = await dispatch("claude-opus-5-5", { ...chat, stream: true, anthropic_version: "foreign" }, F.CLAUDE,
      { ...bearer, providerSpecificData: { location: "eu" } }, "vertex-partner");
    const wire = await res.text();
    expect(wire).toContain("streamed");
    expect(wire).toContain("message_stop");
    expect(wire).not.toContain("[DONE]");
    expect(network.mock.calls[0][0]).toBe("https://aiplatform.eu.rep.googleapis.com/v1/projects/fixture-project/locations/eu/publishers/anthropic/models/claude-opus-5-5:streamRawPredict");
    expect(sent()).toMatchObject({ anthropic_version: "vertex-2023-10-16", stream: true, max_tokens: 27 });
    expect(sent()).not.toHaveProperty("model");
    expect(network.mock.calls[0][1].headers.Accept).toBe("text/event-stream");
  });

  it("uses an explicit ADC resource project rather than the billing fallback on the selected region and proxy", async () => {
    const credentials = { apiKey: JSON.stringify({ type: "authorized_user", client_id: "fixture-resource", client_secret: "synthetic-secret",
      refresh_token: "synthetic-resource-refresh", quota_project_id: "billing-project" }), providerSpecificData: {
      project_id: "resource-project", region: "us", strictProxy: true, connectionProxyEnabled: true,
      connectionProxyUrl: policy.connectionProxyUrl,
    } };
    network.mockResolvedValueOnce(grant()).mockResolvedValueOnce(Response.json(response));
    const res = await dispatch("zai-org/glm-5.2-maas", chat, F.OPENAI, credentials);
    expect(res.status).toBe(200);
    expect(network.mock.calls.map(([url]) => url)).toEqual([tokenUrl,
      "https://aiplatform.us.rep.googleapis.com/v1/projects/resource-project/locations/us/endpoints/openapi/chat/completions"]);
    expect(network.mock.calls[1][1].headers.Authorization).toBe("Bearer verified-cloud-grant");
    expect(network.mock.calls.every(([, , route]) => route === policy)).toBe(true);
  });

  it("never tries a project probe, raw key, or mismatched payload for Claude", async () => {
    for (const options of [{ credentials: { apiKey: "raw" } }, { credentials: bearer, targetFormat: F.VERTEX }]) {
      await expect(executor.execute({ ...options, model: "claude-haiku-5-5", body: chat })).rejects.toMatchObject({ code: "unsupported_parameter", param: "model" });
    }
    expect(network).not.toHaveBeenCalled();
  });

  it.each(["ADC", "partner discovery"])("stops before paid inference when the account changes during %s", async kind => {
    let changed = false;
    const adc = kind === "ADC";
    const credentials = { apiKey: adc ? JSON.stringify({ type: "authorized_user", client_id: "fixture-adc", client_secret: "offline-secret",
      refresh_token: "synthetic-refresh", quota_project_id: "fixture-project" }) : "offline-discovery" };
    network.mockImplementationOnce(async () => { changed = true; return adc ? grant() : project(); });
    const res = await dispatch("deepseek-ai/deepseek-v4.1-flash-maas", chat, F.OPENAI, credentials, "vertex", { checkAdmission: async () => !changed });
    expect(res.status).toBe(503);
    expect(network).toHaveBeenCalledOnce();
    expect(network.mock.calls[0][0]).toBe(adc ? tokenUrl : "https://aiplatform.googleapis.com/v1/publishers/google/models/__probe__:generateContent");
  });

  it("keeps cancellation and uncertain delivery terminal through publisher dispatch", async () => {
    const controller = new AbortController();
    const reason = new Error("caller cancelled");
    await expect(executor.execute({ model: "claude-sonnet-4-6", body: chat, credentials: bearer, signal: controller.signal,
      checkAdmission: async () => { controller.abort(reason); return false; } })).rejects.toBe(reason);
    expect(network).not.toHaveBeenCalled();
    network.mockRejectedValueOnce(unconfirmedDelivery());
    const res = await dispatch("claude-sonnet-4-6", chat);
    expect(res.headers.get("x-should-retry")).toBe("false");
    expect((await res.json()).error.code).toBe("upstream_delivery_unconfirmed");
    expect(network).toHaveBeenCalledOnce();
  });
});

describe("Gemini on the Vertex Chat endpoint", () => {
  const model = "google/gemini-3.8-flash";
  const native = { contents: [{ role: "user", parts: [{ text: "fetch both" }] }, { role: "model", parts: [
    { functionCall: { name: "get", args: { n: 1 }, id: "first" }, thoughtSignature: signature },
    { functionCall: { name: "get", args: { n: 2 }, id: "second" } },
  ] }, { role: "user", parts: ["second", "first"].map(id => ({ functionResponse: { id, name: "get", response: { id } } })) }] };
  it.each(["vertex", "vertex-partner"])("preserves original call signatures and IDs in both directions for %s", async provider => {
    const next = Buffer.from("next synthetic proof").toString("base64");
    network.mockResolvedValueOnce(Response.json({ ...response, choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant",
      tool_calls: [{ id: "next", type: "function", function: { name: "get", arguments: '{"n":3}' }, extra_content: { google: { thought_signature: next } } }] } }] }));
    const res = await dispatch(model, native, F.GEMINI, bearer, provider);
    expect((await res.json()).candidates[0].content.parts).toEqual([{ functionCall: { name: "get", args: { n: 3 }, id: "next" }, thoughtSignature: next }]);
    expect(network.mock.calls[0][0]).toBe(`${root}/endpoints/openapi/chat/completions`);
    const { messages } = sent();
    expect(messages[1].tool_calls).toEqual([
      { id: "first", type: "function", function: { name: "get", arguments: '{"n":1}' }, extra_content: { google: { thought_signature: signature } } },
      { id: "second", type: "function", function: { name: "get", arguments: '{"n":2}' } },
    ]);
    expect(messages.slice(2).map(msg => msg.tool_call_id)).toEqual(["second", "first"]);
    expect(JSON.stringify(messages)).not.toContain("_TSIG_");
  });

  it("keeps late Chat stream proof on its original tool and restores Google framing", async () => {
    const next = "Qw==";
    network.mockResolvedValueOnce(sse([
      { choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ id: "call", index: 0, type: "function", function: { name: "get", arguments: '{"n":' } }] } }] },
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: "4}" }, extra_content: { google: { thought_signature: next } } }] }, finish_reason: "tool_calls" }] },
      { choices: [], usage: response.usage },
    ]));
    const res = await dispatch(model, { ...native, stream: true }, F.GEMINI, bearer, "vertex-partner");
    const frames = parse(await res.text());
    expect(frames.flatMap(frame => frame.candidates.flatMap(candidate => candidate.content.parts))).toEqual([
      { functionCall: { name: "get", args: { n: 4 }, id: "call" }, thoughtSignature: next },
    ]);
    expect(sent().messages[1].tool_calls[0].extra_content.google.thought_signature).toBe(signature);
    expect(sent().stream).toBe(true);
  });

  it("rejects conflicting signatures and non-Vertex framing without transferring proof to another publisher", async () => {
    const encoded = buildToolCallId("get", 0, signature, "call");
    const tool = { type: "function", id: encoded, function: { name: "get", arguments: "{}" } };
    const bad = [ { ...tool, thought_signature: "QQ==" }, { ...tool, id: "call", thoughtSignature: "EgMKAQE=" } ];
    for (const call of bad) {
      await expect(executor.execute({ model, credentials: bearer, body: { messages: [{ role: "assistant", tool_calls: [call] }] } }))
        .rejects.toMatchObject({ code: "invalid_thought_signature" });
    }
    expect(network).not.toHaveBeenCalled();
    const body = { messages: [{ role: "assistant", tool_calls: [tool] }] };
    await executor.execute({ model: "zai-org/glm-5.2-maas", credentials: bearer, body });
    expect(sent().messages).toEqual(body.messages);
  });
});

describe("Vertex typed GenerateContent controls and history", () => {
  const model = "gemini-4-argon";
  const tools = [{ type: "function", name: "capture", parameters: { type: "object" } }];
  it("keeps two parallel Responses attachments with their original calls, separate from user media and hosted tools", async () => {
    const image = data => ({ type: "input_image", image_url: `data:image/png;base64,${data}` });
    const input = [ { role: "developer", content: "Keep the ordering" }, { role: "user", content: "capture" },
      ...["a", "b"].map(call_id => ({ type: "function_call", name: "capture", call_id, arguments: "{}" })),
      ...[["b", "Ag=="], ["a", "AQ=="]].map(([call_id, data]) => ({ type: "function_call_output", call_id, output: [
        { type: "input_text", text: `result ${call_id}` }, image(data),
      ] })),
      { role: "user", content: [image("Aw=="), { type: "input_text", text: "compare" }] },
      { type: "reasoning", summary: [{ type: "summary_text", text: "detached" }], encrypted_content: "private" },
    ];
    const res = await dispatch(model, { input, tools: [...tools, { type: "web_search" }], max_output_tokens: 91 }, F.OPENAI_RESPONSES);
    expect(res.status).toBe(200);
    const wire = sent();
    expect(wire.systemInstruction.parts).toEqual([{ text: "Keep the ordering" }]);
    expect(wire.generationConfig.maxOutputTokens).toBe(91);
    expect(wire.contents.at(-1)).toEqual({ role: "user", parts: [
      { inlineData: { mime_type: "image/png", data: "Aw==" } }, { text: "compare" },
      ...[["a", "AQ=="], ["b", "Ag=="]].map(([id, data]) => ({ functionResponse: { name: "capture", response: { result: `result ${id}` },
        parts: [{ inlineData: { mimeType: "image/png", data } }] } })),
    ] });
    expect(wire.tools).toContainEqual({ googleSearch: {} });
    expect(wire.toolConfig?.includeServerSideToolInvocations).toBeUndefined();
    expect(JSON.stringify(wire)).not.toMatch(/detached|private/);
  });

  it("keeps Claude image-only tool errors in the response's typed parts rather than a sibling prompt", async () => {
    const body = { messages: [chat.messages[0], { role: "assistant", content: [{ type: "tool_use", id: "a", name: "capture", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "a", is_error: true,
        content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "AQ==" } }] }] }], max_tokens: 80 };
    await dispatch(model, body, F.CLAUDE);
    expect(sent().contents.at(-1).parts).toEqual([{ functionResponse: { name: "capture", response: { result: TOOL_ERROR_PREFIX, error: true },
      parts: [{ inlineData: { mimeType: "image/png", data: "AQ==" } }] } }]);
  });

  it("does not re-interpret a JSON result resembling an attachment when pairing its real signed media", async () => {
    const literal = { inlineData: { mimeType: "image/png", data: "example" } };
    const body = { messages: [chat.messages[0],
      { role: "assistant", tool_calls: [{ type: "function", id: "a", function: { name: "capture", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "a", content: [{ type: "text", text: JSON.stringify(literal) },
        { type: "image_url", image_url: { url: "data:image/png;base64,AQ==" }, extra_content: { google: { thought_signature: signature } } }] }] };
    const res = await dispatch(model, body);
    expect(res.status).toBe(200);
    expect(sent().contents.at(-1).parts).toEqual([{ functionResponse: { name: "capture", response: literal,
      parts: [{ inlineData: { mimeType: "image/png", data: "AQ==" }, thoughtSignature: signature }] } }]);
  });

  it("does not widen hosted-search restrictions while preparing a Responses tool attachment", async () => {
    const res = await dispatch(model, {
      tools: [...tools, { type: "web_search", external_web_access: false }],
      input: [{ role: "user", content: "inspect" }, { type: "function_call", name: "capture", call_id: "a", arguments: "{}" },
        { type: "function_call_output", call_id: "a", output: [{ type: "input_image", image_url: "data:image/png;base64,AQ==" }] }],
    }, F.OPENAI_RESPONSES);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatchObject({ code: "unsupported_parameter", param: "tools" });
    expect(network).not.toHaveBeenCalled();
  });

  it("uses an explicit stream-arguments opt-in to emit actual partial Responses deltas with the complete terminal arguments", async () => {
    const chunk = (functionCall, finishReason) => ({ candidates: [{ content: { role: "model", parts: [{ functionCall }] }, finishReason }],
      ...(finishReason ? { usageMetadata } : {}) });
    network.mockResolvedValueOnce(sse([
      chunk({ id: "native", name: "capture", willContinue: true }),
      chunk({ partialArgs: [{ jsonPath: "$.text", stringValue: "one ", willContinue: true }], willContinue: true }),
      chunk({ partialArgs: [{ jsonPath: "$.text", stringValue: "two" }] }, "STOP"),
    ]));
    const res = await dispatch(model, { input: "hello", tools, stream: true, tool_choice: "required", extra_body: { google: {
      stream_function_call_arguments: true, safety_settings: [{ category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_LOW_AND_ABOVE" }],
    } } }, F.OPENAI_RESPONSES);
    const events = parse(await res.text());
    expect(sent().toolConfig.functionCallingConfig).toEqual({ mode: "ANY", streamFunctionCallArguments: true });
    expect(sent().safetySettings).toEqual([{ category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_LOW_AND_ABOVE" }]);
    const deltas = events.filter(item => item.type === "response.function_call_arguments.delta").map(item => item.delta);
    expect(deltas.length).toBeGreaterThan(1);
    expect(JSON.parse(deltas.join(""))).toEqual({ text: "one two" });
    expect(events.at(-1)).toMatchObject({ type: "response.completed", response: { output: [{ name: "capture", arguments: deltas.join("") }] } });
  });

  it("does not turn off explicit safety or lose typed false, zero, negatives and multiple unary choices", async () => {
    const candidates = ["one", "two"].map((text, index) => ({ index, content: { role: "model", parts: [{ text }] }, finishReason: "STOP" }));
    network.mockResolvedValueOnce(Response.json({ candidates, usageMetadata }));
    const request = { ...chat, seed: 0, top_p: 0, n: 2, presence_penalty: 0, frequency_penalty: -1,
      safety_settings: [{ category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_LOW_AND_ABOVE" }],
      tool_choice: "auto", tools: [{ type: "function", function: { name: "capture" } }], extra_body: { google: { stream_function_call_arguments: false } } };
    const res = await dispatch("gemini-3.1-pro-preview", request);
    expect((await res.json()).choices.map(choice => choice.message.content)).toEqual(["one", "two"]);
    expect(sent()).toMatchObject({ generationConfig: { maxOutputTokens: 27, seed: 0, topP: 0, candidateCount: 2, presencePenalty: 0, frequencyPenalty: -1 },
      safetySettings: request.safety_settings, toolConfig: { functionCallingConfig: { mode: "AUTO", streamFunctionCallArguments: false } } });
  });

  it("keeps early counts available to accounting but emits only terminal Chat usage", async () => {
    network.mockResolvedValueOnce(sse([{ candidates: [{ content: { role: "model", parts: [{ text: "first" }] } }], usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 0 } }, generate]));
    const res = await dispatch(model, { ...chat, stream: true, stream_options: { include_usage: true } });
    const events = parse(await res.text());
    expect(events.some(item => item.choices?.[0]?.delta?.content === "first" && item.usage == null)).toBe(true);
    expect(events.filter(item => item.usage).map(item => item.usage)).toEqual([expect.objectContaining({ prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 })]);
  });

  it.each([
    [{ seed: "2" }, "seed"], [{ n: false }, "n"], [{ stream: true, n: 2 }, "n"], [{ stop: ["a", "b", "c", "d", "e", "f"] }, "stop"],
    [{ frequency_penalty: 1 }, "frequency_penalty"], [{ presence_penalty: "0" }, "presence_penalty"], [{ safety_settings: [null] }, "safetySettings"],
    [{ safetySettings: [], safety_settings: [] }, "safetySettings"],
    [{ extra_body: { google: { stream_function_call_arguments: "true" } } }, "extra_body.google.stream_function_call_arguments"],
    [{ extra_body: { google: { stream_function_call_arguments: true } } }, "extra_body.google.stream_function_call_arguments"],
    [{ stream: true, extra_body: { google: { stream_function_call_arguments: true } } }, "extra_body.google.stream_function_call_arguments"],
  ])("returns a typed client error before credential use for invalid control %#", async (options, param) => {
    const res = await dispatch(model, { ...chat, ...options });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatchObject({ code: "unsupported_parameter", param });
    expect(network).not.toHaveBeenCalled();
  });

  it("keeps valid explicit v1 server tool visibility on native history while omitting it for automatic mixed tool conversion", () => {
    const native = { contents: [{ role: "user", parts: [{ text: "search" }] }], tool_config: { include_server_side_tool_invocations: false } };
    expect(translateRequest(F.GEMINI, F.VERTEX, model, native).toolConfig).toEqual({ includeServerSideToolInvocations: false });
    const typed = translateRequest(F.OPENAI_RESPONSES, F.VERTEX, model, { input: "search", tools: [...tools, { type: "web_search" }] });
    expect(typed.tools).toContainEqual({ googleSearch: {} });
    expect(typed.toolConfig?.includeServerSideToolInvocations).toBeUndefined();
  });
});
