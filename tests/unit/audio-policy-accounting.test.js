import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Real API routes, selector, account write fences, adapters and SQLite outbox.
// Only outbound I/O, poll waits and the failure injected into the outbox are synthetic.
const io = vi.hoisted(() => ({ fetch: vi.fn(), delay: vi.fn(), enqueue: vi.fn(), error: vi.fn() }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.fetch, getEnvProxyUrl: () => null }));
vi.mock("node:timers/promises", async original => ({ ...await original(), setTimeout: io.delay }));
vi.mock("@/lib/usageDb.js", async original => ({ ...await original(), enqueueRequestUsage: io.enqueue }));
vi.mock("@/sse/utils/logger.js", () => ({ info() {}, warn() {}, error: io.error, debug() {}, request() {}, maskKey: () => "masked" }));
vi.mock("@/lib/rateLimit/inferenceLimit.js", () => ({ withInferenceLimit: (_request, _key, run) => run() }));

let db, adapter, speak, transcribe, directory, relayDenials, afterId;
const previous = Object.getOwnPropertyDescriptor(globalThis, "_dbAdapter");
const gatewayKey = "audio-fixture-client";
const accounts = [];
const secret = "private-audio-detail";
const stream = events => new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), {
  headers: { "Content-Type": "text/event-stream" },
});
const usage = { input_tokens: 9, output_tokens: 3, total_tokens: 12, cost: 0.023,
  input_token_details: { audio_tokens: 8, text_tokens: 1, private: secret } };
const measured = { prompt_tokens: 9, completion_tokens: 3, total_tokens: 12, cost: 0.023, audio_pricing_unavailable: true,
  prompt_tokens_details: { audio_tokens: 8, text_tokens: 1 } };
const suspension = { error: { code: "account_suspended", message: secret, validation_url: "https://private.invalid" } };

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "kitsune-audio-"));
  vi.stubEnv("DATA_DIR", directory);
  vi.stubEnv("MODEL_CATALOG_SYNC", "off");
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected live transport"); }));
  delete globalThis._dbAdapter;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  adapter = await (await import("@/lib/db/driver.js")).getAdapter();
  await db.updateSettings({ requireApiKey: true, fallbackStrategy: "fill-first" });
  adapter.run("INSERT INTO apiKeys(id, key, name, isActive, createdAt) VALUES(?, ?, ?, 1, ?)",
    ["audio-client", gatewayKey, "test", new Date().toISOString()]);
  await db.createCombo({ name: "speech-combo", kind: "tts", models: ["openai/tts-1/alloy", "openai/tts-1-hd/nova"] });
  ({ POST: speak } = await import("@/app/api/v1/audio/speech/route.js"));
  ({ POST: transcribe } = await import("@/app/api/v1/audio/transcriptions/route.js"));
  ({ unmarkedManagedRelayDenials: relayDenials } = await import("open-sse/config/managedRelay.js"));
});
beforeEach(() => {
  io.fetch.mockReset().mockImplementation(async () => Response.json({ error: { code: "unexpected_dispatch" } }, { status: 400 }));
  io.delay.mockReset().mockImplementation(async (_ms, _value, options) => options?.signal?.throwIfAborted());
  io.enqueue.mockReset().mockImplementation(db.enqueueRequestUsage);
  io.error.mockClear();
  afterId = adapter.get("SELECT MAX(id) AS id FROM usageHistory").id ?? 0;
});
afterEach(async () => {
  for (const account of accounts.splice(0)) await db.deleteProviderConnection(account.id);
  expect(globalThis.fetch).not.toHaveBeenCalled();
});
afterAll(async () => {
  await db?.closeDb();
  if (previous) Object.defineProperty(globalThis, "_dbAdapter", previous);
  else delete globalThis._dbAdapter;
  vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules();
  await rm(directory, { recursive: true, force: true });
});

