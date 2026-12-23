import { supportsQuotaCaps, validQuotaCaps } from "@/shared/utils/quotaCaps.js";
import { NextResponse } from "next/server";
import { moveProviderConnection } from "@/lib/db/repos/connectionsRepo.js";
import {
  getProviderConnectionById,
  getProxyPoolById,
  updateProviderConnection,
  deleteProviderConnection,
} from "@/models";
import { sanitizeProviderResponse, mergeProviderSpecificData, sanitizeProxyUrl, INVALID_PROXY_URL_DISPLAY } from "@/shared/utils/sanitizeProviderResponse";
import { claudeAccessDetails, savedClaudeAccessRestriction } from "open-sse/services/claudeAccountPolicy.js";

function normalizeProxyConfig(body = {}, existing = {}) {
  const hasAnyProxyField =
    Object.prototype.hasOwnProperty.call(body, "connectionProxyEnabled") ||
    Object.prototype.hasOwnProperty.call(body, "connectionProxyUrl") ||
    Object.prototype.hasOwnProperty.call(body, "connectionNoProxy");

  if (!hasAnyProxyField) return { hasAnyProxyField: false };

  const enabled = Object.hasOwn(body, "connectionProxyEnabled") ? body.connectionProxyEnabled === true : existing.connectionProxyEnabled === true;
  const rawUrl = Object.hasOwn(body, "connectionProxyUrl") ? body.connectionProxyUrl : existing.connectionProxyUrl;
  const rawNoProxy = Object.hasOwn(body, "connectionNoProxy") ? body.connectionNoProxy : existing.connectionNoProxy;
  const url = typeof rawUrl === "string" ? rawUrl.trim() : "";
  const noProxy = typeof rawNoProxy === "string" ? rawNoProxy.trim() : "";

  if (enabled && !url) {
    return {
      hasAnyProxyField: true,
      error: "Connection proxy URL is required when connection proxy is enabled",
    };
  }

  return {
    hasAnyProxyField: true,
    connectionProxyEnabled: enabled,
    connectionProxyUrl: url,
    connectionNoProxy: noProxy,
  };
}

async function normalizeProxyPoolUpdate(proxyPoolIdInput) {
  if (proxyPoolIdInput === undefined) {
    return { hasProxyPoolField: false, proxyPoolId: null };
  }

  if (proxyPoolIdInput === null || proxyPoolIdInput === "" || proxyPoolIdInput === "__none__") {
    return { hasProxyPoolField: true, proxyPoolId: null };
  }

  const proxyPoolId = String(proxyPoolIdInput).trim();
  if (!proxyPoolId) {
    return { hasProxyPoolField: true, proxyPoolId: null };
  }

  const proxyPool = await getProxyPoolById(proxyPoolId);
  if (!proxyPool) {
    return { hasProxyPoolField: true, error: "Proxy pool not found" };
  }

  return { hasProxyPoolField: true, proxyPoolId };
}

function shouldMergeProviderSpecificData(existing, incoming, hasLegacyProxy, hasProxyPoolField) {
  return existing !== undefined || incoming !== undefined || hasLegacyProxy || hasProxyPoolField;
}

// GET /api/providers/[id] - Get single connection
export async function GET(request, { params }) {
  try {
    const { id } = await params;
    const connection = await getProviderConnectionById(id);

    if (!connection) {
      return NextResponse.json({ error: "Connection not found" }, { status: 404 });
    }

    const result = sanitizeProviderResponse(connection);

    return NextResponse.json({ connection: result });
  } catch (error) {
    console.log("Error fetching connection:", error);
    return NextResponse.json({ error: "Failed to fetch connection" }, { status: 500 });
  }
}

