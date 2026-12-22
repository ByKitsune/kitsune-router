import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import antigravity from "../../src/lib/oauth/providers/antigravity.js";
import gemini from "../../src/lib/oauth/providers/gemini-cli.js";
import { assessGoogleEligibility, googlePolicyDenial, googleLoadedProject, googleOnboardingTier } from "../../open-sse/services/googleEligibility.js";

const rpc = (reason, domain = "cloudcode-pa.googleapis.com") => ({
  "@type": "type.googleapis.com/google.rpc.ErrorInfo",
  reason, domain, metadata: { validation_url: "https://example.invalid/private" },
});
const denial = (...details) => ({
  code: 7, status: "PERMISSION_DENIED", details,
  message: "private model or billing error, retry in one second",
});
const binding = { currentTier: { id: "free-tier" }, cloudaicompanionProject: { id: "private-project" } };

for (const provider of ["antigravity", "gemini-cli"]) {
  describe(provider + " Code Assist eligibility", () => {
    const assess = (subscriptionInfo, options = {}) => assessGoogleEligibility({ provider, subscriptionInfo, ...options });

    it("uses explicit paid/current tier IDs and accepts service-defined new IDs without a ranking", () => {
      const response = Object.freeze({ ...binding, paidTier: { id: "unknown-new-tier", name: "Private" } });
      const result = assess(response, { requiredTierId: "unknown-new-tier" });
      expect(result).toMatchObject({ eligible: true, state: "eligible", tierId: "unknown-new-tier", httpStatus: 200 });
      expect(JSON.stringify(result).toLowerCase()).not.toContain("private");
      expect(assess(binding)).toMatchObject({ eligible: true, tierId: "free-tier" });
      expect(assess(response, { requiredTierId: "free-tier" })).toMatchObject({
        state: "tier_mismatch", eligible: false, httpStatus: 403, shouldFallback: false,
      });
      expect(assess(binding, { requiredTierId: "Free-Tier" }).eligible).toBe(false);
      expect(assess(binding, { requiredTierId: " " }).eligible).toBe(false);
    });

    it("does not treat onboarding defaults, quota, plan names or model lists as active tiers", () => {
      for (const data of [null, [], {}, { currentTier: { name: "Free" } },
        { plan: "Ultra", allowedTiers: [{ id: "free-tier", isDefault: true }] },
        { models: { "any-model": {} }, buckets: [{ remainingFraction: 1 }] }]) {
        expect(assess(data, { projectId: "private-project" })).toMatchObject({
          eligible: false, state: "missing", reason: "tier_missing", tierId: null, shouldFallback: false,
        });
      }
    });

    it("requires a project for the same identity without exposing it", () => {
      const current = { currentTier: binding.currentTier };
      expect(assess(current)).toMatchObject({ state: "missing", reason: "project_missing" });
      expect(assess(current, { projectId: "private-project" }).eligible).toBe(true);
      expect(assess({ ...current, cloudaicompanionProject: "private-project" }).eligible).toBe(true);
      expect(assess(binding, { projectId: "different" })).toMatchObject({
        eligible: false, reason: "project_mismatch", shouldFallback: false,
      });
    });

    it("requests an account-scoped refresh before using stale evidence and separates failed lookup", () => {
      expect(assess(binding, { stale: true, requiredTierId: "paid" })).toMatchObject({
        state: "refresh_required", eligible: false, shouldFallback: false,
      });
      expect(assess({ ...binding, ineligibleTiers: "invalid" }).eligible).toBe(false);
      expect(assess({ ...binding, paidTier: [] }).eligible).toBe(false);
      for (const options of [{ unavailable: true }, { status: 503 }, { error: { code: 403 } }]) {
        expect(assess(binding, options)).toMatchObject({
          state: "unavailable", eligible: false, httpStatus: 503, shouldFallback: false,
        });
      }
    });

    it("distinguishes a denied specific offer from the active subscription", () => {
      const data = { ...binding, ineligibleTiers: [{ tierId: "other", reasonCode: "RESTRICTED_AGE" }] };
      expect(assess(data).eligible).toBe(true);
      expect(assess(data, { requiredTierId: "other" })).toMatchObject({
        eligible: false, state: "restricted", reason: "RESTRICTED_AGE", shouldFallback: false,
      });
      expect(assess({ ineligibleTiers: [{ reasonCode: "VALIDATION_REQUIRED", validationUrl: "private" }] }))
        .toMatchObject({ state: "validation_required", shouldFallback: false });
      const denied = assess({ ineligibleTiers: [{ reasonCode: "private", reasonMessage: "private" }] });
      expect(denied.reason).toBe("ineligible_tier");
      expect(JSON.stringify(denied)).not.toContain("private");
    });

    it("does not substitute a different account for a suspension or unaccepted terms", () => {
      for (const checked of [
        assess(binding, { suspended: true }),
        assess({ ...binding, suspended: true }),
        assess({ ...binding, currentTier: { ...binding.currentTier, hasAcceptedTos: false } }),
        assess({ ...binding, paidTier: { id: "paid", hasAcceptedTos: false } }),
      ]) expect(checked).toMatchObject({ state: "restricted", eligible: false, shouldFallback: false, httpStatus: 403 });
    });

    it.each(["TOS_VIOLATION", "TOS_VIOLATION_CONTACT_SUPPORT", "WORKSPACE_TOS_VIOLATION_CONTACT_SUPPORT",
      "SECURITY_POLICY_VIOLATED", "VALIDATION_REQUIRED"])("stops on typed %s even in a wrapped HTTP 200", reason => {
      const error = denial(rpc("QUOTA_EXHAUSTED"), rpc(reason));
      for (const payload of [error, { error }, { response: { error } }, { data: { response: { error } } },
        { response: { data: { error } } }]) {
        const checked = googlePolicyDenial(provider, 200, payload);
        expect(checked).toMatchObject({
          eligible: false, shouldFallback: false, httpStatus: 403, reason,
          state: reason === "VALIDATION_REQUIRED" ? "validation_required" : "restricted",
        });
        expect(JSON.stringify(checked)).not.toContain("private");
        expect(assess(binding, { stale: true, error: payload, status: 403 })).toEqual(checked);
      }
    });

    it("does not infer permanent policy from arbitrary codes, messages, quotas, tools or foreign domains", () => {
      const valid = rpc("TOS_VIOLATION");
      for (const detail of [rpc("QUOTA_EXHAUSTED"), rpc("ACCESS_TOKEN_SCOPE_INSUFFICIENT"),
        rpc("OTHER_TOS_VIOLATION"), rpc("TOS_VIOLATION", "cloudcode-pa.googleapis.com.invalid"),
        { ...valid, "@type": undefined }]) {
        expect(googlePolicyDenial(provider, 403, { error: denial(detail) })).toBeNull();
      }
      expect(googlePolicyDenial(provider, 403, { content: [{ error: denial(valid) }] })).toBeNull();
      expect(googlePolicyDenial(provider, 403, { error: { code: "upstream_account_policy_denied",
        message: "Account suspended TOS_VIOLATION" } })).toBeNull();
      expect(googlePolicyDenial(provider, 429, { error: denial(valid) })).toBeNull();
      expect(googlePolicyDenial("gemini", 403, { error: denial(valid) })).toBeNull();
      expect(googlePolicyDenial(provider, 403, { error: denial(...Array(32).fill({}), valid) })).toBeNull();
      expect(googlePolicyDenial(provider, 403, { error: { ...denial(valid), status: "RESOURCE_EXHAUSTED" } })).toBeNull();
    });
  });
}

