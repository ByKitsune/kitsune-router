import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { buildKiroRequest } from "../concerns/kiroRequest.js";

export function openaiToKiroRequest(model, body, stream, credentials) {
  return buildKiroRequest(model, body, credentials, FORMATS.OPENAI);
}

register(FORMATS.OPENAI, FORMATS.KIRO, openaiToKiroRequest, null);
