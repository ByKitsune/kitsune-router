import { runHealthCheck } from "@/lib/pxpipe/loader.js";
import { getLastHealth } from "@/lib/pxpipe/service.js";
import { pxpipeResponse } from "../response.js";

export const dynamic = "force-dynamic";

export async function POST() {
  return pxpipeResponse(runHealthCheck);
}

export async function GET() {
  return pxpipeResponse(getLastHealth);
}
