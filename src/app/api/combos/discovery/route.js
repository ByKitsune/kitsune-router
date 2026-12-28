import { hasValidCliToken, isAuthenticated } from "@/dashboardGuard";
import { getCurrentModelsResponse } from "@/lib/modelsResponseCache.js";
import { waitForProbe } from "@/lib/network/probeResponse.js";
import { buildModelsList } from "../../v1/models/route.js";
import { validThinkingLevels } from "../../v1/models/providerScope.js";

const headers = { "Cache-Control": "private, no-store" };
const flags = ["vision", "audioInput", "pdf", "videoInput", "reasoning", "tools", "search"];
const limits = ["context_length", "max_input_tokens", "max_completion_tokens"];
const confidence = new Set(["inferred", "operator-declared", "primary-field-reference", "primary-reference", "catalog-reference"]);

// This dashboard view needs route identity and effective limits, not account
// records, prices, custom headers or arbitrary upstream capability metadata.
function project(row) {
  const item = { id: row.id, owned_by: row.owned_by };
  for (const field of limits) {
    if (Number.isSafeInteger(row[field]) && row[field] > 0) item[field] = row[field];
  }
  const levels = row.thinking?.levels;
  if (levels?.length && validThinkingLevels(levels)) item.thinking = { levels };
  for (const flag of flags) {
    const value = row.capabilities?.[flag];
    if (typeof value !== "boolean") continue;
    const caps = item.capabilities ??= {};
    caps[flag] = value;
    const kind = row.metadata?.capabilityVerification?.[flag]?.kind;
    if (confidence.has(kind)) {
      (caps.capabilityVerification ??= {})[flag] = { kind };
    }
  }
  return item;
}

export async function GET(request) {
  if (!(await hasValidCliToken(request) || await isAuthenticated(request))) {
    return Response.json({ error: "Unauthorized" }, { status: 401, headers });
  }
  try {
    // The public listing already owns catalog I/O, cache revisions, lifecycle
    // cutoffs and in-flight sharing. A dashboard abort must not cancel siblings.
    const rows = await waitForProbe(
      () => getCurrentModelsResponse("v1-models", (now, attempt) => buildModelsList(["llm"], now, null, attempt)),
      request.signal,
    );
    return Response.json({ data: rows.map(project) }, { headers });
  } catch {
    return Response.json({ error: "Model discovery is unavailable" }, { status: 503, headers });
  }
}
