import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const installer = readFileSync(new URL("../../install.sh", import.meta.url), "utf8");
const constants = installer.match(/^MIN_BUN_VERSION=\d+\.\d+\.\d+$/m)?.[0] || "";
const check = installer.match(/^version_at_least\(\) \{[\s\S]*?^\}/m)?.[0];
const hasBash = spawnSync("bash", ["--version"], { stdio: "ignore" }).status === 0;
const bunParts = constants.split("=")[1]?.split(".").map(Number) || [];

// Evaluate only the pure version predicate, never the installer/main or host
// package operations. Windows without bash retains the JS engine gates.
describe.skipIf(!hasBash)("installer Bun runtime requirement", () => {
  it.each(["1.4.3", "1.3.9", "0.9.9", "invalid", "1.4"])(
    "rejects Bun versions below the minimum: %s", (version) => {
      expect(check).toBeTruthy();
      const result = spawnSync("bash", ["-c", `${constants}\n${check}\nversion_at_least "$1" ${bunParts.join(" ")}`, "version-test", version]);
      expect(result.status).toBe(1);
    },
  );
  it.each(["1.4.4", "1.4.5", "1.5.0", "2.0.0", "v1.4.5"])(
    "accepts supported Bun versions: %s", (version) => {
      const result = spawnSync("bash", ["-c", `${constants}\n${check}\nversion_at_least "$1" ${bunParts.join(" ")}`, "version-test", version]);
      expect(result.status).toBe(0);
    },
  );

  it("ships no Node runtime machinery", () => {
    expect(installer).not.toContain("select_node_runtime");
    expect(installer).not.toContain("managed_node");
    expect(installer).not.toContain("MIN_NODE_");
    expect(installer).toContain("requires the Bun runtime");
  });
});
