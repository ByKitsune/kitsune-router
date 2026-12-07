import lifecycle from "../../shutdown-lifecycle.cjs";

export const { registerShutdownHook, registerManagementStream, isShuttingDown, runShutdownHooks } = lifecycle;
