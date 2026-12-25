import { isTrustedGatewayEndpoint } from "./trustedGatewayEndpoint.js";
import { CliConfigError } from "./configFiles.js";
import { isLiteralKey } from "./keySyntax.js";

export function usableKey(value) {
  return typeof value === "string" && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value) && isLiteralKey(value.trim());
}

export function selectedKey(value) {
  if (value == null) return null;
  if (typeof value !== "string" || /[\p{Cc}\p{Zl}\p{Zp}]|\$\{|\{(?:file|env):/iu.test(value) || /\s/u.test(value.trim())) {
    throw new CliConfigError("Invalid API key. Select a single gateway key.", 400);
  }
  return usableKey(value) ? value.trim() : null;
}

// Call only after ruling out an explicit selection and a usable credential at
// the same destination. Never resolve local keys for caller-supplied hosts.
export async function defaultGatewayKey(endpoint) {
  if (isTrustedGatewayEndpoint(endpoint)) {
    const { getApiKeys } = await import("@/lib/db/repos/apiKeysRepo.js");
    for (const record of await getApiKeys()) {
      if (record.isActive && usableKey(record.key)) return record.key.trim();
    }
  }
  throw new CliConfigError("Select an active API key for this gateway endpoint.", 400);
}