async function add(provider) {
  const account = await db.createProviderConnection({ provider, name: `offline-${accounts.length}`, authType: "apikey",
    apiKey: `audio-provider-${accounts.length}`, isActive: true, testStatus: "active" });
  accounts.push(account);
  return account.id;
}
async function history() {
  await db.flushUsageQueue();
  const rows = await db.getUsageHistory({ afterId });
  expect(JSON.stringify(rows)).not.toContain(secret);
  return rows;
}
function stt(model = "openai/gpt-transcribe", fields = {}, signal) {
  const body = new FormData();
  body.append("file", new File([Uint8Array.of(7, 6, 1, 2)], "fixture.wav", { type: "audio/wav" }));
  body.append("model", model);
  for (const [key, value] of Object.entries(fields)) body.append(key, value);
  return transcribe(new Request("http://localhost/v1/audio/transcriptions", { method: "POST", body, signal, headers: { "x-api-key": gatewayKey } }));
}
function tts(model = "speech-combo", fields = {}, signal) {
  return speak(new Request("http://localhost/v1/audio/speech", { method: "POST", signal,
    headers: { "content-type": "application/json", "x-api-key": gatewayKey },
    body: JSON.stringify({ model, input: secret, ...fields }),
  }));
}
async function terminal(response, status, code) {
  expect(response.status).toBe(status);
  expect(response.headers.get("x-should-retry")).toBe("false");
  const text = await response.text();
  expect(text).not.toMatch(/private|audio-provider|providerAccessFailure|account_suspended|validation_url/);
  const { error } = JSON.parse(text);
  if (code) expect(error.code).toBe(code);
  expect(error.request_id).toBe(response.headers.get("x-request-id"));
}
async function unchanged(id) {
  const row = await db.getProviderConnectionById(id);
  expect(row).toMatchObject({ isActive: true, testStatus: "active" });
  expect(row.providerAccessFailure).toBeUndefined();
  expect(Object.keys(row).some(key => key.startsWith("modelLock_"))).toBe(false);
}

