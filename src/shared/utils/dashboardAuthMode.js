const AUTH_MODES = new Set(["password", "both", "sso", "oidc", "saml"]);
const SSO_TYPES = new Set(["oidc", "saml"]);

export function resolveDashboardAuthMode(settings) {
  const storedMode = settings?.authMode;
  const authMode = AUTH_MODES.has(storedMode) ? storedMode : "password";
  const selectedType = settings?.ssoType ?? "oidc";
  // Explicit legacy modes take precedence over a defaulted or stale ssoType.
  const ssoType = SSO_TYPES.has(authMode) ? authMode : SSO_TYPES.has(selectedType) ? selectedType : null;
  return { authMode, ssoType, activeSsoType: authMode === "password" ? null : ssoType };
}
