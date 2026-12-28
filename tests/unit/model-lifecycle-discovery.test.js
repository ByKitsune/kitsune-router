import { afterEach, describe, expect, it, vi } from "vitest";
import { getModelLifecycle, getModelLifecycleRevision, isModelRetired } from "../../open-sse/providers/modelLifecycle.js";

const state = vi.hoisted(() => ({ custom: [], combos: [], aliases: {} }));
vi.mock("@/lib/localDb", () => ({
  getProviderConnections: async () => [{ provider: "openai", isActive: true }], getCombos: async () => state.combos,
  getCustomModels: async () => state.custom, getModelAliases: async () => state.aliases,
}));
vi.mock("@/lib/db/index.js", () => ({
  getProviderConnections: async () => [{ provider: "vertex", isActive: true }],
  getCustomModels: async () => [],
}));
vi.mock("@/lib/db/driver.js", () => {
  const adapter = { all: () => [], close: () => {} };
  return { getAdapter: async () => adapter };
});
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/sse/services/model.js", () => ({ getModelInfo: async () => ({ provider: null }) }));

import { buildModelsList, buildStaticModelsList } from "../../src/app/api/v1/models/route.js";
import { GET as modelLookup } from "../../src/app/api/v1/models/[...model]/route.js";
import { GET as modelInfo } from "../../src/app/api/v1/models/info/route.js";
import { geminiModelsResponse } from "../../src/app/api/v1beta/models/catalog.js";
import { getModelsCacheControl } from "../../src/lib/modelsResponseCache.js";

afterEach(() => {
  vi.restoreAllMocks();
  state.custom = [];
  state.combos = [];
  state.aliases = {};
});

