import { NextResponse } from "next/server";
import { requestAppShutdown } from "@/lib/appUpdater";

export async function POST() {
  if (!requestAppShutdown()) {
    return NextResponse.json({ success: false, message: "Shutdown unavailable" }, { status: 503 });
  }
  return NextResponse.json({ success: true, message: "Shutdown requested" }, { status: 202 });
}
