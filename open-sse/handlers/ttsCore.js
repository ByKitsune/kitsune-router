import { Buffer } from "node:buffer";
import { createErrorResult } from "../utils/error.js";
import { HTTP_STATUS } from "../config/runtimeConfig.js";
import { getTtsAdapter, synthesizeViaConfig } from "./ttsProviders/index.js";
import { getTtsTransport } from "./ttsProviders/_base.js";
import { discardAccountResponse, isAccountRoutingFailure } from "../utils/accountTransport.js";
import { MediaBodyError } from "../utils/mediaBody.js";
import { OPENAI_SPEECH_MIME_TYPES } from "../config/mediaConfig.js";
import { AudioProviderError, audioTerminal, isAudioBase64 } from "./audioTransport.js";
import { createAudioUsage } from "./audioUsage.js";
import { speechParameters } from "./ttsProviders/parameters.js";

// Re-export voice fetchers + voices APIs for backward compat with existing routes
export {
  VOICE_FETCHERS,
  fetchEdgeTtsVoices,
  fetchLocalDeviceVoices,
  fetchElevenLabsVoices,
} from "./ttsProviders/index.js";

// ── Response Formatter (DRY) ───────────────────────────────────
function createTtsResponse(base64Audio, format, responseFormat) {
  if (!Object.hasOwn(OPENAI_SPEECH_MIME_TYPES, format) || (responseFormat && responseFormat !== "json" && responseFormat !== format)
    || !isAudioBase64(base64Audio) || (format === "pcm" && Buffer.byteLength(base64Audio, "base64") % 2)) {
    throw new MediaBodyError("invalid_media_body", "Invalid speech provider audio");
  }
  // JSON format: return base64 encoded audio
  if (responseFormat === "json") {
    return {
      success: true,
      response: new Response(JSON.stringify({ audio: base64Audio, format }), {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      }),
    };
  }

  // Binary format (default): return raw audio
  const audioBuffer = Buffer.from(base64Audio, "base64");
  return {
    success: true,
    response: new Response(audioBuffer, {
      headers: {
        "Content-Type": OPENAI_SPEECH_MIME_TYPES[format],
        "Content-Length": String(audioBuffer.length),
        "Access-Control-Allow-Origin": "*",
      },
    }),
  };
}

// ── Core handler ───────────────────────────────────────────────
/**
 * Synthesize text to audio. Provider logic lives in `./ttsProviders/{id}.js`
 * or is dispatched generically via `ttsConfig.format`.
 *
 * @returns {Promise<{success, response, status?, error?}>}
 */
export async function handleTtsCore({ provider, model, input, credentials, responseFormat, language, style, signal, proxyOptions, voice, speed, instructions, parameters, audio = createAudioUsage(provider, "TTS") }) {
  if (signal?.aborted) return audioTerminal(499, "Client closed request");
  if (typeof input !== "string" || !input.trim()) {
    return createErrorResult(HTTP_STATUS.BAD_REQUEST, "Missing required field: input");
  }

  try {
    const speech = parameters ?? speechParameters(provider, model, responseFormat, { language, voice, style, speed, instructions, input });
    if (speech.success === false) return speech;
    responseFormat = speech.responseFormat;
    const transport = getTtsTransport(credentials, { signal, proxyOptions, audio });
    const adapter = getTtsAdapter(provider);
    const options = { language, style, ...transport, voice, ...speech.options };
    const result = adapter
      ? await adapter.synthesize(provider === "gemini" ? input : input.trim(), model, credentials, responseFormat, options)
      : await synthesizeViaConfig(provider, input.trim(), model, credentials, { ...options, responseFormat });
    if (signal?.aborted) {
      discardAccountResponse(result?.response);
      return audioTerminal(499, "Client closed request");
    }
    if (result?.success !== undefined) return result;
    if (result) return createTtsResponse(result.base64, result.format, responseFormat);

    return createErrorResult(HTTP_STATUS.BAD_REQUEST, `Provider '${provider}' does not support TTS via this route.`);
  } catch (err) {
    if (signal?.aborted) return audioTerminal(499, "Client closed request");
    if (err instanceof AudioProviderError) return err.result;
    if (err?.code === "TTS_HEADER_TIMEOUT") return audioTerminal(408, "TTS response headers timed out");
    if (err instanceof MediaBodyError) {
      const status = err.code === "media_body_timeout" ? 504 : HTTP_STATUS.BAD_GATEWAY;
      return audioTerminal(status, err.message);
    }
    if (isAccountRoutingFailure(err)) return audioTerminal(HTTP_STATUS.BAD_GATEWAY, "Configured TTS account route is unavailable");
    return audioTerminal(HTTP_STATUS.BAD_GATEWAY, "Could not confirm speech synthesis outcome");
  }
}
