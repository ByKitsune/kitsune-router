// Antigravity image adapter - delegates to the executor for correct request
// envelope (project, model, requestType, sessionId) and auth headers.
import { invalidImageReference, nowSec, parseMediaError, readImageProviderJson, resolveImageReferences, sizeToAspectRatio } from "./_base.js";
import { imageReferences, rasterReference } from "./references.js";
import { googleImageData } from "./results.js";
import { getProviderModels } from "../../config/providerModels.js";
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
  singleImage: true,
  responseFormat: "b64_json",

  async executeViaExecutor(model, body, credentials, log, { clientSignal, executorSignal, observeUsage, transport, googleAccess, imageDeadline, recheck } = {}) {
    clientSignal?.throwIfAborted();
    const slots = imageReferences(body).map(value => rasterReference(value));
    transport ||= createAccountTransport(credentials, { signal: clientSignal });

    // The executor emits image_gen only for its own supported image models.
    // A name containing "image" is not sufficient to establish that contract.
    const suffix = /-(\d+x\d+)$/.exec(model);
    const wireModel = suffix ? model.slice(0, suffix.index) : model;
    if (!getProviderModels("antigravity").some(row => row.kind === "image" && row.id === wireModel)) {
      throw Object.assign(invalidImageReference("Unsupported image model"), { code: "model_not_supported" });
    }
    let ratio = suffix && sizeToAspectRatio(suffix[1]);
    for (const size of [body.aspect_ratio, body.size]) {
      if (size == null || size === "auto") continue;
      const requested = sizeToAspectRatio(size);
      if (ratio && ratio !== requested) throw invalidImageReference("Conflicting image aspect ratios");
      ratio = requested;
    }
    const targetModel = ratio ? `${wireModel}-${ratio.replace(":", "x")}` : wireModel;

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
        provider: "antigravity", model: wireModel, googleAccount: credentials?._writeFence?.connection ?? credentials,
        connectionId, accessToken, projectId, proxyOptions, signal: clientSignal, policy: googleAccess?.policy,
      }), clientSignal);
    } catch (error) {
      clientSignal?.throwIfAborted();
      if (isAccountRoutingFailure(error) || error?.code === "ACCOUNT_REDIRECT_REFUSED") throw accessFailure(502);
      throw accessFailure();
    }
    clientSignal?.throwIfAborted();
    if (access?.eligible !== true || !access.projectId || (projectId && access.projectId !== projectId) ||
        (access.wireModel != null && access.wireModel !== wireModel)) {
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
      if (!diagnostics.requestScoped && [HTTP_STATUS.UNAUTHORIZED, HTTP_STATUS.FORBIDDEN].includes(result.response.status)) {
        throw accessFailure(result.response.status);
      }
      throw Object.assign(new Error(diagnostics.message || `HTTP ${result.response.status}`), diagnostics, {
        upstreamStatus: diagnostics.statusCode,
        allowAccountFallback: !diagnostics.noReplay && diagnostics.rejected && result.response.status === HTTP_STATUS.RATE_LIMITED,
      });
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
    const images = googleImageData(parts);

    if (images.length === 0) {
      const text = redactClientDiagnostic(parts.find(p => p?.thought !== true && typeof p?.text === "string" && p.text.trim())?.text);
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
