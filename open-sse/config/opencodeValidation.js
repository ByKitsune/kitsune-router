import { MODEL_CATALOG_MAX_BYTES } from "./modelCatalog.js";

// Only these reads require authentication. The inference model lists are public.
// https://opencode.ai/docs/console/go/#usage
// https://opencode.ai/docs/console/api/models/#console-model-list
export const OPENCODE_KEY_CHECKS = Object.freeze({
  "opencode-go": Object.freeze({ url: "https://opencode.ai/inference/go/v1/usage", maxBytes: 16 * 1024 }),
  "opencode-zen": Object.freeze({ url: "https://opencode.ai/console/api/v1/models", maxBytes: MODEL_CATALOG_MAX_BYTES }),
});
