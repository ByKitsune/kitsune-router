import { NextResponse } from "next/server";
import { deleteProviderNode, getProviderNodeById, updateProviderNode } from "@/models";
import { invalidateDeclaredModelCaps } from "open-sse/providers/declaredCaps.js";
import { readNodeInput } from "../nodeInput.js";

export function PUT(request, context) {
  return updateNode(request, context, false);
}

export function PATCH(request, context) {
  return updateNode(request, context, true);
}

async function updateNode(request, { params }, partial) {
  try {
    const { id } = await params;
    const node = await getProviderNodeById(id);

    if (!node) {
      return NextResponse.json({ error: "Provider node not found" }, { status: 404 });
    }

    const { fields, error, status = 400 } = await readNodeInput(request, node, partial);
    if (error) return NextResponse.json({ error }, { status });
    const updated = await updateProviderNode(id, fields);
    if (!updated) return NextResponse.json({ error: "Provider node not found" }, { status: 404 });
    return NextResponse.json({ node: updated });
  } catch (error) {
    if (error?.code === "PROVIDER_PREFIX_CONFLICT") {
      return NextResponse.json({ error: "This prefix is already in use. Choose another prefix." }, { status: 409 });
    }
    console.log("Error updating provider node:", error);
    return NextResponse.json({ error: "Failed to update provider node" }, { status: 500 });
  }
}

// DELETE /api/provider-nodes/[id] - Delete provider node and its connections
export async function DELETE(request, { params }) {
  try {
    const { id } = await params;
    const node = await deleteProviderNode(id);

    if (!node) {
      return NextResponse.json({ error: "Provider node not found" }, { status: 404 });
    }

    invalidateDeclaredModelCaps();

    return NextResponse.json({ success: true });
  } catch (error) {
    console.log("Error deleting provider node:", error);
    return NextResponse.json({ error: "Failed to delete provider node" }, { status: 500 });
  }
}
