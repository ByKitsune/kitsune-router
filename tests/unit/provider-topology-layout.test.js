import { describe, expect, it } from "vitest";
import { adoptUserNodes, ConnectionMode, getEdgePosition } from "@xyflow/system";
import { buildLayout, selectTopology, topologyConnections } from "../../src/app/(dashboard)/dashboard/usage/components/providerTopologyLayout.js";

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
      const idle = selectTopology(providers);
      const busy = selectTopology(providers, {}, [{ provider: "OpenAI" }], "gemini", "anthropic");
      const highlights = { "provider-openai": "active", "provider-gemini": "recent", "provider-anthropic": "error" };
      for (const { providers: routes, activity } of [idle, busy, idle]) {
        const { nodes, edges } = buildLayout(routes, compact);
        // Exercise the installed React Flow adoption path without a single
        // ResizeObserver callback. A missing or stale handle drops the edge.
        expect(adoptUserNodes(nodes, lookup, parents).nodesInitialized).toBe(true);
        for (const edge of edges) {
          const target = lookup.get(edge.target);
          const expected = activity === busy.activity ? highlights[edge.target] : undefined;
          expect(activity.states.get(edge.data.provider)).toBe(expected);
          expect(activity.states.get(target.data.provider)).toBe(expected);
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
    }
  });

  it("counts only visible providers and keeps ambiguous last/error signals consistent", () => {
    const { activity } = selectTopology(providers, {}, [
      { provider: "OpenAI" }, { provider: "openai" }, { provider: "other" }, { provider: "gen,gemini" },
      { provider: "gemini", count: 0 },
    ], "Anthropic", "anthropic");
    expect(activity.activeCount).toBe(1);
    expect(activity.states).toEqual(new Map([["openai", "active"], ["anthropic", "error"]]));
  });

  it("adds only eligible no-auth routes with selected usage or positive current activity (#4187)", () => {
    const connections = topologyConnections([
      { provider: "openai", isActive: false }, { provider: "gemini" }, { provider: "gemini" },
      { provider: "mimo-free" }, { provider: "custom-embedding-local" }, { provider: "edge-tts" },
    ], []);
    const ids = result => result.providers.map(row => row.provider);
    const unused = { opencode: { requests: 0 }, "mimo-free": { requests: 7 }, "edge-tts": { requests: 5 } };
    expect(ids(selectTopology(connections, unused, [{ provider: "opencode", count: 0 }], "opencode"))).toEqual(["gemini"]);
    expect(ids(selectTopology(connections, { opencode: { requests: "1" } }))).toEqual(["gemini"]);
    const live = selectTopology(connections, unused, [
      { provider: "OpenCode", count: 1 }, { provider: "opencode", count: 2 },
      { provider: "mimo-free", count: 1 }, { provider: "edge-tts", count: 1 },
    ]);
    expect(ids(live)).toEqual(["gemini", "opencode"]);
    expect(live.activity.activeCount).toBe(1);
    expect(live.activity.states.get("opencode")).toBe("active");
    const recorded = { opencode: { requests: 2 } };
    expect(ids(selectTopology(connections, recorded))).toEqual(["gemini", "opencode"]);
    expect(ids(selectTopology([...connections, { provider: "opencode" }], recorded))).toEqual(["gemini", "opencode"]);
    expect(ids(selectTopology(connections, unused))).toEqual(["gemini"]);
  });

  it("matches compatible activity by route ID, not a shared display name", () => {
    const ids = ["openai-compatible-one", "openai-compatible-two"];
    const connections = topologyConnections(ids.map(provider => ({ provider })), ids.map(id => ({ id, name: "Shared" })));
    const live = selectTopology(connections, {}, [{ provider: ids[1] }], ids[0]);
    expect(live.activity.states).toEqual(new Map([[ids[0], "recent"], [ids[1], "active"]]));
    expect(buildLayout(live.providers, false).nodes.slice(1).map(row => row.data.label)).toEqual(["Shared", "Shared"]);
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
