import { afterEach, describe, expect, it, vi } from "vitest";
import { isTrustedGatewayEndpoint } from "@/lib/cliTools/trustedGatewayEndpoint.js";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const readSource = (relativePath) =>
  readFile(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");

describe("CLI Tools API key resolution (#4399)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("matches the actual local port and exact configured gateway routes independently of the caller", () => {
    vi.stubEnv("PORT", "30130");
    vi.stubEnv("BASE_URL", "https://gateway.example/prefix/");
    vi.stubEnv("NEXT_PUBLIC_BASE_URL", "https://alternate.example:4444");
    for (const base of ["http://localhost:30130", "http://127.0.0.1:30130/api/v1", "http://[::1]:30130/v1",
      "https://gateway.example/prefix/v1", "https://alternate.example:4444/v1"]) expect(isTrustedGatewayEndpoint(base)).toBe(true);
    for (const base of ["http://localhost:20128", "http://gateway.example/prefix", "https://gateway.example/other",
      "http://localhost:30130/other", "https://name@alternate.example:4444/v1", "https://alternate.example/v1"]) {
      expect(isTrustedGatewayEndpoint(base)).toBe(false);
    }
  });

  it("ApiKeySelect initializes parent state with first active key", async () => {
    const selectSource = await readSource("../../src/app/(dashboard)/dashboard/cli-tools/components/ApiKeySelect.js");
    expect(selectSource).toContain("onChange(apiKeys[0].key)");
  });

  it("server-side codex-settings route resolves active key when key is empty or placeholder", async () => {
    const routeSource = await readSource("../../src/app/api/cli-tools/codex-settings/route.js");
    expect(routeSource).toContain('apiKey === "sk_kitsunerouter"');
    expect(routeSource).toContain("@/lib/db/repos/apiKeysRepo.js");
    expect(routeSource).toContain("keys?.filter(k => k.isActive)");
  });

  it("server-side copilot-settings route resolves active key when key is empty or placeholder", async () => {
    const routeSource = await readSource("../../src/app/api/cli-tools/copilot-settings/route.js");
    expect(routeSource).toContain('keyToUse === "sk_kitsunerouter"');
    expect(routeSource).toContain("@/lib/db/repos/apiKeysRepo.js");
  });
});
