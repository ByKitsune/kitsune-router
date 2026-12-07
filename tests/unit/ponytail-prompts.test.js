import { describe, expect, it } from "vitest";
import { PONYTAIL_LEVELS, PONYTAIL_PROMPTS } from "../../open-sse/rtk/ponytailPrompt.js";

import { PONYTAIL_PROMPT_VERSION } from "../../open-sse/rtk/ponytailPrompt.js";

describe("Ponytail stable version", () => {
  it("tracks official v5.3.3", () => {
    expect(PONYTAIL_PROMPT_VERSION).toBe("5.3.3");
  });
});

describe("Ponytail prompts v5.3.3 synchronization", () => {
  it("defines all levels", () => {
    expect(PONYTAIL_LEVELS.LITE).toBe("lite");
    expect(PONYTAIL_LEVELS.FULL).toBe("full");
    expect(PONYTAIL_LEVELS.ULTRA).toBe("ultra");
  });

  it("includes the 7-rung ladder with codebase reuse", () => {
    for (const level of Object.values(PONYTAIL_LEVELS)) {
      const prompt = PONYTAIL_PROMPTS[level];
      expect(prompt).toContain("Already in this codebase?");
      expect(prompt).toContain("YAGNI");
      expect(prompt).toContain("Bug fix = root cause, not symptom");
      expect(prompt).toContain("Never lazy about understanding");
      expect(prompt).toContain("Keep error handling and validation");
      expect(prompt).toContain("State material verification gaps and practical risks");
    }
  });

  it("has distinct directives per level", () => {
    expect(PONYTAIL_PROMPTS.lite).toContain("Lite: build what's asked, but name the lazier alternative");
    expect(PONYTAIL_PROMPTS.full).toContain("Full: the ladder enforced");
    expect(PONYTAIL_PROMPTS.ultra).toContain("Ultra: question unnecessary scope before building");
    expect(PONYTAIL_PROMPTS.ultra).toContain("Keep explicit requirements");
  });
});
