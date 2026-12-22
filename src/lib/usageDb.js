// Shim → re-export from new SQLite-based DB layer (src/lib/db/)
export {
  statsEmitter, watchCommittedUsage, trackPendingRequest, getActiveRequests,
  saveRequestUsage, enqueueRequestUsage, flushUsageQueue, getUsageQueueMetrics,
  getUsageHistory, getUsageStats, getKeyUsage, getChartData,
  appendRequestLog, getRecentLogs,
  saveRequestDetail, getRequestDetails, getRequestDetailById,
  flushRequestDetails, getRequestDetailQueueMetrics,
} from "@/lib/db/index.js";
