// Antigravity image adapter - delegates to the executor for correct request
// envelope (project, model, requestType, sessionId) and auth headers.
import { invalidImageReference, nowSec, parseMediaError, readImageProviderJson, resolveImageReferences, sizeToAspectRatio } from "./_base.js";
import { imageReferences, rasterReference } from "./references.js";
import { waitForImage } from "./lifecycle.js";
import { getExecutor } from "../../executors/index.js";
import { createAccountTransport, discardAccountResponse, isAccountRoutingFailure } from "../../utils/accountTransport.js";
import { redactClientDiagnostic } from "../../utils/clientErrors.js";
import { ANTIGRAVITY_REFERENCE_TIMEOUT_MS } from "../../config/mediaConfig.js";
import { HTTP_STATUS } from "../../config/runtimeConfig.js";
import { UPSTREAM_ACCOUNT_POLICY_DENIED } from "../../config/errorConfig.js";
import { ACCESS_DECISION } from "../../services/providerAccess.js";

import { verifyGoogleAccess, blockGoogleAccess } from "../../services/projectId.js";
import { googlePolicyDenial } from "../../services/googleEligibility.js";

function accessFailure(status = 503, resetsAtMs, reason) {
  return Object.assign(new Error("Google account access, tier or project could not be verified."), {
    code: "google_image_access_failed", status: [401, 403, 429, 502, 503, 504].includes(status) ? status : 503,
    allowAccountFallback: false, resetsAtMs, ...(reason && { [ACCESS_DECISION]: reason }),
  });
}

function buildImagePrompt(prompt, referenceCount) {
  const referenceInstruction = referenceCount > 0
    ? `Use all ${referenceCount} attached reference image${referenceCount === 1 ? "" : "s"} in the result. `
    : "";
  return `Generate an image as the final response. ${referenceInstruction}Do not answer with text only.\n\n${prompt}`;
}

