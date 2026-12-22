import { describe, expect, it, vi } from "vitest";
import { resolveModelCapabilities } from "@/sse/services/model.js";
import { reorderByCapabilities } from "open-sse/services/combo.js";
import { augmentModelsWithCapacityAdapter } from "open-sse/services/capacityAdapter.js";
const models = {
  outer:["text", "inner"], inner:["openai/audio","openai/mixed"],
  split:["openai/audio","openai/vision"], loop:["loop"], nested:["loop","outer"],
};
vi.mock("@/lib/localDb", () => ({
  getComboByName: async name => models[name] && {models:models[name]},
  getModelAliases: async () => ({text:"openai/text"}), getProviderNodes:async () => [],
}));
vi.mock("open-sse/providers/declaredCaps.js", () => ({getDeclaredModelCaps:async () => null}));
vi.mock("open-sse/providers/capabilities.js", async importOriginal => ({
  ...await importOriginal(), withDeclaredCapabilities:c=>c,
  getCapabilitiesForModel:(_provider,name) => ({
    audioInput:["audio","mixed"].includes(name),vision:["vision","mixed"].includes(name),
    tools:name==="mixed", contextWindow:1024,
  }),
}));
describe("nested capabilities (9router #6212 / #6213)", () => {
  it("keeps the primary nested route when one leaf covers every modality", async () => {
    const candidates = ["outer","openai/mixed"];
    const required = new Set(["vision","audioInput","tools"]);
    const caps = await resolveModelCapabilities(candidates,required);
    expect(caps.get("outer")).toMatchObject({vision:true,audioInput:true,tools:true});
    expect(reorderByCapabilities(candidates,required,caps)).toEqual(candidates);
    expect(augmentModelsWithCapacityAdapter(["outer"],required,{capacityAdapter:{vision:{enabled:true,models:["openai/mixed"]}}},caps)).toEqual(["outer"]);
  });
  it("never unions incompatible modalities from two leaves or loops forever", async () => {
    const candidates = ["loop","split","nested","openai/mixed"];
    const required = new Set(["vision","audioInput"]);
    const caps = await resolveModelCapabilities(candidates,required);
    expect(caps.get("loop")).toEqual({});
    expect(reorderByCapabilities(candidates,required,caps)).toEqual(["nested","openai/mixed","loop","split"]);
  });
});
