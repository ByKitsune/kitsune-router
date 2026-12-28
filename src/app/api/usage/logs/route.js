import { NextResponse } from "next/server";
import { getRecentLogs } from "@/lib/usageDb";
import { redactAccountName } from "@/shared/utils/accountRedaction.js";
import { formatLogValue } from "open-sse/utils/logSanitizer.js";

const headers = { "Cache-Control": "private, no-store" };
const separator = " | ";
const count = /^(?:\d{1,16}|-)$/;
const status = /^(?:-|ok|success|aborted|error|failed(?: [45]\d\d)?|[1-5]\d\d(?: OK)?)$/i;

function historyLine(line) {
  // Keep the seven-column contract. Never attribute an ambiguous imported
  // row to an account; the dashboard flags unparseable lines as unavailable.
  if (typeof line !== "string" || line.length > 4096) return "[REDACTED]";
  const fields = line.split(separator, 8);
  if (fields.length !== 7 || !count.test(fields[4]) || !count.test(fields[5])) return "[REDACTED]";
  if (!/^\d\d-\d\d-\d{4} \d\d:\d\d:\d\d$/.test(fields[0])) fields[0] = "-";
  fields[1] = formatLogValue(fields[1], 512);
  fields[2] = formatLogValue(fields[2], 128);
  fields[3] = redactAccountName(formatLogValue(fields[3], 256));
  if (!status.test(fields[6])) fields[6] = "[REDACTED]";
  return fields.join(separator);
}

export async function GET() {
  try {
    const logs = await getRecentLogs(200);
    return NextResponse.json(logs.map(historyLine), { headers });
  } catch {
    console.error("[usage] Could not retrieve request history");
    return NextResponse.json({ error: "Failed to fetch logs" }, { status: 500, headers });
  }
}
