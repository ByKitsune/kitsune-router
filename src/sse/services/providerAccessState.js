import { getProviderConnectionById, updateProviderConnection } from "@/lib/localDb";
import { providerAccessDetails } from "open-sse/services/providerAccess.js";
import * as log from "../utils/logger.js";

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
  const write = fence => updateProviderConnection(connectionId, patch, {
    expected: fence,
    expectedValues: { providerAccessFailure: account.providerAccessFailure },
    resolveHealth: () => expected.signal?.aborted ? null : patch,
  });
  try {
    let result;
    try {
      result = await write(expected);
    } catch (error) {
      // A long-running Google stream may finish after an ordinary access
      // token renewal. A confirmed account restriction survives that race,
      // not a changed grant, operator replacement, egress change or import.
      if (error?.code !== "STALE_CONNECTION_WRITE" || !decision.policyReason || !account.refreshToken
          || expected.signal?.aborted) throw error;
      const current = await getProviderConnectionById(connectionId);
      if (!current || current._writeFence?.importRevision !== expected.importRevision
          || current.accessToken === account.accessToken || !current.isActive
          || ["provider", "authType", "credentialEpoch", "refreshToken", "apiKey", "projectId", "email"]
            .some(key => current[key] !== account[key])
          || JSON.stringify(current.providerSpecificData) !== JSON.stringify(account.providerSpecificData)) return false;
      result = await write(current._writeFence);
    }
    if (result) log.warn("AUTH", "Provider access restricted; automatic dispatch stopped", { reason, status: decision.status });
    return !!result;
  } catch (error) {
    if (error?.code !== "STALE_CONNECTION_WRITE") log.warn("AUTH", "Could not record provider access restriction");
    return false;
  }
}
