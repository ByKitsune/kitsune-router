import { RETRY_INSPECTION, hasExplicitVeto, retryVetoed, retryVetoResponses } from "../config/accountTransport.js";
import { GOOGLE_QUOTA_RESET_HINTS } from "../config/errorConfig.js";
import { completeErrorFraming, googleErrorAccounting, MAX_UPSTREAM_ACCOUNTING_BYTES, parseErrorJson } from "./error.js";
import { hasIncurredUsage, hasResponseWork } from "./incurredUsage.js";
import { mediaBodyChunks } from "./mediaBody.js";
import { extractUsage } from "./usageTracking.js";
import { classifyProviderAccess } from "../services/providerAccess.js";

function veto(response) {
  retryVetoResponses.add(response);
  return null;
}

// Return the rejection text only when it is safe to consider a retry. Keep
// the original Response intact for provider-specific parsing and accounting.
export async function inspectRetryResponse(response, provider, signal) {
  if (retryVetoed(response)) return veto(response);
  if (!response.body) return completeErrorFraming(response, 0) ? "" : veto(response);
  if (response.headers?.has?.("content-range")) return veto(response);
  const type = response.headers?.get?.("content-type") || "";
  const structured = /json|text\/event-stream/i.test(type);
  const length = Number(response.headers?.get?.("content-length"));
  if (!response.headers?.get?.("content-encoding") && length >= MAX_UPSTREAM_ACCOUNTING_BYTES) return veto(response);
  const parts = [];
  let bytes = 0;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    for await (const chunk of mediaBodyChunks(response.clone(), {
      signal, maxBytes: MAX_UPSTREAM_ACCOUNTING_BYTES - 1,
      timeoutMs: structured ? RETRY_INSPECTION.timeoutMs : RETRY_INSPECTION.untypedTimeoutMs,
    })) {
      if (parts.length >= RETRY_INSPECTION.maxChunks) return veto(response);
      bytes += chunk.byteLength;
      parts.push(decoder.decode(chunk, { stream: true }));
    }
    if (!completeErrorFraming(response, bytes)) return veto(response);
    parts.push(decoder.decode());
  } catch (error) {
    signal?.throwIfAborted();
    // Bare gateway rejections can have an empty or unfinished plain-text
    // body. Preserve the configured status policy, never on a JSON prefix.
    if (error?.code === "media_body_timeout" && !structured && !length &&
        !/^\s*(?:[\[{]|upstream|data:|event:|:)/i.test(parts.join(""))) return "";
    return veto(response);
  }
  const text = parts.join("");
  const body = parseErrorJson(text);
  if (body === undefined) {
    return (structured && text.trim()) || /^\s*(?:[\[{]|upstream error:|data:|event:|:)/i.test(text) ? veto(response) : text;
  }
  if (hasExplicitVeto(body) || hasResponseWork(body) || classifyProviderAccess(provider, response.status, body)) return veto(response);
  if (GOOGLE_QUOTA_RESET_HINTS.providers.has(provider)) {
    const evidence = googleErrorAccounting(body);
    if (evidence?.generated || evidence?.uncertain) return veto(response);
  } else if (Array.isArray(body) || hasIncurredUsage(extractUsage(body))) return veto(response);
  return text;
}
