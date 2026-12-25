import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ lookup: vi.fn(), keys: vi.fn(), chat: vi.fn(), image: vi.fn(), stt: vi.fn(), embedding: vi.fn(), auth: vi.fn() }));
vi.mock("@/lib/localDb", () => ({ getProviderConnectionById: io.lookup, getApiKeys: io.keys }));
vi.mock("@/dashboardGuard", () => ({ hasValidCliToken: async () => false, isAuthenticated: io.auth }));
vi.mock("@/lib/db/index.js", () => ({ getDisabledByProvider: async () => [] }));
vi.mock("@/sse/handlers/chat.js", () => ({ handleChat: io.chat }));
vi.mock("@/sse/handlers/imageGeneration.js", () => ({ handleImageGeneration: io.image }));
vi.mock("@/sse/handlers/stt.js", () => ({ handleStt: io.stt }));
vi.mock("@/sse/handlers/embeddings.js", () => ({ handleEmbeddings: io.embedding }));

import { POST } from "@/app/api/providers/[id]/test-models/route.js";

const run = () => POST(new Request("http://localhost/api/providers/conn-hf/test-models", { method: "POST" }), { params: Promise.resolve({ id: "conn-hf" }) });
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", vi.fn());
  io.auth.mockResolvedValue(true);
  io.lookup.mockResolvedValue({ id: "conn-hf", provider: "huggingface" });
  io.keys.mockResolvedValue([{ key: "inactive-key", isActive: false }, { key: "synthetic-gateway", isActive: true }]);
  io.image.mockImplementation(async () => Response.json({ data: [{ b64_json: "abc" }] }));
  io.chat.mockImplementation(async () => Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }] }));
  io.stt.mockImplementation(async () => Response.json({ text: "ok" }));
  io.embedding.mockImplementation(async () => Response.json({ data: [{ embedding: [1] }] }));
});
afterEach(() => vi.unstubAllGlobals());

describe("provider test-models routing", () => {
  it("dispatches image models through the selected account's authenticated inference path without a spoofable header", async () => {
    const body = await (await run()).json();
    expect(body.provider).toBe("huggingface");
    expect(body.results.some(row => row.modelId === "black-forest-labs/FLUX.1-schnell" && row.ok)).toBe(true);
    const [request, options] = io.image.mock.calls[0];
    expect(new URL(request.url).pathname).toBe("/api/v1/images/generations");
    expect(request.method).toBe("POST");
    expect(request.headers.get("authorization")).toBe("Bearer synthetic-gateway");
    expect(request.headers.has("x-kitsune-router-cli-token")).toBe(false);
    expect(request.headers.has("x-connection-id")).toBe(false);
    expect(options).toMatchObject({ requiredConnectionId: "conn-hf" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects anonymous callers before looking up a credential or incurring usage", async () => {
    io.auth.mockResolvedValue(false);
    expect((await run()).status).toBe(401);
    expect(io.lookup).not.toHaveBeenCalled();
    expect(io.keys).not.toHaveBeenCalled();
  });

  it.each([{ isActive: false }, { testStatus: "needs_reauth" }, { testStatus: "restricted" },
    { pausedUntil: "2099-01-01T00:00:00Z" }])("does not redirect an unavailable selected account (%j) to another credential", async patch => {
    io.lookup.mockResolvedValue({ id: "conn-hf", provider: "huggingface", ...patch });
    expect((await run()).status).toBe(409);
    expect(io.keys).not.toHaveBeenCalled();
    expect(io.image).not.toHaveBeenCalled();
  });
});
