import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Real public routing, alias resolution, combos and core response translation.
// Only account/persistence/network boundaries are synthetic. Native envelopes
// below are constructed fixtures, not authenticated Google wire captures.
const mocks = vi.hoisted(() => ({
  aliases: {}, combos: {}, settings: {}, nativeSse: false,
  loadAliases: vi.fn(),
  credentials: vi.fn(), markUnavailable: vi.fn(), clearError: vi.fn(),
  refresh: vi.fn(), updateCredentials: vi.fn(), getProject: vi.fn(),
  quotaError: vi.fn(), clearStrikes: vi.fn(), execute: vi.fn(),
  unexpectedIO: vi.fn(() => { throw new Error("Unexpected real I/O"); }),
  trackPendingRequest: vi.fn(), appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}), saveRequestUsage: vi.fn(async () => {}),
  enqueueRequestUsage: vi.fn(async entry => ({ accepted: true, eventId: entry.eventId })),
}));
vi.mock("@/sse/services/auth.js", () => ({
  getProviderCredentials: mocks.credentials, markAccountUnavailable: mocks.markUnavailable,
  clearAccountError: mocks.clearError, extractApiKey: () => null, isValidApiKey: async () => false,
}));
vi.mock("@/sse/services/antigravityQuota.js", () => ({
  handleAntigravityQuotaError: mocks.quotaError, clearAntigravityStrikes: mocks.clearStrikes,
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({
  checkAndRefreshToken: mocks.refresh, updateProviderCredentials: mocks.updateCredentials,
}));
vi.mock("open-sse/services/projectId.js", () => ({ verifyGoogleAccess: mocks.getProject, blockGoogleAccess: vi.fn(), clearGoogleModelBackoff: vi.fn() }));
vi.mock("@/lib/localDb", () => ({
  getSettings: async () => mocks.settings,
  isApiKeyRequired: settings => settings.requireApiKey === true,
  getModelAliases: mocks.loadAliases,
  getCombos: async () => Object.entries(mocks.combos).map(([name, combo]) => ({ ...combo, name })),
  getComboByName: async name => mocks.combos[name] || null,
  getProviderNodes: async () => [],
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledByProvider: async () => [] }));
vi.mock("@/lib/db/driver.js", () => ({ getAdapter: mocks.unexpectedIO, getAdapterSync: mocks.unexpectedIO }));
vi.mock("open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: mocks.trackPendingRequest, appendRequestLog: mocks.appendRequestLog,
  saveRequestDetail: mocks.saveRequestDetail, saveRequestUsage: mocks.saveRequestUsage,
  enqueueRequestUsage: mocks.enqueueRequestUsage,
}));
vi.mock("@/lib/pxpipe/loader.js", () => ({ getTransform: async () => null }));
vi.mock("@/lib/pxpipe/events.js", () => ({ appendPxpipeEvent: vi.fn() }));
vi.mock("@/sse/utils/logger.js", () => ({
  debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), errorLine: vi.fn(),
  request: vi.fn(),
  nextTag: () => "", tagForSession: () => "", line: vi.fn(), fmtThink: () => "auto", maskKey: () => "synthetic-key",
}));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: mocks.unexpectedIO }));
vi.mock("open-sse/executors/index.js", () => ({
  getExecutor: () => ({ execute: mocks.execute }), hasSpecializedExecutor: () => true,
}));
vi.mock("open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest: vi.fn(), logRawRequest: vi.fn(), logTargetRequest: vi.fn(),
  logProviderResponse: vi.fn(), logConvertedResponse: vi.fn(), logError: vi.fn(),
}) }));

import { handleChat } from "@/sse/handlers/chat.js";
import { POST as postCompact } from "@/app/api/v1/responses/compact/route.js";
import { POST as postSearch } from "@/app/api/v1/search/route.js";
import { POST as postImage } from "@/app/api/v1/images/generations/route.js";
import { POST as postSpeech } from "@/app/api/v1/audio/speech/route.js";
import { POST as postTranscription } from "@/app/api/v1/audio/transcriptions/route.js";
import { POST as postGemini } from "@/app/api/v1beta/models/[...path]/route.js";

