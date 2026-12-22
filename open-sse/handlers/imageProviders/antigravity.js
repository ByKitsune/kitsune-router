// Antigravity image adapter - delegates to the executor for correct request
// envelope (project, model, requestType, sessionId) and auth headers.
import { nowSec, parseMediaError, sizeToAspectRatio } from "./_base.js";
import { getExecutor } from "../../executors/index.js";
import { detectImageMime, fetchImageAsBase64, parseDataUri } from "../../translator/concerns/image.js";
import { createAccountTransport, hasAccountProxyPolicy, isAccountRoutingFailure } from "../../utils/accountTransport.js";
import { HTTP_STATUS } from "../../config/runtimeConfig.js";

import { verifyGoogleAccess, blockGoogleAccess } from "../../services/projectId.js";
import { googlePolicyDenial } from "../../services/googleEligibility.js";

function accessFailure(status = 503) {
  return Object.assign(new Error("Google account access, tier or project could not be verified."), {
    code: "google_image_access_failed", status: [401, 403, 502, 503].includes(status) ? status : 503,
    allowAccountFallback: false,
  });
}

// Convert image input (data URI, remote URL, or raw base64) to Gemini inlineData.
async function resolveImageInput(input, signal, transport) {
  if (!input || typeof input !== "string") return null;

  let parsed = parseDataUri(input);

  if (!parsed && /^https?:\/\//i.test(input)) {
    // This public-IP-pinned loader cannot delegate DNS validation to a proxy.
    // Never silently download outside an explicitly selected account route.
    if (hasAccountProxyPolicy(transport?.proxyOptions)) {
      throw new Error("[ProxyFetch] Remote image references require inline data when an account proxy is configured");
    }
    const fetched = await fetchImageAsBase64(input, { timeoutMs: 15000, signal });
    signal?.throwIfAborted();
    parsed = fetched ? parseDataUri(fetched.url) : null;
  }

  if (parsed?.mimeType?.startsWith("image/")) {
    const detectedMime = detectImageMime(Buffer.from(parsed.base64.slice(0, 32), "base64"));
    return { inlineData: { mimeType: detectedMime || parsed.mimeType, data: parsed.base64 } };
  }

  // Raw base64 string (assume PNG)
  if (/^[A-Za-z0-9+/]/.test(input) && input.length > 100 && !input.startsWith("http")) {
    return { inlineData: { mimeType: "image/png", data: input } };
  }

  return null;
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

    // Collect all image inputs (single image or array of images)
    const imageInputs = [];
    if (Array.isArray(body.images)) imageInputs.push(...body.images);
    if (Array.isArray(body.image)) imageInputs.push(...body.image);
    else if (body.image) imageInputs.push(body.image);

    const parts = [];
    for (const input of imageInputs) {
      const inlineData = await resolveImageInput(input, clientSignal, transport);
      clientSignal?.throwIfAborted();
      if (!inlineData) {
        const error = new Error("Invalid reference image. Use a data URL, HTTP(S) URL, or raw base64 image.");
        error.status = 400;
        error.retryable = false;
        throw error;
      }
      parts.push(inlineData);
    }

    parts.push({ text: buildImagePrompt(body.prompt, imageInputs.length) });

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
      await result.response.body?.cancel().catch(() => {});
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

    const responseBody = await result.response.json();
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
      const text = parts.map((p) => p.text).filter(Boolean).join(" ").trim();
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
