import { NextResponse } from "next/server";
import { publicFailure } from "@/lib/pxpipe/errors.js";

const headers = { "Cache-Control": "private, no-store" };

export async function pxpipeResponse(operation) {
  try {
    return NextResponse.json(await operation(), { headers });
  } catch (error) {
    const failure = publicFailure(error);
    const status = failure.code === "NOT_INSTALLED" || failure.code === "CHANGED" ? 409
      : failure.code === "CHECK_TIMEOUT" || failure.code === "INSTALL_TIMEOUT" ? 504 : 500;
    return NextResponse.json({ ...failure, healthy: false, checks: [] }, { status, headers });
  }
}

export function activityLimit(request) {
  const value = new URL(request.url).searchParams.get("limit");
  return value && /^[1-9]\d{0,8}$/.test(value) ? Number(value) : 100;
}
