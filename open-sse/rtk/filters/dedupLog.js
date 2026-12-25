// Generic output may be a log, a stack trace or source code. Never discard
// unique lines just because a captured tool result exceeds the summary cap.
import { DEDUP_LINE_MAX } from "../constants.js";

export function dedupLog(input) {
  const lines = input.split("\n");
  const out = [];
  let prev = null;
  let runCount = 0;
  let blankStreak = 0;

  const flushRun = () => {
    if (prev !== null && runCount > 1) {
      out.push(`  ... (${runCount - 1} duplicate lines)`);
    }
  };

  for (const line of lines) {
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
