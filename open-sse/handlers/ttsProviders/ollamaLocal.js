import { OLLAMA_PHONON_MODELS } from "../../config/ttsModels.js";
import { FETCH_CONNECT_TIMEOUT_MS, HTTP_STATUS } from "../../config/runtimeConfig.js";
import { MAX_BUFFERED_TTS_BYTES } from "../../config/mediaConfig.js";
import { completeErrorFraming, createErrorResult } from "../../utils/error.js";
import { createAccountTransport, discardAccountResponse, isAccountRoutingFailure } from "../../utils/accountTransport.js";
import { readMediaBody } from "../../utils/mediaBody.js";
import { audioRejection, audioTerminal } from "../audioTransport.js";
import { createAudioUsage } from "../audioUsage.js";
import { buildOllamaLocalEndpoint } from "../embeddingProviders/ollamaLocal.js";

const SPEECH_PATH = "/v1/audio/speech";
const DEFAULT_MODEL = "phonon";
const DEFAULT_VOICE = "default";
const MODEL_IDS = OLLAMA_PHONON_MODELS.map(({ id }) => id).sort((a, b) => b.length - a.length);

export const ollamaLocalEndpoint = (credentials) => buildOllamaLocalEndpoint(credentials, SPEECH_PATH);

function modelAndVoice(model, explicitVoice) {
  const modelId = typeof model === "string" && model ? model : DEFAULT_MODEL;
  // A standard body.voice makes the whole model field authoritative, including
  // a namespace which happens to have the same name as a known model.
  if (explicitVoice !== undefined) return { modelId, voice: explicitVoice };
  // Known model/voice routes are supported for the existing dashboard. An
  // unknown name may contain a slash (e.g. an Ollama namespace); never
  // reinterpret it as a voice or silently switch to a different model.
  const known = MODEL_IDS.find((id) => modelId.startsWith(`${id}/`));
  return known
    ? { modelId: known, voice: modelId.slice(known.length + 1) }
    : { modelId, voice: DEFAULT_VOICE };
}

const cancelled = () => audioTerminal(499, "Client closed request");
const localError = (message) => ({ ...createErrorResult(HTTP_STATUS.BAD_REQUEST, message), localFailure: true });

// Keep Ollama's actionable field diagnostics, but never include a rejected
// value, arbitrary server prose, or a private model/voice in an error.
function localDiagnostic(body, status) {
  if (![200, 400, 404, 422].includes(status)) return;
  const error = body?.error;
  const message = typeof error === "string" ? error : error?.message;
  if (typeof message !== "string") return;
  if (status === 404 && MODEL_IDS.some(id => message === `model '${id}' not found`)) return { status, message };
  if (!/^(?:model|voice|input|speed|instructions|response_format) (?:must be specified|is required|not found|missing)\.?$/i.test(message)) return;
  const validation = ["invalid_parameter", "missing_parameter", "invalid_value", "unsupported_parameter"].includes(error?.code)
    && error.param === message.split(" ", 1)[0].toLowerCase();
  return validation
    ? { status: 400, message, type: "invalid_request_error", code: error.code, param: error.param }
    : { status: status === 200 ? 502 : status, message };
}

export default {
  // Return a full result so ttsCore preserves the upstream status and bytes.
  // The HTTP handler supplies the client signal and standard OpenAI voice.
  async synthesize(text, model, credentials, responseFormat = "wav", options = {}) {
    const clientSignal = options.signal;
    if (clientSignal?.aborted) return cancelled();
    if (typeof text !== "string" || !text.trim()) return localError("Missing required field: input");
    if (!credentials || typeof credentials !== "object") return localError("No active connection configured");
    if (!["wav", "pcm", "json"].includes(responseFormat)) {
      return localError("Unsupported response_format: use wav, pcm or json");
    }
    if (options.voice !== undefined && (typeof options.voice !== "string" || !options.voice.trim())) {
      return localError("voice must be a non-empty string");
    }
    let url;
    try { url = ollamaLocalEndpoint(credentials); } catch (error) { return localError(error.message); }
    const { modelId, voice } = modelAndVoice(model, options.voice);
    if (options.audio) options.audio.model = modelId;
    if (!voice) return localError("voice must be a non-empty string");
    const format = responseFormat === "json" ? "wav" : responseFormat;
    const body = { model: modelId, input: text, voice, response_format: format };
    // Let the upstream validate these optional OpenAI fields rather than
    // silently discarding an explicit caller request.
    if (options.speed !== undefined) body.speed = options.speed;
    if (options.instructions !== undefined) body.instructions = options.instructions;
    const headers = { "Content-Type": "application/json" };
    if (credentials?.apiKey) headers.Authorization = `Bearer ${credentials.apiKey}`;
    const transport = options.fetch ? options : createAccountTransport(credentials, { signal: clientSignal, proxyOptions: options.proxyOptions });
    const deadline = AbortSignal.timeout(FETCH_CONNECT_TIMEOUT_MS);
    const signal = clientSignal ? AbortSignal.any([clientSignal, deadline]) : deadline;
    try {
      const res = await transport.fetch(url, {
        method: "POST", headers, body: JSON.stringify(body), signal, redirect: "error",
      });
      if (clientSignal?.aborted) {
        discardAccountResponse(res);
        return cancelled();
      }
      const contentType = (res.headers.get("content-type") || "").toLowerCase().split(";")[0].trim();
      if (!res.ok || contentType === "application/json" || contentType.endsWith("+json") || contentType.startsWith("text/")) {
        return await audioRejection(res, "Ollama Local", {
          signal, localDiagnostic, audio: options.audio ?? createAudioUsage("ollama-local", "TTS"),
        });
      }
      const acceptedAudioTypes = format === "wav"
        ? ["audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave"]
        : ["audio/pcm", "audio/l16"];
      if (contentType && contentType !== "application/octet-stream" && !acceptedAudioTypes.includes(contentType)) {
        discardAccountResponse(res);
        return audioTerminal(HTTP_STATUS.BAD_GATEWAY, "Ollama Local returned an unexpected audio format");
      }
      const audio = await readMediaBody(res, { signal, timeoutMs: FETCH_CONNECT_TIMEOUT_MS, maxBytes: MAX_BUFFERED_TTS_BYTES });
      if (clientSignal?.aborted) return cancelled();
      if (!audio.length || !completeErrorFraming(res, audio.length)) return audioTerminal(HTTP_STATUS.BAD_GATEWAY, "Ollama Local returned empty or incomplete audio");
      // Raw PCM is arbitrary bytes. In particular, do not sniff it for JSON:
      // valid audio can happen to contain a complete JSON-looking byte sequence.
      if (responseFormat === "json") {
        return { success: true, response: Response.json({ audio: audio.toString("base64"), format }, { headers: { "Access-Control-Allow-Origin": "*" } }) };
      }
      return { success: true, response: new Response(audio, { headers: {
        "Content-Type": `audio/${format}`, "Content-Length": String(audio.length), "Access-Control-Allow-Origin": "*",
      } }) };
    } catch (error) {
      if (clientSignal?.aborted) return cancelled();
      if (isAccountRoutingFailure(error)) return audioTerminal(HTTP_STATUS.BAD_GATEWAY, "Configured TTS account route is unavailable");
      const message = deadline.aborted ? "Ollama Local TTS timed out" : "Ollama Local TTS request failed";
      return audioTerminal(HTTP_STATUS.BAD_GATEWAY, message);
    }
  },
};