const offer = { id: "server-offered", isDefault: true };
const enrollment = { allowedTiers: [{ id: "alternate" }, offer] };
const invalid = [
  {}, { allowedTiers: [] }, { allowedTiers: "free-tier" },
  { allowedTiers: [{ id: "free-tier" }] }, { allowedTiers: [offer, { ...offer, id: "other" }] },
  { allowedTiers: [offer, offer] }, { allowedTiers: [offer, null] },
  { allowedTiers: [{ ...offer, isDefault: "true" }] }, { allowedTiers: [{ ...offer, id: " " }] },
  { allowedTiers: [{ ...offer, id: "no_tier" }] }, { allowedTiers: [{ ...offer, id: "two ids" }] },
  { allowedTiers: [{ ...offer, hasAcceptedTos: false }] },
  { allowedTiers: [{ ...offer, userDefinedCloudaicompanionProject: true }] },
  { ...enrollment, currentTier: { id: "no_tier" } },
  { ...enrollment, ineligibleTiers: [{ tierId: offer.id, reasonCode: "RESTRICTED_NETWORK" }] },
  { ...enrollment, ineligibleTiers: [{ reasonCode: "VALIDATION_REQUIRED" }] },
  { ...enrollment, suspended: true }, { ...enrollment, error: denial(rpc("TOS_VIOLATION")) },
  { ...enrollment, cloudaicompanionProject: "bad project" },
  { ...enrollment, response: { error: denial(rpc("VALIDATION_REQUIRED")) } },
];

afterEach(() => { vi.unstubAllGlobals(); });

