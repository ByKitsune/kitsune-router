import {
  AI_PROVIDERS, FREE_PROVIDERS, isAnthropicCompatibleProvider, isOpenAICompatibleProvider,
} from "@/shared/constants/providers";
import { isCustomEmbeddingProvider } from "@/shared/constants/providerNodeTypes";
import { getProviderIconSrc } from "@/shared/utils/providerIcon";

function isLLMProvider(id) {
  if (!id || typeof id !== "string" || isCustomEmbeddingProvider(id)) return false;
  const p = Object.hasOwn(AI_PROVIDERS, id) ? AI_PROVIDERS[id] : null;
  return !p?.hidden && !p?.hiddenKinds?.includes("llm") && (!p?.serviceKinds || p.serviceKinds.includes("llm"));
}

const NO_AUTH_ROUTES = Object.values(FREE_PROVIDERS)
  .filter(p => p.noAuth && isLLMProvider(p.id))
  .map(p => ({ provider: p.id, name: p.name }));

export function topologyConnections(connections, nodes) {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const unique = new Map();
  for (const c of connections) {
    if (c.isActive === false || unique.has(c.provider) || !isLLMProvider(c.provider)) continue;
    const node = byId.get(c.provider);
    unique.set(c.provider, {
      provider: c.provider, name: c.name, nodeName: node?.name,
      apiType: node?.apiType ?? c.providerSpecificData?.apiType,
    });
  }
  return [...unique.values()];
}

// A first in-flight request can precede the first committed report. The
// all-time recent tail and error hint alone don't establish period usage.
export function selectTopology(connections, byProvider, activeRequests = [], lastProvider = "", errorProvider = "") {
  const active = new Set();
  for (const request of activeRequests) {
    if (request.provider && request.count !== 0) active.add(request.provider.toLowerCase());
  }
  let providers = connections;
  for (const route of NO_AUTH_ROUTES) {
    const id = route.provider;
    const requests = byProvider?.[id]?.requests;
    if (!active.has(id) && !(Number.isSafeInteger(requests) && requests > 0)) continue;
    if (connections.some(c => c.provider === id)) continue;
    if (providers === connections) providers = connections.slice();
    providers.push(route);
  }

  const states = new Map();
  const last = lastProvider.toLowerCase();
  const error = errorProvider.toLowerCase();
  let activeCount = 0;
  for (const { provider } of providers) {
    const id = provider.toLowerCase();
    if (active.has(id)) {
      states.set(id, "active");
      activeCount++;
    } else if (id === error) states.set(id, "error");
    else if (id === last) states.set(id, "recent");
  }
  return { providers, activity: { states, activeCount } };
}

const CUSTOM_COLORS = ["#a63f23", "#258067", "#3975b8", "#a05587", "#7062b5", "#097d94"];

function customColor(id) {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (Math.imul(hash, 31) + id.charCodeAt(i)) >>> 0;
  return CUSTOM_COLORS[hash % CUSTOM_COLORS.length];
}

function providerDisplay({ provider, nodeName, name, apiType, providerSpecificData }) {
  const config = Object.hasOwn(AI_PROVIDERS, provider) ? AI_PROVIDERS[provider] : null;
  // Only catalog identities and known protocol artwork are asset paths.
  // Never turn a user-defined node ID into an image request.
  let icon = config?.id;
  let textIcon = config?.textIcon;
  if (isOpenAICompatibleProvider(provider)) {
    const responses = (apiType ?? providerSpecificData?.apiType) === "responses";
    icon = responses ? "oai-r" : "oai-cc";
    textIcon = responses ? "OR" : "OC";
  } else if (isAnthropicCompatibleProvider(provider)) {
    icon = "anthropic-m";
    textIcon = "AC";
  }
  return {
    provider: provider.toLowerCase(),
    label: config?.name || nodeName || name || provider,
    color: config?.color || customColor(provider),
    imageUrl: icon ? getProviderIconSrc(icon) : null,
    textIcon: textIcon || provider.slice(0, 2).toUpperCase(),
  };
}

// The cards have fixed dimensions. Supply the same bounds to the DOM wrapper,
// fitView and every edge, including before the first ResizeObserver delivery.
function geometry(width, height, type) {
  const handle = (position, x, y) => ({ id: position, type, position, x, y, width: 0, height: 0 });
  return {
    width, height, measured: { width, height }, draggable: false,
    handles: [
      handle("top", width / 2, 0), handle("bottom", width / 2, height),
      handle("left", 0, height / 2), handle("right", width, height / 2),
    ],
  };
}

// Circumference alone doesn't prevent collisions around the diagonals of
// an ellipse. Ensure every adjacent pair clears a card on at least one axis.
function radialPositions(count, width, height) {
  const points = [];
  let spacing = 1;
  for (let i = 0; i < count; i++) {
    const angle = (2 * Math.PI * i) / count;
    const x = Math.sin(angle);
    const y = -Math.cos(angle);
    const previous = points[i - 1];
    if (previous) spacing = Math.min(spacing, Math.max(Math.abs(x - previous.x), Math.abs(y - previous.y)));
    points.push({ x, y });
  }
  const rx = Math.max(300, (width + 14) / spacing);
  const ry = Math.max(170, (height + 14) / spacing);
  for (const point of points) {
    point.x = point.x * rx - width / 2;
    point.y = point.y * ry - height / 2;
  }
  return points;
}

export function buildLayout(providers, compact) {
  const card = geometry(compact ? 156 : 190, 54, "target");
  const hub = geometry(compact ? 196 : 210, 62, "source");
  const nodes = [{
    id: "router", type: "router", ...hub,
    position: { x: -hub.width / 2, y: compact ? 0 : -hub.height / 2 },
    data: {},
  }];
  const edges = [];
  const positions = compact ? null : radialPositions(providers.length, card.width, card.height);
  providers.forEach((provider, i) => {
    const id = `provider-${provider.provider}`;
    const phase = -i * 0.61;
    const position = compact ? {
      x: i % 2 === 0 ? -card.width - 10 : 10,
      y: 130 + Math.floor(i / 2) * 66 - card.height / 2,
    } : positions[i];
    const x = position.x + card.width / 2;
    const y = position.y + card.height / 2;
    // Fan connections run down the central gutter, not through earlier cards.
    const vertical = !compact && Math.abs(y) > Math.abs(x) / 2;
    const sourceHandle = compact ? "bottom" : vertical ? (y < 0 ? "top" : "bottom") : (x < 0 ? "left" : "right");
    const targetHandle = vertical ? (y < 0 ? "bottom" : "top") : (x < 0 ? "right" : "left");
    const display = providerDisplay(provider);
    nodes.push({
      id, type: "provider", ...card, position,
      data: { ...display, phase },
    });
    edges.push({
      id: `e-${id}`, type: "topology", source: "router", target: id,
      sourceHandle, targetHandle, data: { phase, provider: display.provider },
    });
  });
  return { nodes, edges };
}
