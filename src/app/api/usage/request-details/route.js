import { NextResponse } from "next/server";
import { getRequestDetails } from "@/lib/usageDb";
import { normalizeRequestDetailFilter, publicRequestDetail } from "@/lib/db/repos/requestDetailsRepo.js";

const FILTERS = new Set(["page", "pageSize", "requestId", "provider", "model", "connectionId", "status", "httpStatus", "minLatencyMs", "startDate", "endDate", "nonZero", "totals"]);
const headers = { "Cache-Control": "private, no-store" };

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const filter = { pageSize: 20, metadataOnly: true };
    for (const [name, value] of searchParams) {
      if (!FILTERS.has(name) || searchParams.getAll(name).length !== 1) {
        return NextResponse.json({ error: "Invalid request detail filter" }, { status: 400, headers });
      }
      filter[name] = value;
    }
    const result = await getRequestDetails(normalizeRequestDetailFilter(filter));
    return NextResponse.json({ ...result, details: result.details.map(publicRequestDetail) }, { headers });
  } catch (error) {
    if (error?.code === "INVALID_REQUEST_DETAIL_FILTER") {
      return NextResponse.json({ error: error.message }, { status: 400, headers });
    }
    console.error("[API] Failed to get request details");
    return NextResponse.json(
      { error: "Failed to fetch request details" },
      { status: 500, headers }
    );
  }
}
