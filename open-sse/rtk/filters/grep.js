// Port of RTK's grep_wrapper, including Windows drive paths from v1.3.0 (75d1249).
import { GREP_PER_FILE_MAX } from "../constants.js";

export function parseGrepLine(line) {
  const hasDrive = /^[A-Za-z]:[\\/]/.test(line);
  const first = line.indexOf(":", hasDrive ? 2 : 0);
  if (first <= (hasDrive ? 3 : 0)) return null;
  const second = line.indexOf(":", first + 1);
  if (second === -1) return null;
  const lineNumber = line.slice(first + 1, second);
  if (!/^\d+$/.test(lineNumber)) return null;
  return [line.slice(0, first), lineNumber, line.slice(second + 1)];
}

export function grep(input) {
  const byFile = new Map();
  let total = 0;

  for (const line of input.split("\n")) {
    const match = parseGrepLine(line);
    if (!match) continue;
    const [file, lineNumber, content] = match;
    total++;
    if (!byFile.has(file)) byFile.set(file, []);
    byFile.get(file).push([lineNumber, content]);
  }

  if (total === 0) return input;

  // Rust: files.sort_by_key(|(f, _)| *f)
  const files = Array.from(byFile.keys()).sort();
  let out = `${total} matches in ${files.length}F:\n\n`;

  for (const file of files) {
    const matches = byFile.get(file);
    out += `[file] ${file} (${matches.length}):\n`;
    const show = matches.slice(0, GREP_PER_FILE_MAX);
    for (const [lineNum, content] of show) {
      // Rust: format!("  {:>4}: {}", line_num, content.trim())
      out += `  ${lineNum.padStart(4)}: ${content.trim()}\n`;
    }
    if (matches.length > GREP_PER_FILE_MAX) {
      out += `  +${matches.length - GREP_PER_FILE_MAX}\n`;
    }
    out += "\n";
  }

  return out;
}

grep.filterName = "grep";
