import { DEFER_RETRY_TO_ROUTER } from "./base.js";
import { DefaultExecutor } from "./default.js";
import { HTTP_STATUS } from "../config/runtimeConfig.js";
import { retryAfterDateMs } from "../services/accountFallback.js";

export class OllamaExecutor extends DefaultExecutor {
  constructor(provider = "ollama") {
    super(provider);
  }

  computeRetryDelay(response) {
    // Keep Ollama's definitive service rejection available for scoped retry
    // handling. The normal executor delay could replay ahead of Retry-After.
    if (response.status === HTTP_STATUS.SERVICE_UNAVAILABLE && retryAfterDateMs(response.headers.get("retry-after"))) {
      return DEFER_RETRY_TO_ROUTER;
    }
    return null;
  }
}