const NOTICE = "Gemini 3.5 Flash is no longer available. Please switch to Gemini 3.7 Flash in the latest version of Antigravity.";
const RETIRED = ["gemini-3.5-flash-high", "gemini-3-flash-agent", "gemini-3.5-flash-low", "gemini-3.5-flash-extra-low"];
const ENDPOINTS = ["/v1/chat/completions", "/v1/responses", "/v1/messages", "/v1beta/models/fixture:generateContent"];
const matrix = RETIRED.flatMap(model => ENDPOINTS.flatMap(endpoint => [false, true].map(stream => ({ model, endpoint, stream }))));

function request(model, endpoint = ENDPOINTS[0], stream = false) {
  const input = endpoint.includes("/responses") ? { input: "Reply briefly." }
    : endpoint.includes("/v1beta/") ? { contents: [{ role: "user", parts: [{ text: "Reply briefly." }] }] }
      : { messages: [{ role: "user", content: "Reply briefly." }] };
  return new Request(`http://localhost:20128${endpoint}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, stream, max_tokens: 1024, ...input }),
  });
}

function noAccountSideEffects() {
  for (const spy of [mocks.credentials, mocks.refresh, mocks.updateCredentials, mocks.getProject,
    mocks.markUnavailable, mocks.clearError, mocks.quotaError, mocks.clearStrikes,
    mocks.execute, mocks.trackPendingRequest, mocks.appendRequestLog, mocks.saveRequestUsage, mocks.enqueueRequestUsage, mocks.saveRequestDetail]) {
    expect(spy).not.toHaveBeenCalled();
  }
}

async function expectRetired(response) {
  expect(response.status).toBe(410);
  expect(response.headers.get("content-type")).toContain("application/json");
  expect(response.headers.get("retry-after")).toBeNull();
  expect(await response.json()).toMatchObject({ error: { type: "invalid_request_error", code: "model_retired" } });
  noAccountSideEffects();
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.aliases = {};
  mocks.combos = {};
  mocks.settings = { requireApiKey: false, comboStrategy: "fallback" };
  mocks.nativeSse = false;
  mocks.loadAliases.mockImplementation(async () => mocks.aliases);
  mocks.credentials.mockResolvedValue({ connectionId: "fixture-ag", accessToken: "synthetic-token", projectId: "fixture-project" });
  mocks.refresh.mockImplementation(async (_provider, credentials) => credentials);
  mocks.getProject.mockResolvedValue({ eligible: true, projectId: "fixture-project", tierId:"fixture" });
  mocks.execute.mockImplementation(async () => {
    const native = { response: { candidates: [{ content: { role: "model", parts: [{ text: NOTICE }] }, finishReason: "STOP" }] } };
    return {
      response: new Response(mocks.nativeSse ? `data: ${JSON.stringify(native)}\n\n` : JSON.stringify(native), {
        headers: { "content-type": mocks.nativeSse ? "text/event-stream" : "application/json" },
      }),
      url: "https://upstream.invalid/generateContent", headers: {}, transformedBody: null,
    };
  });
  vi.stubGlobal("fetch", mocks.unexpectedIO);
});
afterEach(() => {
  try { expect(mocks.unexpectedIO).not.toHaveBeenCalled(); } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

describe("Antigravity proven retirements are rejected before account selection", () => {
  it.each(matrix)("rejects $model on $endpoint stream=$stream without inference, health or usage changes", async ({ model, endpoint, stream }) => {
    await expectRetired(await handleChat(request(`ag/${model}`, endpoint, stream)));
  });

  it.each([
    "antigravity/gemini-3-flash-agent", "ag/gemini-3-flash-agent(low)",
    "ag/gemini-3.5-flash-low(0)", "ag/gemini-3.5-flash-high[1m]",
    "saved-retired-flash", "saved-retired-agent",
  ])("also gates the resolved identity of %s", async model => {
    mocks.aliases = {
      "saved-retired-flash": "ag/gemini-3.5-flash-high",
      "saved-retired-agent": { provider: "antigravity", model: "gemini-3-flash-agent(high)" },
    };
    await expectRetired(await handleChat(request(model)));
  });

  it.each([false, true])("advances only through an explicitly configured combo, stream=%s", async stream => {
    mocks.combos["configured-fallback"] = { models: ["ag/gemini-3.5-flash-high", "ag/gemini-3-flash"] };
    mocks.nativeSse = stream;
    const response = await handleChat(request("configured-fallback", ENDPOINTS[0], stream));
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(NOTICE);
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expect(mocks.credentials.mock.calls.map(([provider, _excluded, model]) => `${provider}/${model}`)).toEqual(["antigravity/gemini-3-flash"]);
    expect(mocks.markUnavailable).not.toHaveBeenCalled();
    expect(mocks.quotaError).not.toHaveBeenCalled();
  });

  it("preserves model_retired diagnostics when every configured combo member is retired", async () => {
    mocks.combos["all-retired"] = { models: RETIRED.map(model => `ag/${model}`) };
    await expectRetired(await handleChat(request("all-retired")));
  });

  it.each([
    "ag/gemini-3-flash", "ag/gemini-3.8-flash-low", "ag/gemini-4-argon",
    "ag/claude-sonnet-5-5", "ag/claude-opus-5-5", "ag/gemini-3.7-flash-high",
    "ag/claude-sonnet-4-6", "ag/claude-opus-4-6-thinking", "ag/gpt-oss-120b-medium",
    "gemini/gemini-3-flash-agent",
  ])("does not infer retirement from prose, restrictions or scheduled lifecycle: %s", async model => {
    const response = await handleChat(request(model));
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(NOTICE);
    expect(mocks.credentials).toHaveBeenCalledTimes(1);
    expect(mocks.execute).toHaveBeenCalledTimes(1);
  });

  it.each(ENDPOINTS.flatMap(endpoint => [false, true].map(stream => ({ endpoint, stream }))))("preserves the exact notice as ordinary working-model output on $endpoint stream=$stream", async ({ endpoint, stream }) => {
    mocks.nativeSse = stream;
    const response = await handleChat(request("ag/gemini-3-flash", endpoint, stream));
    expect(response.status).toBe(200);
    const wire = await response.text();
    expect(wire).toContain(NOTICE);
    expect(wire).not.toContain("model_retired");
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expect(mocks.markUnavailable).not.toHaveBeenCalled();
  });

  it("preserves caller cancellation instead of returning lifecycle diagnostics", async () => {
    const aborted = new Request(request("ag/gemini-3-flash-agent"), { signal: AbortSignal.abort() });
    const response = await handleChat(aborted);
    expect(response.status).toBe(499);
    noAccountSideEffects();
  });

  it("still authenticates before returning lifecycle diagnostics", async () => {
    mocks.settings = { requireApiKey: true };
    const response = await handleChat(request("ag/gemini-3-flash-agent"));
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain("model_retired");
    noAccountSideEffects();
  });
});

describe("Published model lifecycle at public inference routes", () => {
  function jsonRequest(endpoint, body, options = {}) {
    return new Request(`http://localhost:20128${endpoint}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...options.headers },
      body: JSON.stringify(body),
    });
  }

  function warmupRequest(model, additionalMessages = []) {
    return jsonRequest("/v1/messages", {
      model, messages: [{ role: "user", content: "Warmup" }, ...additionalMessages],
    }, { headers: { "user-agent": "claude-cli" } });
  }

  it("gates the provider-specific identity of a saved model alias and compact requests", async () => {
    mocks.aliases = { "saved-legacy-turbo": "openai/gpt-4-turbo" };
    await expectRetired(await postCompact(request("saved-legacy-turbo", "/v1/responses/compact")));
  });

  it("checks the dispatched ID when Anthropic's registered model accepts a dotted version", async () => {
    const opus = () => request("anthropic/claude-opus-4.5");
    vi.setSystemTime(new Date("2027-01-21T00:00:00Z"));
    mocks.credentials.mockResolvedValueOnce(null);
    expect((await handleChat(opus())).status).toBe(503);
    expect(mocks.credentials).toHaveBeenCalledOnce();
    mocks.credentials.mockClear();
    vi.setSystemTime(new Date("2027-01-24T00:00:00Z"));
    await expectRetired(await handleChat(opus()));
  });

  it("gates a retired target even when a CLI request qualifies for local warmup", async () => {
    await expectRetired(await handleChat(warmupRequest("openai/gpt-4-turbo")));
  });

  it("gates a shortcut for a fully retired nested combo, including repeated members", async () => {
    mocks.aliases = { "retired-alias": "openai/gpt-4-turbo" };
    mocks.combos["all-retired-inner"] = { models: ["retired-alias", "ag/gemini-3-flash-agent"] };
    mocks.combos["all-retired-outer"] = { models: ["all-retired-inner", "retired-alias"] };
    await expectRetired(await handleChat(warmupRequest("all-retired-outer")));
  });

  it.each(["ag/gemini-3-flash", "unknown/provider-model", "mixed-combo"])(
    "keeps local warmup when a combo includes an active or unresolved member %s",
    async member => {
      mocks.combos["mixed-combo"] = { models: ["openai/gpt-4-turbo", member] };
      expect((await handleChat(warmupRequest("mixed-combo"))).status).toBe(200);
      noAccountSideEffects();
    },
  );

  it("keeps local warmup when a retired model can use an active capacity adapter", async () => {
    mocks.settings.capacityAdapter = { vision: { enabled: true, models: ["ag/gemini-3-flash"] } };
    const visionTurn = { role: "user", content: [{ type: "image", source: {
      type: "base64", media_type: "image/png", data: "iVBORw0KGgo=",
    } }] };
    expect((await handleChat(warmupRequest("openai/o3-mini", [visionTurn]))).status).toBe(200);
    noAccountSideEffects();
  });

  it("returns caller cancellation while a shortcut is resolving a saved alias", async () => {
    const entered = Promise.withResolvers();
    const lookup = Promise.withResolvers();
    mocks.loadAliases.mockImplementationOnce(() => { entered.resolve(); return lookup.promise; });
    const caller = new AbortController();
    const pending = handleChat(new Request(warmupRequest("saved-retired-target"), { signal: caller.signal }));
    await entered.promise;
    try {
      caller.abort(new Error("fixture caller disconnected"));
      expect((await pending).status).toBe(499);
      noAccountSideEffects();
    } finally {
      lookup.resolve({ "saved-retired-target": "openai/gpt-4-turbo" });
    }
  });

  it("checks the native Gemini chat path after its own request admission", async () => {
    const endpoint = "/v1beta/models/vertex/gemini-2.5-flash:streamGenerateContent";
    const native = jsonRequest(endpoint, { contents: [{ role: "user", parts: [{ text: "Fixture" }] }] });
    await expectRetired(await postGemini(native, { params: { path: ["vertex", "gemini-2.5-flash:streamGenerateContent"] } }));
  });

  it("gates retired native audio before Gemini account selection", async () => {
    vi.setSystemTime(new Date("2026-12-20T00:00:00Z"));
    const path = "gemini-3.1-flash-tts-preview:generateContent";
    const native = jsonRequest(`/v1beta/models/${path}`, {
      contents: [{ parts: [{ text: "Fixture" }] }],
      generationConfig: { responseModalities: ["AUDIO"] },
    });
    await expectRetired(await postGemini(native, { params: { path: [path] } }));
  });

  it("gates grounded search and image generation before account selection", async () => {
    await expectRetired(await postSearch(jsonRequest("/v1/search", { model: "openai/gpt-4-turbo", query: "fixture" })));
    await expectRetired(await postImage(jsonRequest("/v1/images/generations", { model: "openai/gpt-image-1", prompt: "fixture" })));
  });

  it("gates multipart transcription after decoding the actual model field", async () => {
    const form = new FormData();
    form.set("model", "groq/distil-whisper-large-v3-en");
    form.set("file", new Blob(["fixture"], { type: "audio/wav" }), "fixture.wav");
    const transcription = new Request("http://localhost:20128/v1/audio/transcriptions", { method: "POST", body: form });
    await expectRetired(await postTranscription(transcription));
  });

  it.each(["openai/tts-1", "openai/tts-1/alloy"])("admits scheduled speech until retirement and gates %s after it", async model => {
    const speech = () => jsonRequest("/v1/audio/speech", { model, voice: "alloy", input: "Fixture" });
    vi.setSystemTime(new Date("2027-01-05T00:00:00Z"));
    mocks.credentials.mockResolvedValueOnce(null);
    expect((await postSpeech(speech())).status).toBe(400);
    expect(mocks.credentials).toHaveBeenCalledOnce();
    mocks.credentials.mockClear();
    vi.setSystemTime(new Date("2027-01-08T00:00:00Z"));
    await expectRetired(await postSpeech(speech()));
  });

  it("does not apply an API retirement to a different provider or service kind", async () => {
    mocks.credentials.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    expect((await handleChat(request("codex/gpt-4-turbo"))).status).toBe(503);
    expect((await postImage(jsonRequest("/v1/images/generations", { model: "openai/gpt-4-turbo", prompt: "fixture" }))).status).toBe(400);
    expect(mocks.credentials.mock.calls.map(([provider]) => provider)).toEqual(["codex", "openai"]);
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("uses an active panel model when the default fusion judge has retired", async () => {
    mocks.settings.comboStrategy = "fusion";
    mocks.combos.fusion = { models: ["openai/gpt-4-turbo", "ag/gemini-3-flash", "ag/gemini-3.7-flash-high"] };
    const response = await handleChat(request("fusion"));
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(NOTICE);
    expect(mocks.credentials.mock.calls.map(([provider, _excluded, model]) => `${provider}/${model}`)).toEqual([
      "antigravity/gemini-3-flash", "antigravity/gemini-3.7-flash-high", "antigravity/gemini-3-flash",
    ]);
    expect(mocks.markUnavailable).not.toHaveBeenCalled();
  });

  it("preserves the 410 outcome when every fusion panel member has retired", async () => {
    mocks.settings.comboStrategy = "fusion";
    mocks.combos["retired-fusion"] = { models: ["openai/gpt-4-turbo", "ag/gemini-3-flash-agent"] };
    await expectRetired(await handleChat(request("retired-fusion")));
  });
});

