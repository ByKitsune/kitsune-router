// Tests for Windows path support in the `find` filter + autodetect
// Windows absolute paths ("C:\Users\me\src\a.js") carry a drive-letter
// separator that the Unix-only colon check used to reject, so no compaction
// happened for Windows `find`-style dumps. See fix(rtk/find).
import { describe, it, expect } from "vitest";
import { autoDetectFilter } from "../../open-sse/rtk/autodetect.js";
import { find } from "../../open-sse/rtk/filters/find.js";
import { grep } from "../../open-sse/rtk/filters/grep.js";

const WIN_PATHS = [
  "C:\\Users\\me\\project\\src\\a.js",
  "C:\\Users\\me\\project\\src\\b.js",
  "C:\\Users\\me\\project\\src\\c.js"
].join("\n");

const UNIX_PATHS = [
  "./src/a.js",
  "./src/b.js",
  "./src/c.js"
].join("\n");

describe("Windows find-path detection", () => {
  it("detects Windows drive-letter paths as `find`", () => {
    expect(autoDetectFilter(WIN_PATHS)).toBe(find);
  });

  it("still detects Unix paths as `find` (no regression)", () => {
    expect(autoDetectFilter(UNIX_PATHS)).toBe(find);
  });

  it("keeps drive letters and content colons in Windows grep results", () => {
    const input = [
      "C:\\Users\\me\\project\\src\\a.js:10:const x = 1",
      "C:\\Users\\me\\project\\src\\a.js:20:const y = 'http://localhost:3000'",
      "D:/project/src/b.js:30:const z = 3",
      "src/c.js:40:module.exports = true",
    ].join("\n");
    expect(autoDetectFilter(input)).toBe(grep);
    expect(grep(input)).toBe([
      "4 matches in 3F:",
      "",
      "[file] C:\\Users\\me\\project\\src\\a.js (2):",
      "    10: const x = 1",
      "    20: const y = 'http://localhost:3000'",
      "",
      "[file] D:/project/src/b.js (1):",
      "    30: const z = 3",
      "",
      "[file] src/c.js (1):",
      "    40: module.exports = true",
      "",
      "",
    ].join("\n"));
  });

  it.each([":42:no filename", "C:\\:42:no filename", "C:\\project\\src\\a.js:none:missing line number"])(
    "leaves malformed grep results intact (%s)",
    (input) => {
      expect(autoDetectFilter(input)).toBeNull();
      expect(grep(input)).toBe(input);
    },
  );
});

describe("Windows find-path grouping", () => {
  it("groups Windows backslash paths and normalizes to forward slashes", () => {
    const out = find(WIN_PATHS);
    expect(out).toContain("3 files in 1 dirs");
    expect(out).toContain("C:/Users/me/project/src/");
    expect(out).toContain("a.js");
    expect(out).toContain("b.js");
    expect(out).toContain("c.js");
    // backslashes must not leak into output
    expect(out).not.toContain("\\");
  });

  it("compresses the dump (output shorter than input)", () => {
    const out = find(WIN_PATHS);
    expect(out.length).toBeLessThan(WIN_PATHS.length);
  });
});
