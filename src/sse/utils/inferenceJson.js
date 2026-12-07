import { errorResponse } from "open-sse/utils/error.js";
import { readRequestJson, RequestBodyError } from "@/shared/utils/requestJson.js";

// Caller authentication and rate admission belong before this boundary.
export async function withInferenceJsonBody(request, handleBody) {
  let body;
  try {
    body = await readRequestJson(request);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new RequestBodyError(400, "JSON body must be an object", "bad_request");
    }
  } catch (error) {
    if (!(error instanceof RequestBodyError)) throw error;
    return errorResponse(error.status, error.message, { type: error.type, code: error.code, param: error.param });
  }
  return handleBody(body);
}
