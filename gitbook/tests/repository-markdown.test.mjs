import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path/posix";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
const currentRefs = new Set(["master", "main", `v${version}`]);

// CommonMark accepts an unterminated fence. Count the fences the parser actually
// recognizes so indentation, block quotes and longer fence delimiters work.
const fenceCounts = new WeakMap();
const parser = unified().use(remarkParse).use(remarkGfm).data("fromMarkdownExtensions", [{
  enter: {
    codeFencedFence() {
      const block = this.stack.findLast(node => node.type === "code");
      fenceCounts.set(block, (fenceCounts.get(block) ?? 0) + 1);
    },
  },
}]);

function* htmlDestinations(html) {
  const tags = /<!--[\s\S]*?-->|<[a-z][\w:.-]*\b((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi;
  const attributes = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const tag of html.matchAll(tags)) {
    for (const [, name, doubleQuoted, singleQuoted, unquoted] of (tag[1] ?? "").matchAll(attributes)) {
      if (/^(?:href|src)$/i.test(name)) yield doubleQuoted ?? singleQuoted ?? unquoted ?? "";
    }
  }
}

function destinationPath(file, url) {
  const selfLink = /^(?:https?:)?\/\/github\.com\/ByKitsune\/kitsune-router\/(?:blob|tree)\/([^/?#]+)\/(.*)$/i.exec(url);
  if (selfLink && !currentRefs.has(selfLink[1])) return;
  if (!selfLink && /^(?:[a-z][\w.+-]*:|\/\/)/i.test(url)) return;
  const [pathname] = (selfLink?.[2] ?? url).split(/[?#]/, 1);
  if (!pathname) return;
  // Root-relative URLs in published pages point to the docs app.
  if (!selfLink && file.startsWith("gitbook/content/") && pathname.startsWith("/")) return;
  const relative = decodeURIComponent(pathname);
  const directory = selfLink || pathname.startsWith("/") ? "." : path.dirname(file);
  return path.join(directory, relative).replace(/\/$/, "");
}

function checkDocument(file, source, paths) {
  const issues = [];
  function visit(node) {
    const location = `${file}:${node.position.start.line}`;
    if (fenceCounts.get(node) === 1) issues.push(`${location} unclosed code fence`);
    if (node.type === "table") {
      const columns = node.children[0].children.length;
      for (const row of node.children.slice(1)) {
        if (row.children.slice(columns).some(cell => cell.children.length > 0)) {
          issues.push(`${file}:${row.position.start.line} GFM truncates content after column ${columns}`);
        }
      }
    }
    const urls = node.type === "html" ? htmlDestinations(node.value) : node.url ? [node.url] : [];
    for (const url of urls) {
      try {
        const target = destinationPath(file, url);
        if (target !== undefined && !paths.has(target)) issues.push(`${location} missing destination ${url}`);
      } catch (error) {
        if (!(error instanceof URIError)) throw error;
        issues.push(`${location} invalid URL encoding in ${url}`);
      }
    }
    for (const child of node.children ?? []) visit(child);
  }
  visit(parser.parse(source));
  return issues;
}

test("tracked Markdown links resolve and rendering preserves code fences and table cells", () => {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: repo, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })
    .split("\0").filter(Boolean);
  const paths = new Set([".", ...files]);
  for (const file of files) {
    let directory = path.dirname(file);
    while (!paths.has(directory)) {
      paths.add(directory);
      directory = path.dirname(directory);
    }
  }
  const markdown = files.filter(file => /\.mdx?$/i.test(file));
  assert.ok(markdown.length > 0, "no tracked Markdown files found");
  const issues = markdown.flatMap(file => checkDocument(file, readFileSync(path.join(repo, file), "utf8"), paths));
  assert.equal(issues.length, 0, issues.join("\n"));
});

test("Markdown audit distinguishes discarded content from GFM and CommonMark syntax", () => {
  const source = [
    "> ~~~sh", "> ~~~~~", "", "    ~~~", "",
    "| A | B |", "| - | - |", "| a \\| b | kept | |", "| a | b | lost |", "",
    "<img data-src='ignored.svg' src=logo.svg>", "<!-- <img src='comment.svg'> -->", "",
    "[reference]: missing.md#section", "", "[encoded](file%20name.md)", "", "~~~~", "~~~",
  ].join("\n");
  const paths = new Set(["docs/file name.md"]);
  assert.deepEqual(checkDocument("docs/example.md", source, paths), [
    "docs/example.md:9 GFM truncates content after column 2",
    "docs/example.md:11 missing destination logo.svg",
    "docs/example.md:14 missing destination missing.md#section",
    "docs/example.md:18 unclosed code fence",
  ]);
  const nested = "gitbook/content/en/README.md";
  assert.equal(destinationPath(nested, "/en/setup/#install"), undefined);
  assert.equal(destinationPath(nested, "https://github.com/ByKitsune/kitsune-router/tree/main/docs/?tab=readme"), "docs");
  assert.equal(destinationPath(nested, `https://github.com/ByKitsune/kitsune-router/blob/v${version}/DOCKER.md#usage`), "DOCKER.md");
});
