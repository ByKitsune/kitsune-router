/**
 * Listing-only model visibility (router-for-me/CLIProxyAPI#8945).
 *
 * A custom model declared with caps.unlisted is omitted from /v1/models
 * (and therefore single-model lookup) but remains registered for combo
 * resolution and routable by exact name. The disabled list, by contrast,
 * blocks routing entirely (covered elsewhere).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => globalThis.fetch(...args),
}));
vi.mock("next/server", () => ({
  NextResponse: { json: (body, init) => Response.json(body, init) },
}));
vi.mock("@/models", () => ({ getProviderNodeById: vi.fn() }));
const database = vi.hoisted(() => ({
  getProviderConnections: vi.fn(),
  getCombos: vi.fn(),
  getCustomModels: vi.fn(),
  getModelAliases: vi.fn(),
  getProviderNodes: vi.fn(),
  getDisabledModels: vi.fn(),
  getProviderConnectionById: vi.fn(),
  updateProviderConnection: vi.fn(),
}));
vi.mock("@/lib/localDb", () => database);
vi.mock("@/lib/disabledModelsDb", () => database);
vi.mock("@/sse/services/tokenRefresh", () => ({ updateProviderCredentials: vi.fn() }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: vi.fn().mockResolvedValue(null) }));

import { buildModelsList } from "../../src/app/api/v1/models/route.js";
import { clearProviderLiveModelsCache } from "../../src/shared/utils/providerLiveModels.js";

beforeEach(() => {
  vi.clearAllMocks();
  clearProviderLiveModelsCache();
  database.getProviderConnections.mockResolvedValue([{ provider: "openai", apiKey: "sk-fixture", isActive: true }]);
  database.getCombos.mockResolvedValue([]);
  database.getModelAliases.mockResolvedValue({});
  database.getProviderNodes.mockResolvedValue([]);
  database.getDisabledModels.mockResolvedValue({});
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected upstream request")));
});

describe("unlisted custom models", () => {
  it("hides unlisted custom models from the list while keeping listed siblings visible", async () => {
    database.getCustomModels.mockResolvedValue([
      { providerAlias: "openai", id: "vendor/hidden-model", type: "llm", name: "Hidden", caps: { unlisted: true, contextWindow: 64000 } },
      { providerAlias: "openai", id: "vendor/visible-model", type: "llm", name: "Visible", caps: { contextWindow: 64000 } },
    ]);

    const listed = await buildModelsList(["llm"]);
    const ids = listed.map((model) => model.id);

    expect(ids).not.toContain("openai/vendor/hidden-model");
    expect(ids).toContain("openai/vendor/visible-model");
  });

  it("still resolves combo limits through an unlisted member", async () => {
    database.getCustomModels.mockResolvedValue([
      { providerAlias: "openai", id: "vendor/hidden-model", type: "llm", name: "Hidden", caps: { unlisted: true, contextWindow: 64000, maxOutputTokens: 4096 } },
    ]);
    database.getCombos.mockResolvedValue([
      { id: "combo-1", name: "hidden-combo", models: ["openai/vendor/hidden-model"] },
    ]);

    const listed = await buildModelsList(["llm"]);
    const combo = listed.find((model) => model.id === "hidden-combo" || model.owned_by === "combo" && model.id.includes("hidden-combo"));
    // The combo itself is listed; its limits resolve via the internal
    // catalog registration the unlisted member keeps.
    expect(listed.some((model) => String(model.id).includes("hidden-combo"))).toBe(true);
    expect(combo?.context_length ?? listed.find((m) => m.id.includes("hidden-combo"))?.context_length).toBe(64000);
  });
});
