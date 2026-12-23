import { NextResponse } from "next/server";
import { getApiKeys, createApiKey } from "@/lib/localDb";
import { getConsistentMachineId } from "@/shared/utils/machineId";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

// GET /api/keys - List API keys
export async function GET() {
  try {
    const keys = await getApiKeys();
    return NextResponse.json({ keys }, { headers });
  } catch {
    return NextResponse.json({ error: "Failed to fetch keys" }, { status: 500, headers });
  }
}

// POST /api/keys - Create new API key
export async function POST(request) {
  try {
    const body = await request.json().catch(() => null);
    const { name, onlyIfEmpty = false } = body || {};
    if (typeof name !== "string" || !name.trim()) {
      return NextResponse.json({ error: "Name is required" }, { status: 400, headers });
    }
    if (typeof onlyIfEmpty !== "boolean") {
      return NextResponse.json({ error: "onlyIfEmpty must be a boolean" }, { status: 400, headers });
    }

    // Always get machineId from server
    const machineId = await getConsistentMachineId();
    const apiKey = await createApiKey(name, machineId, { onlyIfEmpty });
    if (!apiKey) return NextResponse.json({ created: false }, { headers });
    return NextResponse.json(apiKey, { status: 201, headers });
  } catch {
    return NextResponse.json({ error: "Failed to create key" }, { status: 500, headers });
  }
}
