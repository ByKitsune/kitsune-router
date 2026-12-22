export const STATUS_FILTER_OPTIONS = [
  { value: "all", label: "All" },
  { value: "active", label: "Active" },
  { value: "inactive", label: "Inactive" },
  { value: "none", label: "No connection" },
];

// noAuth providers (e.g. free proxies) are always usable even though they
// never have a stored connection record, so they never fall into "none".
export function getConnectionStatus(stats, isNoAuth = false) {
  if (isNoAuth) return "active";
  if (!stats || stats.total === 0) return "none";
  return stats.allDisabled ? "inactive" : "active";
}

export function matchesStatusFilter(statusFilter, stats, isNoAuth = false) {
  if (statusFilter === "all") return true;
  return getConnectionStatus(stats, isNoAuth) === statusFilter;
}

// An old success on a disabled account must not promote the card. Keep the
// existing catalog order (including Kitsune's official marker) as a tie-break.
export function orderProviderCards(entries, statsFor) {
  const cards = entries.map(([id, info]) => {
    const status = statsFor(id, info);
    const ready = !!info.noAuth || (!status?.allDisabled && status?.connected > 0);
    return { id, info, ready };
  });
  cards.sort((a, b) =>
    Number(b.ready) - Number(a.ready) ||
    Number(!!b.info.official) - Number(!!a.info.official) ||
    (a.info.priority ?? 999) - (b.info.priority ?? 999) ||
    (a.info.name || "").localeCompare(b.info.name || "") ||
    a.id.localeCompare(b.id)
  );
  return cards.map(({ id, info }) => [id, info]);
}
