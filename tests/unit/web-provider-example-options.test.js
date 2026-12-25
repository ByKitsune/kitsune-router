import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import * as providers from "@/shared/constants/providers.js";
import * as schema from "open-sse/translator/schema/index.js";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard.js";
import * as exampleRequest from "@/app/(dashboard)/dashboard/media-providers/exampleRequest.js";

// Render the real card and request preview without running its network effects.
const require = createRequire(import.meta.url);
const babel = require("next/dist/compiled/babel/core");
function load(name) {
  const url = new URL(`../../src/app/(dashboard)/dashboard/media-providers/[kind]/[id]/components/${name}.js`, import.meta.url);
  const { code } = babel.transformSync(readFileSync(url, "utf8"), {
    filename: url.pathname, babelrc: false, configFile: false,
    presets: [[require("next/dist/compiled/babel/preset-react"), { runtime: "automatic" }]],
    plugins: [require("next/dist/compiled/babel/plugin-transform-modules-commonjs")],
  });
  const exports = {};
  vm.runInNewContext(code, { exports, require(id) {
    if (id === "@/shared/components") return { Card: ({ children }) => children };
    if (id === "@/shared/constants/providers") return providers;
    if (id === "open-sse/translator/schema/index.js") return schema;
    if (id === "@/shared/hooks/useCopyToClipboard") return { useCopyToClipboard };
    if (id === "./exampleShared") return load("exampleShared");
    if (id === "../../../exampleRequest") return exampleRequest;
    return require(id);
  } });
  return exports;
}
const { GenericExampleCard } = load("GenericExampleCard");

describe("media provider example requests", () => {
  it.each([
    ["webSearch", "xquik", "search_type", "x", ["x"]],
    ["webSearch", "tavily", "search_type", "web", ["web", "news", "finance"]],
    ["webSearch", "gemini", "search_type", "web", ["web"]],
    ["webFetch", "tavily", "format", "markdown", ["markdown", "text"]],
    ["webFetch", "jina-reader", "format", "markdown", ["markdown", "text", "html"]],
    ["webFetch", "firecrawl", "format", "markdown", ["markdown", "html"]],
    ["webFetch", "ollama", "format", "markdown", ["markdown"]],
  ])("offers only supported %s options for %s and submits a matching default", (kind, providerId, field, value, allowed) => {
    const html = renderToStaticMarkup(createElement(GenericExampleCard, { kind, providerId }));
    const select = [...html.matchAll(/<select\b[^>]*>([\s\S]*?)<\/select>/g)].find(([, choices]) => choices.includes(`value="${value}"`));
    expect([...select[1].matchAll(/<option value="([^"]+)"/g)].map(match => match[1])).toEqual(allowed);
    expect(html.replaceAll("&quot;", '"')).toContain(`"${field}":"${value}"`);
    expect(html).toContain("Authorization: Bearer YOUR_KEY");
  });
});
