import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Response as MultipartResponse } from "undici/index.js";
import { POST as transcribe } from "@/app/api/v1/audio/transcriptions/route.js";
import { POST as speak } from "@/app/api/v1/audio/speech/route.js";

const io = vi.hoisted(() => ({
  fetch: vi.fn(), select: vi.fn(), admit: vi.fn(), clear: vi.fn(), mark: vi.fn(), accept: vi.fn(),
}));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.fetch }));
vi.mock("@/lib/usageDb.js", () => ({ enqueueRequestUsage: io.accept }));
vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({}), isApiKeyRequired: () => true, getComboByName: async () => null,
  getModelAliases: async () => ({ dictation: "hf/my-lab/custom.asr_v2" }), getProviderNodes: async () => [],
}));
vi.mock("@/sse/services/auth.js", () => ({
  extractApiKey: request => request.headers.get("x-api-key"), isValidApiKey: async value => value === "fixture-client",
  getProviderCredentials: io.select, revalidateAccountAdmission: io.admit,
  clearAccountError: io.clear, markAccountUnavailable: io.mark,
}));
vi.mock("@/lib/rateLimit/inferenceLimit.js", () => ({ withInferenceLimit: (_req, _key, run) => run() }));
vi.mock("@/sse/utils/logger.js", () => ({ request() {}, info() {}, warn() {}, error() {} }));

const route = { strictProxy: true, vercelRelayUrl: "https://offline.invalid" };
const fixture = {
  connectionId: "one", apiKey: "synthetic", providerSpecificData: { ...route, baseUrl: "https://other.invalid" }, _healthWriteFence: {},
};
const headers = { "x-api-key": "fixture-client" };
const sample = Uint8Array.of(0, 1, 2, 3, 254, 255);
function stt(model, fields = {}, signal) {
  const body = new FormData();
  body.append("file", new File([sample], "input.wav", { type: "audio/wav" }));
  body.append("model", model);
  for (const [key, value] of Array.isArray(fields) ? fields : Object.entries(fields)) body.append(key, value);
  return transcribe(new Request("http://localhost/v1/audio/transcriptions", { method: "POST", body, headers, signal }));
}
function tts(model, fields = {}, signal) {
  return speak(new Request("http://localhost/v1/audio/speech", {
    method: "POST", headers: { ...headers, "content-type": "application/json" }, signal,
    body: JSON.stringify({ model, input: "voice test", ...fields }),
  }));
}
async function outgoingForm() {
  const [, init] = io.fetch.mock.calls[0];
  return new MultipartResponse(init.body, { headers: init.headers }).formData();
}
async function terminal(response, status = 502) {
  expect(response.status).toBe(status);
  expect(response.headers.get("x-should-retry")).toBe("false");
  expect(await response.text()).not.toContain("private-diagnostic");
  expect(io.mark).not.toHaveBeenCalled();
  expect(io.clear).not.toHaveBeenCalled();
}
function binary(type = "audio/mpeg", headers = {}) {
  return new Response(Buffer.alloc(2048, 9), { headers: { "content-type": type, ...headers } });
}
const channel = (transcript, words, options = {}) => ({ alternatives: [{ transcript, words, ...options }] });
const gemini = (parts, extra = {}) => ({ candidates: [{ content: { parts }, finishReason: "STOP" }], ...extra });
const audioPart = (data, mimeType = "audio/L16;rate=24000") => ({ inlineData: { data, mimeType } });
const wav = Buffer.from("524946462800000057415645666d74201000000001000100c05d000080bb000002001000646174610400000000010203", "hex");

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected direct egress"); }));
  io.admit.mockResolvedValue(true);
  io.select.mockImplementation(async (_provider, excluded) => excluded.size ? null : fixture);
  io.mark.mockResolvedValue({ shouldFallback: true });
});
afterEach(() => {
  expect(globalThis.fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe("Hugging Face ASR through the selected connection", () => {
  it.each([
    ["hf/openai/whisper-large-v3", "openai/whisper-large-v3"],
    ["huggingface/openai/whisper-small", "openai/whisper-small"], ["dictation", "my-lab/custom.asr_v2"],
  ])("sends %s as raw bytes to the fixed HF Inference path, including automatic language selection", async (selector, repo) => {
    io.fetch.mockResolvedValueOnce(Response.json({ text: "آزمایش", extra: "private-diagnostic" }));
    const response = await stt(selector, { language: "auto", response_format: "text", callback: "https://other.invalid" });
    expect(await response.text()).toBe("آزمایش");
    const [url, init, policy] = io.fetch.mock.calls[0];
    expect(url).toBe(`https://router.huggingface.co/hf-inference/models/${repo}`);
    expect(policy).toMatchObject(route);
    expect(init).toMatchObject({ method: "POST", redirect: "manual", headers: { Authorization: "Bearer synthetic", "Content-Type": "audio/wav" } });
    expect(new Uint8Array(await init.body.arrayBuffer())).toEqual(sample);
    expect(io.select.mock.calls[0][0]).toBe("huggingface");
    expect(io.select.mock.calls[0][2]).toBe(repo);
  });

  it.each([{ return_timestamps: "true" }, { response_format: "verbose_json" }, { "timestamp_granularities[]": "segment" }])(
    "asks for HF chunk timestamps with %j, keeps temperature zero and returns only measured spans", async fields => {
      io.fetch.mockResolvedValueOnce(Response.json({ text: "a b", chunks: [{ text: "a", timestamp: [0, 0.2] }, { text: " b", timestamp: [0.75, 1] }] }));
      const response = await stt("dictation", { ...fields, temperature: "0" });
      expect(await response.json()).toEqual({ text: "a b", segments: [
        { id: 0, text: "a", start: 0, end: 0.2 }, { id: 1, text: " b", start: 0.75, end: 1 },
      ] });
      const [, init] = io.fetch.mock.calls[0];
      expect(init.headers["Content-Type"]).toBe("application/json");
      expect(JSON.parse(init.body)).toEqual({ inputs: Buffer.from(sample).toString("base64"),
        parameters: { return_timestamps: true, generation_parameters: { temperature: 0 } } });
    });

  it("checks the original credential again after conversion, without borrowing another account", async () => {
    io.admit.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await terminal(await stt("dictation", { temperature: "0.5" }), 503);
    expect(io.select).toHaveBeenCalledOnce();
    expect(io.fetch).not.toHaveBeenCalled();
  });

  it("keeps the reported charge on an incomplete HF timing response without estimating words or retrying", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ text: "hello", chunks: [{ text: "hello", timestamp: [1, null] }], usage: { cost: 0.1 } }));
    await terminal(await stt("dictation", { return_timestamps: "true" }));
    expect(io.select).toHaveBeenCalledOnce();
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.accept).toHaveBeenCalledOnce();
    expect(io.accept.mock.calls[0][0]).toMatchObject({ model: "my-lab/custom.asr_v2", status: "error", tokens: { cost: 0.1, token_counts_missing: true } });
  });

  it("cancels the active HF read on caller abort, even if cancellation acknowledgement never arrives", async () => {
    const caller = new AbortController();
    const started = Promise.withResolvers();
    const cancel = vi.fn(() => new Promise(() => {}));
    const stream = new ReadableStream({ pull() { started.resolve(); }, cancel }, { highWaterMark: 0 });
    io.fetch.mockResolvedValueOnce(new Response(stream));
    const pending = stt("hf/openai/whisper-small", {}, caller.signal);
    await started.promise;
    caller.abort(new Error("caller left"));
    await terminal(await pending, 499);
    expect(stream.locked).toBe(false);
    expect(cancel).toHaveBeenCalledOnce();
    expect(io.fetch).toHaveBeenCalledOnce();
  });
});

