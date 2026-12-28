import { UPSTREAM_ACCOUNT_POLICY_DENIED } from "open-sse/config/errorConfig.js";
import { adminErrorMessage } from "@/shared/utils/adminError.js";
import { getConnectionHoldStatus, getStatusVariant } from "@/shared/utils/connectionStatus.js";
import { isConnectionPaused } from "@/shared/utils/quotaCaps.js";
import { cooldownDeadline, connectionStatusAt } from "./[id]/CooldownTimer.js";

export const INITIAL_VIEW = { query: "", status: "all", sort: "priority", plan: "" };

export function connectionName(row) {
  return row.name?.trim() || row.email?.trim() || row.displayName?.trim();
}

export function connectionPlan(row) {
  const plan = row.provider === "codex" && row.authType === "oauth" && row.providerSpecificData?.chatgptPlanType;
  return typeof plan === "string" && /^[\w-]{1,40}$/.test(plan) ? plan : "";
}

export function connectionHold(row, probe) {
  return probe?.code === UPSTREAM_ACCOUNT_POLICY_DENIED ? "restricted" : getConnectionHoldStatus(row);
}

export function recordedErrorCode(row) {
  const code = row.errorCode;
  return (typeof code === "string" || typeof code === "number") && /^[45][0-9]{2}$/.test(code) ? String(code) : "";
}

// A search must not disclose a secret by matching on a hidden diagnostic.
// Provider policy evidence is replaced by the local operator guidance, even
// on disabled rows; the numeric HTTP code can still be used to find them.
export function connectionDiagnostic(row, hold) {
  return !hold && typeof row.lastError === "string" && row.lastError ? adminErrorMessage(row.lastError) : "";
}

function matchesSearch(row, probe, query) {
  if ([row.name, row.email, row.displayName, connectionPlan(row), recordedErrorCode(row)]
    .some(text => text?.toLowerCase().includes(query))) return true;
  return connectionDiagnostic(row, connectionHold(row, probe)).toLowerCase().includes(query);
}

// The source array is the server's routing order, including its tie-breaks.
// Partitioning is stable and computes health at most once per matching row.
export function projectConnections(connections, { query, status, sort, plan }, probes, now) {
  const search = query.trim().toLowerCase();
  if (!search && !plan && status === "all" && sort === "priority") {
    return { matches: connections, nextExpiry: Infinity };
  }
  const healthFilter = status === "healthy" || status === "error" || status === "unknown";
  const healthSort = sort === "healthy" || sort === "error";
  const matches = [];
  const rest = sort === "name" || sort === "priority" ? null : [];
  let nextExpiry = Infinity;
  for (const row of connections) {
    const enabled = row.isActive !== false;
    const probe = probes?.[row.id];
    if (plan && connectionPlan(row) !== plan) continue;
    if (status === "enabled" && !enabled || status === "disabled" && enabled) continue;
    if (status === "failed" && probe?.state !== "failed") continue;
    if (status === "auth" && !["401", "403"].includes(recordedErrorCode(row))) continue;
    if (status === "restricted" && !connectionHold(row, probe)) continue;
    if (search && !matchesSearch(row, probe, search)) continue;

    let healthy, error;
    if (healthFilter || healthSort || status === "paused") {
      const paused = isConnectionPaused(row, now);
      if (status === "paused" && !paused) continue;
      if (paused) nextExpiry = Math.min(nextExpiry, Date.parse(row.pausedUntil));
      if (healthFilter || healthSort) {
        const hold = connectionHold(row, probe);
        const deadline = hold ? null : cooldownDeadline(row, now);
        const effective = hold || connectionStatusAt(row, now, deadline);
        if (deadline && effective === "unavailable") nextExpiry = Math.min(nextExpiry, deadline);
        const variant = getStatusVariant(true, effective);
        error = variant === "error" || probe?.state === "failed";
        healthy = enabled && !paused && !error && variant === "success";
        if (status === "healthy" && !healthy || status === "error" && !error) continue;
        if (status === "unknown" && (!enabled || paused || error || healthy)) continue;
      }
    }
    if (rest && !(sort === "enabled" ? enabled : sort === "disabled" ? !enabled : sort === "healthy" ? healthy : error)) {
      rest.push(row);
    } else matches.push(row);
  }
  if (sort === "name") {
    const names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
    matches.sort((a, b) => names.compare(connectionName(a) || "", connectionName(b) || ""));
  } else if (rest) {
    for (const row of rest) matches.push(row);
  }
  return { matches, nextExpiry };
}

// A successful probe can update lastTested/updatedAt itself. Prefer the grant
// epoch; for older records require an unchanged snapshot or that exact receipt.
export function reconcileProbes(before, after, results) {
  const observed = new Map(before.map(row => [row.id, row]));
  const current = Object.create(null);
  for (const row of after) {
    const previous = observed.get(row.id);
    const result = results[row.id];
    if (!previous || !result || row.provider !== previous.provider || row.authType !== previous.authType) continue;
    if (previous.credentialEpoch !== row.credentialEpoch) continue;
    if (!previous.credentialEpoch && previous.updatedAt !== row.updatedAt && !(result.testedAt && result.testedAt === row.lastTested)) continue;
    if (result.state === "success" && (connectionHold(row) || getStatusVariant(true, row.testStatus) === "error")) continue;
    current[row.id] = result;
  }
  return current;
}
