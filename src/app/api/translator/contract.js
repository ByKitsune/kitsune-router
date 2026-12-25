import { redactCredentialSecrets } from "open-sse/utils/credentialRedaction.js";

export const DIAGNOSTIC_BYTES = 4 * 1024 * 1024;

export function identifier(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 512 &&
    !/[\s\p{Cc}?#\\]|\/\/|^\/|\/$|:[^/]*@/u.test(value) && redactCredentialSecrets(value) === value;
}
