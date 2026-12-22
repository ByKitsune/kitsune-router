import { providerPrefixError } from "@/shared/utils/providerNodePrefix";
import { NextResponse } from "next/server";
import { deleteProviderNode, getProviderNodeById, updateProviderNode } from "@/models";
import { invalidateDeclaredModelCaps } from "open-sse/providers/declaredCaps.js";
import { normalizeProviderNodeBaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";

// PUT /api/provider-nodes/[id] - Update provider node
export async function PUT(request, { params }) {
  try {
    const { id } = await params;
    const body = await request.json();
    const { name, prefix, apiType, baseUrl } = body;
    const node = await getProviderNodeById(id);

    if (!node) {
      return NextResponse.json({ error: "Provider node not found" }, { status: 404 });
    }

    if (typeof name !== "string" || !name.trim()) {
      return NextResponse.json({ error: "Name is required" }, { status: 400 });
    }

    const issue = providerPrefixError(prefix);
    if (issue) return NextResponse.json({ error: issue.error }, { status: issue.status });

    // Only validate apiType for OpenAI Compatible nodes
    if (node.type === "openai-compatible" && (!apiType || !["chat", "responses"].includes(apiType))) {
      return NextResponse.json({ error: "Invalid OpenAI compatible API type" }, { status: 400 });
    }

    const suffix = { "anthropic-compatible": "/messages", "custom-embedding": "/embeddings" }[node.type];
    const sanitizedBaseUrl = normalizeProviderNodeBaseUrl(baseUrl, suffix);
    if (!sanitizedBaseUrl) {
      return NextResponse.json({ error: PROVIDER_NODE_URL_ERROR }, { status: 400 });
    }

    const updates = {
      name: name.trim(),
      prefix: prefix.trim(),
      baseUrl: sanitizedBaseUrl,
    };

    if (node.type === "openai-compatible") {
      updates.apiType = apiType;
    }

    const updated = await updateProviderNode(id, updates);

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
