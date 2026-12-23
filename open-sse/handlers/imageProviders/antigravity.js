// Antigravity image adapter - delegates to the executor for correct request
// envelope (project, model, requestType, sessionId) and auth headers.
import { invalidImageReference, nowSec, parseMediaError, readImageProviderJson, resolveImageReferences, sizeToAspectRatio } from "./_base.js";
import { getExecutor } from "../../executors/index.js";
import { detectImageMime, parseDataUri } from "../../translator/concerns/image.js";
import { createAccountTransport, discardAccountResponse, isAccountRoutingFailure } from "../../utils/accountTransport.js";
import { redactClientDiagnostic } from "../../utils/clientErrors.js";
import { ANTIGRAVITY_REFERENCE_TIMEOUT_MS, MAX_IMAGE_REFERENCES } from "../../config/mediaConfig.js";
import { HTTP_STATUS } from "../../config/runtimeConfig.js";

import { verifyGoogleAccess, blockGoogleAccess } from "../../services/projectId.js";
import { googlePolicyDenial } from "../../services/googleEligibility.js";

function accessFailure(status = 503) {
  return Object.assign(new Error("Google account access, tier or project could not be verified."), {
    code: "google_image_access_failed", status: [401, 403, 502, 503].includes(status) ? status : 503,
    allowAccountFallback: false,
  });
}

function imageReference(input) {
  if (typeof input !== "string" || !input) throw invalidImageReference();
  if (/^https?:\/\//i.test(input)) return input;

  const parsed = parseDataUri(input);
  if (parsed?.mimeType.startsWith("image/")) {
    const detected = detectImageMime(Buffer.from(parsed.base64.slice(0, 32), "base64"));
    return { mimeType: detected || parsed.mimeType, base64: parsed.base64 };
  }
  if (input.length > 100 && /^[A-Za-z0-9+/]/.test(input)) {
    return { mimeType: "image/png", base64: input };
  }
  throw invalidImageReference();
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

  // Stubs - required by imageGenerationCore interface but unused with useExecutor
  buildUrl: () => "",
  buildHeaders: () => ({}),
  buildBody: () => ({}),

  async executeViaExecutor(model, body, credentials, log, { clientSignal, observeUsage, transport, googleAccess } = {}) {
    clientSignal?.throwIfAborted();
    transport ||= createAccountTransport(credentials, { signal: clientSignal });

    // Ensure we use an image model for image generation
    const isImageModel = (m) => /image|imagen|image-generation/i.test(m || "");
    let targetModel = isImageModel(model) ? model : "gemini-3.1-flash-image";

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
      access = await verifyGoogleAccess({
        provider: "antigravity", model: targetModel.replace(/-\d+x\d+$/, ""),
        connectionId, accessToken, projectId, proxyOptions, signal: clientSignal, policy: googleAccess?.policy,
      });
    } catch (error) {
      clientSignal?.throwIfAborted();
      if (isAccountRoutingFailure(error) || error?.code === "ACCOUNT_REDIRECT_REFUSED") throw accessFailure(502);
      throw accessFailure();
    }
    clientSignal?.throwIfAborted();
    if (access?.eligible !== true || !access.projectId || (projectId && access.projectId !== projectId)) {
      throw accessFailure(access?.httpStatus);
    }
    const executor = getExecutor("antigravity");
    if (!executor) throw new Error("Antigravity executor not found");

    const images = body.images ?? [];
    if (!Array.isArray(images)) throw invalidImageReference("images must be an array");
    const additional = body.image == null ? [] : Array.isArray(body.image) ? body.image : [body.image];
    if (images.length + additional.length > MAX_IMAGE_REFERENCES) throw invalidImageReference("Too many reference images");
    const slots = images.map(imageReference);
    for (const input of additional) slots.push(imageReference(input));
    if (slots.length) await resolveImageReferences(slots, clientSignal, transport, ANTIGRAVITY_REFERENCE_TIMEOUT_MS);
    clientSignal?.throwIfAborted();
    const parts = slots.map(({ mimeType, base64 }) => ({ inlineData: { mimeType, data: base64 } }));
    parts.push({ text: buildImagePrompt(body.prompt, slots.length) });

    const chatBody = {
      contents: [{ role: "user", parts }],
    };

    const result = await executor.execute({
      model: targetModel,
      body: chatBody,
      stream: false,
      credentials: { ...credentials, connectionId, accessToken, projectId: access.projectId },
      log,
      signal: clientSignal,
      proxyOptions: transport?.proxyOptions,
      transport,
    });

    if (clientSignal?.aborted) {
      discardAccountResponse(result.response);
      clientSignal.throwIfAborted();
    }
    if (!result.response.ok) {
      let denied = false;
      const diagnostics = await parseMediaError(result.response, value => {
        denied = !!googlePolicyDenial("antigravity", result.response.status, value);
        observeUsage?.(value);
      }, clientSignal);
      if (denied && diagnostics.bodyComplete) blockGoogleAccess(connectionId, accessToken, "antigravity", proxyOptions);
      if ([HTTP_STATUS.UNAUTHORIZED, HTTP_STATUS.FORBIDDEN].includes(result.response.status)) {
        throw accessFailure(result.response.status);
      }
      const error = new Error(diagnostics.message || `HTTP ${result.response.status}`);
      error.status = result.response.status;
      // Explicit upstream marker: imageGenerationCore uses this to preserve the
      // real status (e.g. 404 for an unavailable model) instead of reporting a
      // generic 502 that would cool down healthy pooled accounts.
      error.upstreamStatus = result.response.status;
      error.allowAccountFallback = diagnostics.bodyComplete && result.response.status === HTTP_STATUS.RATE_LIMITED;
      error.resetsAtMs = diagnostics.resetsAtMs;
      throw error;
    }

    const responseBody = await readImageProviderJson(result.response, clientSignal);
    observeUsage?.(responseBody);
    clientSignal?.throwIfAborted();
    if (googlePolicyDenial("antigravity", result.response.status, responseBody)) {
      blockGoogleAccess(connectionId, accessToken, "antigravity", proxyOptions);
      throw accessFailure(403);
    }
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
      throw new Error(
        text
          ? `Antigravity returned text instead of an image: ${text}`
          : "Antigravity did not return an image."
      );
    }

    return {
      created: nowSec(),
      data: images,
    };
  },
};
