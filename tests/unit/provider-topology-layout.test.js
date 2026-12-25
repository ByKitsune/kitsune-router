import { describe, expect, it } from "vitest";
import { adoptUserNodes, ConnectionMode, getEdgePosition } from "@xyflow/system";
import { buildLayout, withActivity } from "../../src/app/(dashboard)/dashboard/usage/components/providerTopologyLayout.js";

const providers = [
  { provider: "openai", name: "OpenAI" },
  { provider: "anthropic", name: "Anthropic" },
  { provider: "gemini", name: "Gemini" },
];

describe("ProviderTopology buildLayout measured seeding", () => {
  it("seeds measured dimensions on every node in radial layout", () => {
    const { nodes, edges } = buildLayout(providers, false);
    expect(nodes).toHaveLength(4);
    for (const node of nodes) {
      expect(node.measured?.width, node.id).toBeGreaterThan(0);
      expect(node.measured?.height, node.id).toBeGreaterThan(0);
    }
    expect(edges).toHaveLength(3);
  });

  it("routes every edge before DOM observation, across activity and after resizing (#6091)", () => {
    const lookup = new Map();
    const parents = new Map();
    for (const compact of [false, true, false]) {
      const idle = buildLayout(providers, compact);
      const busy = withActivity(idle, [{ provider: "OpenAI" }], "gemini", "anthropic");
      for (const { nodes, edges } of [idle, busy, idle]) {
        // Exercise the installed React Flow adoption path without a single
        // ResizeObserver callback. A missing or stale handle drops the edge.
        expect(adoptUserNodes(nodes, lookup, parents).nodesInitialized).toBe(true);
        for (const edge of edges) {
          const target = lookup.get(edge.target);
          const position = getEdgePosition({
            ...edge, sourceNode: lookup.get(edge.source), targetNode: target, connectionMode: ConnectionMode.Strict,
          });
          expect(position, edge.target).not.toBeNull();
          const dx = position.targetX - target.position.x;
          const dy = position.targetY - target.position.y;
          expect(dx === 0 || dx === target.width || dy === 0 || dy === target.height).toBe(true);
          expect([dx, dy].every(Number.isFinite)).toBe(true);
          if (compact) expect(Math.abs(position.targetX)).toBe(10);
        }
      }
      expect(busy.nodes.slice(1).map(node => node.data.state)).toEqual(["active", "error", "recent"]);
      expect(busy.edges.map(edge => edge.data.state)).toEqual(["active", "error", "recent"]);
      expect(idle.nodes.slice(1).every(node => node.data.state === "connected")).toBe(true);
    }
  });

  it("counts only visible providers and keeps ambiguous last/error signals consistent", () => {
    const live = withActivity(buildLayout(providers, false), [
      { provider: "OpenAI" }, { provider: "openai" }, { provider: "other" }, { provider: "gen,gemini" },
    ], "Anthropic", "anthropic");
    expect(live.nodes[0].data.activeCount).toBe(1);
    expect(live.nodes.slice(1).map(node => node.data.state)).toEqual(["active", "error", "connected"]);
    expect(live.edges.map(edge => edge.data.state)).toEqual(["active", "error", "connected"]);
  });

  it("keeps diagonal neighbors separate in dense, odd-sized and phone layouts", () => {
    for (const count of [1, 3, 11, 16, 23, 40]) {
      const entries = Array.from({ length: count }, (_, i) => ({ provider: `fixture-${i}` }));
      for (const compact of [true, false]) {
        const { nodes } = buildLayout(entries, compact);
        for (let i = 0; i < nodes.length; i++) {
          for (let j = 0; j < i; j++) {
            const a = nodes[i];
            const b = nodes[j];
            const clear = a.position.x + a.width < b.position.x || b.position.x + b.width < a.position.x ||
              a.position.y + a.height < b.position.y || b.position.y + b.height < a.position.y;
            if (!clear) throw new Error(`Overlapping providers ${a.id}, ${b.id} for ${count}, compact=${compact}`);
          }
        }
      }
    }
  });

  it("uses protocol artwork and stable fallback labels without requesting custom identifiers (#5867)", () => {
    const input = [
      { provider: "openai-compatible-chat-one", apiType: "responses", nodeName: "Public name", name: "Account label" },
      { provider: "openai-compatible-other", providerSpecificData: { apiType: "responses" } },
      { provider: "openai-compatible-legacy" },
      { provider: "anthropic-compatible-node" },
      { provider: "unlisted/identifier" },
    ];
    const nodes = buildLayout(input, false).nodes.slice(1);
    expect(nodes.map(n => [n.data.imageUrl, n.data.textIcon])).toEqual([
      ["/providers/oai-r.png", "OR"], ["/providers/oai-r.png", "OR"],
      ["/providers/oai-cc.png", "OC"], ["/providers/anthropic-m.png", "AC"], [null, "UN"],
    ]);
    expect(nodes[0].data.label).toBe("Public name");
    const reordered = buildLayout([...input].reverse(), true).nodes;
    expect(reordered.at(-1).data.color).toBe(nodes[0].data.color);
  });

  it("seeds measured dimensions in compact layout and the empty state", () => {
    const compact = buildLayout(providers, true);
    for (const node of compact.nodes) expect(node.measured?.width, node.id).toBeGreaterThan(0);

    const empty = buildLayout([], false);
    expect(empty.nodes).toHaveLength(1);
    expect(empty.nodes[0].measured).toEqual({ width: 210, height: 62 });
    expect(empty.edges).toEqual([]);
  });
});
