import { NextResponse } from "next/server";
import { getRequestDetails } from "@/lib/usageDb";
import { normalizeRequestDetailFilter, publicRequestDetail } from "@/lib/db/repos/requestDetailsRepo.js";

/**
 * GET /api/usage/request-details
 * Query parameters: page, pageSize (1-100), requestId, provider, model, connectionId, status, startDate, endDate, nonZero (1 = only rows with any non-zero token count)
 */
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    
    const page = searchParams.get("page") ?? 1;
    const pageSize = searchParams.get("pageSize") ?? 20;
    const provider = searchParams.get("provider");
    const model = searchParams.get("model");
    const connectionId = searchParams.get("connectionId");
    const status = searchParams.get("status");
    const startDate = searchParams.get("startDate");
    const endDate = searchParams.get("endDate");
    
    const filter = {
      page,
      pageSize
    };
    
    if (searchParams.has("requestId")) filter.requestId = searchParams.get("requestId");
    if (provider) filter.provider = provider;
    if (model) filter.model = model;
    if (connectionId) filter.connectionId = connectionId;
    if (status) filter.status = status;
    if (startDate) filter.startDate = startDate;
    if (endDate) filter.endDate = endDate;
    if (searchParams.get("nonZero") === "1") filter.nonZero = true;
    
    const result = await getRequestDetails(normalizeRequestDetailFilter(filter));

    return NextResponse.json({ ...result, details: (result.details || []).map(publicRequestDetail) });
  } catch (error) {
    if (error?.code === "INVALID_REQUEST_DETAIL_FILTER") {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("[API] Failed to get request details:", error);
    return NextResponse.json(
      { error: "Failed to fetch request details" },
      { status: 500 }
    );
  }
}