for (const [provider, oauth] of [["antigravity", antigravity], ["gemini-cli", gemini]]) {
  describe(provider + " provisioning", () => {
    it("selects the unique provider-issued default and never substitutes a tier for an existing project", () => {
      expect(googleOnboardingTier(provider, enrollment)).toBe(offer.id);
      expect(googleOnboardingTier(provider, { ...enrollment, ...binding })).toBeNull();
      expect(googleLoadedProject(provider, binding)).toBe("private-project");
      expect(googleLoadedProject(provider, { cloudaicompanionProject: "bound" })).toBe("bound");
      for (const data of invalid) expect(googleOnboardingTier(provider, data)).toBeNull();
    });

    it("never uses no_tier or an inactive tier to satisfy a required tier", () => {
      for (const data of [{ ...binding, currentTier: { id: "no_tier" } },
        { ...binding, paidTier: { id: "no_tier" } },
        { ...binding, currentTier: { id: "free-tier", hasAcceptedTos: false } }]) {
        expect(googleLoadedProject(provider, data)).toBeNull();
        expect(assessGoogleEligibility({ provider, subscriptionInfo: data, requiredTierId: "no_tier" }).eligible).toBe(false);
      }
    });

    it("ends login before provisioning on missing, malformed or restricted offers", async () => {
      const fetch = vi.fn(() => { throw new Error("unexpected request"); });
      vi.stubGlobal("fetch", fetch);
      for (const data of invalid) {
        fetch.mockClear();
        fetch.mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json(data));
        await expect(oauth.postExchange({ access_token: "fixture" })).rejects.toThrow(/Load Code Assist/);
        expect(fetch).toHaveBeenCalledTimes(2);
      }
    });
  });
}

// Like client-oauth-header-migrations.test.js, exercise the legacy class
// without its optional interactive CLI imports or any network activity.
it("checks Antigravity service enrollment before sending a request and rejects operation errors", async () => {
  const fetch = vi.fn(() => { throw new Error("unexpected request"); });
  const source = readFileSync(new URL("../../src/lib/oauth/services/antigravity.js", import.meta.url), "utf8")
    .replace(/^import .*;$/gm, "").replace("export class ", "class ");
  const Legacy = runInNewContext(source + "\nAntigravityService", {
    ANTIGRAVITY_CONFIG: {}, getOAuthClientMetadata: () => ({}), googleLoadedProject, googleOnboardingTier, fetch,
  });
  const client = new Legacy();
  fetch.mockResolvedValueOnce(Response.json({ currentTier: { id: "no_tier" } }));
  await expect(client.loadCodeAssist("fixture")).rejects.toThrow(/default onboarding tier/);
  expect(fetch).toHaveBeenCalledTimes(1);
  fetch.mockResolvedValueOnce(Response.json(binding));
  expect(await client.loadCodeAssist("fixture")).toMatchObject({ projectId: "private-project", tierId: null });
  fetch.mockResolvedValueOnce(Response.json(enrollment));
  const { tierId } = await client.loadCodeAssist("fixture");
  expect(tierId).toBe(offer.id);
  fetch.mockResolvedValueOnce(Response.json({ error: denial(rpc("TOS_VIOLATION")), done: false }));
  await expect(client.completeOnboarding("fixture", null, tierId)).rejects.toThrow("returned an error");
  expect(fetch).toHaveBeenCalledTimes(4);
});

describe("Gemini CLI explicit login", () => {
  const fixture = result => {
    const fetch = vi.fn(() => { throw new Error("unexpected request"); })
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json(enrollment))
      .mockResolvedValueOnce(result);
    vi.stubGlobal("fetch", fetch);
    return fetch;
  };

  it("uses the returned default only during login and binds the completed project", async () => {
    const fetch = fixture(Response.json({ done: true, response: { cloudaicompanionProject: "assigned-project" } }));
    const extra = await gemini.postExchange({ access_token: "fixture" });
    expect(extra).toEqual({ userInfo: {}, projectId: "assigned-project" });
    expect(fetch).toHaveBeenCalledTimes(3);
    const [url, options] = fetch.mock.calls[2];
    expect(url).toBe("https://cloudcode-pa.googleapis.com/v1internal:onboardUser");
    expect(options).toMatchObject({ method: "POST", redirect: "error", signal: expect.any(AbortSignal) });
    expect(JSON.parse(options.body).tierId).toBe(offer.id);
    expect(JSON.parse(options.body).metadata).toEqual(JSON.parse(fetch.mock.calls[1][1].body).metadata);
  });

  it.each([401, 403, 429, 503])("stops on HTTP %s without a different account or tier", async status => {
    const fetch = fixture(new Response("private", { status }));
    await expect(gemini.postExchange({ access_token: "fixture" })).rejects.toThrow(`Gemini CLI onboarding failed (HTTP ${status})`);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each([{}, { done: true }, { done: true, response: { cloudaicompanionProject: "invalid project" } },
    { done: false, error: denial(rpc("VALIDATION_REQUIRED")) }])("stops at invalid or denied operation %#", async data => {
    const fetch = fixture(Response.json(data));
    await expect(gemini.postExchange({ access_token: "fixture" })).rejects.toThrow(/Gemini CLI onboarding/);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});
