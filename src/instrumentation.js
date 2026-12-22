export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    process.env.KITSUNE_OFFICIAL_AGENT_ONLY = "1";
    const { installRuntimeLifecycle } = await import("@/lib/runtimeLifecycle.js");
    installRuntimeLifecycle();
    const { initConsoleLogCapture } = await import("@/lib/consoleLogBuffer");
    initConsoleLogCapture();

    // Server-only: lets capabilities.js read the synced catalog without pulling
    // node:fs into the dashboard's browser bundle.
    const { installCatalogSource } = await import("open-sse/providers/catalogOverride.js");
    await installCatalogSource();

    const { startModelCatalogSync } = await import("@/lib/modelCatalog/sync.js");
    startModelCatalogSync();
    const { startBackgroundTokenRefresh } = await import("@/sse/services/backgroundTokenRefresh.js");
    startBackgroundTokenRefresh();

    // API-only deployments may never render the root layout (#5814).
    // bootstrap.js is process-scoped and defers its heavy startup work.
    if (!["phase-production-build", "phase-export", "phase-static"].includes(process.env.NEXT_PHASE)) {
      await import("@/lib/network/initOutboundProxy");
      await import("@/shared/services/bootstrap.js");
    }
  }
}
