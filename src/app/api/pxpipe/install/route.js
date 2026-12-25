import { managePxpipe } from "@/lib/pxpipe/service.js";
import { pxpipeResponse } from "../response.js";

export const dynamic = "force-dynamic";
// Include time to verify the library after Bun's five-minute deadline.
export const maxDuration = 330;

export async function POST() {
  return pxpipeResponse(() => managePxpipe("install"));
}
