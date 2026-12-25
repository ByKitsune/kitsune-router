import { BaseExecutor } from "./base.js";
import { PROVIDERS } from "../config/providers.js";
import { modelRetiredResponse } from "../utils/error.js";

// Xiaomi ended the entire free channel (providers/registry/mimo-free.js).
// Saved routes, including passthrough IDs, must not bootstrap a new identity
// or send the caller's prompt to another Xiaomi product.
export class MimoFreeExecutor extends BaseExecutor {
  constructor() {
    super("mimo-free", PROVIDERS["mimo-free"]);
  }

  async execute({ signal }) {
    signal?.throwIfAborted();
    const response = modelRetiredResponse();
    response.headers.set("x-should-retry", "false");
    return { response, headers: {}, transformedBody: null, skipAccountRetry: true };
  }
}

export default MimoFreeExecutor;
