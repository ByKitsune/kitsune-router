import { isModelRetired } from "open-sse/providers/modelLifecycle.js";
import { modelRetiredResponse } from "open-sse/utils/error.js";

export function getRetiredModelResponse(provider, model, kind) {
  return isModelRetired(provider, model, undefined, kind) ? modelRetiredResponse() : null;
}