describe("scoped model lifecycle discovery", () => {
  it("honors a publisher offset and the conservative date-only boundary", () => {
    const exact = Date.parse("2026-10-21T02:00:00Z");
    expect(getModelLifecycle("xmtp", "mimo-v2.5-pro-claude", exact - 1, "llm")).toMatchObject({
      status: "scheduled", provider: "xiaomi-tokenplan", model: "mimo-v2.5-pro", effectiveAtMs: exact,
    });
    expect(isModelRetired("xmtp", "mimo-v2.5-pro-claude", exact, "llm")).toBe(true);
    expect(isModelRetired("xiaomi-mimo", "mimo-v2.5-asr", exact, "stt")).toBe(false);

    const dateOnly = Date.parse("2026-12-12T12:00:00Z");
    expect(isModelRetired("openai", "gpt-5-2025-08-07", dateOnly - 1, "llm")).toBe(false);
    expect(isModelRetired("openai", "gpt-5-2025-08-07", dateOnly, "llm")).toBe(true);
    expect(getModelLifecycleRevision(dateOnly)).toBe(getModelLifecycleRevision(dateOnly - 1) + 1);
    expect(getModelsCacheControl(dateOnly - 20_000)).toBe("public, max-age=20, stale-while-revalidate=0");
    expect(getModelsCacheControl(dateOnly - 60_000)).toBe("public, max-age=30, stale-while-revalidate=30");
  });

  it("retires only the direct Stability image endpoint, including custom names, at the published EST instant", () => {
    const cutoff = Date.parse("2026-12-11T04:59:00Z");
    for (const name of ["stable-image-ultra", "stable-image-core", "sd3.5-large", "sd3.5-large-turbo", "sd3.5-medium", "custom-configured-model"]) {
      expect(isModelRetired("stability", name, cutoff - 1, "image")).toBe(false);
      expect(getModelLifecycle("stability-ai", name, cutoff, "image")).toMatchObject({
        model: name, status: "retired", source: "https://docs.stability.ai/release-notes", effectiveAtMs: cutoff,
      });
      expect(isModelRetired("stability-ai", name, cutoff, "music")).toBe(false);
      expect(isModelRetired("openai-compatible-local", name, cutoff, "image")).toBe(false);
    }
    expect(isModelRetired("stability-ai", "stable-image-core", cutoff)).toBe(true);
    expect(isModelRetired("stability-ai", "unknown", cutoff)).toBe(false);
    expect(getModelLifecycleRevision(cutoff)).toBe(getModelLifecycleRevision(cutoff - 1) + 1);
  });

  it("matches confirmed Workers AI shutdowns through provider aliases, never by a similar leaf or another kind", () => {
    const cutoff = Date.parse("2026-11-21T12:00:00Z");
    for (const [kind, model] of [
      ["llm", "@cf/moonshotai/kimi-k2.6"], ["llm", "@cf/deepseek-ai/deepseek-v4-pro-0813"],
      ["llm", "@cf/meta/llama-3.1-8b-instruct-fp8"], ["llm", "@cf/zai-org/glm-5.3-flash"],
      ["image", "@cf/runwayml/stable-diffusion-v1-5-inpainting"], ["image", "@cf/stabilityai/stable-diffusion-xl-base-1.0"],
      ["image", "@cf/lykon/dreamshaper-8-lcm"], ["image", "@cf/bytedance/stable-diffusion-xl-lightning"],
      ["embedding", "@cf/google/embeddinggemma-300m"],
    ]) {
      expect(isModelRetired("cf", model, cutoff - 1, kind)).toBe(false);
      expect(getModelLifecycle("@cf", model, cutoff, kind)).toMatchObject({
        model, status: "retired", kind, provider: "cloudflare-ai", effectiveAtMs: cutoff,
      });
      expect(isModelRetired("cloudflare-ai", model, cutoff, "tts")).toBe(false);
      expect(isModelRetired("openai-compatible-fixture", model, cutoff, kind)).toBe(false);
    }
    expect(isModelRetired("cf", "@cf/moonshotai/kimi-k2.6(high)[1m]", cutoff, "imageToText")).toBe(true);
    expect(isModelRetired("cf", "@cf/meta/llama-3.1-8b-instruct-fp8-fast", cutoff, "llm")).toBe(false);
    expect(isModelRetired("cf", "@cf/zai-org/glm-5.3", cutoff, "llm")).toBe(false);
    expect(isModelRetired("cf", "@cf/black-forest-labs/flux-2-klein-9b", cutoff, "image")).toBe(false);
  });

  it("keeps historical native routes retired even when saved explicitly", () => {
    const now = Date.parse("2026-12-28T00:00:00Z");
    for (const [provider, kind, id] of [
      ["openai", "llm", "o1-mini"], ["openai", "image", "dall-e-2"], ["openai", "image", "dall-e-3"],
      ["anthropic", "llm", "claude-sonnet-4-20250514"], ["anthropic", "llm", "claude-opus-4-20250514"],
      ["anthropic", "llm", "claude-3-5-sonnet-20241022"], ["nvidia", "embedding", "nvidia/nv-embedqa-e5-v5"],
    ]) {
      expect(isModelRetired(provider, id, now, kind)).toBe(true);
      expect(isModelRetired("openrouter", id, now, kind)).toBe(false);
    }
    expect(isModelRetired("nvidia", "nvidia/nemotron-3.5-embed-8b", now, "embedding")).toBe(false);
  });

  it("retires Kimi Code Highspeed but not the stable serving alias or a plan-dependent K3 ID", () => {
    const cutoff = Date.parse("2027-01-12T12:00:00Z");
    expect(isModelRetired("kmc", "kimi-for-coding-highspeed", cutoff - 1, "llm")).toBe(false);
    expect(isModelRetired("kimi-coding", "kimi-for-coding-highspeed", cutoff, "llm")).toBe(true);
    for (const id of ["kimi-for-coding", "k3", "k3-256k", "k3.2-flash", "k3.1-pro-highspeed"]) {
      expect(isModelRetired("kimi", id, cutoff, "llm")).toBe(false);
    }
  });

  it("discovers BGE as embeddings, not chat, without resurrecting the historical NIM or Workers AI routes", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-28T00:00:00Z"));
    const rows = await buildStaticModelsList(["embedding"]);
    for (const [id, width, input] of [["base-en-v1.5", 768, 512], ["large-en-v1.5", 1024, 512],
      ["small-en-v1.5", 384, 512], ["m3", 1024, null]]) {
      const model = rows.find(row => row.id === `cloudflare-ai/@cf/baai/bge-${id}`);
      expect(model).toMatchObject({
        capabilities: { maxInput: input, maxOutput: null, reasoning: false, tools: false },
        metadata: { limits: { kind: "embedding", dimensions: { default: width, fixed: true } } },
      });
      expect(model).not.toHaveProperty("max_completion_tokens");
    }
    expect(rows.some(row => row.id === "nvidia/nvidia/nv-embedqa-e5-v5")).toBe(false);
    expect(rows.find(row => row.id === "nvidia/nvidia/nemotron-3.5-embed-8b")).toMatchObject({
      capabilities: { maxInput: 10240, contextWindow: null, maxOutput: null, reasoning: false, tools: false },
      metadata: { limits: { inputTypeRequired: true, dimensions: { max: 4096 } } },
    });
    const chat = await buildStaticModelsList(["llm"]);
    expect(chat.some(row => row.id.startsWith("cloudflare-ai/@cf/baai/bge-"))).toBe(false);
    expect(chat.some(row => row.id === "cloudflare-ai/@cf/moonshotai/kimi-k2.6")).toBe(false);
    expect(chat.some(row => row.id.startsWith("cloudflare-ai/@cf/cloudflare/clef"))).toBe(false);
    expect(chat.some(row => row.id === "cloudflare-ai/@cf/cloudflare/clairic")).toBe(false);
    expect(chat.find(row => row.id === "kimi/k3-256k")).toMatchObject({
      context_length: 262144, capabilities: { vision: true, videoInput: false, maxOutput: null },
    });
    expect(chat.find(row => row.id === "cloudflare-ai/@cf/deepseek-ai/deepseek-v4.1-flash-1214"))
      .toMatchObject({ context_length: 1048576, capabilities: { vision: true, maxOutput: null } });
    expect(chat.find(row => row.id === "kimi/k3.2-flash")).toMatchObject({
      context_length: 1048576, capabilities: { vision: true, videoInput: true, maxOutput: null },
    });
  });

  it("preserves exact kind and provider boundaries and active aliases", () => {
    const now = Date.parse("2027-05-02T00:00:00Z");
    expect(isModelRetired("vertex", "gemini-2.5-pro", now, "llm")).toBe(true);
    expect(isModelRetired("vertex", "gemini-2.5-pro", now, "stt")).toBe(false);
    expect(isModelRetired("gemini", "gemini-2.5-pro", now, "llm")).toBe(false);
    expect(isModelRetired("cx", "gpt-5.3-codex", now, "llm")).toBe(false);
    expect(isModelRetired("openai", "gpt-5.3-codex", now, "llm")).toBe(true);
    expect(isModelRetired("anthropic", "claude-opus-4.5", now, "llm")).toBe(true);
    expect(isModelRetired("claude", "claude-opus-4.5", now, "llm")).toBe(false);
    expect(isModelRetired("xai", "grok-imagine-image-quality", now, "image")).toBe(false);
    expect(isModelRetired("groq", "qwen/qwen3-32b", now, "llm")).toBe(false);
    expect(isModelRetired("openai", "gpt-5.3-codex-unverified", now, "llm")).toBe(false);
  });

  it("rebuilds a warm native discovery catalog across the retirement boundary", async () => {
    const cutoff = Date.parse("2027-01-29T12:00:00Z");
    const now = vi.spyOn(Date, "now").mockReturnValue(cutoff - 1);
    const id = "vertex/gemini-3.7-flash";
    expect((await geminiModelsResponse(id)).status).toBe(200);
    now.mockReturnValue(cutoff);
    expect((await geminiModelsResponse(id)).status).toBe(404);
    const { models } = await (await geminiModelsResponse()).json();
    expect(models.some(row => row.name === `models/${id}`)).toBe(false);
  });

  it("hides retired public IDs, explicit overrides and fully retired combos while preserving stored choices", async () => {
    const cutoff = Date.parse("2027-01-15T12:00:00Z");
    const now = vi.spyOn(Date, "now").mockReturnValue(cutoff - 1);
    state.custom = [{ providerAlias: "openai", id: "gpt-4o", kind: "llm" }];
    state.aliases = { saved: "openai/gpt-4o", legacy: { provider: "openai", model: "gpt-4o" } };
    state.combos = [{ name: "retiring", models: ["saved", "legacy"] }, { name: "mixed", models: ["retiring", "openai/gpt-6.3-astra"] }];
    const lookup = model => modelLookup(null, { params: Promise.resolve({ model: model.split("/") }) });
    const info = () => modelInfo(new Request("http://localhost/v1/models/info?id=openai/gpt-4o"));
    expect((await lookup("openai/gpt-4o")).status).toBe(200);
    expect((await info()).status).toBe(200);
    expect((await lookup("retiring")).status).toBe(200);

    now.mockReturnValue(cutoff);
    expect((await lookup("openai/gpt-4o")).status).toBe(404);
    expect((await info()).status).toBe(404);
    expect((await lookup("retiring")).status).toBe(404);
    expect((await lookup("mixed")).status).toBe(200);
    expect((await buildModelsList(["llm"])).map(row => row.id)).not.toContain("openai/gpt-4o");
    expect(state.custom).toHaveLength(1);
    expect(state.combos).toHaveLength(2);
    expect(state.aliases.saved).toBe("openai/gpt-4o");
  });
});
