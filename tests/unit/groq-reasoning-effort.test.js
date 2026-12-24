import { describe, expect, it } from "vitest";
import { getThinkingLevels } from "../../open-sse/providers/thinkingLevels.js";
import { translateRequest } from "../../open-sse/translator/index.js";

const messages = [{ role: "user", content: "hello" }];
const send = (model, controls, { provider = "groq", source = "openai" } = {}) =>
  translateRequest(source, "openai", model, { model, messages, max_tokens: 4096, ...controls }, false, null, provider);

// Efforts published at https://console.groq.com/docs/reasoning. Groq answers any
// other value with HTTP 400 "`reasoning_effort` must be one of ...".
describe.each([
  ["openai/gpt-oss-120b", ["low", "medium", "high"]],
  ["openai/gpt-oss-20b", ["low", "medium", "high"]],
  ["meta-models/muse-spark-open", ["low", "medium", "high", "xhigh"]],
])("Groq %s reasoning effort", (model, efforts) => {
  it("advertises only the published efforts", () => {
    expect(getThinkingLevels("groq", model)).toEqual(efforts);
  });

  it.each(["none", "minimal"])("sends the lowest effort for %s", effort => {
    expect(send(model, { reasoning_effort: effort }).reasoning_effort).toBe("low");
  });

  it.each(["xhigh", "max", "ultra"])("does not exceed the highest effort for %s", effort => {
    expect(send(model, { reasoning_effort: effort }).reasoning_effort).toBe(efforts.at(-1));
  });

  it.each(efforts)("keeps %s", effort => {
    expect(send(model, { reasoning_effort: effort }).reasoning_effort).toBe(effort);
  });

  it("maps disabled thinking from other formats and the model suffix", () => {
    expect(send(model, { thinking: { type: "disabled" } }, { source: "claude" }).reasoning_effort).toBe("low");
    expect(send(`${model}(none)`, {}).reasoning_effort).toBe("low");
  });

  it("leaves an omitted effort to the provider default", () => {
    expect(send(model, {})).not.toHaveProperty("reasoning_effort");
  });
});

describe("other routes keep their handling of disabled reasoning", () => {
  it.each([
    ["openai", "gpt-6-sol"],
    ["openrouter-compatible-fixture", "openai/gpt-oss-120b"],
  ])("%s still receives none", (provider, model) => {
    expect(send(model, { reasoning_effort: "none" }, { provider }).reasoning_effort).toBe("none");
  });

  it("Groq Qwen keeps its own disable switch", () => {
    expect(send("qwen/qwen3.8-27b", { reasoning_effort: "none" })).toMatchObject({ enable_thinking: false });
  });
});
