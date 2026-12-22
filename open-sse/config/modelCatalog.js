// Account-specific metadata requests, separate from whole models.dev snapshots.
export const MODEL_CATALOG_CACHE_TTL_MS = 5 * 60 * 1000;
export const MODEL_CATALOG_STAT_INTERVAL_MS = 5000;
export const MODEL_CATALOG_ERROR_COOLDOWN_MS = 30_000;
export const MODEL_CATALOG_TIMEOUT_MS = 5000;
export const MODEL_CATALOG_MAX_BYTES = 8 * 1024 * 1024;
export const MODEL_CATALOG_MAX_PAGES = 10;
export const MODEL_CATALOG_MAX_CACHE_ENTRIES = 256;
export const MODEL_CATALOG_MAX_CACHE_BYTES = 16 * 1024 * 1024;