// PUT /api/providers/[id] - Update connection
export async function PUT(request, { params }) {
  try {
    const { id } = await params;
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Invalid connection update" }, { status: 400 });
    }
    if (Object.hasOwn(body, "move")) {
      const { move } = body;
      if (Object.keys(body).length !== 1 || !move || typeof move !== "object" || Array.isArray(move)
        || Object.keys(move).length !== 3 || !["up", "down"].includes(move.direction)
        || typeof move.provider !== "string" || !move.provider.trim()
        || typeof move.neighborId !== "string" || !move.neighborId.trim() || move.neighborId === id) {
        return NextResponse.json({ error: "Invalid connection move" }, { status: 400 });
      }
      const result = await moveProviderConnection(id, move);
      if (!result) return NextResponse.json({ error: "Connection not found" }, { status: 404 });
      if (result.stale) {
        return NextResponse.json({ error: "Connection order changed", code: "STALE_CONNECTION_ORDER" }, { status: 409 });
      }
      return NextResponse.json(result);
    }

    const {
      name,
      priority,
      globalPriority,
      defaultModel,
      isActive,
      apiKey,
      testStatus,
      lastError,
      lastErrorAt,
      providerSpecificData
    } = body;

    const existing = await getProviderConnectionById(id);
    if (!existing) {
      return NextResponse.json({ error: "Connection not found" }, { status: 404 });
    }

    const proxyConfig = normalizeProxyConfig(body, existing.providerSpecificData || {});
    const restriction = savedClaudeAccessRestriction(existing);
    if (isActive === true && restriction) {
      return NextResponse.json({ error: claudeAccessDetails(restriction).message, code: restriction }, { status: 409 });
    }
    if (proxyConfig.error) {
      return NextResponse.json({ error: proxyConfig.error }, { status: 400 });
    }

    const proxyPoolResult = await normalizeProxyPoolUpdate(body.proxyPoolId);
    if (proxyPoolResult.error) {
      return NextResponse.json({ error: proxyPoolResult.error }, { status: 400 });
    }

    const updateData = {};
    if (name !== undefined) updateData.name = name;
    if (Object.hasOwn(body, "quotaCaps")) {
      if (!supportsQuotaCaps(existing.provider) || !validQuotaCaps(body.quotaCaps)) {
        return NextResponse.json({ error: "Invalid quota caps" }, { status: 400 });
      }
      updateData.quotaCaps = body.quotaCaps;
    }
    if (priority !== undefined) updateData.priority = priority;
    if (globalPriority !== undefined) updateData.globalPriority = globalPriority;
    if (defaultModel !== undefined) updateData.defaultModel = defaultModel;
    if (isActive !== undefined) updateData.isActive = isActive;
    if (apiKey && existing.authType === "apikey") updateData.apiKey = apiKey;
    if (testStatus !== undefined) updateData.testStatus = testStatus;
    if (lastError !== undefined) updateData.lastError = lastError;
    if (lastErrorAt !== undefined) updateData.lastErrorAt = lastErrorAt;

    if (
      shouldMergeProviderSpecificData(
        existing.providerSpecificData,
        providerSpecificData,
        proxyConfig.hasAnyProxyField || body.clearConnectionProxyCredentials === true,
        proxyPoolResult.hasProxyPoolField
      )
    ) {
      updateData.providerSpecificData = mergeProviderSpecificData(existing.providerSpecificData || {}, providerSpecificData || {});

      if (proxyConfig.hasAnyProxyField) {
        updateData.providerSpecificData.connectionProxyEnabled = proxyConfig.connectionProxyEnabled;
        updateData.providerSpecificData.connectionProxyUrl = mergeProviderSpecificData(
          existing.providerSpecificData?.connectionProxyUrl, proxyConfig.connectionProxyUrl, "connectionProxyUrl"
        );
        updateData.providerSpecificData.connectionNoProxy = proxyConfig.connectionNoProxy;
      }

      if (body.clearConnectionProxyCredentials === true) {
        // A public URL echo preserves credentials. Clearing is therefore an
        // explicit operation, not an accidental consequence of metadata edits.
        const clearedUrl = sanitizeProxyUrl(updateData.providerSpecificData.connectionProxyUrl);
        if (clearedUrl === INVALID_PROXY_URL_DISPLAY) {
          return NextResponse.json({ error: "Cannot clear credentials from an invalid proxy URL; replace or clear the URL explicitly." }, { status: 400 });
        }
        updateData.providerSpecificData.connectionProxyUrl = clearedUrl;
      }

      if (proxyPoolResult.hasProxyPoolField) {
        if (proxyPoolResult.proxyPoolId === null) {
          delete updateData.providerSpecificData.proxyPoolId;
        } else {
          updateData.providerSpecificData.proxyPoolId = proxyPoolResult.proxyPoolId;
        }
      }
    }

    const updated = await updateProviderConnection(id, updateData);

    const result = sanitizeProviderResponse(updated);

    return NextResponse.json({ connection: result });
  } catch (error) {
    console.log("Error updating connection:", error);
    return NextResponse.json({ error: "Failed to update connection" }, { status: 500 });
  }
}

// DELETE /api/providers/[id] - Delete connection
export async function DELETE(request, { params }) {
  try {
    const { id } = await params;

    const deleted = await deleteProviderConnection(id);
    if (!deleted) {
      return NextResponse.json({ error: "Connection not found" }, { status: 404 });
    }

    return NextResponse.json({ message: "Connection deleted successfully" });
  } catch (error) {
    console.log("Error deleting connection:", error);
    return NextResponse.json({ error: "Failed to delete connection" }, { status: 500 });
  }
}
