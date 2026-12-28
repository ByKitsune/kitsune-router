import { Buffer } from "node:buffer";
import { readTtsJson } from "./_base.js";
import { audioRejection } from "../audioTransport.js";
import { MediaBodyError } from "../../utils/mediaBody.js";

function hexToBase64(audioHex) {
  const clean = typeof audioHex === "string" ? audioHex.trim() : "";
  if (!clean) throw new Error("MiniMax TTS returned no audio");
  if (clean.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(clean)) {
    throw new Error("MiniMax TTS returned invalid audio");
  }
  return Buffer.from(clean, "hex").toString("base64");
}

// MiniMax T2A HTTP: returns hex-encoded audio in non-streaming mode.
export default async function minimaxTts({ baseUrl, apiKey, text, modelId, voiceId, fetch = globalThis.fetch, signal, audio, speed, responseFormat }) {
  const format = responseFormat === "json" ? "mp3" : responseFormat ?? "mp3";
  const res = await fetch(baseUrl, {
    signal,
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: modelId || "speech-2.8-hd",
      text,
      stream: false,
      language_boost: "auto",
      output_format: "hex",
      voice_setting: {
        voice_id: voiceId || "English_expressive_narrator",
        speed: speed ?? 1,
        vol: 1,
        pitch: 0,
      },
      audio_setting: {
        sample_rate: format === "pcm" ? 24000 : 32000,
        ...(format === "mp3" && { bitrate: 128000 }),
        format,
        channel: 1,
      },
    }),
  });

  if (!res.ok) return audioRejection(res, "MiniMax Speech", { signal, audio });
  const data = await readTtsJson(res, signal, audio);
  const baseResp = data.base_resp || data.baseResp || {};
  const statusCode = Number(baseResp.status_code ?? baseResp.statusCode ?? 0);
  if (statusCode !== 0) {
    throw new MediaBodyError("invalid_media_body", statusCode === 1008 ? "MiniMax TTS: insufficient quota" : "MiniMax TTS upstream error");
  }
  const reported = data.extra_info?.audio_format ?? data.extraInfo?.audioFormat;
  if ((data.data?.status != null && data.data.status !== 2) || (reported != null && reported !== format)) {
    throw new MediaBodyError("invalid_media_body", "MiniMax returned incomplete or unexpected speech audio");
  }
  return { base64: hexToBase64(data.data?.audio), format };
}
