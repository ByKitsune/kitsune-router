import { afterEach, describe, expect, it, vi } from "vitest";

const init = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/runtimeLifecycle.js", () => ({ installRuntimeLifecycle() {} }));
vi.mock("@/lib/consoleLogBuffer", () => ({ initConsoleLogCapture() {} }));
vi.mock("open-sse/providers/catalogOverride.js", () => ({ installCatalogSource: async () => {} }));
vi.mock("@/lib/modelCatalog/sync.js", () => ({ startModelCatalogSync() {} }));
vi.mock("@/sse/services/backgroundTokenRefresh.js", () => ({ startBackgroundTokenRefresh() {} }));
vi.mock("@/lib/network/initOutboundProxy", () => ({}));
vi.mock("@/shared/services/initializeApp.js", () => ({ default: init }));

const previous = globalThis.__appBootstrapped;
afterEach(() => {
  if (previous === undefined) delete globalThis.__appBootstrapped;
  else globalThis.__appBootstrapped = previous;
  vi.unstubAllEnvs();
  vi.resetModules();
  init.mockClear();
});

describe("server bootstrap without a dashboard request (#5814)", () => {
  it.each([["phase-production-build",0],["phase-static",0],["phase-export",0],["phase-production-server",1]])(
    "initializes background work once in %s when applicable", async (phase, count) => {
      vi.stubEnv("NEXT_RUNTIME", "nodejs");
      vi.stubEnv("NEXT_PHASE", phase);
      vi.stubEnv("KITSUNE_OFFICIAL_AGENT_ONLY", "1");
      delete globalThis.__appBootstrapped;
      await (await import("../../src/instrumentation.js")).register();
      vi.resetModules();
      await (await import("../../src/instrumentation.js")).register();
      expect(init).toHaveBeenCalledTimes(count);
    },
  );
});
