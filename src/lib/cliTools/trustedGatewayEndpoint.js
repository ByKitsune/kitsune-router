import { normalizeV1BaseUrl } from "open-sse/utils/providerNodeUrl.js";
import { UPDATER_CONFIG } from "@/shared/constants/config.js";

// Only server-owned configuration can authorize reusing a local gateway key.
// Request Host and forwarding headers are supplied by the caller.
export function isTrustedGatewayEndpoint(value) {
  const endpoint = normalizeV1BaseUrl(value);
  if (!endpoint) return false;
  if ([process.env.BASE_URL, process.env.NEXT_PUBLIC_BASE_URL].some((base) => normalizeV1BaseUrl(base) === endpoint)) return true;

  const url = new URL(endpoint);
  const port = Number(process.env.PORT || UPDATER_CONFIG.appPort);
  return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    && Number(url.port || 80) === port && (url.pathname === "/v1" || url.pathname === "/api/v1");
}
