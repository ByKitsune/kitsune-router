// Qoder's wire keys can change their display model between account catalog
// refreshes. Only the named model retires with the publisher's old model.
const retiredNames = new Set(["qwen3.7-max", "qwen3.7-flash", "qwen3.7-plus", "glm-5.2", "minimax-m2.7", "minimax-m3"]);

export function qoderLifecycle(id, name) {
  if (id === "performance") return { deprecated: true, deprecationDate: "2026-12-11",
    deprecationNotice: "Retired from Qoder clients October 20. Service Accounts retire the Performance tier December 11, 2026." };
  if (id === "lite") return { deprecated: true };
  if (!name || name === id) return {};
  const label = name.trim().toLowerCase();
  if (label === "qwen4-max-preview") return { deprecated: true, deprecationScope: "model-name", deprecationDate: "2026-11-21",
    deprecationNotice: "Qoder retired Qwen4-Max-Preview on November 21, 2026. Select Qwen4-Max to use the current model and rate." };
  if (retiredNames.has(label)) return { deprecated: true, deprecationScope: "model-name", deprecationDate: "2026-12-11",
    deprecationNotice: "Removed from Qoder clients in October. Service Accounts retire the named model December 11, 2026." };
  return { deprecated: false };
}
