import { NextResponse } from "next/server";
import { configError } from "@/lib/cliTools/configFiles.js";
import { listHermesProfiles } from "../hermes-settings/profiles.js";

export async function GET() {
  try {
    return NextResponse.json({ profiles: await listHermesProfiles() }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return configError(error, "Failed to list Hermes profiles");
  }
}