describe("audio access evidence and replay ownership", () => {
  it("records a billed refusal once, only against the submitting connection, and never repeats it", async () => {
    const first = await add("openai");
    const second = await add("openai");
    io.fetch.mockResolvedValueOnce(Response.json({ ...suspension, usage }, { status: 403, headers: { "retry-after": "15" } }));
    await terminal(await stt(), 403, "upstream_account_restricted");
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(await db.getProviderConnectionById(first)).toMatchObject({ isActive: false, testStatus: "restricted", providerAccessFailure: "account_suspended" });
    await unchanged(second);
    expect(await history()).toEqual([expect.objectContaining({ provider: "openai", connectionId: first, endpoint: "/v1/audio/transcriptions", status: "error", tokens: measured })]);
    expect(adapter.get("SELECT apiKeyId FROM usageHistory WHERE id > ?", [afterId]).apiKeyId).toBe("audio-client");
  });

  it.each([
    ["inworld", "inworld/inworld-tts-2/Alex", 401],
    ["ollama-local", "ollama-local/phonon", 200],
    ["openai", "speech-combo", 200],
  ])("honors a typed %s credential revocation for %s in an HTTP %i envelope", async (provider, model, status) => {
    const id = await add(provider);
    await add(provider);
    io.fetch.mockResolvedValueOnce(Response.json({ error: { code: "api_key_revoked", message: secret } }, { status }));
    await terminal(await tts(model), 401, "upstream_reauthentication_required");
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(await db.getProviderConnectionById(id)).toMatchObject({ isActive: false, testStatus: "needs_reauth", providerAccessFailure: "credential_revoked" });
  });

  it("does not attach a late restriction to replacement credentials or replay on the next model", async () => {
    const id = await add("openai");
    io.fetch.mockImplementationOnce(async () => {
      await db.updateProviderConnection(id, { apiKey: "replacement-synthetic" });
      return Response.json(suspension, { status: 403 });
    });
    await terminal(await tts(), 403, "upstream_account_restricted");
    expect(io.fetch).toHaveBeenCalledOnce();
    await unchanged(id);
  });

  it.each(["unmarked relay", "content range", "short body", "invalid UTF-8", "quotation", "ambiguous 403"])(
    "does not promote %s to account evidence or another paid send", async mode => {
      const id = await add("openai");
      const headers = new Headers({ "content-type": "application/json" });
      let bytes = Buffer.from(JSON.stringify(suspension));
      if (mode === "content range") headers.set("content-range", "bytes 0-11/100");
      if (mode === "short body") headers.set("content-length", String(bytes.length + 3));
      if (mode === "invalid UTF-8") bytes[bytes.indexOf(secret)] = 0xff;
      if (mode === "quotation") bytes = Buffer.from(JSON.stringify({ error: { message: JSON.stringify(suspension), input: suspension, providerAccessFailure: "credential_revoked" } }));
      if (mode === "ambiguous 403") bytes = Buffer.from(JSON.stringify({ error: { message: secret } }));
      const response = new Response(bytes, { status: 403, headers });
      if (mode === "unmarked relay") relayDenials.add(response);
      io.fetch.mockResolvedValueOnce(response);
      await terminal(await tts(), 403);
      expect(io.fetch).toHaveBeenCalledOnce();
      expect(io.enqueue).not.toHaveBeenCalled();
      await unchanged(id);
    });

  it.each([
    [400, { error: { code: "content_policy_violation", message: secret } }, {}, 403],
    [401, { error: { code: "invalid_api_key", retryable: false } }, {}, 401],
    [429, { response: { error: { should_retry: false } } }, {}, 429],
    [429, { error: { message: secret } }, { "x-should-retry": "true, FALSE" }, 429],
    [429, { error: { message: secret }, audio: "AAEC" }, {}, 429],
    [503, { error: { message: secret } }, { "retry-after": "16" }, 503],
  ])("makes an unsafe HTTP %i speech failure terminal for all accounts and combo members: %j", async (status, data, headers, expected) => {
    const id = await add("openai");
    await add("openai");
    io.fetch.mockResolvedValueOnce(Response.json(data, { status, headers }));
    await terminal(await tts(), expected, status === 400 ? "upstream_request_blocked" : null);
    expect(io.fetch).toHaveBeenCalledOnce();
    await unchanged(id);
  });

  it.each([[403, "stt"], [200, "tts"]])("keeps an HTTP %i challenge on %s terminal without losing a measured receipt", async (status, kind) => {
    const id = await add("openai");
    await add("openai");
    io.fetch.mockResolvedValueOnce(Response.json({ ...suspension, usage }, {
      status, headers: { "cf-mitigated": "challenge", "retry-after": "15" },
    }));
    const result = await (kind === "stt" ? stt() : tts());
    await terminal(result, status === 200 ? 502 : status);
    expect(result.headers.has("retry-after")).toBe(false);
    expect(io.fetch).toHaveBeenCalledOnce();
    await unchanged(id);
    expect(await history()).toEqual([expect.objectContaining({ connectionId: id, status: "error", tokens: measured })]);
  });

  it("allows safe pre-work quota fallback and keeps the account-specific cooldown", async () => {
    const first = await add("openai");
    const second = await add("openai");
    io.fetch.mockResolvedValueOnce(Response.json({ error: { code: "quota_exceeded", message: secret } }, { status: 403, headers: { "retry-after": "30" } }))
      .mockResolvedValueOnce(Response.json({ text: "ok", usage }));
    expect((await stt()).status).toBe(200);
    expect(io.fetch).toHaveBeenCalledTimes(2);
    expect((await db.getProviderConnectionById(first)).testStatus).toBe("unavailable");
    expect(await history()).toEqual([expect.objectContaining({ connectionId: second, tokens: measured })]);
  });
});

