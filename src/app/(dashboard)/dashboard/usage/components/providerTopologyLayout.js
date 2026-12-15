// Pure layout math for the usage provider topology (extracted from
// ProviderTopology.js so it can be unit-tested without a JSX transform).
import { AI_PROVIDERS } from "@/shared/constants/providers";
import { getProviderIconSrc } from "@/shared/utils/providerIcon";

function getProviderConfig(providerId) {
  return AI_PROVIDERS[providerId] || { color: "#6b7280", name: providerId };
}

function getProviderImageUrl(providerId) {
  return getProviderIconSrc(providerId);
}

// Place N nodes evenly along an ellipse around the router center.
// Every node seeds React Flow `measured` dimensions from the known layout
// constants: rebuilding node objects on activity changes would otherwise
// drop dimensions/handles, hiding chips and edges until a resize
// re-measured them (decolua/9router#6091).
export function buildLayout(providers, activeSet, lastSet, errorSet, compact) {
  const nodeW = compact ? 156 : 190;
  const nodeH = 54;
  const routerW = compact ? 196 : 210;
  const routerH = 62;
  const nodeGap = 14;

  const count = providers.length;

  // Compute rx so arc spacing between nodes >= nodeW + nodeGap
  const minRx = ((nodeW + nodeGap) * count) / (2 * Math.PI);
  const rx = Math.max(300, minRx);
  const ry = Math.max(170, rx * 0.42);
  if (count === 0) {
    return {
      nodes: [{ id: "router", type: "router", position: { x: 0, y: 0 }, measured: { width: routerW, height: routerH }, data: { activeCount: 0 }, draggable: false }],
      edges: [],
    };
  }

  const nodes = [];
  const edges = [];

  nodes.push({
    id: "router",
    type: "router",
    position: { x: -routerW / 2, y: compact ? 0 : -routerH / 2 },
    measured: { width: routerW, height: routerH },
    data: { activeCount: activeSet.size, compact },
    draggable: false,
  });

  const edgeStyle = (active, last, error) => {
    if (error) return { stroke: "var(--color-danger)", strokeWidth: 2, opacity: 0.9 };
    if (active) return { stroke: "var(--color-primary)", strokeWidth: 2.5, opacity: 1 };
    if (last) return { stroke: "var(--color-warning)", strokeWidth: 1.6, opacity: 0.75 };
    return { stroke: "var(--topology-line)", strokeWidth: 1.15, opacity: 0.65 };
  };

  providers.forEach((p, i) => {
    const config = getProviderConfig(p.provider);
    const active = activeSet.has(p.provider?.toLowerCase());
    const last = !active && lastSet.has(p.provider?.toLowerCase());
    const error = !active && errorSet.has(p.provider?.toLowerCase());
    const nodeId = `provider-${p.provider}`;
    const data = {
      label: (config.name !== p.provider ? config.name : null) || p.nodeName || p.name || p.provider,
      color: config.color || "#6b7280",
      imageUrl: getProviderImageUrl(p.provider),
      textIcon: config.textIcon || (p.provider || "?").slice(0, 2).toUpperCase(),
      active,
      last,
      error,
      phase: -i * 0.61,
      compact,
    };

    // Distribute evenly starting from top (−π/2), clockwise
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / count;
    // On phones, a two-column fan keeps provider names readable instead of
    // shrinking an entire wide ellipse into a few hundred pixels.
    const cx = compact ? (i % 2 === 0 ? -1 : 1) * (nodeW / 2 + 10) : rx * Math.cos(angle);
    const cy = compact ? 130 + Math.floor(i / 2) * 66 : ry * Math.sin(angle);

    // Pick router handle closest to the node direction
    let sourceHandle, targetHandle;
    if (compact) {
      sourceHandle = "bottom"; targetHandle = "top";
    } else if (Math.abs(angle + Math.PI / 2) < Math.PI / 4 || Math.abs(angle - 3 * Math.PI / 2) < Math.PI / 4) {
      sourceHandle = "top"; targetHandle = "bottom";
    } else if (Math.abs(angle - Math.PI / 2) < Math.PI / 4) {
      sourceHandle = "bottom"; targetHandle = "top";
    } else if (cx > 0) {
      sourceHandle = "right"; targetHandle = "left";
    } else {
      sourceHandle = "left"; targetHandle = "right";
    }

    nodes.push({
      id: nodeId,
      type: "provider",
      position: { x: cx - nodeW / 2, y: cy - nodeH / 2 },
      measured: { width: nodeW, height: nodeH },
      data,
      draggable: false,
    });

    edges.push({
      id: `e-${nodeId}`,
      type: "topology",
      source: "router",
      sourceHandle,
      target: nodeId,
      targetHandle,
      animated: false,
      data: { active, last, error, phase: -i * 0.61 },
      style: edgeStyle(active, last, error),
    });
  });

  return { nodes, edges };
}
