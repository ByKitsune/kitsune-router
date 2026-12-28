import { assertValidAwsRegion } from "./awsRegions.js";

export const KIRO_DEFAULT_REGION = "us-east-1";

// The registration region selects the OIDC issuer, not necessarily the Q
// profile. Only a stored, bound profile can select a different data region.
// API keys are pinned to their registered Q host and do not use OAuth profiles.
export function kiroServiceRegion(binding) {
  const method = binding.authMethod;
  const bound = method === "api_key" || method === "external_idp" || method === "idc";
  const configured = bound ? binding.region : undefined;
  const region = assertValidAwsRegion(configured ?? KIRO_DEFAULT_REGION);
  if (method === "api_key" || !binding.profileArn) return region;
  const profile = typeof binding.profileArn === "string" && /^arn:aws:codewhisperer:([^:]+):[^:]+:profile\/[^/:\s]+$/.exec(binding.profileArn);
  if (!profile) throw new Error("Invalid Kiro profile ARN");
  return assertValidAwsRegion(profile[1]);
}