describe("one file transcription job", () => {
  const model = "assemblyai/universal-2";
  const upload = () => Response.json({ upload_url: "https://storage.invalid/fixture" });
  const queued = () => Response.json({ id: "job_1", status: "queued" });
  it("respects a submitted job id even on a throttle and never starts a second job", async () => {
    const id = await add("assemblyai");
    await add("assemblyai");
    io.fetch.mockResolvedValueOnce(upload()).mockResolvedValueOnce(Response.json({ id: "job_1", status: "processing" }, { status: 429 }));
    await terminal(await stt(model), 429);
    expect(io.fetch).toHaveBeenCalledTimes(2);
    await unchanged(id);
  });

  it("allows only a bounded retry of the same GET; a later restriction and measured seconds both survive", async () => {
    const id = await add("assemblyai");
    await add("assemblyai");
    io.fetch.mockResolvedValueOnce(upload()).mockResolvedValueOnce(queued())
      .mockResolvedValueOnce(Response.json({ error: { message: secret } }, { status: 429, headers: { "retry-after": "9" } }))
      .mockResolvedValueOnce(Response.json({ id: "job_1", status: "processing", audio_duration: 8.75 }))
      .mockResolvedValueOnce(Response.json(suspension, { status: 403 }));
    await terminal(await stt(model), 403, "upstream_account_restricted");
    expect(io.fetch.mock.calls.map(([url, init]) => [init.method ?? "GET", new URL(url).pathname])).toEqual([
      ["POST", "/v2/upload"], ["POST", "/v2/transcript"], ["GET", "/v2/transcript/job_1"], ["GET", "/v2/transcript/job_1"], ["GET", "/v2/transcript/job_1"],
    ]);
    expect(io.delay.mock.calls[1][0]).toBeGreaterThan(8000);
    expect((await db.getProviderConnectionById(id)).testStatus).toBe("restricted");
    expect(await history()).toEqual([expect.objectContaining({ connectionId: id, cost: null, status: "error", tokens: { audio_duration_seconds: 8.75, token_counts_missing: true, audio_pricing_unavailable: true } })]);
  });

  it("stops on a vetoed poll and never cools the account", async () => {
    const id = await add("assemblyai");
    io.fetch.mockResolvedValueOnce(upload()).mockResolvedValueOnce(queued())
      .mockResolvedValueOnce(Response.json({ error: { noReplay: true } }, { status: 503 }));
    await terminal(await stt(model), 502);
    expect(io.fetch).toHaveBeenCalledTimes(3);
    await unchanged(id);
  });

  it.each(["upload", "poll wait"])("rechecks credentials after %s without moving a job to another account", async phase => {
    const id = await add("assemblyai");
    await add("assemblyai");
    const rotate = () => db.updateProviderConnection(id, { apiKey: "replacement-synthetic" });
    io.fetch.mockImplementationOnce(async () => { if (phase === "upload") await rotate(); return upload(); }).mockResolvedValueOnce(queued());
    if (phase === "poll wait") io.delay.mockImplementationOnce(rotate);
    await terminal(await stt(model), 503);
    expect(io.fetch).toHaveBeenCalledTimes(phase === "upload" ? 1 : 2);
    await unchanged(id);
  });
});

