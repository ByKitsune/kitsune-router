// Keep credential probes on the same configured connection route as saved use.
export function buildConnectionValidationPayload({ provider, apiKey, proxyPoolId, providerSpecificData }) {
  return {
    provider,
    apiKey,
    proxyPoolId: proxyPoolId === "__none__" ? null : proxyPoolId,
    ...(providerSpecificData ? { providerSpecificData } : {}),
  };
}

export function isOpenCodeKeyProvider(provider) {
  return provider === "opencode-go" || provider === "opencode-zen";
}

const PROBE_WARNINGS = new Map([
  ["probe_dns", "DNS lookup failed. Check the provider hostname."],
  ["probe_tls", "TLS handshake failed. Check the provider URL and certificate."],
  ["probe_unreachable", "Connection refused. Check the provider host and port."],
  ["probe_proxy", "Check the connection proxy."],
  ["probe_destination", "Connection test URL or redirect not allowed."],
  ["probe_unsupported", "No read-only check available"],
  ["probe_disabled", "Connection disabled"],
  ["probe_paused", "Connection paused"],
]);

// Only local display strings cross into the UI. Kitsune returns HTTP 200
// for both rejected keys and inconclusive checks; the outer HTTP status
// describes the dashboard request, not the provider's credential decision.
export function connectionValidationResult(provider, ok, data, failureLabel = "Invalid") {
  const success = { variant: "success", label: data?.verification === "catalog" ? "Catalog accessible"
    : data?.verification === "metadata" ? "Read access verified" : "Valid" };
  const uncertain = { variant: "warning", label: "Unable to verify" };
  if (!ok || !data) return uncertain;
  if (data.skipped) return { variant: "warning", label: PROBE_WARNINGS.get(data.code) || "Skipped" };
  if (!isOpenCodeKeyProvider(provider)) {
    if (data.inconclusive || data.statusCode === 429 || data.statusCode >= 500) {
      let label = PROBE_WARNINGS.get(data.code);
      if (!label && data.statusCode === 504) label = "Connection test timed out";
      if (!label && data.statusCode === 429) label = "Rate limited. Try again later.";
      if (!label && data.statusCode === 403) label = "Read access denied";
      return label ? { variant: "warning", label } : uncertain;
    }
    if (data.valid === false) return { variant: "error", label: failureLabel };
    return data.valid === true && !data.error && (data.statusCode == null || data.statusCode === 200) ? success : uncertain;
  }
  if (data.inconclusive && data.statusCode === 429) {
    return { variant: "warning", label: "Quota checks are rate limited. Try again later." };
  }
  if (data.inconclusive) return uncertain;
  if (data.valid === false && data.statusCode === 401) return { variant: "error", label: "Invalid" };
  if (data.valid !== true || (data.statusCode != null && data.statusCode !== 200)) return uncertain;
  if (data.code == null) return data.error ? uncertain : success;
  if (provider === "opencode-go" && data.code === "plan_usage_limit") {
    return { variant: "warning", label: "Go usage limit reached" };
  }
  if (provider === "opencode-zen" && data.code === "no_accessible_models") {
    return { variant: "warning", label: "No available models" };
  }
  return uncertain;
}
