import { describe, expect, it } from "vitest";
import { PONYTAIL_LEVELS, PONYTAIL_PROMPTS, PONYTAIL_PROMPT_VERSION } from "../../open-sse/rtk/ponytailPrompt.js";
import { TOKEN_SAVER_VERSIONS } from "../../src/app/(dashboard)/dashboard/endpoint/endpointConstants.js";

describe("Ponytail stable version", () => {
  it("reports the reviewed 5.4.0 prompt source in both version records", () => {
    expect(PONYTAIL_PROMPT_VERSION).toBe("5.4.0");
    expect(TOKEN_SAVER_VERSIONS.ponytail).toBe(PONYTAIL_PROMPT_VERSION);
  });
});

describe("Ponytail prompt projection", () => {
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
