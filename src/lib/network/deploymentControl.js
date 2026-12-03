import { setTimeout as delay } from "node:timers/promises";
import { retryAfterDateMs } from "open-sse/services/accountFallback.js";
import { readJsonResponse } from "@/shared/utils/readJsonResponse.js";

const MAX_DEPLOYMENT_JSON_BYTES = 1024 * 1024;

export class DeploymentError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

export function deploymentFailure(error, signal, action) {
  if (signal.aborted) {
    const timeout = signal.reason?.name === "TimeoutError";
    return Response.json({ error: `${timeout ? "Deployment timed out." : "Deployment interrupted."} ${action}` },
      { status: timeout ? 504 : 499 });
  }
  if (error instanceof DeploymentError) return Response.json({ error: error.message }, { status: error.status });
  return Response.json({ error: action }, { status: 502 });
}

export function deploymentId(value) {
  return typeof value === "string" && /^[a-z0-9_-]{1,128}$/i.test(value) ? value : null;
}

// Only a status lookup is safe to repeat after an ambiguous response.
export function createDeploymentClient(baseUrl, token, signal) {
  return async function call(path, failureMessage, method = "GET", body) {
    const init = {
      signal, redirect: "error", method, cache: "no-store",
      headers: { Authorization: `Bearer ${token}` },
    };
    if (body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(baseUrl + path, init);
      if (response.ok) {
        if (method === "DELETE") {
          await response.body?.cancel();
          return;
        }
        return readJsonResponse(response, MAX_DEPLOYMENT_JSON_BYTES);
      }
      await response.body?.cancel().catch(() => {});
      const retryAt = retryAfterDateMs(response.headers.get("retry-after"));
      const waitMs = retryAt ? Math.max(0, retryAt - Date.now()) : 1000;
      if (method === "GET" && attempt === 0 && [429, 502, 503, 504].includes(response.status) && waitMs <= 5000) {
        await delay(waitMs, undefined, { signal });
        continue;
      }
      throw new DeploymentError(failureMessage, response.status >= 400 ? response.status : 502);
    }
  };
}
