import { retainedGatewayRows } from "../metadata/gatewayChatRetained.js";
import { gatewayChatCatalog } from "../metadata/gatewayChatCatalog.js";

// Preserve hand-reviewed service kinds, ordering/defaults and historical aliases.
// A publisher's announced retirement also applies to matching curated chat IDs.
export function withGatewayChatModels(provider, existing) {
  const byId = new Map(gatewayChatCatalog[provider].map(([id, name, date]) => [id, {
    id, name, ...(date ? { deprecated: true, deprecationDate: date } : {}),
  }]));
  for (const [id, name, date] of retainedGatewayRows[provider] || []) {
    if (!byId.has(id)) byId.set(id, { id, name, ...(date ? { deprecated: true, deprecationDate: date } : {}) });
  }
  const models = existing.map(row => {
    const published = byId.get(row.id);
    byId.delete(row.id);
    return published?.deprecated ? { ...row, deprecated: true, deprecationDate: published.deprecationDate } : row;
  });
  for (const row of byId.values()) models.push({ ...row, kind: "llm", catalogFallback: true });
  return models;
}