describe("file transcription language, speaker and timing contracts", () => {
  it("preserves separate Deepgram language evidence, including zero, and chronologically merges only requested timed words", async () => {
    const later = { word: "yes", start: 2, end: 3, confidence: 0 };
    const earlier = { word: "oui", start: 0, end: 1 };
    io.fetch.mockResolvedValueOnce(Response.json({ metadata: { duration: 4.1, channels: 3 }, results: { channels: [
      { ...channel("yes", [later]), detected_language: "en", language_confidence: 0 }, channel("", []),
      { ...channel("oui", [earlier]), detected_language: "fr", language_confidence: 1 },
    ], utterances: [{ channel: 0, transcript: "yes", start: 2, end: 3 }] } }));
    const response = await stt("dg/nova-3", [["multichannel", "true"], ["detect_language[]", "fr"], ["detect_language", "en"],
      ["timestamp_granularities", "word"], ["timestamp_granularities[]", "segment"], ["punctuate", "false"]]);
    expect(await response.json()).toEqual({ text: "yes\noui", duration: 4.1,
      channels: [{ index: 0, text: "yes", words: [later], language: "en", language_confidence: 0 },
        { index: 1, text: "", words: [] }, { index: 2, text: "oui", words: [earlier], language: "fr", language_confidence: 1 }],
      words: [{ ...earlier, channel: 2 }, { ...later, channel: 0 }],
      segments: [{ id: 0, text: "oui", start: 0, end: 1, channel: 2 }, { id: 1, text: "yes", start: 2, end: 3, channel: 0 }],
    });
    const query = new URL(io.fetch.mock.calls[0][0]).searchParams;
    expect(query.getAll("detect_language")).toEqual(["fr", "en"]);
    expect(query.get("smart_format")).toBe("false");
    expect(query.get("punctuate")).toBe("false");
    expect(io.accept).toHaveBeenCalledOnce();
    expect(io.accept.mock.calls[0][0].tokens).toEqual({ audio_channels: 3, audio_duration_seconds: 4.1, token_counts_missing: true, audio_pricing_unavailable: true });
  });

  it("distinguishes Nova-3 language hints from language detection and retains word and utterance language tags", async () => {
    const words = [{ word: "hi", start: 0, end: 1, language: "en", speaker: 0 }, { word: "salut", start: 1, end: 2, language: "fr", speaker: 0 }];
    const languages = ["fr", "en"];
    io.fetch.mockResolvedValueOnce(Response.json({ results: {
      channels: [channel("hi salut", words, { languages, languages_hinted: ["en", "fr"] })],
      utterances: [{ transcript: "hi salut", start: 0, end: 2, speaker: 0, languages }],
    } }));
    const response = await stt("dg/nova-3", [["language", "multi"], ["language_hint", "en-GB"], ["language_hint[]", "fr"], ["diarize_model", "v2"]]);
    expect(await response.json()).toEqual({ text: "hi salut", words, languages, languages_hinted: ["en", "fr"],
      segments: [{ id: 0, text: "hi salut", start: 0, end: 2, speaker: 0, languages }] });
    const query = new URL(io.fetch.mock.calls[0][0]).searchParams;
    expect(query.get("language")).toBe("multi");
    expect(query.getAll("language_hint")).toEqual(["en-GB", "fr"]);
    expect(query.has("detect_language")).toBe(false);
  });

  it("preserves native Scribe v3 secondary languages, formatting and normalized word timings", async () => {
    const result = { text: "7", language_code: "eng", language_probability: 0, words: [{ text: "7", start: 0, end: 0.1 }] };
    io.fetch.mockResolvedValueOnce(Response.json(result));
    const response = await stt("el/scribe_v3", [["language_code", "eng"], ["secondary_language_codes[]", "de"], ["secondary_language_codes", "fra"],
      ["numbers_format", "digits"], ["no_verbatim", "false"], ["timestamps_granularity", "word"], ["file_format", "other"]]);
    expect(await response.json()).toEqual(result);
    const form = await outgoingForm();
    expect(form.getAll("secondary_language_codes")).toEqual(["de", "fra"]);
    expect(Object.fromEntries(form)).toMatchObject({ language_code: "eng", no_verbatim: "false", numbers_format: "digits", file_format: "other" });
  });

  it("forwards supported three-letter and regional GPT hints and structured VAD with explicit zeroes", async () => {
    const transcript = { text: "你好", languages: [{ code: "yue" }] };
    io.fetch.mockResolvedValueOnce(Response.json(transcript));
    const response = await stt("openai/gpt-transcribe", [["languages[]", "yue"], ["languages", "zh-hk"], ["languages[]", "eng"],
      ["chunking_strategy[type]", "server_vad"], ["chunking_strategy[threshold]", "0"], ["chunking_strategy[prefix_padding_ms]", "0"],
      ["chunking_strategy[silence_duration_ms]", "150"], ["source_url", "private-diagnostic"]]);
    expect(await response.json()).toEqual(transcript);
    const form = await outgoingForm();
    expect(form.getAll("languages[]")).toEqual(["yue", "zh-hk", "eng"]);
    expect(Object.fromEntries(form)).toMatchObject({ "chunking_strategy[type]": "server_vad", "chunking_strategy[threshold]": "0",
      "chunking_strategy[prefix_padding_ms]": "0", "chunking_strategy[silence_duration_ms]": "150" });
    expect(form.has("source_url")).toBe(false);
  });

  it("joins structured Gemini turns once without thinking or duplicate plain text, with exact speech offsets", async () => {
    const responseData = gemini([
      { text: "" }, { thought: true, audioTranscription: { text: "private-diagnostic" } },
      { text: "hello", audioTranscription: { text: "hello", speakerLabel: "spk:0", languageCode: "en",
        words: [{ word: "hello", startOffset: "0s", endOffset: "0.123456s" }] } },
      { audio_transcription: { text: "salut", speaker_label: "spk:1", language_code: "fr",
        words: [{ word: "salut", start_offset: "1.02s", end_offset: "2s" }] } },
    ], { usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 0, totalTokenCount: 9, promptTokensDetails: [{ modality: "AUDIO", tokenCount: 9 }] } });
    io.fetch.mockResolvedValueOnce(Response.json({ response: responseData }));
    const response = await stt("gemini/gemini-transcribe-1", [["languages", "en-US"], ["languages[]", "fr-FR"], ["keywords", "Kitsune"],
      ["diarize", "true"], ["response_format", "verbose_json"]]);
    const expected = [{ speaker: "spk:0", language: "en", start: 0, end: 0.123456 }, { speaker: "spk:1", language: "fr", start: 1.02, end: 2 }];
    expect(await response.json()).toEqual({ text: "hello salut", words: [{ word: "hello", ...expected[0] }, { word: "salut", ...expected[1] }],
      segments: [{ id: 0, text: "hello", ...expected[0] }, { id: 1, text: "salut", ...expected[1] }] });
    const [url, init] = io.fetch.mock.calls[0];
    expect(url).toMatch(/gemini-transcribe-1:generateContent$/);
    expect(JSON.parse(init.body)).toEqual({ contents: [{ parts: [{ inline_data: { mime_type: "audio/wav", data: Buffer.from(sample).toString("base64") } }] }],
      generationConfig: { audioTranscriptionConfig: { diarization: true, wordTimestamp: true, languageCodes: ["en-US", "fr-FR"], customVocabulary: ["Kitsune"] } } });
    expect(io.accept).toHaveBeenCalledOnce();
    expect(io.accept.mock.calls[0][0].tokens).toMatchObject({ prompt_tokens: 9, completion_tokens: 0, total_tokens: 9, prompt_tokens_details: { audio_tokens: 9 } });
  });

  it("uses the native recorded Gemini transcription even next to an empty text part and a 0-token completion", async () => {
    io.fetch.mockResolvedValueOnce(Response.json(gemini([{ text: "" }, { audioTranscription: { text: "what I said" } }],
      { usageMetadata: { promptTokenCount: 185, totalTokenCount: 185 } })));
    const response = await stt("gemini/gemini-3.5-transcribe", { language: "en-US" });
    expect(await response.json()).toEqual({ text: "what I said" });
    expect(JSON.parse(io.fetch.mock.calls[0][1].body).generationConfig).toEqual({ audioTranscriptionConfig: { languageCodes: ["en-US"] } });
    expect(io.accept.mock.calls[0][0].tokens).toMatchObject({ prompt_tokens: 185, completion_tokens: 0, total_tokens: 185 });
  });

  it.each([
    ["dg/nova-3", { multichannel: "true", diarize: "true" }, { results: { channels: [
      channel("A", [{ word: "A", start: 0, end: 1, speaker: 0 }]), channel("B", [{ word: "B", start: 1, end: 2 }]),
    ] } }],
    ["dg/nova-3", { response_format: "verbose_json" }, { results: { channels: [channel("a", [])], utterances: [{ channel: 1, transcript: "a", start: 0, end: 1 }] } }],
    ["dg/nova-3", { multichannel: "true" }, { metadata: { channels: 2 }, results: { channels: [channel("", [])] } }],
    ["el/scribe_v2", { timestamps_granularity: "word" }, { text: "a b", words: [{ text: "a", start: 0, end: 1 }, { text: "b", start: 2, end: 1 }] }],
    ["el/scribe_v3", { timestamps_granularity: "character" }, { text: "ab", words: [{ text: "ab", start: 0, end: 2,
      characters: [{ text: "a", start: 0, end: 1 }, { text: "b", start: 1 }] }] }],
    ["gemini/gemini-transcribe-1", { response_format: "verbose_json" }, gemini([{ audioTranscription: { text: "a", words: [{ word: "a", startOffset: "0s", endOffset: "20ms" }] } }])],
    ["gemini/gemini-transcribe-1", {}, gemini([{ text: "" }, { thought: true, audioTranscription: { text: "private-diagnostic" } }])],
    ["groq/whisper-large-v3", { response_format: "verbose_json", timestamp_granularities: "word" }, { text: "a", words: [{ word: "a", start: -1, end: 1 }] }],
    ["openai/gpt-4o-transcribe-diarize", { response_format: "diarized_json" }, { text: "a", segments: [{ text: "a", speaker: "one", start: 1, end: 0 }] }],
  ])("does not present partial or invalid %s data as a complete transcript: %j", async (model, fields, data) => {
    io.fetch.mockResolvedValueOnce(Response.json(data));
    await terminal(await stt(model, fields));
    expect(io.fetch).toHaveBeenCalledOnce();
  });

  it.each([
    ["dictation", { language: "fa" }, "language"], ["hf/openai/whisper-large-v3", { prompt: "context" }, "prompt"],
    ["dictation", { timestamp_granularities: "word" }, "timestamp_granularities"], ["dictation", { response_format: "text", return_timestamps: "true" }, "response_format"],
    ["hf/owner/custom?provider=other", {}, "model"], ["hf/other/../model", {}, "model"], ["hf/black-forest-labs/FLUX.1-schnell", {}, "model"],
    ["dg/nova-2", { language: "multi", language_hint: "en" }, "language_hint"], ["dg/nova-3", { language: "en", detect_language: "true" }, "detect_language"],
    ["dg/nova-3", { temperature: "0" }, "temperature"], ["dg/nova-3", { smart_format: "true", punctuate: "false" }, "punctuate"],
    ["el/scribe_v2", { numbers_format: "digits" }, "numbers_format"], ["el/scribe_v3", { language: "en", language_code: "fr" }, "language_code"],
    ["openai/whisper-1", { seed: "0" }, "seed"], ["openai/gpt-transcribe", { "languages[0]": "en" }, "languages"],
    ["openai/gpt-transcribe", { "chunking_strategy[type]": "server_vad", "chunking_strategy[threshold]": "2" }, "chunking_strategy"],
    ["openai/gpt-transcribe", { chunking_strategy: "auto", "chunking_strategy[type]": "server_vad" }, "chunking_strategy"],
    ["openai/gpt-4o-transcribe-diarize", { response_format: "diarized_json", known_speaker_names: "test", known_speaker_references: "data:audio/wav;base64,A==" }, "known_speaker_references"],
    ["gemini/gemini-3.5-transcribe", { keywords: "term", diarize: "true" }, "keywords"], ["gemini/gemini-transcribe-1", { prompt: "notes" }, "prompt"],
  ])("refuses unsupported %s controls without sending a file: %j", async (model, fields, param) => {
    const response = await stt(model, fields);
    expect(response.status).toBe(400);
    expect((await response.json()).error.param).toBe(param);
    expect(io.select).not.toHaveBeenCalled();
    expect(io.fetch).not.toHaveBeenCalled();
  });
});

