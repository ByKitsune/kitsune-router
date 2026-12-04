import { describe, expect, it } from "vitest";

import REGISTRY from "../../open-sse/providers/registry/index.js";
import { PROVIDERS, PROVIDER_MODELS } from "../../open-sse/providers/index.js";
import { getDefaultModel } from "../../open-sse/config/providerModels.js";

const PROVIDER_ID = "ftstoresz";

describe("FTStoresz provider", () => {
  it("is registered as an API-key OpenAI-compatible provider", () => {
    const entry = REGISTRY.find((provider) => provider.id === PROVIDER_ID);

    expect(entry).toMatchObject({
      category: "apikey",
      authType: "apikey",
      transport: {
        baseUrl: "https://ai.ftstoresz.com/v1/chat/completions",
        validateUrl: "https://ai.ftstoresz.com/v1/models",
      },
    });
    expect(PROVIDERS[PROVIDER_ID].format).toBe("openai");
  });

  it("exposes ft-ai-unsensor as the default model", () => {
    expect(PROVIDER_MODELS[PROVIDER_ID]).toEqual([
      expect.objectContaining({ id: "ft-ai-unsensor" }),
    ]);
    expect(getDefaultModel(PROVIDER_ID)).toBe("ft-ai-unsensor");
  });
});