export default {
  // Delegate to executor instead of building URL/headers/body manually
  useExecutor: true,

  async executeViaExecutor(model, body, credentials, log, { clientSignal, executorSignal, observeUsage, transport, googleAccess, imageDeadline, recheck } = {}) {
    clientSignal?.throwIfAborted();
    const slots = imageReferences(body).map(value => rasterReference(value));
    transport ||= createAccountTransport(credentials, { signal: clientSignal });

    // The executor only emits image_gen for image models. Never substitute
    // a different model (and potentially a different cost) for an unknown ID.
    if (!/image/i.test(model)) throw invalidImageReference("Unsupported image model");
    let targetModel = model;

    // Aspect ratio resolution: from body.aspect_ratio or body.size
    let ratio = null;
    if (body.aspect_ratio && typeof body.aspect_ratio === "string") {
      ratio = body.aspect_ratio.trim();
    } else if (body.size && typeof body.size === "string") {
      ratio = sizeToAspectRatio(body.size);
    }

    if (ratio) {
      const suffix = ratio.replace(":", "x");
      if (!targetModel.includes(suffix)) {
        targetModel = `${targetModel}-${suffix}`;
      }
    }

    // Verify the actual wire model before fetching any references or sending the
    // prompt. The account, egress and tier policy come from the selected route.
    const connectionId = googleAccess?.connectionId ?? credentials?.connectionId;
    const projectId = googleAccess?.projectId || credentials?.projectId;
    const accessToken = credentials?.accessToken;
    if ((credentials?.connectionId && credentials.connectionId !== connectionId) ||
        (credentials?.projectId && credentials.projectId !== projectId)) throw accessFailure();
    const proxyOptions = transport.proxyOptions;
    let access;
    try {
      access = await waitForImage(verifyGoogleAccess({
        provider: "antigravity", model: targetModel.replace(/-\d+x\d+$/, ""),
        connectionId, accessToken, projectId, proxyOptions, signal: clientSignal, policy: googleAccess?.policy,
      }), clientSignal);
    } catch (error) {
      clientSignal?.throwIfAborted();
      if (isAccountRoutingFailure(error) || error?.code === "ACCOUNT_REDIRECT_REFUSED") throw accessFailure(502);
      throw accessFailure();
    }
    clientSignal?.throwIfAborted();
    if (access?.eligible !== true || !access.projectId || (projectId && access.projectId !== projectId)) {
      throw accessFailure(access?.httpStatus, access?.resetsAtMs, access?.accountPolicyDenied && access.reason);
    }
    const restrict = policyReason => {
      blockGoogleAccess(connectionId, accessToken, "antigravity", proxyOptions, {
        access, wireModel: access.wireModel, projectId: access.projectId,
        code: UPSTREAM_ACCOUNT_POLICY_DENIED, policyReason,
      });
      return accessFailure(403, undefined, policyReason);
    };
    const executor = getExecutor("antigravity");
    if (!executor) throw new Error("Antigravity executor not found");

    if (slots.length) await resolveImageReferences(slots, clientSignal, transport, ANTIGRAVITY_REFERENCE_TIMEOUT_MS);
    clientSignal?.throwIfAborted();
    const parts = slots.map(({ mimeType, base64 }) => ({ inlineData: { mimeType, data: base64 } }));
    parts.push({ text: buildImagePrompt(body.prompt, slots.length) });

    const chatBody = {
      contents: [{ role: "user", parts }],
    };

    if (recheck) await recheck();
    imageDeadline?.check();
    const result = await waitForImage(executor.execute({
      model: targetModel,
      body: chatBody,
      stream: false,
      credentials: { ...credentials, connectionId, accessToken, projectId: access.projectId },
      log,
      signal: executorSignal || clientSignal,
      proxyOptions: transport.proxyOptions,
      transport,
    }), clientSignal, late => discardAccountResponse(late?.response));

    if (clientSignal?.aborted) {
      discardAccountResponse(result.response);
      clientSignal.throwIfAborted();
    }
    if (!result.response.ok) {
      const diagnostics = await parseMediaError(result.response, observeUsage, clientSignal, "antigravity");
      if (diagnostics[ACCESS_DECISION]) throw restrict(diagnostics[ACCESS_DECISION]);
      if ([HTTP_STATUS.UNAUTHORIZED, HTTP_STATUS.FORBIDDEN].includes(result.response.status)) {
        throw accessFailure(result.response.status);
      }
      const error = new Error(diagnostics.message || `HTTP ${result.response.status}`);
      error.status = result.response.status;
      // Explicit upstream marker: imageGenerationCore uses this to preserve the
      // real status (e.g. 404 for an unavailable model) instead of reporting a
      // generic 502 that would cool down healthy pooled accounts.
      error.upstreamStatus = result.response.status;
      error.allowAccountFallback = !diagnostics.noReplay && diagnostics.rejected && result.response.status === HTTP_STATUS.RATE_LIMITED;
      error.resetsAtMs = diagnostics.resetsAtMs;
      throw error;
    }

    const responseBody = await readImageProviderJson(result.response, clientSignal);
    observeUsage?.(responseBody);
    clientSignal?.throwIfAborted();
    const denial = googlePolicyDenial("antigravity", result.response.status, responseBody);
    if (denial) throw restrict(denial.reason);
    return responseBody;
  },

  normalize: (responseBody, prompt) => {
    const candidates = responseBody.candidates || responseBody.response?.candidates || [];
    const parts = candidates[0]?.content?.parts || [];
    const images = parts
      .map((p) => p.inlineData || p.inline_data)
      .filter((inlineData) => inlineData?.data)
      .map((inlineData) => ({ b64_json: inlineData.data }));

    if (images.length === 0) {
      const text = redactClientDiagnostic(parts.find(p => typeof p.text === "string" && p.text.trim())?.text);
      throw Object.assign(new Error(
        text
          ? `Antigravity returned text instead of an image: ${text}`
          : "Antigravity did not return an image."
      ), { code: "image_not_returned" });
    }

    return {
      created: nowSec(),
      data: images,
    };
  },
};