describe("speech adapters and delivery", () => {
  it.each(["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts"])("sends verbatim text and separate styling to %s and returns exactly one native RIFF container", async model => {
    io.fetch.mockResolvedValueOnce(Response.json(gemini([audioPart(wav.toString("base64"), "audio/wav")])));
    const response = await tts(`gemini/${model}/Puck`, { input: "  Lead: sample.  ", language: "Spanish", instructions: "gently" });
    expect(Buffer.from(await response.arrayBuffer())).toEqual(wav);
    const payload = JSON.parse(io.fetch.mock.calls[0][1].body);
    expect(payload.contents).toEqual([{ parts: [{ text: "  Lead: sample.  ", speech_metadata: { style: "Speak in Spanish. gently" } }] }]);
    expect(payload.generationConfig.speechConfig.voiceConfig).toEqual({ voice: "Puck" });
  });

  it("joins independently padded Gemini PCM parts and excludes thought audio", async () => {
    io.fetch.mockResolvedValueOnce(Response.json(gemini([audioPart("AAE="), { thought: true, ...audioPart("//8=") },
      { inline_data: { data: "AgM=", mime_type: "audio/pcm" } }])));
    const response = await tts("gemini/gemini-3.8-flash-tts", { response_format: "pcm" });
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(Uint8Array.of(0, 1, 2, 3));
  });

  it.each([
    ["dg/flux-haley-en", 0.5, "/v2/speak", "mp3"], ["dg/flux-ajay-hi", 1.15, "/v2/speak", "wav"],
    ["dg/aura-2-thalia-en", 0.8, "/v1/speak", "mp3"], ["dg/aura-2-agustina-es", 1.5, "/v1/speak", "mp3"],
  ])("binds %s to its batch path and voice with speed %s", async (model, speed, path, format) => {
    io.fetch.mockResolvedValueOnce(binary(format === "wav" ? "audio/wav" : "audio/mpeg", { "dg-char-count": "10" }));
    const controls = path === "/v2/speak" ? { expressivity: 0, normalize_volume: false } : {};
    const response = await tts(model, { speed, response_format: format, ...controls, callback: "https://other.invalid", mip_opt_out: true });
    expect(response.status).toBe(200);
    await response.body.cancel();
    const [url, init, policy] = io.fetch.mock.calls[0];
    expect(new URL(url).origin).toBe("https://api.deepgram.com");
    expect(new URL(url).pathname).toBe(path);
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({ model: model.slice(3), speed: String(speed),
      ...(format === "wav" ? { encoding: "linear16", container: "wav" } : { encoding: "mp3" }),
      ...(path === "/v2/speak" && { expressivity: "0", normalize_volume: "false" }) });
    expect(policy).toMatchObject(route);
    expect(init.headers.Authorization).toBe("Token synthetic");
    expect(JSON.parse(init.body)).toEqual({ text: "voice test" });
    expect(io.accept).toHaveBeenCalledOnce();
    expect(io.accept.mock.calls[0][0].tokens).toMatchObject({ characters: 10 });
    expect(io.clear).not.toHaveBeenCalled();
  });

  it("validates Deepgram sample rates against the effective query format", async () => {
    io.fetch.mockResolvedValueOnce(binary("audio/wav"));
    const request = new Request("http://localhost/v1/audio/speech?response_format=wav", {
      method: "POST", headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ model: "dg/flux-haley-en", input: "test", response_format: "mp3", sample_rate: 44100 }),
    });
    const response = await speak(request);
    expect(response.status).toBe(200);
    await response.arrayBuffer();
    expect(new URL(io.fetch.mock.calls[0][0]).searchParams.get("sample_rate")).toBe("44100");
  });

  it("does not label an unintended encoding as the selected ElevenLabs output inside JSON", async () => {
    io.fetch.mockResolvedValueOnce(binary("audio/mpeg", { "character-cost": "1.5" }));
    await terminal(await tts("el/eleven_v3/v", { output_format: "pcm_24000", response_format: "json" }));
    expect(io.accept).toHaveBeenCalledOnce();
    expect(io.accept.mock.calls[0][0]).toMatchObject({ status: "error", tokens: { character_cost: 1.5 } });
  });

  it("keeps the exact ElevenLabs encoding and voice settings inside a JSON wrapper", async () => {
    io.fetch.mockResolvedValueOnce(binary("audio/mpeg"));
    const response = await tts("el/eleven_v3/v", { output_format: "mp3_22050_32", response_format: "json", speed: 0.7, language_code: "vi", seed: 0 });
    expect((await response.json()).format).toBe("mp3");
    const [url, init] = io.fetch.mock.calls[0];
    expect(new URL(url).searchParams.get("output_format")).toBe("mp3_22050_32");
    expect(JSON.parse(init.body)).toEqual({ text: "voice test", model_id: "eleven_v3", language_code: "vi", seed: 0, voice_settings: { speed: 0.7 } });
  });

  it("keeps a literal namespaced self-hosted model when a voice is provided separately", async () => {
    io.fetch.mockResolvedValueOnce(binary());
    const response = await tts("selfhosted-tts/my-team/kokoro", { voice: "af_heart", response_format: "json" });
    expect(response.status).toBe(200);
    const [url, init] = io.fetch.mock.calls[0];
    expect(url).toBe("https://other.invalid/v1/audio/speech");
    expect(JSON.parse(init.body)).toMatchObject({ model: "my-team/kokoro", voice: "af_heart" });
  });

  it("passes only allowed Fish Audio sampling and prosody fields", async () => {
    io.fetch.mockResolvedValueOnce(binary());
    const response = await tts("fish/s2.1-pro/voice", { speed: 1.25, prosody: { volume: -2, injected: true }, temperature: 0, top_p: 0.5,
      language: "es-MX", normalize: false, latency: "balanced", sample_rate: 24000, response_format: "json", source_url: "https://other.invalid" });
    expect(response.status).toBe(200);
    expect(JSON.parse(io.fetch.mock.calls[0][1].body)).toEqual({ text: "voice test", reference_id: "voice", format: "mp3", prosody: { speed: 1.25, volume: -2 },
      temperature: 0, top_p: 0.5, language: "es-MX", normalize: false, latency: "balanced", sample_rate: 24000 });
  });

  it("uses MiniMax PCM at the selected speed and records measured zero usage, not a token estimate", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ data: { status: 2, audio: "00010203" }, extra_info: { audio_format: "pcm", usage_characters: 0 } }));
    const response = await tts("minimax/speech-2.8-hd/Alex", { speed: 0.5, response_format: "pcm" });
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(Uint8Array.of(0, 1, 2, 3));
    const payload = JSON.parse(io.fetch.mock.calls[0][1].body);
    expect(payload.audio_setting).toEqual({ format: "pcm", sample_rate: 24000, channel: 1 });
    expect(payload.voice_setting).toMatchObject({ voice_id: "Alex", speed: 0.5 });
    expect(io.accept).toHaveBeenCalledOnce();
    expect(io.accept.mock.calls[0][0].tokens).toEqual({ usage_characters: 0, token_counts_missing: true, audio_pricing_unavailable: true });
  });

  it("finds the requested Google speech entry despite an unrelated frame, preserving pronunciation punctuation", async () => {
    const clip = Buffer.alloc(120, 9).toString("base64");
    io.fetch.mockResolvedValueOnce(new Response('{"FdrFJe":"fixture","cfb2h":"fixture"}'))
      .mockResolvedValueOnce(new Response(`)]}'\n\n7\n[["wrb.fr","other",null]]\n\n${JSON.stringify([["wrb.fr", "jQ1olc", JSON.stringify([clip])]])}\n`));
    const response = await tts("google-tts/cs", { input: "1+2 / 3, abc-def", response_format: "json" });
    expect(await response.json()).toEqual({ format: "mp3", audio: clip });
    const request = JSON.parse(new URLSearchParams(io.fetch.mock.calls[1][1].body).get("f.req"));
    expect(JSON.parse(request[0][0][1])[0]).toBe("1+2 / 3, abc-def");
  });

  it("does not reuse Edge request context, publish an empty clip or retry a throttle", async () => {
    const page = () => new Response('params_AbusePreventionHelper = [1,"fixture",0]');
    io.fetch.mockResolvedValueOnce(page()).mockResolvedValueOnce(new Response(new Uint8Array(), { headers: { "content-type": "audio/mpeg" } }))
      .mockResolvedValueOnce(page()).mockResolvedValueOnce(Response.json({ error: { message: "private-diagnostic" } }, { status: 429 }));
    await terminal(await tts("edge-tts/zh-CN-XiaoxiaoNeural"));
    await terminal(await tts("edge-tts/zh-CN-XiaoxiaoNeural"), 429);
    expect(io.fetch.mock.calls.map(([, init]) => init.method ?? "GET")).toEqual(["GET", "POST", "GET", "POST"]);
    expect(io.select).not.toHaveBeenCalled();
  });

  it.each([
    ["el/eleven_v3/v", { speed: 1.3 }], ["el/eleven_v3/v", { speed: 1, voice_settings: { speed: 0.9 } }],
    ["el/eleven_v3/v", { language_code: "en", language: "es" }], ["el/eleven_v3/v", { output_format: "pcm_8000", response_format: "wav" }],
    ["el/eleven_v3/v", { output_format: "mp3_99999_32" }], ["selfhosted-tts/kokoro/", {}],
    ["dg/flux-haley-en", { speed: 1.111 }], ["dg/flux-aina-es", { speed: 1.2 }], ["dg/flux-general-en", {}],
    ["dg/flux-haley-en", { sample_rate: 24000 }], ["dg/aura-2-thalia-en", { response_format: "wav", bit_rate: 48000 }],
    ["dg/flux-haley-en", { voice: "flux-ajay-hi" }], ["dg/aura-2-thalia-en", { language: "fr" }], ["dg/aura-asteria-en", { speed: 0.9 }],
    ["dg/aura-2-thalia-en", { expressivity: 1 }], ["dg/flux-haley-en", { normalize_volume: "false" }],
    ["gemini/gemini-3.8-flash-tts", { speed: 1.1 }], ["fish/s2.1-pro-free", { speed: 1.25 }], ["fish/s2.1-pro-free", { volume: 1 }],
    ["fish/s2.1-pro", { latency: "ignored" }], ["google-tts/cs", { input: "a".repeat(201) }], ["edge-tts/zh-CN-XiaoxiaoNeural", { voice: "other" }],
  ])("rejects inapplicable speech settings before credential selection for %s: %j", async (selector, fields) => {
    const response = await tts(selector, fields);
    expect(response.status).toBe(400);
    expect((await response.json()).error.param).toBeTruthy();
    expect(io.fetch).not.toHaveBeenCalled();
    expect(io.select).not.toHaveBeenCalled();
  });

  it.each([
    ["gemini/gemini-3.8-flash-tts", gemini([audioPart(wav.subarray(0, -1).toString("base64"), "audio/wav")])],
    ["gemini/gemini-3.8-flash-tts", gemini([audioPart("AAE="), audioPart("AAE=", "audio/pcm; rate=16000")])],
    ["gemini/gemini-3.8-flash-tts", gemini([audioPart("AAE="), audioPart("A==")])],
    ["gemini/gemini-3.8-flash-tts", gemini([audioPart("AAE=", "audio/l16;channels=2")])],
    ["minimax/speech-2.8-hd/Alex", { data: { status: 1, audio: "00010203" } }],
    ["xiaomi-mimo/mimo-v2.5-tts/Chloe", { choices: [{ finish_reason: "length", message: { audio: { data: "AAEC" } } }] }],
    ["inworld/inworld-tts-2/Alex", { audioContent: "A==" }], ["inworld/inworld-tts-2/Alex", { audioContent: "AB==" }],
  ])("refuses malformed or incomplete speech from %s, retaining the incurred charge", async (model, data) => {
    io.fetch.mockResolvedValueOnce(Response.json({ ...data, usage: { cost: 0.03 } }));
    await terminal(await tts(model, { response_format: "json" }));
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.accept).toHaveBeenCalledOnce();
    expect(io.accept.mock.calls[0][0]).toMatchObject({ status: "error", tokens: { cost: 0.03 } });
  });

  it("does not allow a relay's JSON done property to hide an incomplete speech finish", async () => {
    const parts = [
      { choices: [{ delta: { audio: { data: "AQI=" } } }], usage: { total_tokens: 5 } },
      { done: true, choices: [{ finish_reason: "length" }] },
    ];
    io.fetch.mockResolvedValueOnce(new Response(parts.map(value => `data: ${JSON.stringify(value)}\n\n`).join(""),
      { headers: { "content-type": "text/event-stream" } }));
    await terminal(await tts("openrouter/openai/tts-1/alloy", { response_format: "json" }));
    expect(io.accept).toHaveBeenCalledOnce();
    expect(io.accept.mock.calls[0][0]).toMatchObject({ status: "error", tokens: { total_tokens: 5, token_counts_partial: true } });
  });

  it("does not mark a truncated final PCM sample successful after headers", async () => {
    io.fetch.mockResolvedValueOnce(new Response(Uint8Array.of(0, 1, 2), { headers: { "content-type": "audio/pcm", "dg-char-count": "2" } }));
    const response = await tts("dg/flux-haley-en", { response_format: "pcm" });
    await expect(response.arrayBuffer()).rejects.toThrow("Incomplete TTS audio stream");
    expect(io.clear).not.toHaveBeenCalled();
    expect(io.accept).toHaveBeenCalledOnce();
  });
});