describe("Google access before chat", () => {
  it.each([403,503])("stops the whole combo before provider dispatch on access status %i", async status => {
    mocks.getProject.mockResolvedValueOnce({ eligible:false, httpStatus:status });
    mocks.combos["tier-pool"]={ models:["ag/gemini-3-flash","ag/gemini-3-flash(low)"] };
    const reply=await handleChat(request("tier-pool"));
    expect(reply.status).toBe(status);
    expect(reply.headers.get("x-should-retry")).toBe("false");
    expect(mocks.credentials).toHaveBeenCalledOnce();
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.markUnavailable).not.toHaveBeenCalled();
  });
  it("returns a verified quota deadline without sending the prompt to any combo member", async () => {
    mocks.getProject.mockResolvedValueOnce({ eligible: false, state: "rate_limited", httpStatus: 429, resetsAtMs: Date.now() + 42000 });
    mocks.combos["access-check"] = { models: ["ag/gemini-3-flash", "openai/gpt-4o"] };
    const reply = await handleChat(request("access-check"));
    expect(reply.status).toBe(429);
    expect(reply.headers.get("retry-after")).toBe("42");
    expect(reply.headers.get("x-should-retry")).toBe("false");
    expect(mocks.credentials).toHaveBeenCalledOnce();
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.markUnavailable).not.toHaveBeenCalled();
  });

  it("stops the combo when quota recovery encounters a confirmed verification gate", async () => {
    mocks.quotaError.mockResolvedValueOnce({ accountPolicyDenied: true, policyReason: "VALIDATION_REQUIRED", httpStatus: 403, shouldFallback: false });
    mocks.combos["quota-auth"] = { models: ["ag/gemini-3-flash", "openai/gpt-4o"] };
    mocks.execute.mockResolvedValueOnce({ response: Response.json({ error: { message: "Too many requests" } }, { status: 429 }),
      url: "https://upstream.invalid/generateContent", headers: {}, transformedBody: null });
    const reply = await handleChat(request("quota-auth"));
    expect(reply.status).toBe(403);
    expect(reply.headers.get("x-should-retry")).toBe("false");
    expect(mocks.execute).toHaveBeenCalledOnce();
    expect(mocks.credentials).toHaveBeenCalledOnce();
    expect(mocks.markUnavailable).not.toHaveBeenCalled();
  });
  it("does not refresh and replay or rotate on permission denied", async () => {
    mocks.execute.mockResolvedValueOnce({ response:Response.json({error:{code:403,status:"PERMISSION_DENIED",message:"Verification required"}},{status:403}),
      url:"https://upstream.invalid/generateContent", headers:{}, transformedBody:null });
    const reply=await handleChat(request("ag/gemini-3-flash"));
    expect(reply.status).toBe(403);
    expect(reply.headers.get("x-should-retry")).toBe("false");
    expect(mocks.credentials).toHaveBeenCalledOnce();
    expect(mocks.execute).toHaveBeenCalledOnce();
    expect(mocks.markUnavailable).not.toHaveBeenCalled();
  });
});
