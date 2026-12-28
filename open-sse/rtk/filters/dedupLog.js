// Generic output may be a log, a stack trace or source code. Never discard
// unique lines just because a captured tool result exceeds the summary cap.
import { DEDUP_LINE_MAX } from "../constants.js";

export function dedupLog(input) {
  const out = [];
  let prev = null;
  let runCount = 0;
  let blankStreak = 0;

  const flushRun = () => {
    if (prev !== null && runCount > 1) {
      out.push(`  ... (${runCount - 1} duplicate lines)`);
    }
  };

  // A multi-megabyte log can contain millions of short lines. Stop at the
  // output cap without allocating an array of every line in the request.
  let offset = 0;
  while (offset <= input.length) {
    const end = input.indexOf("\n", offset);
    const line = end < 0 ? input.slice(offset) : input.slice(offset, end);
    offset = end < 0 ? input.length + 1 : end + 1;
    if (line.trim() === "") {
      flushRun();
      if (blankStreak < 1) out.push(line);
      blankStreak += 1;
      prev = null;
      runCount = 0;
      continue;
    }
    blankStreak = 0;
    if (line === prev) {
      runCount += 1;
      continue;
    }
    flushRun();
    out.push(line);
    prev = line;
    runCount = 1;
    if (out.length > DEDUP_LINE_MAX) return input;
  }
  flushRun();
  return out.join("\n");
}

dedupLog.filterName = "dedup-log";
