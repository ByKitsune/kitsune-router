export const ACCOUNT_STRATEGIES = [
  {
    value: "auto", label: "Automatic",
    description: "Use priority and quota order when idle. During bursts, prefer accounts with fewer active requests.",
  },
  {
    value: "least-loaded", label: "Least busy",
    description: "Choose the account with the fewest active requests. Rotate equally busy accounts, including idle ones.",
  },
  {
    value: "round-robin", label: "Round Robin",
    description: "Rotate among the least busy accounts. Switch early when another account has fewer active requests.",
  },
  {
    value: "session-sticky", label: "Session Sticky",
    description: "Pin each conversation to one account to preserve prompt caches",
  },
  {
    value: "fill-first", label: "Fill First",
    description: "Always use the first eligible account in priority and quota order, even while it is busy.",
  },
];

export const PROVIDER_ACCOUNT_STRATEGIES = [
  { value: "inherit", label: "Use global strategy" },
  ...ACCOUNT_STRATEGIES,
];

// Changing the account scheduler must not delete an unrelated provider
// setting such as its proxy-pool policy or Google eligibility constraints.
export function updateAccountStrategy(current, providerId, strategy, stickyLimit) {
  const updated = { ...current };
  const override = { ...updated[providerId] };
  delete override.fallbackStrategy;
  delete override.stickyRoundRobinLimit;
  if (strategy && strategy !== "inherit") override.fallbackStrategy = strategy;
  if (strategy === "round-robin" && stickyLimit !== "") {
    override.stickyRoundRobinLimit = Math.max(1, Math.trunc(Number(stickyLimit)) || 3);
  }
  if (Object.keys(override).length) updated[providerId] = override;
  else delete updated[providerId];
  return updated;
}
