import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { buildKiroRequest } from "../concerns/kiroRequest.js";

// Keep native Messages blocks, errors and tool IDs out of the Chat pivot.
export function claudeToKiroRequest(model, body, stream, credentials) {
  return buildKiroRequest(model, body, credentials, FORMATS.CLAUDE);
}

register(FORMATS.CLAUDE, FORMATS.KIRO, claudeToKiroRequest, null);
