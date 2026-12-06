import { describe, expect, it } from "vitest";
import { CLI_TOOLS, renderCliGuideTemplate } from "../../src/shared/constants/cliTools.js";

describe("Continue's current YAML configuration", () => {
  it("renders one models entry with literal values for the VS Code extension", () => {
    const guide = CLI_TOOLS.continue;
    const model = 'gateway/"model": {{apiKey}}';
    const apiKey = 'test:$& #fixture\nsecond line';
    const baseUrl = "https://gateway.example/v1";
    expect(guide.guideSteps[0].desc).toContain("config.yaml");
    expect(guide.codeBlock.language).toBe("yaml");
    const stanza = renderCliGuideTemplate(guide.codeBlock.code, { baseUrl, model, apiKey }, true);
    expect(stanza.split("\n")).toEqual([
      `  - name: ${JSON.stringify(model)}`,
      "    provider: openai",
      `    model: ${JSON.stringify(model)}`,
      `    apiBase: ${JSON.stringify(baseUrl)}`,
      `    apiKey: ${JSON.stringify(apiKey)}`,
    ]);
    expect(renderCliGuideTemplate("{{model}}", { model })).toBe(model);
  });
});
