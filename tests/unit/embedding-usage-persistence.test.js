import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handleEmbeddingsCore: vi.fn(),
  enqueueRequestUsage: vi.fn(),
}));

vi.mock("../../src/sse/services/auth.js", () => ({
  getProviderCredentials: async () => ({
    apiKey: "provider-secret",
    connectionId: "connection-a",
    connectionName: "Provider A",
  }),
  markAccountUnavailable: vi.fn(),
  clearAccountError: vi.fn(),
  extractApiKey: () => "client-key",
  isValidApiKey: vi.fn(),
}));
vi.mock("@/lib/localDb", () => ({ getSettings: async () => ({ requireApiKey: false }), isApiKeyRequired: (s) => s?.requireApiKey === true }));
vi.mock("../../src/sse/services/model.js", () => ({
  getModelInfo: async () => ({ provider: "openai", model: "text-embedding-3-small" }),
}));
vi.mock("../../open-sse/handlers/embeddingsCore.js", () => ({
  handleEmbeddingsCore: mocks.handleEmbeddingsCore,
}));
vi.mock("../../open-sse/utils/error.js", () => ({
  errorResponse: (status, message) => Response.json({ error: message }, { status }),
  unavailableResponse: (status, message) => Response.json({ error: message }, { status }),
}));
vi.mock("../../src/sse/utils/logger.js", () => ({
  request: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn(), maskKey: vi.fn(),
}));
vi.mock("../../src/sse/services/tokenRefresh.js", () => ({
  updateProviderCredentials: vi.fn(),
  checkAndRefreshToken: async (_provider, credentials) => credentials,
}));
vi.mock("@/lib/usageDb.js", () => ({ enqueueRequestUsage: mocks.enqueueRequestUsage }));

import { handleEmbeddings } from "../../src/sse/handlers/embeddings.js";

describe("embedding usage persistence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.enqueueRequestUsage.mockImplementation(async entry => ({ accepted: true, eventId: entry.eventId }));
    mocks.handleEmbeddingsCore.mockResolvedValue({
      success: true,
      usage: { prompt_tokens: 12, total_tokens: 12 },
      response: Response.json({ data: [] }),
    });
  });

  it("never dispatches or records an account probe against a different embedding credential", async () => {
    const response = await handleEmbeddings(new Request("http://localhost/v1/embeddings", {
      method: "POST", body: JSON.stringify({ model: "openai/text-embedding-3-small", input: "hello" }),
    }), { requiredConnectionId: "other" });
    expect(response.status).toBe(409);
    expect(mocks.handleEmbeddingsCore).not.toHaveBeenCalled();
    expect(mocks.enqueueRequestUsage).not.toHaveBeenCalled();
  });

  it("does not repeat an upstream rejection after authoritative embedding usage", async () => {
    mocks.handleEmbeddingsCore.mockResolvedValueOnce({ success: false, status: 503, usage: { prompt_tokens: 8, total_tokens: 8 },
      response: Response.json({ error: "failed" }, { status: 503 }) });
    const response = await handleEmbeddings(new Request("http://localhost/v1/embeddings", {
      method: "POST", body: JSON.stringify({ model: "openai/text-embedding-3-small", input: "hello" }),
    }));
    expect(response.status).toBe(503);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(mocks.handleEmbeddingsCore).toHaveBeenCalledOnce();
    expect(mocks.enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error" }));
  });

  it("records exact provider usage for successful embedding requests", async () => {
    await handleEmbeddings(new Request("http://localhost/v1/embeddings", {
      method: "POST",
      body: JSON.stringify({ model: "openai/text-embedding-3-small", input: "hello" }),
    }));

    expect(mocks.enqueueRequestUsage).toHaveBeenCalledWith(expect.objectContaining({
      provider: "openai",
      model: "text-embedding-3-small",
      connectionId: "connection-a",
      apiKey: "client-key",
      endpoint: "/v1/embeddings",
      status: "success",
      tokens: { prompt_tokens: 12, completion_tokens: 0, total_tokens: 12 },
    }));
  });

  it.each([
    null,
    {},
    { prompt_tokens: "12", total_tokens: 12 },
    { prompt_tokens: 12, total_tokens: 13 },
    { prompt_tokens: 12, completion_tokens: 1, total_tokens: 12 },
    { prompt_tokens: 12, total_tokens: 12, estimated: true },
  ])("does not record inexact usage %#", async (usage) => {
    mocks.handleEmbeddingsCore.mockResolvedValue({
      success: true,
      usage,
      response: Response.json({ data: [] }),
    });

    await handleEmbeddings(new Request("http://localhost/v1/embeddings", {
      method: "POST",
      body: JSON.stringify({ model: "openai/text-embedding-3-small", input: "hello" }),
    }));

    expect(mocks.enqueueRequestUsage).not.toHaveBeenCalled();
  });
});
