import { beforeEach, describe, expect, it, vi } from "vitest";
const fixture = vi.hoisted(() => ({ rows: [], nodes: [], revision: 0, onRead: null }));
vi.mock("../../src/lib/db/repos/aliasRepo.js", () => ({ getCustomModels: async () => fixture.rows }));
vi.mock("../../src/lib/db/driver.js", () => ({ getAdapter: async () => ({
  all: () => [{ key: "cacheRevision:nodes", value: fixture.revision }],
}) }));
vi.mock("../../src/lib/db/repos/nodesRepo.js", () => ({ getProviderNodes: async () => {
  const nodes = fixture.nodes;
  fixture.onRead?.();
  return nodes;
} }));
import { getDeclaredModelCaps, invalidateDeclaredModelCaps } from "../../open-sse/providers/declaredCaps.js";
beforeEach(() => {
  fixture.rows = [];
  fixture.nodes = [];
  fixture.revision = 0;
  fixture.onRead = null;
  invalidateDeclaredModelCaps();
});

describe("runtime operator capabilities use provider and literal model identity", () => {
  it("keeps same model IDs isolated between providers and accepts equivalent provider tokens", async () => {
    fixture.rows = [
      { providerAlias: "ag", id: "shared", caps: { vision: false, maxOutput: 12000 } },
      { providerAlias: "cx", id: "shared", caps: { vision: true, maxOutput: 24000 } },
    ];
    expect(await getDeclaredModelCaps("antigravity", "shared")).toEqual({ vision: false, maxOutput: 12000 });
    expect(await getDeclaredModelCaps("codex", "shared")).toEqual({ vision: true, maxOutput: 24000 });
    expect(await getDeclaredModelCaps("another", "shared")).toBeUndefined();
  });
  it.each([true, false])("merges alias facts only into the same literal and keeps stable denials (reverse=%s)", async reverse => {
    const rows = [
      { providerAlias: "cbcn", id: "shared(high)", caps: { vision: true, maxInput: 64000 } },
      { providerAlias: "codebuddy-cn", id: "shared(high)", caps: { vision: false, maxOutput: 9000 } },
      { providerAlias: "cbcn", id: "shared", caps: { reasoning: false, contextWindow: 1024 } },
    ];
    fixture.rows = reverse ? rows.reverse() : rows;
    expect(await getDeclaredModelCaps("cbcn", "shared(high)[1m]")).toEqual({ vision: false, maxInput: 64000, maxOutput: 9000 });
    expect(await getDeclaredModelCaps("cbcn", "shared(low)")).toEqual({ reasoning: false, contextWindow: 1024 });
  });
  it("preserves native namespace before accepting a genuinely decorated route", async () => {
    fixture.rows = [{ providerAlias: "nvidia", id: "nvidia/shared", caps: { vision: true } }];
    expect(await getDeclaredModelCaps("nvidia", "nvidia/shared")).toEqual({ vision: true });
    expect(await getDeclaredModelCaps("nvidia", "nvidia/nvidia/shared")).toEqual({ vision: true });
    expect(await getDeclaredModelCaps("nvidia", "other/shared")).toBeUndefined();
  });
  it("does not let STT declarations replace the chat capability profile", async () => {
    fixture.rows = [
      { providerAlias: "gemini", id: "shared", type: "llm", caps: { vision: true } },
      { providerAlias: "gemini", id: "shared", type: "stt", caps: { audioInput: true } },
    ];
    expect(await getDeclaredModelCaps("gemini", "shared")).toEqual({ vision: true });
  });
  it("never routes chat using a sibling image service declaration", async () => {
    const providerAlias = "openai-compatible-chat-custom";
    fixture.rows = [{ providerAlias, id: "same", type: "imageToText", caps: { upstreamApi: "responses" } },
      { providerAlias, id: "same", type: "llm", caps: { maxOutput: 900 } }];
    expect(await getDeclaredModelCaps(providerAlias, "same")).toEqual({ vision: true, maxOutput: 900 });
  });
  it("does not mix a former node prefix with declarations read across an ownership change", async () => {
    const provider = "openai-compatible-chat-original";
    const replacement = "openai-compatible-chat-replacement";
    fixture.nodes = [{ id: provider, prefix: "pool" }];
    fixture.rows = [{ providerAlias: "pool", id: "opaque", caps: { vision: true } }];
    fixture.onRead = () => {
      fixture.onRead = null;
      fixture.revision++;
      fixture.nodes = [{ id: replacement, prefix: "pool" }];
      fixture.rows = [{ providerAlias: "pool", id: "opaque", caps: { vision: false } }];
    };
    expect(await getDeclaredModelCaps(provider, "opaque")).toBeUndefined();
    expect(await getDeclaredModelCaps(replacement, "opaque")).toEqual({ vision: false });
  });
  it("retains explicit false and refreshes after invalidation", async () => {
    fixture.rows = [{ providerAlias: "openai", id: "custom", caps: { vision: false } }];
    expect(await getDeclaredModelCaps("openai", "custom")).toEqual({ vision: false });
    fixture.rows = []; invalidateDeclaredModelCaps();
    expect(await getDeclaredModelCaps("openai", "custom")).toBeUndefined();
  });
});
