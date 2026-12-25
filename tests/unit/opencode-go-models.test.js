import { describe, expect, it } from "vitest";
import { PROVIDER_MODELS, getModelSupportedFormats } from "../../open-sse/config/providerModels.js";
import { PROVIDERS } from "../../open-sse/config/providers.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { ANTHROPIC_API_VERSION } from "../../open-sse/providers/shared.js";
import { resolveTransport } from "../../open-sse/services/provider.js";

// Models configured on the Chat Completions lane; other lanes are not inferred.
const CHAT_ONLY = ["glm-5.3", "glm-5.2", "glm-5.1", "kimi-k2.7-code", "kimi-k2.6", "kimi-k3.1-pro", "mimo-v2.5", "mimo-v2.5-pro", "deepseek-v4.1-flash-fast"];
// Models that also expose the Anthropic /messages endpoint
const CLAUDE_CAPABLE = ["minimax-m4", "minimax-m3", "minimax-m2.7", "minimax-m2.5", "qwen3.7-max", "qwen3.7-plus", "qwen3.6-plus"];
// Models that also expose the OpenAI /responses endpoint
const RESPONSES_CAPABLE = ["deepseek-v4-pro", "deepseek-v4-flash"];

// Mirror of chatCore's per-model transport guard: use the sourceFormat-matched
// transport only when the model declares support for that sourceFormat.
function pickTransport(provider, sourceFormat, alias, model) {
  const supported = getModelSupportedFormats(alias, model);
  const rt = resolveTransport(provider, sourceFormat);
  return supported?.includes(sourceFormat) ? rt : null;
}

describe("OpenCode Go model catalog", () => {
  it("keeps the curated model IDs and their order", () => {
    const ids = (PROVIDER_MODELS["opencode-go"] || []).map((m) => m.id);
    expect(ids).toEqual([
      "glm-5.3-flash", "glm-5.3", "glm-5.2", "glm-5.1", "kimi-k2.7-code", "kimi-k2.6",
      "deepseek-v4-pro", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp",
      "mimo-v2.5", "mimo-v2.5-pro",
      "minimax-m3", "minimax-m2.7", "minimax-m2.5",
      "qwen3.7-max", "qwen3.7-plus", "qwen3.6-plus",
      "grok-4.7", "gpt-6-luna", "qwen3.8-max", "qwen3.8-flash",
      "mimo-v2.6-pro", "mimo-v2.6-flash", "longcat-2.5-preview-free",
      "space-bunny-free", "kimi-k3", "kimi-k3.1-pro", "deepseek-v4.1-flash",
      // Official v1.19.5 endpoint-table additions preserve the existing prefix/default.
      "grok-4.6", "gpt-5.6-luna", "claude-haiku-5-5", "longcat-2.0",
      "step-5-preview-free", "muse-spark-1.3-contributor", "muse-spark-1.2-contributor",
      "hy4-preview", "hy3", "space-bunny",
      // First-party Go catalog rows not already covered by a legacy declaration.
      "minimax-m3.1-flash", "iceman-contributor-free", "gemini-4-argon", "hy4", "qwen4-max",
      "longcat-2.5", "step-5", "hy4-flash", "beam-contributor", "glm-5.4", "minimax-m4",
      "muse-ember-1.1", "deepseek-v4.1-flash-fast", "glm-5.3-fast", "kimi-k3.1-pro-fast", "kimi-k3.2-flash",
      "subq-savant-1.4", "subq-savant-1.5",
      // Retain the distinct free IDs for saved routes.
      "subq-savant-1.4-free", "muse-ember-1.1-free",
      "step-5-preview", "beam-free", "longcat-2.5-free", "hy4-flash-free",
    ]);
  });
});

