import { assertNotCloudMetadata } from "@/shared/utils/ssrfGuard.js";

// Accept a configured base URL or the complete compression endpoint. Keep
// reverse-proxy prefixes intact; health checks must never inherit query data.
export function headroomApiPath(endpoint, suffix) {
  const path = endpoint.pathname.replace(/\/+$/, "").replace(/\/v1\/compress$/, "");
  return path + suffix;
}

// Settings and runtime validation share the same syntax. This check is NOT a
// DNS policy: the actual socket must still use one of the pinned transports.
export function parseHeadroomUrl(value) {
  if (typeof value !== "string" || !/^https?:\/\/[^/\\?#]/i.test(value)
    || /[\s\\#\x00-\x1f\x7f]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.port === "0" || !url.hostname
      || url.hostname === "0.0.0.0" || url.hostname === "[::]") return null;
    assertNotCloudMetadata(url);
    return url;
  } catch {
    return null;
  }
}
