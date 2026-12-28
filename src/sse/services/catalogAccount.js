import { getDbImportGeneration } from "@/lib/db/helpers/importGeneration.js";
import { catalogAllowed, catalogIdentity, catalogProvider, rejectCatalogAccess } from "open-sse/services/catalogAccess.js";
import { refreshAccessDecision } from "open-sse/services/providerAccess.js";
import { getGrantTime } from "open-sse/services/tokenRefresh/dedup.js";
import { recordClaudeAccessFailure } from "./claudeConnectionState.js";
import { recordProviderAccessFailure } from "./providerAccessState.js";

// Single-account reads carry their own fence. Public discovery gets an immutable
// connection view and its import revision together, never from a subsequent read.
export function selectCatalogAccount(connection, { selection, read } = {}) {
  const { id } = connection;
  const provider = catalogProvider(connection.provider);
  const generation = getDbImportGeneration();
  const importRevision = connection._writeFence?.importRevision ?? selection?.importRevision;
  let expected = connection._writeFence ?? (importRevision == null ? null : { connection, importRevision });
  const original = catalogIdentity(connection, importRevision);
  let committed = original;
  let stale = false;

  const selected = () => !stale && generation === getDbImportGeneration() && catalogAllowed(connection, provider)
    && catalogIdentity(connection, importRevision) === original;

  async function isCurrent(signal) {
    signal?.throwIfAborted();
    if (!selected()) return false;
    if (selection && (selection.isCurrent?.() ?? importRevision == null)) return true;
    const current = await read(id);
    signal?.throwIfAborted();
    if (!selected() || !catalogAllowed(current, provider) || catalogIdentity(current) !== committed) stale = true;
    return !stale;
  }

  async function record(decision, signal) {
    if (!expected || decision.requestScoped || !await isCurrent(signal)) return;
    const fence = { ...expected, signal };
    if (decision.claudeAccessFailure) await recordClaudeAccessFailure(id, decision.claudeAccessFailure, fence);
    else if (decision.providerAccessFailure) await recordProviderAccessFailure(id, decision.providerAccessFailure, fence);
  }

  // Only an owned dashboard request may rotate. An unsuccessful CAS must stop
  // a second dispatch, even when the new registration uses identical tokens.
  async function commit(grant, signal, persist) {
    if (!expected || !await isCurrent(signal)) return null;
    rejectCatalogAccess(refreshAccessDecision(provider, grant));
    if (!grant?.accessToken) return null;
    const previous = expected.connection;
    // Capture the receipt before projecting away the original grant object.
    const acquired = grant.lastRefreshAt ?? getGrantTime(grant, null);
    const patch = {
      accessToken: grant.accessToken, refreshToken: grant.refreshToken || previous.refreshToken, expiresIn: grant.expiresIn,
      ...(acquired != null && { lastRefreshAt: acquired }),
      ...(grant.idToken && { idToken: grant.idToken }), ...(grant.expiresAt && { expiresAt: grant.expiresAt }),
      ...(grant.providerSpecificData && { providerSpecificData: grant.providerSpecificData }),
    };
    const saved = await persist(id, patch, { expected });
    signal?.throwIfAborted();
    if (!saved || !selected()) { stale = true; return null; }
    const current = await read(id);
    signal?.throwIfAborted();
    const updated = { ...previous, ...patch };
    if (patch.providerSpecificData) updated.providerSpecificData = { ...previous.providerSpecificData, ...patch.providerSpecificData };
    committed = catalogIdentity(updated, importRevision);
    if (!selected() || !current?._writeFence || !catalogAllowed(current, provider) || catalogIdentity(current) !== committed) {
      stale = true;
      return null;
    }
    expected = current._writeFence;
    return current;
  }

  return { provider, isCurrent, record, commit, canRefresh: !!expected && !selection,
    options: { isCurrent, importRevision } };
}
