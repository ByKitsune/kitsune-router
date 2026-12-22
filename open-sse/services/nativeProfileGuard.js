// Installed only by the standalone JSON launcher, before the server starts.
// This is process state. A database import or client request cannot enable it.
let policy;

export function installNativeProfiles(accounts, prefixes) {
  if (policy) throw new Error("Native profiles already initialized");
  policy = {
    prefixes: new Map(prefixes),
    accounts: new Map(accounts.map(({ id, provider, models, service }) =>
      [id, { provider, models: new Set(models), service }])),
  };
}

export function nativeProfilesOnly() {
  return policy !== undefined;
}

export function nativeProfileProvider(prefix) {
  return policy?.prefixes.get(prefix);
}

// Apply before quota probes, pinning and account rotation, including retries.
export function nativeProfileAllows(provider, id, model, service) {
  if (!policy) return true;
  const profile = policy.accounts.get(id);
  return !!profile && profile.provider === provider && (!profile.service || profile.service === service)
    && (!profile.models.size || profile.models.has(model));
}
