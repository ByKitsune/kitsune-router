import { NextResponse } from "next/server";
import { hasValidToken, isDashboardTunnelBlocked } from "@/dashboardGuard";
import { getSettings, isApiKeyRequired, updateSettings } from "@/lib/localDb";
import { applyOutboundProxyEnv, validateProxyUrl } from "@/lib/network/outboundProxy";
import { assertNotCloudMetadata } from "@/shared/utils/ssrfGuard.js";

const headers = { "Cache-Control": "no-store" };
const FLAGS = ["requireLogin", "requireApiKey", "tunnelDashboardAccess", "outboundProxyEnabled"];
const PROXY_FIELDS = ["outboundProxyEnabled", "outboundProxyUrl", "outboundNoProxy"];

function response(body, status = 200) {
  return NextResponse.json(body, { status, headers });
}

function parseChanges(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !Object.keys(body).length) return null;
  const changes = {};
  for (const [key, value] of Object.entries(body)) {
    if (FLAGS.includes(key)) {
      if (typeof value !== "boolean") return null;
      changes[key] = value;
    } else if (key === "outboundProxyUrl" || key === "outboundNoProxy") {
      if (typeof value !== "string" || value.length > 4096 || /[\u0000-\u001f\u007f]/.test(value)) return null;
      changes[key] = value.trim();
    } else {
      return null;
    }
  }
  if (changes.outboundProxyUrl) {
    const valid = validateProxyUrl(changes.outboundProxyUrl);
    if (!valid) return null;
    try {
      assertNotCloudMetadata(valid.replace(/^[^:]+:/, "http:"));
    } catch {
      return null;
    }
  }
  return changes;
}

export async function PATCH(request) {
  try {
    if (["cross-site", "same-site"].includes(request.headers.get("sec-fetch-site"))) {
      return response({ error: "Use the dashboard origin to update security settings" }, 403);
    }
    if (!(await hasValidToken(request))) return response({ error: "Sign in to update security settings" }, 401);
    if (isDashboardTunnelBlocked(request, await getSettings())) return response({ error: "Dashboard access via tunnel is disabled" }, 403);
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return response({ error: "JSON request required" }, 415);
    }

    const changes = parseChanges(await request.json().catch(() => null));
    if (!changes) return response({ error: "Invalid security settings" }, 400);
    if (changes.requireApiKey === false && isApiKeyRequired({ requireApiKey: false })) {
      return response({ error: "API keys are required by the server environment" }, 409);
    }

    const settings = await updateSettings(changes);
    if (PROXY_FIELDS.some(key => Object.hasOwn(changes, key))) applyOutboundProxyEnv(settings);
    return response({
      ...Object.fromEntries(Object.keys(changes).map(key => [key, settings[key]])),
      requireApiKeyEffective: isApiKeyRequired(settings),
    });
  } catch {
    return response({ error: "Failed to update security settings" }, 500);
  }
}