describe("OpenCode Go per-model supportedFormats", () => {
  it.each([
    ["muse-ember-1.1-free", "openai-responses", "responses"],
    ["muse-ember-1.1", "openai-responses", "responses"],
    ["glm-5.3-fast", "openai", "chat/completions"],
    ["kimi-k3.1-pro-fast", "openai", "chat/completions"],
    ["kimi-k3.2-flash", "openai", "chat/completions"],
    ["deepseek-v4.1-flash-fast", "openai", "chat/completions"],
  ])("binds %s to its published Go transport", (model, format, path) => {
    expect(getModelSupportedFormats("opencode-go", model)).toEqual([format]);
    expect(resolveTransport("opencode-go", format, model)?.baseUrl)
      .toBe(`https://opencode.ai/inference/go/openai/v1/${path}`);
  });

  it.each(["subq-savant-1.4-free", "subq-savant-1.4", "subq-savant-1.5"])("selects Go Responses for %s", model => {
    expect(getModelSupportedFormats("opencode-go", model)).toEqual(["openai-responses"]);
    expect(resolveTransport("opencode-go", "openai-responses", model)?.baseUrl)
      .toBe("https://opencode.ai/inference/go/openai/v1/responses");
  });

  it("declares [openai, claude] for MiniMax + Qwen models", () => {
    for (const m of CLAUDE_CAPABLE) {
      expect(getModelSupportedFormats("opencode-go", m)).toEqual(["openai", "claude"]);
    }
  });

  it("declares [openai, claude, openai-responses] for DeepSeek models", () => {
    for (const m of RESPONSES_CAPABLE) {
      expect(getModelSupportedFormats("opencode-go", m)).toEqual(["openai", "claude", "openai-responses"]);
    }
  });

  it("declares [openai] only for chat-only models (GLM/Kimi/MiMo) → guards /messages routing", () => {
    for (const m of CHAT_ONLY) {
      expect(getModelSupportedFormats("opencode-go", m)).toEqual(["openai"]);
    }
  });
});

describe("OpenCode Go multi-endpoint transports", () => {
  it("declares Chat, Messages, Responses and Gemini transports", () => {
    const formats = PROVIDERS["opencode-go"].transports.map(t => t.format);
    expect(formats).toEqual(["openai", "openai-responses", "claude", "gemini"]);
  });

  it("resolveTransport picks the endpoint matching the client sourceFormat", () => {
    expect(resolveTransport("opencode-go", "claude").baseUrl).toBe("https://opencode.ai/inference/go/anthropic/v1/messages");
    expect(resolveTransport("opencode-go", "openai-responses").baseUrl).toBe("https://opencode.ai/inference/go/openai/v1/responses");
    expect(resolveTransport("opencode-go", "openai").baseUrl).toBe("https://opencode.ai/inference/go/openai/v1/chat/completions");
    expect(resolveTransport("opencode-go", "gemini").baseUrl).toBe("https://opencode.ai/inference/go/google/v1beta/models");
  });

  it.each([
    [undefined, "authorization", "Bearer fixture"],
    ["openai", "authorization", "Bearer fixture"],
    ["openai-responses", "authorization", "Bearer fixture"],
    ["claude", "x-api-key", "fixture"],
    ["gemini", "x-goog-api-key", "fixture"],
  ])("sends only the protocol credentials and version for %s", (format, header, value) => {
    const executor = new DefaultExecutor("opencode-go");
    const runtimeTransport = resolveTransport("opencode-go", format);
    const headers = new Headers(executor.buildHeaders({ apiKey: "fixture", runtimeTransport }, false));
    for (const key of ["authorization", "x-api-key", "x-goog-api-key"]) {
      expect(headers.get(key)).toBe(key === header ? value : null);
    }
    expect(headers.get("anthropic-version")).toBe(format === "claude" ? ANTHROPIC_API_VERSION : null);
  });
});

describe("OpenCode Go per-model transport guard (chatCore logic)", () => {
  it("routes MiniMax/Qwen + claude-format client to /messages", () => {
    for (const m of CLAUDE_CAPABLE) {
      expect(pickTransport("opencode-go", "claude", "opencode-go", m)?.baseUrl).toBe("https://opencode.ai/inference/go/anthropic/v1/messages");
    }
  });

  it("does NOT route chat-only models to /messages on a claude-format request", () => {
    for (const m of CHAT_ONLY) {
      expect(pickTransport("opencode-go", "claude", "opencode-go", m)).toBeNull();
    }
  });

  it("routes DeepSeek + responses-format client to /responses", () => {
    for (const m of RESPONSES_CAPABLE) {
      expect(pickTransport("opencode-go", "openai-responses", "opencode-go", m)?.baseUrl).toBe("https://opencode.ai/inference/go/openai/v1/responses");
    }
  });

  it("does NOT route MiniMax (no responses support) to /responses", () => {
    for (const m of CLAUDE_CAPABLE) {
      expect(pickTransport("opencode-go", "openai-responses", "opencode-go", m)).toBeNull();
    }
  });
});