describe("native audio measurements", () => {
  it("does not infer text tokens from measured duration and preserves a separately reported zero charge", async () => {
    await add("openai");
    const data = { text: "words", duration: 1.7, usage: { type: "duration", seconds: 2, cost: 0 } };
    io.fetch.mockResolvedValueOnce(Response.json(data));
    expect(await (await stt("openai/whisper-1")).json()).toEqual(data);
    expect(await history()).toEqual([expect.objectContaining({ cost: null, tokens: {
      audio_duration_seconds: 1.7, usage_seconds: 2, cost: 0, token_counts_missing: true, audio_pricing_unavailable: true,
    } })]);
  });

  it("retains a total-only error charge without inventing a token split or trying another account", async () => {
    const id = await add("openai");
    io.fetch.mockResolvedValueOnce(Response.json({ error: { usage: { total_tokens: 17, cost: 0.11 }, message: secret } }, { status: 429 }));
    await terminal(await tts(), 429);
    await unchanged(id);
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(await history()).toEqual([expect.objectContaining({ status: "error", cost: null, model: "tts-1", tokens: { total_tokens: 17, cost: 0.11, token_counts_partial: true, audio_pricing_unavailable: true } })]);
  });

  it("records the final measured speech token snapshot before emitting transcript.text.done", async () => {
    await add("openai");
    io.fetch.mockResolvedValueOnce(stream([
      { type: "transcript.text.delta", delta: "a", usage: { input_tokens: 21, cost: 1 } },
      { type: "transcript.text.done", text: "ab", usage },
    ]));
    const response = await stt(undefined, { stream: "true" });
    expect(io.enqueue).not.toHaveBeenCalled();
    const reader = response.body.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("transcript.text.delta");
    expect(io.enqueue).not.toHaveBeenCalled();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("transcript.text.done");
    expect(io.enqueue).toHaveBeenCalledOnce();
    expect((await reader.read()).done).toBe(true);
    expect(await history()).toEqual([expect.objectContaining({ status: "success", tokens: measured })]);
  });

  it("remembers the last genuine stream usage on a late typed denial without leaking its content", async () => {
    const id = await add("openai");
    io.fetch.mockResolvedValueOnce(stream([{ type: "transcript.text.delta", delta: "a", usage }, { type: "error", ...suspension }]));
    const response = await stt(undefined, { stream: "true" });
    expect(response.headers.get("x-should-retry")).toBe("false");
    await expect(response.text()).rejects.toThrow(/upstream account is restricted/i);
    expect((await db.getProviderConnectionById(id)).testStatus).toBe("restricted");
    expect(await history()).toEqual([expect.objectContaining({ status: "error", tokens: measured })]);
    expect(io.fetch).toHaveBeenCalledOnce();
  });

  it("handles a named error frame without a JSON type, preserving prior paid output from an OpenRouter relay", async () => {
    const id = await add("openrouter");
    const content = { choices: [{ delta: { audio: { data: "AQI=" } } }], usage: { prompt_tokens: 1, completion_tokens: 4,
      completion_tokens_details: { audio_tokens: 4, private: secret }, cost: 0.04 } };
    const wire = `data: ${JSON.stringify(content)}\n\nevent: error\ndata: ${JSON.stringify(suspension.error)}\n\n`;
    io.fetch.mockResolvedValueOnce(new Response(wire, { headers: { "content-type": "text/event-stream" } }));
    await terminal(await tts("openrouter/openai/tts-1/alloy", { response_format: "json" }), 403, "upstream_account_restricted");
    expect(await history()).toEqual([expect.objectContaining({ connectionId: id, model: "openai/tts-1", status: "error",
      tokens: { audio_pricing_unavailable: true, cost: 0.04, prompt_tokens: 1, completion_tokens: 4, total_tokens: 5,
        completion_tokens_details: { audio_tokens: 4 } } })]);
    expect((await db.getProviderConnectionById(id)).testStatus).toBe("restricted");
    expect(io.fetch).toHaveBeenCalledOnce();
  });

  it("keeps native Ollama counters even on a failed speech job without exposing a local diagnostic", async () => {
    const id = await add("ollama-local");
    io.fetch.mockResolvedValueOnce(Response.json({ error: secret, prompt_eval_count: 6, prompt_eval_cached_count: 3, eval_count: 0 }, { status: 503 }));
    await terminal(await tts("ollama-local/phonon"), 503);
    expect(await history()).toEqual([expect.objectContaining({ status: "error", tokens: {
      audio_pricing_unavailable: true, prompt_tokens: 6, completion_tokens: 0, total_tokens: 6, cached_tokens: 3,
    } })]);
    await unchanged(id);
    expect(io.fetch).toHaveBeenCalledOnce();
  });

  it("does not erase already observed usage when a file-stream consumer cancels before the terminal event", async () => {
    const id = await add("openai");
    io.fetch.mockResolvedValueOnce(stream([{ type: "transcript.text.delta", delta: "a", usage }]));
    const reader = (await stt(undefined, { stream: "true" })).body.getReader();
    await reader.read();
    await reader.cancel();
    expect(io.enqueue).toHaveBeenCalledOnce();
    expect(await history()).toEqual([expect.objectContaining({ status: "aborted", tokens: measured })]);
    await unchanged(id);
  });

  it("releases a cancelled stream during durable acceptance, without duplicating or dropping the snapshot", async () => {
    const id = await add("openai");
    const controller = new AbortController();
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    io.enqueue.mockImplementationOnce(async entry => {
      started.resolve();
      await release.promise;
      return db.enqueueRequestUsage(entry);
    });
    io.fetch.mockResolvedValueOnce(stream([{ type: "transcript.text.done", text: "ok", usage }]));
    const response = await stt(undefined, { stream: "true" }, controller.signal);
    const read = response.body.getReader().read();
    await started.promise;
    controller.abort(new Error("caller left"));
    try { await expect(read).rejects.toThrow("caller left"); }
    finally { release.resolve(); }
    await io.enqueue.mock.results[0].value;
    expect(io.enqueue).toHaveBeenCalledOnce();
    expect(await history()).toEqual([expect.objectContaining({ tokens: measured })]);
    await unchanged(id);
  });

  it("never emits terminal stream success or repeats the call when durable acceptance fails", async () => {
    const id = await add("openai");
    io.fetch.mockResolvedValueOnce(stream([{ type: "transcript.text.done", text: "ab", usage }]));
    io.enqueue.mockRejectedValueOnce(new Error(secret));
    await expect((await stt(undefined, { stream: "true" })).text()).rejects.toThrow("Usage accounting could not be accepted");
    expect(io.enqueue).toHaveBeenCalledOnce();
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(JSON.stringify(io.error.mock.calls)).not.toContain(secret);
    await unchanged(id);
  });

  it("retains Gemini input/audio modality counters on a safety refusal without marking a ban", async () => {
    const id = await add("gemini");
    io.fetch.mockResolvedValueOnce(Response.json({ promptFeedback: { blockReason: "SAFETY", blockReasonMessage: secret },
      usageMetadata: { promptTokenCount: 18, candidatesTokenCount: 0, totalTokenCount: 18, cachedContentTokenCount: 3,
        promptTokensDetails: [{ modality: "AUDIO", tokenCount: 16 }, { modality: "TEXT", tokenCount: 2 }] } }));
    await terminal(await stt("gemini/gemini-2.5-flash-lite"), 403, "upstream_request_blocked");
    expect((await history())[0].tokens).toMatchObject({ prompt_tokens: 18, completion_tokens: 0, total_tokens: 18,
      cached_tokens: 3, prompt_tokens_details: { audio_tokens: 16, text_tokens: 2 } });
    await unchanged(id);
  });

  it.each([
    ["inworld", "inworld-tts-2", { audioContent: "AAEC", usage: { processedCharactersCount: 0, modelId: secret } }, { processed_characters: 0 }],
    ["minimax", "speech-2.8-hd", { data: { audio: "000102", status: 2 }, extra_info: { word_count: 23, usage_characters: 3, usage_voice_count: 1, audio_length: 311 } }, { usage_characters: 3, usage_voice_count: 1, audio_duration_ms: 311 }],
  ])("records %s character units independently of model, voice and text-token pricing", async (provider, model, data, counters) => {
    await add(provider);
    io.fetch.mockResolvedValueOnce(Response.json(data));
    const response = await tts(`${provider}/${model}/Alex`, { response_format: "json" });
    expect(await response.json()).toEqual({ audio: "AAEC", format: "mp3" });
    expect(await history()).toEqual([expect.objectContaining({ model, endpoint: "/v1/audio/speech", cost: null,
      tokens: { ...counters, token_counts_missing: true, audio_pricing_unavailable: true } })]);
  });

  it.each([
    ["elevenlabs", "eleven_flash_v2_5/Alex", "character-cost", { character_cost: 19 }],
    ["deepgram", "aura-2-thalia-en", "dg-char-count", { characters: 19 }],
  ])("accepts %s header metering once even when the audio consumer stops early", async (provider, model, header, counters) => {
    await add(provider);
    io.fetch.mockResolvedValueOnce(new Response(Buffer.alloc(1024, 7), { headers: { "content-type": "audio/mpeg", [header]: "19" } }));
    const response = await tts(`${provider}/${model}`);
    expect(response.status).toBe(200);
    await response.body.cancel();
    expect(io.enqueue).toHaveBeenCalledOnce();
    expect(await history()).toEqual([expect.objectContaining({ cost: null, tokens: { ...counters, token_counts_missing: true, audio_pricing_unavailable: true } })]);
  });

  it("retains a charged binary header without publishing a partial response or treating it as text pricing", async () => {
    const id = await add("elevenlabs");
    const cancel = vi.fn();
    io.fetch.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), {
      status: 206, headers: { "content-type": "audio/mpeg", "content-range": "bytes 0-1023/4096", "character-cost": "2.5" },
    }));
    await terminal(await tts("elevenlabs/eleven_flash_v2_5/Alex"), 502);
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
    expect(await history()).toEqual([expect.objectContaining({ status: "error", cost: null, tokens: {
      character_cost: 2.5, token_counts_missing: true, audio_pricing_unavailable: true,
    } })]);
    await unchanged(id);
  });

  it("keeps a real charge even when the provider omits usable audio", async () => {
    const id = await add("xiaomi-mimo");
    io.fetch.mockResolvedValueOnce(Response.json({ choices: [], usage: { cost: 0.08 } }));
    await terminal(await tts("xiaomi-mimo/mimo-v2.5-tts/Chloe"), 502);
    expect(await history()).toEqual([expect.objectContaining({ model: "mimo-v2.5-tts", status: "error", cost: null, tokens: { cost: 0.08, token_counts_missing: true, audio_pricing_unavailable: true } })]);
    await unchanged(id);
  });

  it("never prices Gemini transcription as Chat, including current previews and retained tariff recovery", async () => {
    const { getCurrentUsagePricing } = await import("@/lib/db/repos/currentUsagePricingRepo.js");
    const { repriceUsage, recoverUnpricedUsage } = await import("@/lib/db/repos/usageRepo.js");
    const { calculateCostBreakdown } = await import("open-sse/providers/pricing.js");
    const model = "gemini-3.8-flash";
    await add("gemini");
    io.fetch.mockResolvedValueOnce(Response.json({ candidates: [{ content: { parts: [{ text: "ok" }] } }],
      usageMetadata: { promptTokenCount: 5000, candidatesTokenCount: 400, totalTokenCount: 5400,
        promptTokensDetails: [{ modality: "AUDIO", tokenCount: 4999 }, { modality: "TEXT", tokenCount: 1 }] } }));
    expect(await (await stt(`gemini/${model}`)).json()).toEqual({ text: "ok" });
    const [row] = await history();
    expect(row).toMatchObject({ model, cost: null, inputCost: null, outputCost: null,
      tokens: { prompt_tokens: 5000, completion_tokens: 400, total_tokens: 5400 } });
    expect(calculateCostBreakdown(row.tokens, { input: 2, output: 5 })).toMatchObject({ totalCost: null, inputCost: null });
    await recoverUnpricedUsage();
    await db.updatePricing({ gemini: { [model]: { input: 2, output: 5 } } });
    await db.saveRequestUsage({ provider: "gemini", model, endpoint: "/v1/chat/completions", tokens: { prompt_tokens: 5000, completion_tokens: 400 } });
    const preview = await getCurrentUsagePricing("all");
    const group = preview.models.find(entry => entry.provider === "gemini" && entry.model === model);
    expect(group).toMatchObject({ totalRequests: 2, totalCost: null, costCoverage: { totalCost: { unknownRequests: 1 } } });
    expect(group.costCoverage.totalCost.knownCost).toBeCloseTo(0.012, 10);
    await repriceUsage({ mode: "refresh", dryRun: false });
    const [speech, chat] = await history();
    expect(speech).toEqual(row);
    expect(chat.cost).toBeCloseTo(0.012, 10);
  });

  it("makes an accounting failure terminal in the speech combo without obscuring a confirmed account restriction", async () => {
    const id = await add("openai");
    await add("openai");
    io.enqueue.mockRejectedValueOnce(new Error(secret));
    io.fetch.mockResolvedValueOnce(Response.json({ ...suspension, usage: { cost: 0.1 } }, { status: 403 }));
    await terminal(await tts(), 503, "usage_acceptance_failed");
    expect(io.enqueue).toHaveBeenCalledOnce();
    expect(io.fetch).toHaveBeenCalledOnce();
    expect((await db.getProviderConnectionById(id)).testStatus).toBe("restricted");
    expect(JSON.stringify(io.error.mock.calls)).not.toContain(secret);
  });
});
