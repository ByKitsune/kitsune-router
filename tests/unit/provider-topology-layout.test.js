/**
 * Provider topology layout stability (decolua/9router#6091).
 *
 * buildLayout rebuilds node objects whenever activity sets change (every
 * stream update + 1s tick). Without seeded `measured` dimensions React
 * Flow drops node dimensions/handles on rebuild, leaving chips hidden and
 * edges vanished until a resize. Every rebuilt node must carry measured
 * sizes from the layout constants.
 */
import { describe, expect, it } from "vitest";
import { buildLayout } from "../../src/app/(dashboard)/dashboard/usage/components/providerTopologyLayout.js";

const providers = [
  { provider: "openai", name: "OpenAI" },
  { provider: "anthropic", name: "Anthropic" },
  { provider: "gemini", name: "Gemini" },
];

describe("ProviderTopology buildLayout measured seeding", () => {
  it("seeds measured dimensions on every node in radial layout", () => {
    const { nodes, edges } = buildLayout(providers, new Set(), new Set(), new Set(), false);
    expect(nodes).toHaveLength(4);
    for (const node of nodes) {
      expect(node.measured?.width, node.id).toBeGreaterThan(0);
      expect(node.measured?.height, node.id).toBeGreaterThan(0);
    }
    expect(edges).toHaveLength(3);
  });

  it("keeps measured dimensions across activity rebuilds (no blank-until-resize)", () => {
    const idle = buildLayout(providers, new Set(), new Set(), new Set(), false);
    const busy = buildLayout(providers, new Set(["openai"]), new Set(["gemini"]), new Set(["anthropic"]), false);
    for (const layout of [idle, busy]) {
      for (const node of layout.nodes) {
        expect(node.measured, node.id).toEqual(expect.objectContaining({
          width: expect.any(Number), height: expect.any(Number),
        }));
      }
    }
    // Activity styling still flows through node/edge data.
    const openai = busy.nodes.find((n) => n.id === "provider-openai");
    expect(openai.data.active).toBe(true);
  });

  it("seeds measured dimensions in compact layout and the empty state", () => {
    const compact = buildLayout(providers, new Set(), new Set(), new Set(), true);
    for (const node of compact.nodes) expect(node.measured?.width, node.id).toBeGreaterThan(0);

    const empty = buildLayout([], new Set(), new Set(), new Set(), false);
    expect(empty.nodes).toHaveLength(1);
    expect(empty.nodes[0].measured).toEqual({ width: 210, height: 62 });
    expect(empty.edges).toEqual([]);
  });
});
