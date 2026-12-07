import { getProviderConnectionById, updateProviderConnection } from "@/lib/localDb";
import { CLAUDE_ACCESS, claudeAccessDetails, savedClaudeAccessRestriction } from "open-sse/services/claudeAccountPolicy.js";
import * as log from "../utils/logger.js";

const REFUSAL_COOLDOWN_MS = 5 * 60_000;

export async function recordClaudeAccessFailure(connectionId, reason, expected) {
  const details = claudeAccessDetails(reason);
  if (!details || !connectionId || !expected) return;
  try {
    const current = await getProviderConnectionById(connectionId);
    if (current?.provider !== "claude" || savedClaudeAccessRestriction(current)) return;
    const patch = { lastError: details.message, lastErrorAt: new Date().toISOString(), errorCode: details.status };
    if (reason === CLAUDE_ACCESS.refused) {
      if (Date.parse(current.modelLock___all || "") > Date.now()) return;
      patch.modelLock___all = new Date(Date.now() + REFUSAL_COOLDOWN_MS).toISOString();
      patch.testStatus = "unavailable";
    } else {
      patch.claudeAccessFailure = reason;
      patch.isActive = false;
      patch.testStatus = reason === CLAUDE_ACCESS.reauth ? "needs_reauth" : "restricted";
    }

    const updated = await updateProviderConnection(connectionId, patch, {
      expected,
      expectedValues: {
        claudeAccessFailure: current.claudeAccessFailure,
        ...(reason === CLAUDE_ACCESS.refused ? { modelLock___all: current.modelLock___all } : {}),
      },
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
