import { NextResponse } from "next/server";
import { createProviderNode, getProviderNodes } from "@/models";
import { publicNode, readNodeInput } from "./nodeInput.js";

export const dynamic = "force-dynamic";

// GET /api/provider-nodes - List all provider nodes
export async function GET() {
  try {
    const nodes = await getProviderNodes();
    return NextResponse.json({ nodes: nodes.map(publicNode) });
  } catch {
    return NextResponse.json({ error: "Failed to fetch provider nodes" }, { status: 500 });
  }
}

// POST /api/provider-nodes - Create provider node
export async function POST(request) {
  try {
    const { fields, error, status = 400 } = await readNodeInput(request);
    if (error) return NextResponse.json({ error }, { status });
    if (request.signal.aborted) return new Response(null, { status: 499 });
    const node = await createProviderNode(fields, { checkPrefix: true });
    return NextResponse.json({ node: publicNode(node) }, { status: 201 });
  } catch (error) {
    if (error?.code === "PROVIDER_PREFIX_CONFLICT") {
      return NextResponse.json({ error: "This prefix is already in use. Choose another prefix." }, { status: 409 });
    }
    return NextResponse.json({ error: "Failed to create provider node" }, { status: 500 });
  }
}
