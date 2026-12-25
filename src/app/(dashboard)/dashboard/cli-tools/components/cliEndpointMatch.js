import { normalizeV1BaseUrl } from "open-sse/utils/providerNodeUrl.js";
import { UPDATER_CONFIG } from "@/shared/constants/config.js";

const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);

// This is a display hint only. Reuse of a stored credential is authorized on
// the server, never by a dashboard-provided hostname or matching URL prefix.
export function matchKnownEndpoint(currentUrl, opts = {}) {
  const endpoint = normalizeV1BaseUrl(currentUrl);
  if (!endpoint) return false;
  if ([opts.tunnelPublicUrl, opts.tailscaleUrl, opts.cloudUrl].some(url => normalizeV1BaseUrl(url) === endpoint)) return true;
  const url = new URL(endpoint);
  const location = typeof window !== "undefined" && window.location;
  const port = location && loopback.has(location.hostname) ? Number(location.port || 80) : UPDATER_CONFIG.appPort;
  return url.protocol === "http:" && loopback.has(url.hostname) && Number(url.port || 80) === port
    && (url.pathname === "/v1" || url.pathname === "/api/v1");
}