describe("terminal transcript evidence", () => {
  it("streams a valid zero-start diarized segment before completing with a single receipt", async () => {
    const segment = { type: "transcript.text.segment", id: "a", text: "Hi", speaker: "A", start: 0, end: 0.25 };
    const done = { type: "transcript.text.done", text: "Hi", usage: { input_tokens: 3, output_tokens: 1 } };
    const wire = [segment, done].map(value => `event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`).join("");
    io.fetch.mockResolvedValueOnce(new Response(wire, { headers: { "content-type": "text/event-stream" } }));
    const result = await stt("openai/gpt-4o-transcribe-diarize", { stream: "true", response_format: "diarized_json" });
    expect(await result.text()).toBe(wire);
    expect(io.accept).toHaveBeenCalledOnce();
    expect(io.accept.mock.calls[0][0]).toMatchObject({ status: "success", tokens: { total_tokens: 4 } });
    expect(io.clear).toHaveBeenCalledOnce();
  });
  it.each([
    [{ type: "transcript.text.segment", text: "a", speaker: "A", start: 1, end: 0 }],
    [{ type: "transcript.text.done", text: "a" }],
    [{ type: "transcript.text.done", text: "", status: "incomplete" }],
    [{ type: "transcript.text.done", text: "" }, "transcript.text.delta"],
  ])("does not finish an invalid diarized stream or lose usage: %j", async (frame, event) => {
    const wire = `${event ? `event: ${event}\n` : ""}data: ${JSON.stringify({ ...frame, usage: { input_tokens: 2, output_tokens: 0 } })}\n\n`;
    io.fetch.mockResolvedValueOnce(new Response(wire, { headers: { "content-type": "text/event-stream" } }));
    const result = await stt("openai/gpt-4o-transcribe-diarize", { stream: "true", response_format: "diarized_json" });
    await expect(result.text()).rejects.toThrow("incomplete transcription");
    expect(io.accept).toHaveBeenCalledOnce();
    expect(io.accept.mock.calls[0][0]).toMatchObject({ status: "error", tokens: { prompt_tokens: 2, completion_tokens: 0 } });
    expect(io.clear).not.toHaveBeenCalled();
    expect(io.mark).not.toHaveBeenCalled();
    expect(io.fetch).toHaveBeenCalledOnce();
  });

  it("does not repeat a quota response that carries timed output and a nested audio usage report", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ error: { code: "quota_exceeded" }, data: {
      words: [{ word: "private-diagnostic" }], usage: { type: "duration", seconds: 0.125, cost: 0 },
    } }, { status: 429 }));
    await terminal(await stt("openai/gpt-transcribe"), 429);
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.accept).toHaveBeenCalledOnce();
    expect(io.accept.mock.calls[0][0]).toMatchObject({ status: "error", tokens: { usage_seconds: 0.125, cost: 0, token_counts_missing: true } });
  });
});
