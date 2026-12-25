import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The retired service must stop before the former bootstrap boundary, even
// on passthrough IDs and CLI warmups that normally bypass executor dispatch.
const io = vi.hoisted(() => ({
  select: vi.fn(), network: vi.fn(), usage: vi.fn(), settings: {},
}));
vi.mock("@/lib/localDb", () => ({
  getSettings: async () => io.settings,
  isApiKeyRequired: settings => settings.requireApiKey === true,
  getModelAliases: async () => ({ legacy: "mmf/previous-route" }),
  getProviderNodes: async () => [], getComboByName: async () => null,
}));
vi.mock("@/sse/services/auth.js", () => ({
  getProviderCredentials: io.select, extractApiKey: () => null, isValidApiKey: async () => false,
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledByProvider: async () => [] }));
vi.mock("@/lib/usageDb.js", () => ({ enqueueRequestUsage: io.usage, saveRequestUsage: io.usage }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.network }));

import { POST as chat } from "@/app/api/v1/chat/completions/route.js";
import { handleChat } from "@/sse/handlers/chat.js";

function request(model, warmup = false, signal) {
  return new Request(`http://localhost/v1/${warmup ? "messages" : "chat/completions"}`, {
    method: "POST", headers: { "content-type": "application/json", ...(warmup && { "user-agent": "claude-cli" }) }, signal,
    body: JSON.stringify({ model, stream: warmup, messages: [{ role: "user", content: warmup ? "Warmup" : "Answer briefly." }] }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  io.settings = { requireApiKey: false };
  vi.stubGlobal("fetch", io.network);
});
afterEach(() => {
  vi.unstubAllGlobals();
  expect(io.select).not.toHaveBeenCalled();
  expect(io.network).not.toHaveBeenCalled();
  expect(io.usage).not.toHaveBeenCalled();
});

describe("MiMo Free never bootstraps a retired route", () => {
  it.each(["mmf/mimo-auto", "mimo-free/saved-provider/other-model", "legacy"])("rejects %s before selection or a synthetic warmup", async model => {
    for (const response of [await chat(request(model)), await handleChat(request(model, true))]) {
      expect(response.status).toBe(410);
      expect(await response.json()).toMatchObject({ error: { type: "invalid_request_error", code: "model_retired" } });
    }
  });

  it("still authenticates and honors an ordinary cancellation reason before revealing retirement", async () => {
    expect((await chat(request("mmf/mimo-auto", false, AbortSignal.abort(new Error("caller left"))))).status).toBe(499);
    io.settings.requireApiKey = true;
    expect((await chat(request("mimo-free/mimo-auto"))).status).toBe(401);
  });
});
