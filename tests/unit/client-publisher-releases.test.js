import { describe, expect, it } from "vitest";
import releases from "../../open-sse/config/clientReleases.json";
import { CLI_TOOLS } from "../../src/shared/constants/cliTools.js";

describe("publisher release inventory", () => {
  it("includes a version and secure publisher link for each configured CLI tool", () => {
    for (const id of Object.keys(CLI_TOOLS)) {
      expect(releases[id], id).toBeDefined();
    }
    for (const [id, { version, source }] of Object.entries(releases)) {
      expect(version, id).toMatch(/^\d+(?:\.\d+){2}(?:-[a-z\d]+)?$/i);
      const url = new URL(source);
      expect(url.protocol, id).toBe("https:");
      expect(url.username, id).toBe("");
      expect(url.password, id).toBe("");
    }
  });

  it("links the reviewed Codex and Claude versions to their publisher tags", () => {
    expect(releases.codex.source).toBe(`https://github.com/openai/codex/releases/tag/rust-v${releases.codex.version}`);
    expect(releases.claude.source).toBe(`https://github.com/anthropics/claude-code/releases/tag/v${releases.claude.version}`);
  });

  it("pairs the Copilot Chat extension with the manifest from the stable VS Code build", () => {
    expect(releases.vscode.version).toBe("1.150.0");
    expect(releases["copilot-chat"]).toEqual({
      version: "0.78.0",
      source: "https://github.com/microsoft/vscode/blob/c1c08d4bc39acf595a956a93846b9cd257d466af/extensions/copilot/package.json",
    });
  });
});
