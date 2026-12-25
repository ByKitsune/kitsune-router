import { describe, expect, it } from "vitest";
import { getProviderCustomModelRows, importCandidates, mediaModelChoices, providerModelPrefix, supportsChatAudio } from "@/shared/utils/providerCustomModels.js";

describe("provider custom model rows", () => {
  it("keeps identical model IDs separate per provider", () => {
    const customModels = [
      { providerAlias: "ollama", id: "minimax-m2.5", type: "llm", name: "MiniMax M2.5" },
      { providerAlias: "opencode-go", id: "minimax-m2.5", type: "llm", name: "MiniMax M2.5" },
    ];

    expect(getProviderCustomModelRows({ customModels, providerAlias: "ollama" })).toEqual([
      {
        id: "minimax-m2.5",
        name: "MiniMax M2.5",
        fullModel: "ollama/minimax-m2.5",
        source: "custom",
        type: "llm",
      },
    ]);
    expect(getProviderCustomModelRows({ customModels, providerAlias: "opencode-go" })).toEqual([
      {
        id: "minimax-m2.5",
        name: "MiniMax M2.5",
        fullModel: "opencode-go/minimax-m2.5",
        source: "custom",
        type: "llm",
      },
    ]);
  });

  it("keeps legacy alias-backed models visible without duplicating custom models", () => {
    const rows = getProviderCustomModelRows({
      customModels: [
        { providerAlias: "ollama", id: "custom-a", type: "llm", name: "Custom A" },
      ],
      modelAliases: {
        "custom-a": "ollama/custom-a",
        "legacy-b": "ollama/legacy-b",
        "other-provider": "opencode-go/legacy-b",
      },
      providerAlias: "ollama",
    });

    expect(rows).toEqual([
      {
        id: "custom-a",
        name: "Custom A",
        fullModel: "ollama/custom-a",
        source: "custom",
        type: "llm",
      },
      {
        id: "legacy-b",
        alias: "legacy-b",
        fullModel: "ollama/legacy-b",
        source: "legacyAlias",
        type: "llm",
      },
    ]);
  });

  it("keeps typed rows separate before suppressing a same-kind built-in or legacy alias", () => {
    const rows = getProviderCustomModelRows({
      providerAlias: "openai", type: null, builtInModels: [{ id: "shared", kind: "image" }],
      customModels: ["llm", "stt", "image"].map(type => ({ providerAlias: "openai", id: "shared", type })),
      modelAliases: { duplicate: "openai/shared" },
    });
    expect(rows.map(row => row.type)).toEqual(["llm", "stt"]);
    expect(getProviderCustomModelRows({ providerAlias: "openai", type: "embedding", modelAliases: { chat: "openai/shared" } })).toEqual([]);
  });

  it("imports explicit fields and independent token limits only for supported services", () => {
    const id = "openai-compatible-chat-local";
    const candidates = importCandidates([
      { id: "vendor/voice", name: "Native voice", type: "model", capabilities: { audioInput: true, reasoning: false, internal: "not public" },
        input_modalities: ["image"], context_length: 1000000, max_input_tokens: 850000, max_output_tokens: 50000,
        pricing: { prompt: "0", completion: "0" } },
      { id: "vendor/voice", name: "Duplicate" },
      { id: "vendor/voice", type: "embedding", pricing: { prompt: 0.25 } },
      { id: "vendor/stt", type: "stt" }, { id: "bad|key" }, { id: "existing" },
      { id: "unknown", pricing: { prompt: 0 } },
      { id: "billed-on-request", pricing: { prompt: "0", completion: "0", request: "1" } },
    ], [{ type: "llm", id: "existing" }], id, "chat");
    expect(candidates.map(row => row.price)).toEqual(["free", "paid", "unknown", "paid"]);
    expect(candidates[0].model).toEqual({ id: "vendor/voice", name: "Native voice", type: "llm", caps: {
      audioInput: true, vision: true, reasoning: false, contextWindow: 1000000, maxInput: 850000, maxOutput: 50000,
    } });
    expect(candidates[1].model.type).toBe("embedding");
    expect(candidates[2].model.caps).toEqual({});
    expect(supportsChatAudio(id, "vendor/voice", "responses")).toBe(false);
    expect(supportsChatAudio("anthropic-compatible-team", "vendor/voice")).toBe(false);
  });

  it("uses stable node ownership for colliding legacy display prefixes", () => {
    const node = "openai-compatible-chat-first";
    for (const prefix of ["openai", "constructor", "occupied", "not/safe", " occupied"]) {
      expect(providerModelPrefix(node, prefix, [{ id: "another", prefix: "occupied" }])).toBe(node);
    }
    expect(providerModelPrefix(node, "my-node", [{ id: node, prefix: "my-node" }])).toBe("my-node");
  });

  it.each(["embedding", "image", "stt", "tts", "imageToText"])("keeps only selectable %s rows in the provider example", kind => {
    const same = { providerAlias: "openai", id: "opaque-vendor/shared" };
    const catalog = mediaModelChoices("openai", kind, undefined, [
      { ...same, type: "llm", name: "Chat sibling" },
      { ...same, type: kind, name: "Service declaration" },
      { ...same, id: "opaque-vendor/disabled", type: kind },
      { ...same, providerAlias: "other", type: kind, name: "Separate provider" },
    ], ["opaque-vendor/disabled"]);
    expect(catalog.rows.filter(row => row.source === "custom").map(row => row.name)).toEqual(["Service declaration"]);
    expect(catalog.selectable("opaque-vendor/disabled")).toBe(false);
  });

  it("includes declared chat vision without enabling denied or generator-only image models", () => {
    const catalog = mediaModelChoices("openai", "imageToText", undefined, [
      { providerAlias: "openai", id: "chat-reader", type: "llm", caps: { vision: true } },
      { providerAlias: "openai", id: "denied", type: "imageToText" },
      { providerAlias: "openai", id: "denied", type: "llm", caps: { vision: false } },
      { providerAlias: "openai", id: "generator", type: "image", caps: { vision: true } },
    ]);
    expect(catalog.rows.some(model => model.id === "chat-reader")).toBe(true);
    expect(catalog.rows.some(model => model.id === "denied" || model.id === "generator")).toBe(false);
  });

  it("resolves both legacy and stable custom embedding declarations to one public prefix", () => {
    const id = "custom-embedding-stable";
    const catalog = mediaModelChoices(id, "embedding", "local", [
      { providerAlias: "local", type: "embedding", id: "legacy" },
      { providerAlias: id, type: "embedding", id: "vendor/vector" },
    ]);
    expect(catalog.rows.map(row => row.fullModel)).toEqual(["local/legacy", "local/vendor/vector"]);
    expect(catalog.providerAlias).toBe(id);
  });

  it("filters built-in models and typed custom models", () => {
    const rows = getProviderCustomModelRows({
      customModels: [
        { providerAlias: "ollama", id: "llama3", type: "llm", name: "Llama 3" },
        { providerAlias: "ollama", id: "custom-image", type: "image", name: "Custom Image" },
        { providerAlias: "ollama", id: "custom-llm", type: "llm", name: "Custom LLM" },
      ],
      providerAlias: "ollama",
      builtInModels: [{ id: "llama3" }],
      type: "llm",
    });

    expect(rows).toEqual([
      {
        id: "custom-llm",
        name: "Custom LLM",
        fullModel: "ollama/custom-llm",
        source: "custom",
        type: "llm",
      },
    ]);
  });
});
