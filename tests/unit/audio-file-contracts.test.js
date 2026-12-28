import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Response as MultipartResponse } from "undici/index.js";
import { FETCH_CONNECT_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";
import { AUDIO_RESPONSE_BODY_TIMEOUT_MS } from "open-sse/config/mediaConfig.js";

const io = vi.hoisted(() => ({ fetch: vi.fn(), getAccount: vi.fn(), mark: vi.fn(), clear: vi.fn(), revalidate: vi.fn(), usage: vi.fn() }));
vi.mock("@/lib/usageDb.js", () => ({ enqueueRequestUsage: io.usage }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.fetch }));
vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({}), isApiKeyRequired: () => true,
  getModelAliases: async () => ({}), getProviderNodes: async () => [], getComboByName: async () => null,
  getProviderConnections: async ({ provider }) => [{ provider, apiKey: "fixture-secret", isActive: true }],
}));
vi.mock("@/sse/services/auth.js", () => ({
  extractApiKey: request => request.headers.get("x-api-key"), isValidApiKey: async key => key === "gateway-key",
  getProviderCredentials: io.getAccount, markAccountUnavailable: io.mark, clearAccountError: io.clear,
  revalidateAccountAdmission: io.revalidate,
}));
vi.mock("@/lib/rateLimit/inferenceLimit.js", () => ({ withInferenceLimit: (_request, _key, run) => run() }));
vi.mock("@/sse/utils/logger.js", () => ({ request() {}, info() {}, warn() {}, error() {} }));

import { POST as transcribe } from "@/app/api/v1/audio/transcriptions/route.js";
import { handleStt } from "@/sse/handlers/stt.js";
import { POST as speak } from "@/app/api/v1/audio/speech/route.js";
import { GET as voices } from "@/app/api/v1/audio/voices/route.js";
import { leastBusyAccounts } from "@/sse/services/accountLoad.js";

const gateway = "http://localhost/v1/audio/";
const headers = { "x-api-key": "gateway-key" };
const policy = { strictProxy: true, vercelRelayUrl: "https://offline-proxy.invalid" };
const audio = Uint8Array.of(0, 255, 1, 128, 13, 10, 33);
const account = { connectionId: "fixture-active", apiKey: "fixture-secret", _healthWriteFence: {}, providerSpecificData: policy };
const encoder = new TextEncoder();
const audioBytes = Buffer.alloc(2048, 7);
const binary = type => new Response(audioBytes, { headers: { "content-type": type } });

