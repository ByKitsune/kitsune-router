import { assertPublicUrl } from "../../../src/shared/utils/ssrfGuard.js";
import { WEB_RESPONSE_MAX_BYTES } from "../../config/mediaConfig.js";
import { discardAccountResponse } from "../../utils/accountTransport.js";
import { readMediaBody } from "../../utils/mediaBody.js";

// Search links are data, not a reason to resolve or visit another host. This
// literal check is not a substitute for DNS pinning on an actual network call.
export function publicWebUrl(value) {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value) || /[\s\\\x00-\x1f\x7f]/.test(value)) return null;
  const url = URL.parse(value);
  if (!url || url.username || url.password) return null;
  try { assertPublicUrl(url); } catch { return null; }
  return value;
}

// The existing API counts UTF-16 units. A cap must never emit a lone
// surrogate when it falls halfway through a supplementary character.
export function limitWebText(text, max) {
  if (!(max > 0) || text.length <= max) return text;
  const splitPair = /[\uD800-\uDBFF]/.test(text[max - 1]) && /[\uDC00-\uDFFF]/.test(text[max]);
  return text.slice(0, splitPair ? max - 1 : max);
}

// A partial transfer, even one ending at a syntactically valid JSON prefix,
// cannot establish successful extraction, citations, or account state.
export async function readWebBody(response, signal, timeoutMs) {
  if (response.status !== 200 || response.headers.has("content-range")) {
    discardAccountResponse(response);
    throw new Error("Incomplete web response");
  }
  const bytes = await readMediaBody(response, { signal, timeoutMs, maxBytes: WEB_RESPONSE_MAX_BYTES });
  signal.throwIfAborted();
  const encoding = response.headers.get("content-encoding");
  const length = response.headers.get("content-length");
  if ((!encoding || encoding.toLowerCase() === "identity") && length !== null &&
      (!/^\d+$/.test(length) || Number(length) !== bytes.length)) {
    throw new Error("Incomplete web response");
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}
