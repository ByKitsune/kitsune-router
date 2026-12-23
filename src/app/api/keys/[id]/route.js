import { NextResponse } from "next/server";
import { deleteApiKey, getApiKeyById, updateApiKey } from "@/lib/db/index.js";

const json = (body, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

// GET /api/keys/[id] - Get single key
export async function GET(request, { params }) {
  try {
    const { id } = await params;
    const key = await getApiKeyById(id);
    return key ? json({ key }) : json({ error: "Key not found" }, 404);
  } catch {
    return json({ error: "Failed to fetch key" }, 500);
  }
}

// PUT /api/keys/[id] - Update key
export async function PUT(request, { params }) {
  try {
    const { id } = await params;
    const body = await request.json().catch(() => null);
    if (typeof body?.isActive !== "boolean") return json({ error: "isActive must be a boolean" }, 400);
    const key = await updateApiKey(id, { isActive: body.isActive });
    return key ? json({ key }) : json({ error: "Key not found" }, 404);
  } catch {
    return json({ error: "Failed to update key" }, 500);
  }
}

// DELETE /api/keys/[id] - Delete API key
export async function DELETE(request, { params }) {
  try {
    const { id } = await params;

    const deleted = await deleteApiKey(id);
    return deleted ? json({ message: "Key deleted successfully" }) : json({ error: "Key not found" }, 404);
  } catch {
    return json({ error: "Failed to delete key" }, 500);
  }
}
