export const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
// URL.hostname has already canonicalized IPv4, including numeric spellings.
// IPv6 contains brackets and cannot match a DNS label.
export const ipv4 = /^\d+(?:\.\d+){3}$/;
export const localDomain = /(?:^|\.)(?:local|localhost|internal|lan|home|arpa|onion|localtest\.me|nip\.io|sslip\.io|xip\.io)$/;

export function hasPublicHttpsHost(url) {
  const host = url.hostname;
  return url.protocol === "https:" && !url.username && !url.password && !url.port
    && host.length <= 253 && host.includes(".") && !ipv4.test(host)
    && !localDomain.test(host) && host.split(".").every(label => dnsLabel.test(label));
}

// A manual entry specifies a whole origin. Reject path normalization, wildcard
// labels, ID/address spellings, and unexpected URL syntax before saving it.
export function isRelayOrigin(value) {
  if (typeof value !== "string" || !/^https:\/\/[a-z0-9.-]+(?::443)?\/?$/i.test(value)) return false;
  try { return hasPublicHttpsHost(new URL(value)); } catch { return false; }
}
