import { describe, expect, it } from "vitest";
import { CLI_TOOLS, renderCliGuideTemplate } from "../../src/shared/constants/cliTools.js";

describe("client setup examples", () => {
  const values = { baseUrl: "https://gateway.example/team/v1", apiKey: "fixture'key$HOME", model: 'p/m \" \n $PATH {{apiKey}}' };
  it("preserves user selections as JSON values, not additional config fields", () => {
    const { code, language } = CLI_TOOLS.qwen.codeBlock;
    const result = JSON.parse(renderCliGuideTemplate(code, values, language));
    expect(result.security.auth).toMatchObject({ apiKey: values.apiKey, baseUrl: values.baseUrl });
    expect(result.model).toEqual({ name: values.model });
  });

  it("quotes selected shell arguments literally without expanding embedded variables", async () => {
    const { execFileSync } = await import("node:child_process");
    const { code, language } = CLI_TOOLS.amp.codeBlock;
    const script = renderCliGuideTemplate(code, values, language);
    const capture = 'amp() { printf "%s\\0" "$OPENAI_API_KEY" "$OPENAI_BASE_URL" "$@"; }';
    const args = execFileSync("bash", ["--noprofile", "--norc", "-c", capture + "\n" + script], { encoding: "utf8", env: { PATH: process.env.PATH } });
    expect(args.split("\0")).toEqual([values.apiKey, values.baseUrl, "--model", values.model, ""]);
  });
});

describe("Continue's current YAML configuration", () => {
  it("renders one models entry with literal values for the VS Code extension", () => {
    const guide = CLI_TOOLS.continue;
    const model = 'gateway/"model": {{apiKey}}';
    const apiKey = 'test:$& #fixture\nsecond line';
    const baseUrl = "https://gateway.example/v1";
    expect(guide.guideSteps[0].desc).toContain("config.yaml");
    expect(guide.codeBlock.language).toBe("yaml");
    const stanza = renderCliGuideTemplate(guide.codeBlock.code, { baseUrl, model, apiKey }, guide.codeBlock.language);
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
