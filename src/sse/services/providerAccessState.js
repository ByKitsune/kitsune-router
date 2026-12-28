import { getProviderConnectionById, updateProviderConnection } from "@/lib/localDb";
import { providerAccessDetails } from "open-sse/services/providerAccess.js";
import { getConnectionHoldStatus } from "@/shared/utils/connectionStatus.js";
import * as log from "../utils/logger.js";

// Account policy can arrive after a bearer renewal or a concurrent grant
// rejection. It may supersede the 401, never cross a new grant, manual edit,
// egress change or import. A rejected proof itself is never transferable.
export async function commitAccessDecision(connectionId, patch, expected) {
  const account = expected.connection;
  const policy = patch.testStatus === "restricted";
  const write = fence => updateProviderConnection(connectionId, patch, {
    expected: fence,
    expectedValues: { email: account.email },
    resolveHealth: current => {
      if (expected.signal?.aborted) return null;
      const hold = getConnectionHoldStatus(current);
      if (hold) return policy && hold === "needs_reauth" ? patch : null;
      return current.isActive === false ? null : patch;
    },
  });
  try {
    return await write(expected);
  } catch (error) {
    if (error?.code !== "STALE_CONNECTION_WRITE" || !policy || expected.signal?.aborted) throw error;
    const current = await getProviderConnectionById(connectionId);
    if (expected.signal?.aborted || !current || current._writeFence?.importRevision !== expected.importRevision
        || ["id", "provider", "authType", "credentialEpoch", "refreshToken", "apiKey", "projectId", "email"]
          .some(key => current[key] !== account[key])
        || JSON.stringify(current.providerSpecificData) !== JSON.stringify(account.providerSpecificData)) return null;
    const supersedes = getConnectionHoldStatus(current) === "needs_reauth";
    if (current.accessToken !== account.accessToken) {
      if (account.authType !== "oauth" || !account.refreshToken || !account.accessToken || !current.accessToken) return null;
    } else if (!supersedes || current.idToken !== account.idToken) return null;
    return write(current._writeFence);
  }
}

// A denial belongs to the credential that received it. Never attach it to
// a new key, account, imported installation or unrelated proxy registration.
export async function recordProviderAccessFailure(connectionId, reason, expected) {
  const account = expected?.connection;
  if (!connectionId || !account || account.id !== connectionId || expected.importRevision == null) return false;
  const decision = providerAccessDetails(reason, account.provider);
  if (!decision || expected.signal?.aborted) return false;
  const patch = {
    providerAccessFailure: decision.providerAccessFailure,
    testStatus: decision.status === 401 ? "needs_reauth" : "restricted",
    isActive: false,
    lastError: decision.message,
    lastErrorAt: new Date().toISOString(),
    errorCode: decision.status,
  };
  try {
    const result = await commitAccessDecision(connectionId, patch, expected);
    if (result) log.warn("AUTH", "Provider access restricted; automatic dispatch stopped", { reason, status: decision.status });
    return !!result;
  } catch (error) {
    if (error?.code !== "STALE_CONNECTION_WRITE") log.warn("AUTH", "Could not record provider access restriction");
    return false;
  }
}
