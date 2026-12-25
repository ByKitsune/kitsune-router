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

// Only local display strings cross into the UI. Kitsune returns HTTP 200
// for both rejected keys and inconclusive checks; the outer HTTP status
// describes the dashboard request, not the provider's credential decision.
export function connectionValidationResult(provider, ok, data, failureLabel = "Invalid") {
  const success = { variant: "success", label: "Valid" };
  if (!isOpenCodeKeyProvider(provider)) {
    return ok && data?.valid === true ? success : { variant: "error", label: failureLabel };
  }

  const uncertain = { variant: "warning", label: "Unable to verify" };
  if (ok && data?.inconclusive && data.statusCode === 429) {
    return { variant: "warning", label: "Quota checks are rate limited. Try again later." };
  }
  if (!ok || !data || data.inconclusive || data.skipped) return uncertain;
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
