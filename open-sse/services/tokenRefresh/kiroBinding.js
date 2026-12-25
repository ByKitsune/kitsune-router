import { createHash } from "node:crypto";

// The rotating proof still owns single-flight. A different Kiro registration
// cannot inherit that flight's grant or metadata, nor start a concurrent POST.
// Keep a private lookup digest, not an extra copy of the client credential.
export function kiroGrantBinding(providerSpecificData) {
  const data = providerSpecificData ?? {};
  const scope = data.scope || data.scopes;
  return createHash("sha256").update(JSON.stringify([
    data.authMethod || null, data.clientId || data.client_id || null, data.clientSecret || null,
    data.tokenEndpoint || data.token_endpoint || null, Array.isArray(scope) ? scope.join(" ") : scope || null,
    typeof data.region === "string" ? data.region.trim() || "us-east-1" : data.region ?? "us-east-1",
    data.profileArn || null,
  ])).digest("hex");
}