function fileRequest(model, fields = {}, signal) {
  const body = new FormData();
  body.append("file", new File([audio], "test-ä.wav", { type: "audio/wav" }));
  body.append("model", model);
  for (const [key, value] of Array.isArray(fields) ? fields : Object.entries(fields)) body.append(key, value);
  return new Request(gateway + "transcriptions", { method: "POST", body, headers, signal });
}
const speech = (model, fields = {}, query = "") => speak(new Request(gateway + "speech" + query, {
  method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ model, input: "sample", ...fields }),
}));
async function outgoing(index = 0) {
  const [url, init, route] = io.fetch.mock.calls[index];
  expect(route).toMatchObject(policy);
  expect(init.redirect).toBe("manual");
  const form = await new MultipartResponse(init.body, { headers: init.headers }).formData();
  expect(form.get("file").name).toBe("test-ä.wav");
  expect(new Uint8Array(await form.get("file").arrayBuffer())).toEqual(audio);
  return { url: String(url), form, headers: new Headers(init.headers) };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unrouted egress"); }));
  io.getAccount.mockImplementation(async (provider, excluded, _model, { accountLoad, signal }) => {
    if (excluded.size) return null;
    accountLoad.reserve(provider, account.connectionId, signal, false);
    return account;
  });
  io.revalidate.mockResolvedValue(true);
  io.mark.mockResolvedValue({ shouldFallback: false });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("recorded audio transport", () => {
  it("authenticates before consuming a multipart upload", async () => {
    const request = fileRequest("el/scribe_v3");
    request.headers.delete("x-api-key");
    expect((await transcribe(request)).status).toBe(401);
    expect(request.bodyUsed).toBe(false);
    expect(io.getAccount).not.toHaveBeenCalled();
  });

  it("preserves ordered Groq timestamp fields and exact UTF-8 file bytes across an authorization fallback", async () => {
    const data = { text: "one", words: [{ word: "one", start: 0, end: 1 }], segments: [{ text: "one", start: 0, end: 1 }] };
    io.getAccount.mockResolvedValueOnce({ ...account, connectionId: "other", apiKey: "old-key" }).mockResolvedValueOnce(account);
    io.mark.mockResolvedValueOnce({ shouldFallback: true });
    io.fetch.mockResolvedValueOnce(Response.json({ error: { code: "invalid_api_key", message: "private" } }, { status: 401 })).mockResolvedValueOnce(Response.json(data));
    const result = await transcribe(fileRequest("groq/whisper-large-v3", [
      ["response_format", "verbose_json"], ["timestamp_granularities", "word"], ["timestamp_granularities[]", "segment"],
      ["timestamp_granularities", "word"], ["prompt", "literal"], ["temperature", "0"], ["private_field", "stop"],
    ]));
    expect(await result.json()).toEqual(data);
    for (const i of [0, 1]) {
      const wire = await outgoing(i);
      expect(wire.url).toBe("https://api.groq.com/openai/v1/audio/transcriptions");
      expect(wire.headers.get("authorization")).toBe(i ? "Bearer fixture-secret" : "Bearer old-key");
      expect(wire.form.get("model")).toBe("whisper-large-v3");
      expect(wire.form.get("temperature")).toBe("0");
      expect(wire.form.getAll("timestamp_granularities[]")).toEqual(["word", "segment", "word"]);
      expect(wire.form.has("private_field")).toBe(false);
    }
    expect(io.clear).toHaveBeenCalledOnce();
  });

  it("pairs only explicitly supplied speaker references with a diarized OpenAI file request", async () => {
    const data = { text: "test", segments: [{ id: "s", speaker: "caller", start: 0, end: 1, text: "test" }] };
    io.fetch.mockResolvedValueOnce(Response.json(data));
    const response = await transcribe(fileRequest("openai/gpt-4o-transcribe-diarize", [
      ["response_format", "diarized_json"], ["chunking_strategy", "auto"],
      ["known_speaker_names[]", "caller"], ["known_speaker_references", "data:audio/wav;base64,AAEC"],
    ]));
    expect(await response.json()).toEqual(data);
    const { form } = await outgoing();
    expect(form.get("chunking_strategy")).toBe("auto");
    expect(form.getAll("known_speaker_names[]")).toEqual(["caller"]);
    expect(form.getAll("known_speaker_references[]")).toEqual(["data:audio/wav;base64,AAEC"]);
  });

  it("uses Scribe's native multipart and preserves requested character, speaker and zero-valued timing fields", async () => {
    const words = [{ text: "é", type: "word", speaker_id: "speaker_0", start: 0, end: 0.2, characters: [{ text: "é", start: 0, end: 0.2 }] }];
    const data = { text: "é", words, language_code: "fra", audio_duration_secs: 0.2 };
    io.fetch.mockResolvedValueOnce(Response.json({ ...data, transcription_id: "private" }));
    const response = await transcribe(fileRequest("el/scribe_v2", {
      language: "fr", timestamps_granularity: "character", response_format: "json", num_speakers: "2", seed: "0",
      tag_audio_events: "false", webhook: "true", source_url: "https://other.invalid/", transcript_edit: "charge extra",
    }));
    expect(await response.json()).toEqual(data);
    expect(io.usage.mock.calls[0][0].tokens).toEqual({ audio_duration_seconds: 0.2, token_counts_missing: true, audio_pricing_unavailable: true });
    const wire = await outgoing();
    expect(wire.url).toBe("https://api.elevenlabs.io/v1/speech-to-text");
    expect(wire.headers.get("xi-api-key")).toBe("fixture-secret");
    expect(wire.headers.has("authorization")).toBe(false);
    wire.form.delete("file");
    expect(Object.fromEntries(wire.form)).toEqual({ model_id: "scribe_v2", language_code: "fr", timestamps_granularity: "character",
      diarize: "true", num_speakers: "2", seed: "0", tag_audio_events: "false" });
  });

  it.each(["verbose_json", "srt", "vtt"])("uses native word offsets for Scribe %s without paid exports or interpolated times", async format => {
    io.fetch.mockResolvedValueOnce(Response.json({ text: "A B", words: [
      { text: "A", start: 0, end: 1.123, speaker_id: "speaker_0" }, { text: " ", type: "spacing" },
      { text: "B", start: 3600.02, end: 3601, speaker_id: "speaker_1" },
    ] }));
    const response = await transcribe(fileRequest("el/scribe_v3", { response_format: format, diarize: "true" }));
    expect(response.status).toBe(200);
    const { form } = await outgoing();
    expect(form.get("model_id")).toBe("scribe_v3");
    expect(form.get("timestamps_granularity")).toBe("word");
    expect(form.has("additional_formats")).toBe(false);
    if (format === "verbose_json") {
      expect((await response.json()).segments).toEqual([
        { id: 0, start: 0, end: 1.123, speaker: "speaker_0", text: "A" },
        { id: 1, start: 3600.02, end: 3601, speaker: "speaker_1", text: "B" },
      ]);
    } else {
      const captions = await response.text();
      expect(captions.startsWith("WEBVTT\n\n")).toBe(format === "vtt");
      expect(captions).toContain(format === "srt" ? "00:00:00,000 --> 00:00:01,123" : "00:00:00.000 --> 00:00:01.123");
      expect(captions).toContain(format === "srt" ? "01:00:00,020 --> 01:00:01,000" : "01:00:00.020 --> 01:00:01.000");
      expect(captions).toContain("speaker_1: B");
    }
  });

  it("retains the small default Scribe result and maps with_timestamps onto the documented field", async () => {
    const data = { text: "hi", words: [{ text: "hi", start: 0, end: 1 }] };
    io.fetch.mockImplementation(async () => Response.json(data));
    const normal = await transcribe(fileRequest("el/scribe_v2"));
    expect(await normal.json()).toEqual({ text: "hi" });
    const timed = await transcribe(fileRequest("el/scribe_v2", { with_timestamps: "true" }));
    expect(await timed.json()).toEqual(data);
    expect((await outgoing(1)).form.get("timestamps_granularity")).toBe("word");
  });

  it("sends only the selected Deepgram diarizer and retains measured duration, speaker zero and word confidence", async () => {
    const words = [{ word: "one", start: 0, end: 0.75, speaker: 0, speaker_confidence: 0.93 }];
    io.fetch.mockResolvedValueOnce(Response.json({ metadata: { duration: 3.5 }, results: {
      channels: [{ detected_language: "en", alternatives: [{ transcript: "One.", words }] }],
      utterances: [{ transcript: "One.", start: 0, end: 0.75, speaker: 0, channel: 0 }],
    } }));
    const response = await transcribe(fileRequest("dg/nova-3", { diarize_model: "latest", response_format: "verbose_json", language: "en" }));
    expect(await response.json()).toMatchObject({ text: "One.", duration: 3.5, language: "en", words,
      segments: [{ id: 0, start: 0, end: 0.75, speaker: 0, channel: 0, text: "One." }] });
    expect(io.usage.mock.calls[0][0].tokens).toEqual({ audio_duration_seconds: 3.5, token_counts_missing: true, audio_pricing_unavailable: true });
    const [url, init] = io.fetch.mock.calls[0];
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({ model: "nova-3", smart_format: "true", punctuate: "true", language: "en", diarize_model: "latest", utterances: "true" });
    expect(new Headers(init.headers).get("authorization")).toBe("Token fixture-secret");
    expect(new Uint8Array(await init.body.arrayBuffer())).toEqual(audio);
  });

  it("keeps silent Deepgram channel positions and confidence without inventing speaker identity", async () => {
    const words = [{ word: "yes", start: 0, end: 1, confidence: 0.91 }];
    io.fetch.mockResolvedValueOnce(Response.json({ results: { channels: [
      { alternatives: [{ transcript: "", confidence: 0, words: [] }] },
      { alternatives: [{ transcript: "yes", confidence: 0.9, words }] },
    ] } }));
    const response = await transcribe(fileRequest("dg/nova-2", { multichannel: "true" }));
    expect(await response.json()).toEqual({ text: "yes", channels: [
      { index: 0, text: "", confidence: 0, words: [] }, { index: 1, text: "yes", confidence: 0.9, words },
    ] });
    expect(new URL(io.fetch.mock.calls[0][0]).searchParams.get("multichannel")).toBe("true");
  });

  it("forwards ordinary Gemini REST audio without exposing thought parts as words", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ candidates: [{ content: { parts: [{ thought: true, text: "private" }, { text: "visible" }] } }] }));
    const response = await transcribe(fileRequest("gemini/gemini-2.5-flash-lite", { response_format: "text" }));
    expect(await response.text()).toBe("visible");
    expect(io.fetch.mock.calls[0][0]).toMatch(/flash-lite:generateContent$/);
  });

  it.each([
    ["el/scribe_v2", { response_format: "srt", timestamps_granularity: "none" }],
    ["el/scribe_v3", { num_speakers: "33" }], ["el/scribe_v3", { diarization_threshold: "0.2", num_speakers: "2" }],
    ["el/scribe_v2_realtime", {}], ["dg/whisper-large", { diarize: "true" }],
    ["dg/aura-2-thalia-en", {}], ["cx/transcribe", {}],
    ["dg/nova-3", { diarize_model: "v3" }], ["dg/nova-3", { diarize_model: "latest", diarize: "true" }],
    ["dg/nova-3", { multichannel: "1" }], ["dg/nova-3", { response_format: "srt" }],
    ["gemini/gemini-3.5-transcribe-live", {}], ["gemini/gemini-transcribe-live-1", {}],
    ["groq/whisper-large-v3", { timestamp_granularities: "word" }], ["openai/whisper-1", { stream: "true" }],
    ["openai/gpt-transcribe", { keywords: "hidden\nterm" }], ["openai/gpt-transcribe", { languages: "fr", language: "en" }],
    ["openai/gpt-transcribe", { languages: new File(["private"], "other.txt") }],
    ["openai/gpt-4o-transcribe-diarize", { response_format: "diarized_json", known_speaker_names: "caller" }],
    ["openai/gpt-4o-transcribe-diarize", { response_format: "diarized_json", known_speaker_names: "caller", known_speaker_references: "https://other.invalid" }],
    ["openai/gpt-transcribe", [["model", "another-model"]]], ["openai/gpt-transcribe", { response_format: "verbose_json" }],
  ])("rejects incompatible %s fields before any credential, charge or cooldown: %j", async (model, fields) => {
    const result = await transcribe(fileRequest(model, fields));
    expect(result.status).toBe(400);
    expect((await result.json()).error.param).toBeTruthy();
    expect(io.fetch).not.toHaveBeenCalled();
    expect(io.getAccount).not.toHaveBeenCalled();
    expect(io.mark).not.toHaveBeenCalled();
  });

  it.each([
    ["el/scribe_v2", { timestamps_granularity: "word" }, { text: "missing timestamps" }],
    ["dg/nova-3", { diarize_model: "v2" }, { results: { channels: [{ alternatives: [{ transcript: "x", words: [{ word: "x", start: 0, end: 0.1 }] }] }] } }],
    ["dg/nova-3", {}, { results: { channels: [] } }], ["openai/gpt-transcribe", {}, { error: { message: "private diagnostic" } }],
    ["groq/whisper-large-v3", { response_format: "verbose_json", timestamp_granularities: "word" }, { text: "missing words" }],
    ["openai/gpt-4o-transcribe-diarize", { response_format: "diarized_json" }, { text: "missing speaker", segments: [{ text: "x" }] }],
  ])("does not replay an incomplete %s success with another account", async (model, fields, data) => {
    io.fetch.mockResolvedValueOnce(Response.json(data));
    const response = await transcribe(fileRequest(model, fields));
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.text()).not.toContain("private diagnostic");
    expect(io.getAccount).toHaveBeenCalledOnce();
    expect(io.mark).not.toHaveBeenCalled();
    expect(io.clear).not.toHaveBeenCalled();
  });
});

