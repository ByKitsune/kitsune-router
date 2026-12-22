import { describe, expect, it } from "vitest";
import {
  STATUS_FILTER_OPTIONS,
  getConnectionStatus,
  matchesStatusFilter,
  orderProviderCards,
} from "@/app/(dashboard)/dashboard/providers/utils.js";

describe("providers status filter", () => {
  it("exposes all/active/inactive/none options", () => {
    expect(STATUS_FILTER_OPTIONS.map((o) => o.value)).toEqual([
      "all",
      "active",
      "inactive",
      "none",
    ]);
  });

  it("classifies a provider with no connections as none", () => {
    expect(getConnectionStatus({ total: 0, allDisabled: false })).toBe("none");
  });

  it("classifies a provider whose only connections are disabled as inactive", () => {
    expect(getConnectionStatus({ total: 2, allDisabled: true })).toBe(
      "inactive",
    );
  });

  it("classifies a provider with at least one enabled connection as active", () => {
    expect(getConnectionStatus({ total: 1, allDisabled: false })).toBe(
      "active",
    );
  });

  it("treats noAuth providers as active even with no stored connection", () => {
    expect(getConnectionStatus({ total: 0, allDisabled: false }, true)).toBe(
      "active",
    );
  });

  it("matchesStatusFilter always passes for 'all'", () => {
    expect(matchesStatusFilter("all", { total: 0, allDisabled: false })).toBe(
      true,
    );
  });

  it("matchesStatusFilter compares against the derived status", () => {
    const disabledStats = { total: 3, allDisabled: true };
    expect(matchesStatusFilter("inactive", disabledStats)).toBe(true);
    expect(matchesStatusFilter("active", disabledStats)).toBe(false);
    expect(matchesStatusFilter("none", disabledStats)).toBe(false);
  });
});

it("prioritizes usable accounts over disabled, broken and unconfigured cards (#6173)", () => {
  const rows = [["unused",{priority:0,official:true}],["disabled",{priority:1}],
    ["broken",{priority:2}],["late",{priority:200}],["local",{noAuth:true,priority:100}]];
  const stats = {disabled:{connected:1,allDisabled:true}, broken:{connected:0,total:1},late:{connected:1}};
  const result = orderProviderCards(rows, id => stats[id]);
  expect(result.map(([id]) => id)).toEqual(["local","late","unused","disabled","broken"]);
  expect(rows[0][0]).toBe("unused");
});
