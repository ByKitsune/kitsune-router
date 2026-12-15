/**
 * Unknown-id OpenCode family fallback (cheaper-inference/OmniRoute#22684 residual).
 *
 * Published catalog entries win via the registry merge; this fallback only
 * matters for dynamically fetched ids outside the curated registry. Muse
 * Ember (Responses-native, like Spark) must not fall through to chat.
 */
import { describe, expect, it } from "vitest";
import { opencodeFamilyFormats } from "../../open-sse/providers/models/helpers.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

describe("opencodeFamilyFormats fallback", () => {
  it.each([
    "muse-spark",
    "muse_ember",
    "muse-ember-1.1-free",
    "muse-ember-2.0",
    "gpt-6.3-astra",
    "grok-4.5",
  ])("maps %s to the Responses family", (modelId) => {
    const family = opencodeFamilyFormats(modelId);
    expect(family?.targetFormat).toBe(FORMATS.OPENAI_RESPONSES);
    expect(family?.supportedFormats).toContain(FORMATS.OPENAI_RESPONSES);
  });

  it("keeps minimax/qwen on chat+messages and claude on messages", () => {
    expect(opencodeFamilyFormats("minimax-m3")?.supportedFormats).toEqual([FORMATS.OPENAI, FORMATS.CLAUDE]);
    expect(opencodeFamilyFormats("qwen3-coder")?.supportedFormats).toEqual([FORMATS.OPENAI, FORMATS.CLAUDE]);
    expect(opencodeFamilyFormats("claude-sonnet-4-6")?.supportedFormats).toEqual([FORMATS.CLAUDE]);
  });

  it("returns null for unknown ids and non-strings", () => {
    expect(opencodeFamilyFormats("some-unknown-model")).toBeNull();
    expect(opencodeFamilyFormats("")).toBeNull();
    expect(opencodeFamilyFormats(null)).toBeNull();
    expect(opencodeFamilyFormats(undefined)).toBeNull();
  });

  it("ignores effort/context suffixes when matching", () => {
    expect(opencodeFamilyFormats("muse-ember-1.1-free(xhigh)")?.targetFormat).toBe(FORMATS.OPENAI_RESPONSES);
  });
});
