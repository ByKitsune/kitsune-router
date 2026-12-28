// TOML filter engine tests — parity verified against upstream's stable
// [[tests]] vectors from rtk-ai/rtk v1.2.1 src/filters/*.toml.
import { afterEach, describe, it, expect, vi } from "vitest";
import { readFileSync, readdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseFilterToml, applyTomlFilter, loadTomlFilters } from "../../open-sse/rtk/tomlEngine.js";
import { autoDetectFilter } from "../../open-sse/rtk/autodetect.js";
import { compressMessages } from "../../open-sse/rtk/index.js";

const BUILTIN_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../open-sse/rtk/custom-filters");

function builtinTomls() {
  return readdirSync(BUILTIN_DIR)
    .filter((f) => f.endsWith(".toml"))
    .map((f) => ({ file: f, text: readFileSync(join(BUILTIN_DIR, f), "utf8") }));
}

describe("RTK v1.2.1 TOML pipeline parity", () => {
  it("applies replace before match_output and honors unless", () => {
    const { filters } = parseFilterToml(`
[filters.demo]
match_command = "^demo"
replace = [{ pattern = "done", replacement = "complete" }]
match_output = [{ pattern = "complete", message = "ok", unless = "error" }]
`);
    const def = filters.get("demo");
    expect(applyTomlFilter(def, "done")).toBe("ok");
    expect(applyTomlFilter(def, "done\nerror: failed")).toContain("complete");
  });

  it("supports stable head/tail omission markers", () => {
    const { filters } = parseFilterToml(`
[filters.demo]
match_command = "^demo"
head_lines = 1
tail_lines = 1
`);
    expect(applyTomlFilter(filters.get("demo"), "one\ntwo\nthree")).toBe(
      "one\n... (1 lines omitted)\nthree",
    );
  });
});

describe("TOML subset parser", () => {
  it("parses every bundled filter without error", () => {
    for (const { file, text } of builtinTomls()) {
      const { filters } = parseFilterToml(text);
      expect(filters.size, file).toBeGreaterThan(0);
    }
  });

  it("parses multi-line arrays and inline tables", () => {
    const { filters } = parseFilterToml(`
[filters.demo]
match_command = "^demo\\\\b"
strip_lines_matching = [
  "^\\\\s*$",
  "^noise",
]
match_output = [
  { pattern = "already installed", message = "ok" },
]
max_lines = 7
`);
    const def = filters.get("demo");
    expect(def.strip_lines_matching).toHaveLength(2);
    expect(def.match_output).toEqual([{ pattern: "already installed", message: "ok" }]);
    expect(def.max_lines).toBe(7);
  });
});

describe("applyTomlFilter — upstream parity vectors", () => {
  // Run every [[tests.*]] vector shipped in the bundled TOMLs.
  for (const { file, text } of builtinTomls()) {
    const parsed = parseFilterToml(text);
    for (const def of parsed.filters.values()) {
      const vectors = parsed.tests.filter((t) => t.table === Object.keys(parsed.filters)[0] || true);
      for (const t of vectors) {
        if (!t.input && t.input !== "") continue;
        it(`${file} :: ${t.name ?? t.table}`, () => {
          const out = applyTomlFilter(def, t.input);
          if (typeof t.expected === "string") {
            expect(out.replace(/\r\n/g, "\n").trim()).toBe(t.expected.replace(/\r\n/g, "\n").trim());
          }
        });
      }
      break; // one def per file in our starter pack
    }
  }
});

describe("loader + autodetect routing", () => {
  it("loadTomlFilters picks up the bundled pack", () => {
    const defs = loadTomlFilters();
    const names = defs.map((d) => d.__source);
    for (const expected of ["make.toml", "terraform-plan.toml", "ps.toml"]) {
      expect(names.some((n) => n.endsWith(expected))).toBe(true);
    }
  });

  it("autodetect routes make output through the TOML filter", async () => {
    // Force a fresh module graph so the loader cache doesn't mask anything.
    const mod = await import("../../open-sse/rtk/autodetect.js?probe=1");
    const input = [
      "make[1]: Entering directory '/home/user'",
      "gcc -O2 foo.c",
      "make[1]: Leaving directory '/home/user'",
    ].join("\n");
    const fn = mod.autoDetectFilter(input);
    expect(fn).toBeTypeOf("function");
    const out = fn(input);
    expect(out).toBe("gcc -O2 foo.c");
  });

  it("keeps the recipe summary and nested make errors at the end of a long tool result", () => {
    const input = [
      "make[1]: Entering directory '/project'",
      ...Array.from({ length: 70 }, (_, index) => "cc -O2 -c file-" + index + ".c"),
      "FAILED test_lookup - KeyError: missing",
      "1 failed, 69 passed",
      "make[1]: *** [Makefile:7: test] Error 1",
      "make[1]: Leaving directory '/project'",
      "make: *** [Makefile:3: all] Error 2",
    ].join("\n");
    const filter = autoDetectFilter(input);
    expect(filter).toBeTypeOf("function");
    const output = filter(input);
    expect(output).toBe([
      "... (24 lines omitted)",
      ...Array.from({ length: 46 }, (_, index) => "cc -O2 -c file-" + (index + 24) + ".c"),
      "FAILED test_lookup - KeyError: missing",
      "1 failed, 69 passed",
      "make[1]: *** [Makefile:7: test] Error 1",
      "make: *** [Makefile:3: all] Error 2",
    ].join("\n"));
  });
});

describe("user filter dir is honored", () => {
  let tmp;
  afterEach(() => {
    vi.unstubAllEnvs();
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });

  it("does not let an incomplete filter claim every output and detects same-timestamp replacements", () => {
    tmp = mkdtempSync(join(tmpdir(), "rtk-filters-"));
    vi.stubEnv("RTK_FILTERS_DIR", tmp);
    const filename = join(tmp, "command.toml");
    const config = marker => `[filters.mine]\nmatch_command = "^mytool:"\nstrip_lines_matching = ["^${marker}"]\n`;
    const timestamp = new Date("2026-03-01T12:00:00Z");
    const text = ["mytool: results", "first".repeat(150), "later".repeat(150)].join("\n");
    const compact = () => {
      const body = { messages: [{ role: "tool", content: text }] };
      compressMessages(body, true);
      return body.messages[0].content;
    };
    writeFileSync(filename, '[filters.broken]\nstrip_lines_matching = ["^first"]\n');
    expect(compact()).toBe(text);
    writeFileSync(filename, config("first"));
    utimesSync(filename, timestamp, timestamp);
    expect(compact()).toBe(`mytool: results\n${"later".repeat(150)}`);
    const next = join(tmp, "new");
    writeFileSync(next, config("later"));
    utimesSync(next, timestamp, timestamp);
    renameSync(next, filename);
    expect(compact()).toBe(`mytool: results\n${"first".repeat(150)}`);
  });

  it("loads a custom TOML from RTK_FILTERS_DIR", () => {
    tmp = mkdtempSync(join(tmpdir(), "rtk-filters-"));
    writeFileSync(join(tmp, "mytool.toml"), `
[filters.mytool]
description = "test fixture"
match_command = "^mytool:"
strip_lines_matching = ["^chatter"]
on_empty = "mytool: nothing"
`);
    vi.stubEnv("RTK_FILTERS_DIR", tmp);
    const defs = loadTomlFilters();
    const mine = defs.find((d) => d.__source.endsWith("mytool.toml"));
    expect(mine).toBeDefined();

    const out = applyTomlFilter(mine, "chatter line\nchatter line\n");
    expect(out).toBe("mytool: nothing");
  });
});
