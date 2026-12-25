import { managePxpipe } from "@/lib/pxpipe/service.js";
import { pxpipeResponse } from "../response.js";

export const dynamic = "force-dynamic";

export async function POST() {
  return pxpipeResponse(() => managePxpipe("restart"));
}
