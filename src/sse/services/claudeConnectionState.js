import { getProviderConnectionById, updateProviderConnection } from "@/lib/localDb";
import { CLAUDE_ACCESS, claudeAccessDetails, isClaudeOAuthProvider, savedClaudeAccessRestriction } from "open-sse/services/claudeAccountPolicy.js";
import * as log from "../utils/logger.js";

export async function recordClaudeAccessFailure(connectionId, reason, expected) {
  const details = claudeAccessDetails(reason);
  const account = expected?.connection;
  // A refused prompt ends this request. It must not lock unrelated models,
  // cancel future quota checks or mark the account as suspended.
  if (!details || reason === CLAUDE_ACCESS.refused || !connectionId || account?.id !== connectionId ||
      !isClaudeOAuthProvider(account.provider) || expected.importRevision == null || expected.signal?.aborted) return;
  try {
    const current = await getProviderConnectionById(connectionId);
    if (expected.signal?.aborted || current?.provider !== account.provider || savedClaudeAccessRestriction(current)) return;
    const patch = {
      lastError: details.message, lastErrorAt: new Date().toISOString(), errorCode: details.status,
      claudeAccessFailure: reason, isActive: false,
      testStatus: reason === CLAUDE_ACCESS.reauth ? "needs_reauth" : "restricted",
    };

    const updated = await updateProviderConnection(connectionId, patch, {
      expected,
      expectedValues: { claudeAccessFailure: current.claudeAccessFailure },
      resolveHealth: () => expected.signal?.aborted ? null : patch,
    });
    if (updated) log.warn("AUTH", "Claude access decision recorded", { reason, status: details.status });
  } catch (error) {
    if (error?.code !== "STALE_CONNECTION_WRITE") log.warn("AUTH", "Could not persist Claude access decision", { reason });
  }
}

export function claudeAccessError(reason) {
  const { message } = claudeAccessDetails(reason);
  return Object.assign(new Error(message), { claudeAccessFailure: reason });
}