describe("internal account-scoped transcription probes", () => {
  it.each(["wrong account", "stale admission", "unavailable", "refused"])("cannot use a sibling after %s", async reason => {
    const request = fileRequest("groq/whisper-large-v3");
    if (reason === "wrong account") io.getAccount.mockResolvedValueOnce({ ...account, connectionId: "other" });
    if (reason === "stale admission") io.revalidate.mockResolvedValueOnce(false);
    if (reason === "unavailable") io.getAccount.mockResolvedValueOnce(null);
    if (reason === "refused") {
      io.fetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
      io.mark.mockResolvedValueOnce({ shouldFallback: true });
    }
    const response = await handleStt(request, { requiredConnectionId: account.connectionId });
    expect(response.status).toBe(reason === "refused" ? 401 : reason === "stale admission" ? 503 : 400);
    expect(io.getAccount).toHaveBeenCalledOnce();
    expect(io.getAccount.mock.calls[0][3]).toMatchObject({ probeOnly: true, requiredConnectionId: account.connectionId });
    expect(io.fetch).toHaveBeenCalledTimes(reason === "refused" ? 1 : 0);
    expect(io.clear).not.toHaveBeenCalled();
  });

  it("applies normal authentication and sends one authorized pinned request", async () => {
    const options = { requiredConnectionId: account.connectionId };
    const unauthorized = fileRequest("groq/whisper-large-v3");
    unauthorized.headers.delete("x-api-key");
    expect((await handleStt(unauthorized, options)).status).toBe(401);
    expect(io.getAccount).not.toHaveBeenCalled();
    io.fetch.mockResolvedValueOnce(Response.json({ text: "probe" }));
    const result = await handleStt(fileRequest("groq/whisper-large-v3"), options);
    expect(await result.json()).toEqual({ text: "probe" });
    expect(io.clear).toHaveBeenCalledOnce();
    expect(io.fetch).toHaveBeenCalledOnce();
  });

  it("never converts a public request header or form entry into an account pin", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ text: "ordinary" }));
    const request = fileRequest("groq/whisper-large-v3", { requiredConnectionId: "other" });
    request.headers.set("x-connection-id", "other");
    expect((await transcribe(request)).status).toBe(200);
    const options = io.getAccount.mock.calls[0][3];
    expect(options).not.toHaveProperty("requiredConnectionId");
    expect(options).not.toHaveProperty("probeOnly");
    expect((await outgoing()).form.has("requiredConnectionId")).toBe(false);
  });
});

