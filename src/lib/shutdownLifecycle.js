import lifecycle from "../../shutdown-lifecycle.cjs";

export const { registerShutdownHook, registerDashboardStream, isShuttingDown, runShutdownHooks } = lifecycle;
