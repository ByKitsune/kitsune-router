import { modelCapabilityPatch } from "@/shared/utils/providerCustomModels.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const saved = vi.hoisted(() => ({ rows: [], invalidate: vi.fn() }));
vi.mock("@/models", () => ({
  getCustomModels: async () => saved.rows,
  addCustomModel: async row => { saved.rows.push(row); return true; },
  deleteCustomModel: vi.fn(),
}));
vi.mock("open-sse/providers/declaredCaps.js", () => ({ invalidateDeclaredModelCaps: saved.invalidate }));
import { GET, POST } from "@/app/api/models/custom/route.js";

beforeEach(() => { saved.rows.length = 0; saved.invalidate.mockClear(); });
const base = { providerAlias: "private-node", id: "vendor/model", type: "llm" };
async function post(fields) { return POST({ json: async () => ({ ...base, ...fields }) }); }

describe("custom model explicit token limits", () => {
  it("stores a native model discriminator separately from the custom service kind", async () => {
    expect((await post({ kind: "stt", type: "model", caps: { audioInput: true } })).status).toBe(200);
    expect((await (await GET()).json()).models[0]).toMatchObject({ type: "stt", caps: { audioInput: true } });
    expect((await post({ type: "embedding", kind: "stt" })).status).toBe(400);
    expect((await post({ id: "ambiguous|row" })).status).toBe(400);
  });

  it("accepts operator dialects only for compatible chat rows and resets without erasing saved limits", async () => {
    const providerAlias = "openai-compatible-chat-unit";
    const caps = { upstreamApi: "match", maxInput: 10000 };
    expect((await post({ providerAlias, caps })).status).toBe(200);
    expect(saved.rows[0].caps).toEqual(caps);
    const patch = modelCapabilityPatch(caps, { ...caps, upstreamApi: null }, providerAlias, base.id);
    expect((await post({ providerAlias, ...patch })).status).toBe(200);
    expect(saved.rows[1].caps).toBeUndefined();
    expect(saved.rows[1].resetCaps).toEqual(["upstreamApi"]);
    for (const input of [{ providerAlias, type: "embedding", caps }, { providerAlias: "openai", caps },
      { providerAlias, caps: { upstreamApi: "https://elsewhere.invalid/" } }, { providerAlias, caps: { upstreamApi: false } }]) {
      expect((await post(input)).status).toBe(400);
    }
    expect(saved.rows).toHaveLength(2);
  });

  it("preserves separate total context, maximum input and output within caps", async () => {
    const caps = { contextWindow: 1050000, maxInput: 922000, maxOutput: 128000, vision: false };
    expect((await post({ caps })).status).toBe(200);
    const result = await (await GET()).json();
    expect(result.models[0].caps).toEqual(caps);
    expect(saved.invalidate).toHaveBeenCalledOnce();
  });

  it("accepts documented top-level numeric limit spellings without losing caps", async () => {
    expect((await post({ context_length: 500000, max_input_tokens: 460000, max_completion_tokens: 40000, caps: { vision: true } })).status).toBe(200);
    expect(saved.rows[0].caps).toEqual({ contextWindow: 500000, maxInput: 460000, maxOutput: 40000, vision: true });
  });

  it("persists context_window and max_output_tokens without conflating independent ceilings", async () => {
    expect((await post({ context_window: 500000, max_input_tokens: 460000, max_output_tokens: 40000, caps: { vision: false } })).status).toBe(200);
    const result = await (await GET()).json();
    expect(result.models[0].caps).toEqual({ contextWindow: 500000, maxInput: 460000, maxOutput: 40000, vision: false });
  });

  it("keeps explicit caps values ahead of equivalent top-level metadata", async () => {
    expect((await post({ contextWindow: 500000, caps: { contextWindow: 300000, maxOutput: 8000 } })).status).toBe(200);
    expect(saved.rows[0].caps).toEqual({ contextWindow: 300000, maxOutput: 8000 });
  });

  it("saves only edited declarations, preserving independent limits and intentional false values", async () => {
    const initial = { contextWindow: 1000000, maxOutput: 128000, vision: true, audioInput: false, unlisted: true };
    const patch = modelCapabilityPatch(initial, {
      ...initial, contextWindow: "", maxInput: "900000", audioInput: null, vision: false, unlisted: false,
    }, base.providerAlias, base.id);
    expect((await post(patch)).status).toBe(200);
    expect(saved.rows[0].caps).toEqual({ maxInput: 900000, vision: false });
    expect(saved.rows[0].resetCaps.sort()).toEqual(["audioInput", "contextWindow", "unlisted"]);
    expect(modelCapabilityPatch({}, { reasoning: true }, base.providerAlias, base.id).caps).toEqual({ reasoning: true });
  });

  it("does not silently clear malformed limits or let an editor advertise more than the gateway permits", () => {
    for (const input of ["0", "2.5", "Infinity", "-42", "9007199254740993"]) {
      expect(modelCapabilityPatch({}, { maxInput: input }, base.providerAlias, base.id).error).toMatch(/positive whole/);
    }
    expect(modelCapabilityPatch({}, { maxOutput: "500000" }, "cmc", "MiniMaxAI/MiniMax-M3").error).toMatch(/gateway limit/);
    expect(modelCapabilityPatch({}, { maxOutput: "500000" }, base.providerAlias, base.id).caps).toEqual({ maxOutput: 500000 });
  });

  it("preserves an explicit unlisted opt-in and drops unlisted:false (CLIProxyAPI#8945)", async () => {
    expect((await post({ caps: { unlisted: true, vision: true } })).status).toBe(200);
    expect(saved.rows[0].caps).toEqual({ vision: true, unlisted: true });
    expect((await post({ caps: { unlisted: false, vision: true } })).status).toBe(200);
    expect(saved.rows[1].caps).toEqual({ vision: true });
  });

  it("ignores invalid, zero, fractional and unknown capability values", async () => {
    expect((await post({ caps: { contextWindow: "1000000", maxInput: -1, maxOutput: 2.5, vision: false, reasoning: "yes", arbitrary: 20000 } })).status).toBe(200);
    expect(saved.rows[0].caps).toEqual({ vision: false });
    expect((await post({ maxOutput: 0, contextWindow: Infinity, maxInput: Number.MAX_SAFE_INTEGER + 1 })).status).toBe(200);
    expect(saved.rows[1].caps).toBeUndefined();
  });
});