describe("OpenAI streaming file transcription", () => {
  const streamHeaders = { "content-type": "text/event-stream" };
  const delta = 'data: {"type":"transcript.text.delta","delta":"é"}\n\n';
  const done = 'data: {"type":"transcript.text.done","text":"é","languages":[{"code":"fr"}]}\n\n';
  const busy = () => leastBusyAccounts("openai", [{ id: account.connectionId }, { id: "other" }], false).map(a => a.id);

  it("preserves hints, emits UTF-8 before EOF, releases only on transcript.text.done, and stops an open upstream", async () => {
    let source;
    const cancel = vi.fn(() => new Promise(() => {}));
    const stream = new ReadableStream({ start(c) { source = c; }, cancel });
    io.fetch.mockResolvedValueOnce(new Response(stream, { headers: streamHeaders }));
    const response = await transcribe(fileRequest("openai/gpt-transcribe", [
      ["stream", "true"], ["languages[]", "fr"], ["languages", "en"], ["keywords", "café"], ["keywords[]", "AC-42"], ["include[]", "logprobs"],
    ]));
    const { form } = await outgoing();
    expect(form.getAll("languages[]")).toEqual(["fr", "en"]);
    expect(form.getAll("keywords[]")).toEqual(["café", "AC-42"]);
    expect(form.getAll("include[]")).toEqual(["logprobs"]);
    expect(form.get("stream")).toBe("true");
    expect(response.headers.get("content-type")).toMatch(/^text\/event-stream/);
    const reader = response.body.getReader();
    const encoded = encoder.encode(delta);
    const split = encoded.indexOf(0xc3) + 1;
    source.enqueue(encoded.slice(0, split));
    source.enqueue(encoded.slice(split));
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(delta);
    expect(io.clear).not.toHaveBeenCalled();
    expect(busy()).toEqual(["other"]);
    source.enqueue(encoder.encode(done));
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(done);
    expect((await reader.read()).done).toBe(true);
    expect(io.clear).toHaveBeenCalledOnce();
    expect(busy()).toEqual([account.connectionId, "other"]);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each(["downstream", "abort", "truncated", "error"])("cancels ownership without clearing health on %s", async mode => {
    const caller = new AbortController();
    let source;
    const cancel = vi.fn();
    const body = new ReadableStream({ start(c) { source = c; c.enqueue(encoder.encode(delta)); }, cancel });
    io.fetch.mockResolvedValueOnce(new Response(body, { headers: streamHeaders }));
    const response = await transcribe(fileRequest("openai/gpt-transcribe", { stream: "true" }, caller.signal));
    const reader = response.body.getReader();
    await reader.read();
    if (mode === "downstream") await reader.cancel();
    else {
      const read = reader.read();
      if (mode === "abort") caller.abort(new Error("caller disconnected"));
      else if (mode === "error") source.enqueue(encoder.encode('event: error\ndata: {"error":"secret"}\n\n'));
      else source.close();
      await expect(read).rejects.toThrow(mode === "abort" ? "caller disconnected" : "incomplete transcription");
    }
    expect(body.locked).toBe(false);
    expect(busy()).toEqual([account.connectionId, "other"]);
    expect(io.clear).not.toHaveBeenCalled();
    expect(io.mark).not.toHaveBeenCalled();
    if (mode !== "truncated") expect(cancel).toHaveBeenCalledOnce();
  });

  it("keeps multiple frames in one packet under backpressure and accepts an unterminated final line at EOF", async () => {
    io.fetch.mockResolvedValueOnce(new Response(encoder.encode(delta + done.trimEnd()), { headers: streamHeaders }));
    const response = await transcribe(fileRequest("openai/gpt-transcribe", { stream: "true" }));
    const reader = response.body.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(delta);
    expect(io.clear).not.toHaveBeenCalled();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(done);
    expect((await reader.read()).done).toBe(true);
    expect(io.clear).toHaveBeenCalledOnce();
  });

  it("cancels stalled streams and timed-out header operations without replaying or accepting late data", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const body = new ReadableStream({ cancel });
    io.fetch.mockResolvedValueOnce(new Response(body, { headers: streamHeaders }));
    const result = await transcribe(fileRequest("openai/gpt-transcribe", { stream: "true" }));
    const stalled = expect(result.body.getReader().read()).rejects.toThrow("stalled");
    await vi.advanceTimersByTimeAsync(AUDIO_RESPONSE_BODY_TIMEOUT_MS + 1);
    await stalled;
    expect(cancel).toHaveBeenCalledOnce();
    let late;
    io.fetch.mockImplementationOnce(() => new Promise(resolve => { late = resolve; }));
    const pending = transcribe(fileRequest("openai/gpt-transcribe", { stream: "true" }));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(FETCH_CONNECT_TIMEOUT_MS + 1);
    const timeout = await pending;
    expect(timeout.status).toBe(504);
    expect(timeout.headers.get("x-should-retry")).toBe("false");
    late(new Response(new ReadableStream({ cancel }), { headers: streamHeaders }));
    await vi.advanceTimersByTimeAsync(0);
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(io.mark).not.toHaveBeenCalled();
    expect(io.clear).not.toHaveBeenCalled();
    expect(io.fetch).toHaveBeenCalledTimes(2);
  });

  it("clears the header deadline once connected and rejects ambiguous success instead of streaming JSON", async () => {
    vi.useFakeTimers();
    io.fetch.mockResolvedValueOnce(new Response(encoder.encode(done), { headers: streamHeaders }));
    const response = await transcribe(fileRequest("openai/gpt-transcribe", { language: "en", stream: "true" }));
    await vi.advanceTimersByTimeAsync(FETCH_CONNECT_TIMEOUT_MS + 1);
    expect(io.fetch.mock.calls[0][1].signal.aborted).toBe(false);
    expect(await response.text()).toBe(done);
    const { form } = await outgoing();
    expect(form.getAll("languages[]")).toEqual(["en"]);
    expect(form.has("language")).toBe(false);
    io.fetch.mockResolvedValueOnce(Response.json({ text: "not streamed" }));
    expect((await transcribe(fileRequest("openai/gpt-transcribe", { stream: "true" }))).status).toBe(502);
  });
});

describe("speech voice and binary formats", () => {
  it("checks gateway access and cancellation before returning private voices", async () => {
    const url = gateway + "voices?provider=elevenlabs";
    expect((await voices(new Request(url))).status).toBe(401);
    expect((await voices(new Request(url, { headers: { "x-api-key": "invalid" } }))).status).toBe(401);
    expect((await voices(new Request(url, { signal: AbortSignal.abort(new Error("cancelled")), headers }))).status).toBe(499);
    expect(io.fetch).not.toHaveBeenCalled();
  });

  it("retains the exact OpenAI voice object, native speed and instructions and treats null output_format as absent", async () => {
    io.fetch.mockResolvedValueOnce(binary("audio/mpeg"));
    const response = await speech("openai/gpt-4o-mini-tts", { voice: { id: "voice_fixture", untrusted: "private" }, instructions: "softly", speed: 0.75, output_format: null });
    expect(Buffer.from(await response.arrayBuffer())).toEqual(audioBytes);
    expect(JSON.parse(io.fetch.mock.calls[0][1].body)).toEqual({ model: "gpt-4o-mini-tts", input: "sample", voice: { id: "voice_fixture" },
      instructions: "softly", speed: 0.75, response_format: "mp3" });
  });

  it("releases an unread speech response after inactivity without marking success", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    io.fetch.mockResolvedValueOnce(new Response(new ReadableStream({ start(c) { c.enqueue(audioBytes); }, cancel }),
      { headers: { "content-type": "audio/mpeg" } }));
    const response = await speech("fish/s2.1-pro-free");
    await vi.advanceTimersByTimeAsync(AUDIO_RESPONSE_BODY_TIMEOUT_MS + 1);
    await expect(response.arrayBuffer()).rejects.toThrow("stopped reading");
    expect(cancel).toHaveBeenCalledOnce();
    expect(io.clear).not.toHaveBeenCalled();
    expect(io.mark).not.toHaveBeenCalled();
  });

  it("keeps a short declared audio body terminal after the first playable prefix", async () => {
    io.fetch.mockResolvedValueOnce(new Response(audioBytes, { headers: { "content-type": "audio/mpeg", "content-length": String(audioBytes.byteLength + 1) } }));
    const response = await speech("fish/s2.1-pro-free");
    await expect(response.arrayBuffer()).rejects.toThrow("Incomplete TTS audio stream");
    expect(io.clear).not.toHaveBeenCalled();
    expect(io.mark).not.toHaveBeenCalled();
  });

  it("uses a returned Deepgram voice ID literally and the same credential scheme for catalog and synthesis", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ tts: [{ canonical_name: "aura-2-luna-en", name: "Luna", languages: ["en"] }] }))
      .mockResolvedValueOnce(binary("audio/wav"));
    const list = await voices(new Request(gateway + "voices?provider=deepgram&lang=en", { headers }));
    const voice = (await list.json()).data[0];
    expect(voice.model).toBe("dg/aura-2-luna-en");
    const response = await speech(voice.model, { response_format: "wav" });
    expect(Buffer.from(await response.arrayBuffer())).toEqual(audioBytes);
    const [url, init] = io.fetch.mock.calls[1];
    expect(new URL(url).pathname).toBe("/v1/speak");
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({ model: "aura-2-luna-en", encoding: "linear16", container: "wav" });
    expect(new Headers(init.headers).get("authorization")).toBe("Token fixture-secret");
  });

  it("accepts a full Edge locale without forwarding the gateway key or injecting SSML", async () => {
    io.fetch.mockResolvedValueOnce(Response.json([
      { ShortName: "zh-CN-XiaoxiaoNeural", Locale: "zh-CN" }, { ShortName: "zh-TW-HsiaoChenNeural", Locale: "zh-TW" },
    ])).mockResolvedValueOnce(new Response('params_AbusePreventionHelper = [1,"fixture",0]')).mockResolvedValueOnce(binary("audio/mpeg"));
    const result = await voices(new Request(gateway + "voices?provider=edge-tts&lang=zh-CN", { headers }));
    const list = (await result.json()).data;
    expect(list.map(v => v.id)).toEqual(["zh-CN-XiaoxiaoNeural"]);
    expect(new Headers(io.fetch.mock.calls[0][1].headers).has("x-api-key")).toBe(false);
    const response = await speech(list[0].model, { input: "<break/> & hello" });
    expect(Buffer.from(await response.arrayBuffer())).toEqual(audioBytes);
    expect(new URLSearchParams(io.fetch.mock.calls[2][1].body).get("ssml")).toContain("&lt;break/&gt; &amp; hello");
  });

  it("preserves explicit ElevenLabs voice settings and seed zero while filtering unrelated options", async () => {
    io.fetch.mockResolvedValueOnce(binary("audio/pcm"));
    const response = await speech("el/eleven_v4", { voice: "voice-x", seed: 0, language: "fr", response_format: "pcm",
      voice_settings: { stability: 0, use_speaker_boost: false, injected: true }, previous_text: "one", next_text: "three",
      pronunciation_dictionary_locators: [{ pronunciation_dictionary_id: "d", version_id: "v", untrusted: true }],
      apply_text_normalization: "off", api_key: "injected", audio_effects: { id: 1 },
    });
    expect(Buffer.from(await response.arrayBuffer())).toEqual(audioBytes);
    const [url, init] = io.fetch.mock.calls[0];
    expect(url).toBe("https://api.elevenlabs.io/v1/text-to-speech/voice-x?output_format=pcm_24000");
    expect(JSON.parse(init.body)).toEqual({ text: "sample", model_id: "eleven_v4", seed: 0, language_code: "fr", previous_text: "one", next_text: "three",
      voice_settings: { stability: 0, use_speaker_boost: false }, pronunciation_dictionary_locators: [{ pronunciation_dictionary_id: "d", version_id: "v" }],
      apply_text_normalization: "off" });
    expect(io.clear).toHaveBeenCalledOnce();
  });

  it("preserves a separate self-hosted voice and speed without sending the gateway JSON wrapper upstream", async () => {
    io.fetch.mockResolvedValueOnce(binary("audio/mpeg"));
    const response = await speech("selfhosted-tts/kokoro", { voice: "af_sky", speed: 1.25, response_format: "json" });
    expect(await response.json()).toEqual({ audio: audioBytes.toString("base64"), format: "mp3" });
    expect(JSON.parse(io.fetch.mock.calls[0][1].body)).toEqual({ model: "kokoro", voice: "af_sky", input: "sample", speed: 1.25, response_format: "mp3" });
  });

  it("preserves a Fish body voice, free model header and query format precedence", async () => {
    io.fetch.mockResolvedValueOnce(binary("audio/wav"));
    const response = await speech("fish/s2.1-pro-free", { voice: "body-voice", response_format: "mp3" }, "?response_format=wav");
    expect(response.headers.get("content-type")).toBe("audio/wav");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(audioBytes);
    const [, init] = io.fetch.mock.calls[0];
    expect(init.headers.model).toBe("s2.1-pro-free");
    expect(JSON.parse(init.body)).toEqual({ text: "sample", format: "wav", reference_id: "body-voice" });
  });

  it("does not turn a custom Gemini speech model ID into a voice", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/pcm", data: "AAECAw==" } }] } }] }));
    const response = await speech("gemini/gemini-fixture-tts", { response_format: "json" });
    expect((await response.json()).format).toBe("wav");
    const [url, init] = io.fetch.mock.calls[0];
    expect(url).toMatch(/\/gemini-fixture-tts:generateContent$/);
    expect(JSON.parse(init.body).generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe("Kore");
  });

  it("uses a body voice and returns raw Gemini PCM only when requested", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/L16;rate=24000", data: "AAECAw==" } }] } }] }));
    const response = await speech("gemini/gemini-3.8-flash-tts", { voice: "Puck", response_format: "pcm" });
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(Uint8Array.of(0, 1, 2, 3));
    expect(JSON.parse(io.fetch.mock.calls[0][1].body).generationConfig).toMatchObject({
      speechConfig: { voiceConfig: { voice: "Puck" } }, responseFormat: { audio: { mimeType: "AUDIO_L16", sampleRate: 24000 } },
    });
  });

  it.each([
    ["el/eleven_v4", {}], ["el/eleven_v4/A", { response_format: "flac" }], ["el/eleven_v4/A", { voice_settings: { stability: 7 } }],
    ["el/scribe_v2", { voice: "voice" }],
    ["fish/s2.1-pro-free", { response_format: "flac" }], ["fish/s2.1-pro-free", { voice: "bad/ref" }], ["fish/typo/voice", {}],
    ["selfhosted-tts/kokoro", { speed: 9 }], ["gemini/gemini-3.8-flash-tts", { response_format: "mp3" }],
    ["edge-tts/zh-CN-bad'voice", {}], ["dg/nova-3", {}],
    ["openai/gpt-realtime-2.1-mini", { voice: "alloy" }], ["openai/tts-1", { voice: "nova", instructions: "fast" }],
    ["openai/gpt-4o-mini-tts", { voice: "alloy", output_format: "wav" }],
  ])("rejects invalid %s voice or format before upstream submission", async (model, fields) => {
    const response = await speech(model, fields);
    expect(response.status).toBe(400);
    expect(io.fetch).not.toHaveBeenCalled();
    expect(io.mark).not.toHaveBeenCalled();
    expect(io.clear).not.toHaveBeenCalled();
  });

  it.each([401, 403, 429, 503])("preserves an ElevenLabs HTTP %i rejection without exposing upstream diagnostics", async status => {
    io.fetch.mockResolvedValueOnce(Response.json({ detail: { message: "private diagnostic: fixture-secret" } }, { status, headers: { "Retry-After": "17" } }));
    const result = await speech("el/eleven_v4/x");
    expect(result.status).toBe(status);
    if (status === 429) expect(result.headers.get("retry-after")).toBe("17");
    expect(await result.text()).not.toContain("private diagnostic");
    if (status === 429) expect(io.mark.mock.calls[0][1]).toBe(status);
    else {
      expect(io.mark).not.toHaveBeenCalled();
      expect(result.headers.get("x-should-retry")).toBe("false");
    }
    expect(io.clear).not.toHaveBeenCalled();
  });

  it.each(["audio/mpeg", "text/html", "application/json"])("does not publish a %s response as WAV or mark success", async type => {
    io.fetch.mockResolvedValueOnce(binary(type));
    const response = await speech("el/eleven_v4/x", { response_format: "wav" });
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(io.mark).not.toHaveBeenCalled();
    expect(io.clear).not.toHaveBeenCalled();
  });
});
