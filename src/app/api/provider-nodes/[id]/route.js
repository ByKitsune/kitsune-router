import { NextResponse } from "next/server";
import { deleteProviderNode, getProviderNodeById, updateProviderNode } from "@/models";
import { invalidateDeclaredModelCaps } from "open-sse/providers/declaredCaps.js";
import { publicNode, readNodeInput } from "../nodeInput.js";

export function PUT(request, context) {
  return updateNode(request, context, false);
}

export function PATCH(request, context) {
  return updateNode(request, context, true);
}

function staleNode() {
  return NextResponse.json({ error: "Provider node changed. Reload before saving.", code: "STALE_PROVIDER_NODE" }, { status: 409 });
}

async function updateNode(request, { params }, partial) {
  try {
    const { id } = await params;
    const snapshot = {};
    const node = await getProviderNodeById(id, snapshot);

    if (!node) {
      return NextResponse.json({ error: "Provider node not found" }, { status: 404 });
    }

    const { fields, updatedAt, error, status = 400 } = await readNodeInput(request, node, partial);
    if (request.signal.aborted) return new Response(null, { status: 499 });
    if (error) return NextResponse.json({ error }, { status });
    const updated = await updateProviderNode(id, fields, { ...snapshot, expected: node, updatedAt });
    if (!updated) return NextResponse.json({ error: "Provider node not found" }, { status: 404 });
    return NextResponse.json({ node: publicNode(updated) });
  } catch (error) {
    if (error?.code === "PROVIDER_PREFIX_CONFLICT") {
      return NextResponse.json({ error: "This prefix is already in use. Choose another prefix." }, { status: 409 });
    }
    if (error?.code === "STALE_PROVIDER_NODE") return staleNode();
    if (error?.code === "PROVIDER_MODEL_CONFLICT") {
      return NextResponse.json({ error: "Conflicting model declarations under this node and its prefix. Resolve them before renaming." }, { status: 409 });
    }
    return NextResponse.json({ error: "Failed to update provider node" }, { status: 500 });
  }
}

// DELETE /api/provider-nodes/[id] - Delete provider node and its connections
export async function DELETE(request, { params }) {
  try {
    const { id } = await params;
    const versions = new URL(request.url).searchParams.getAll("updatedAt");
    if (versions.length > 1 || (versions.length && !versions[0].trim())) {
      return NextResponse.json({ error: "Invalid provider node version" }, { status: 400 });
    }
    const snapshot = {};
    const expected = await getProviderNodeById(id, snapshot);
    if (request.signal.aborted) return new Response(null, { status: 499 });
    const node = expected && await deleteProviderNode(id, { ...snapshot, expected, updatedAt: versions[0] });

    if (!node) {
      return NextResponse.json({ error: "Provider node not found" }, { status: 404 });
    }

    invalidateDeclaredModelCaps();

    return NextResponse.json({ success: true });
  } catch (error) {
    if (error?.code === "STALE_PROVIDER_NODE") return staleNode();
    return NextResponse.json({ error: "Failed to delete provider node" }, { status: 500 });
  }
}
