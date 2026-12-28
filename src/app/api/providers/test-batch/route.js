import { NextResponse } from "next/server";
import { getProviderConnections } from "@/models";
import {
  FREE_PROVIDERS, FREE_TIER_PROVIDERS, OAUTH_PROVIDERS, APIKEY_PROVIDERS,
  isOpenAICompatibleProvider, isAnthropicCompatibleProvider,
} from "@/shared/constants/providers";
import { hasValidCliToken, isAuthenticated } from "@/dashboardGuard";
import { timedOut } from "@/lib/network/probeResponse.js";
import { testSingleConnection } from "../[id]/test/testUtils.js";
import { probeSummary, runProbeBatch } from "../[id]/test/probeBatch.js";
import { readRequestJson, RequestBodyError } from "@/shared/utils/requestJson.js";

const MODES = new Set(["provider", "oauth", "free", "apikey", "compatible", "all"]);

// Dashboard cards are grouped by registry category. A dual-auth provider can
// store an API key in a free-tier or OAuth card without changing categories.
function group({ provider, authType }) {
  if (isOpenAICompatibleProvider(provider) || isAnthropicCompatibleProvider(provider)) return "compatible";
  if (Object.hasOwn(FREE_PROVIDERS, provider) || Object.hasOwn(FREE_TIER_PROVIDERS, provider)) return "free";
  if (Object.hasOwn(OAUTH_PROVIDERS, provider)) return "oauth";
  if (Object.hasOwn(APIKEY_PROVIDERS, provider)) return "apikey";
  return authType === "api_key" ? "apikey" : authType || "apikey";
}

function row(connection, result) {
  return {
    provider: connection.provider,
    connectionId: connection.id,
    connectionName: connection.name || connection.email || connection.provider,
    authType: connection.authType || group(connection),
    valid: result.valid === true,
    latencyMs: result.latencyMs ?? 0,
    error: result.error || null,
    diagnosis: result.diagnosis || null,
    statusCode: result.statusCode ?? null,
    ...(result.code && { code: result.code }),
    ...((result.inconclusive || (result.valid && (result.error || result.code))) && { inconclusive: true }),
    ...(result.skipped && { skipped: true }),
    testedAt: result.testedAt || new Date().toISOString(),
  };
}

export async function POST(request) {
  if (!(await hasValidCliToken(request) || await isAuthenticated(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { signal } = request;
  if (signal?.aborted) return new Response(null, { status: 499 });
  try {
    const { mode, providerId } = await readRequestJson(request, 64 * 1024) || {};
    if (signal?.aborted) return new Response(null, { status: 499 });
    if (!MODES.has(mode) || (mode === "provider" && (typeof providerId !== "string" || !providerId.trim()))) {
      return NextResponse.json({ error: "Use provider with a providerId, oauth, free, apikey, compatible or all." }, { status: 400 });
    }
    const selection = {};
    const connections = await getProviderConnections({ isActive: true }, selection);
    const selected = connections.filter(connection => connection.isActive !== false &&
      (mode === "all" || (mode === "provider" ? connection.provider === providerId : group(connection) === mode)));
    const results = await runProbeBatch(selected, signal, async connection => {
      const result = await testSingleConnection(connection.id, { request, selected: connection, importRevision: selection.importRevision });
      return row(connection, result);
    }, (connection, error) => {
      const statusCode = signal?.aborted ? 499 : timedOut(error) ? 504 : 502;
      const message = statusCode === 499 ? "Connection test cancelled." : statusCode === 504 ? "Connection test timed out" : "Connection test failed";
      return row(connection, { valid: false, error: message, statusCode, inconclusive: true,
        diagnosis: { type: "network_error", source: "local", code: statusCode, message } });
    });
    return NextResponse.json({
      mode, providerId: mode === "provider" ? providerId : null,
      results, testedAt: new Date().toISOString(),
      summary: probeSummary(results),
    }, { status: signal?.aborted ? 499 : 200, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (signal?.aborted) return new Response(null, { status: 499 });
    if (error instanceof RequestBodyError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "Batch test failed" }, { status: 500 });
  }
}
