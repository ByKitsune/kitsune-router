import { providerPrefixError } from "@/shared/utils/providerNodePrefix";
import { NextResponse } from "next/server";
import { createProviderNode, getProviderNodes } from "@/models";
import { OPENAI_COMPATIBLE_PREFIX, ANTHROPIC_COMPATIBLE_PREFIX, CUSTOM_EMBEDDING_PREFIX } from "@/shared/constants/providers";
import { generateId } from "@/shared/utils";
import { normalizeProviderNodeBaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";

export const dynamic = "force-dynamic";

const NODE_TYPES = {
  "openai-compatible": { idPrefix: OPENAI_COMPATIBLE_PREFIX, base: "https://api.openai.com/v1" },
  "anthropic-compatible": { idPrefix: ANTHROPIC_COMPATIBLE_PREFIX, base: "https://api.anthropic.com/v1", suffix: "/messages" },
  "custom-embedding": { idPrefix: CUSTOM_EMBEDDING_PREFIX, base: "https://api.openai.com/v1", suffix: "/embeddings" },
};

// GET /api/provider-nodes - List all provider nodes
export async function GET() {
  try {
    const nodes = await getProviderNodes();
    return NextResponse.json({ nodes });
  } catch (error) {
    console.log("Error fetching provider nodes:", error);
    return NextResponse.json({ error: "Failed to fetch provider nodes" }, { status: 500 });
  }
}

// POST /api/provider-nodes - Create provider node
export async function POST(request) {
  try {
    const body = await request.json();
    const { name, prefix, apiType, baseUrl, type } = body;

    if (typeof name !== "string" || !name.trim()) {
      return NextResponse.json({ error: "Name is required" }, { status: 400 });
    }

    const issue = providerPrefixError(prefix);
    if (issue) return NextResponse.json({ error: issue.error }, { status: issue.status });

    const nodeType = type || "openai-compatible";
    if (typeof nodeType !== "string" || !Object.hasOwn(NODE_TYPES, nodeType)) {
      return NextResponse.json({ error: "Invalid provider node type" }, { status: 400 });
    }
    const openAICompatible = nodeType === "openai-compatible";
    if (openAICompatible && !["chat", "responses"].includes(apiType)) {
      return NextResponse.json({ error: "Invalid OpenAI compatible API type" }, { status: 400 });
    }

    const defaults = NODE_TYPES[nodeType];
    const normalizedBase = normalizeProviderNodeBaseUrl(baseUrl == null || baseUrl === "" ? defaults.base : baseUrl, defaults.suffix);
    if (!normalizedBase) {
      return NextResponse.json({ error: PROVIDER_NODE_URL_ERROR }, { status: 400 });
    }

    const node = await createProviderNode({
      id: defaults.idPrefix + (openAICompatible ? `${apiType}-` : "") + generateId(),
      type: nodeType,
      prefix: prefix.trim(),
      ...(openAICompatible ? { apiType } : {}),
      baseUrl: normalizedBase,
      name: name.trim(),
    }, { checkPrefix: true });
    return NextResponse.json({ node }, { status: 201 });
  } catch (error) {
    if (error?.code === "PROVIDER_PREFIX_CONFLICT") {
      return NextResponse.json({ error: "This prefix is already in use. Choose another prefix." }, { status: 409 });
    }
    console.log("Error creating provider node:", error);
    return NextResponse.json({ error: "Failed to create provider node" }, { status: 500 });
  }
}
