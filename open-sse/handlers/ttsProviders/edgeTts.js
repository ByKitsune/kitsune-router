// Microsoft Edge / Bing TTS (no auth) — via Bing translator endpoint
import { discardTtsBody, getTtsTransport, responseToBase64, readTtsJson, readTtsText, UA } from "./_base.js";
import { audioRejection } from "../audioTransport.js";
import { invalidSpeech } from "./parameters.js";

const REFRESH_MS = 5 * 60 * 1000; // token TTL ~1h, refresh early
const VOICES_TTL = 24 * 60 * 60 * 1000;

const cache = { token: null, tokenTime: 0 };
let _voicesCache = null;
let _voicesCacheTime = 0;

async function getToken(fetch, signal) {
  const now = Date.now();
  if (cache.token && now - cache.tokenTime < REFRESH_MS) return cache.token;
  const res = await fetch("https://www.bing.com/translator", {
    signal,
    headers: { "User-Agent": UA, "Accept-Language": "vi,en-US;q=0.9,en;q=0.8" },
  });
  if (!res.ok) { discardTtsBody(res); throw new Error(`Bing translator fetch failed: ${res.status}`); }
  const rawCookies = res.headers.getSetCookie?.() || [];
  const cookie = rawCookies.map((c) => c.split(";")[0]).join("; ");
  const html = await readTtsText(res, signal);
  const match = html.match(/params_AbusePreventionHelper\s*=\s*\[([^,]+),([^,]+),/);
  if (!match) throw new Error("Failed to parse Bing token");
  cache.token = { key: match[1], token: match[2].replace(/"/g, ""), cookie };
  cache.tokenTime = now;
  return cache.token;
}

async function ttsRequest(text, voiceId, token, fetch, signal) {
  const parts = voiceId.split("-");
  const xmlLang = parts.slice(0, 2).join("-");
  const escaped = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const ssml = `<speak version='1.0' xml:lang='${xmlLang}'><voice xml:lang='${xmlLang}' name='${voiceId}'><prosody rate='0.00%'>${escaped}</prosody></voice></speak>`;
  const body = new URLSearchParams();
  body.append("ssml", ssml);
  body.append("token", token.token);
  body.append("key", token.key);
  return fetch("https://www.bing.com/tfettts?isVertical=1&&IG=1&IID=translator.5023&SFX=1", {
    signal,
    method: "POST",
    body: body.toString(),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "Accept": "*/*",
      "Origin": "https://www.bing.com",
      "Referer": "https://www.bing.com/translator",
      "User-Agent": UA,
      ...(token.cookie ? { "Cookie": token.cookie } : {}),
    },
  });
}

export async function fetchEdgeTtsVoices(options = {}) {
  const { fetch, signal } = getTtsTransport(null, options);
  signal?.throwIfAborted();
  const now = Date.now();
  if (_voicesCache && now - _voicesCacheTime < VOICES_TTL) return _voicesCache;
  const res = await fetch(
    "https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/voices/list?trustedclienttoken=6A5AA1D4EAFF4E9FB37E23D68491D6F4",
    { signal, headers: { "User-Agent": UA } }
  );
  if (!res.ok) { discardTtsBody(res); throw new Error(`Edge TTS voices fetch failed: ${res.status}`); }
  const voices = await readTtsJson(res, signal);
  _voicesCache = voices;
  _voicesCacheTime = now;
  return voices;
}

export default {
  noAuth: true,
  async synthesize(text, model, credentials, responseFormat, options = {}) {
    const { fetch, signal } = getTtsTransport(credentials, options);
    const voiceId = model || "vi-VN-HoaiMyNeural";
    if (!/^[a-z]{2,3}-[a-z0-9-]+$/i.test(voiceId)) return invalidSpeech("Invalid Edge voice ID", "voice");
    const token = await getToken(fetch, signal);
    const res = await ttsRequest(text, voiceId, token, fetch, signal);
    if (!res.ok) {
      if ((res.status === 401 || res.status === 403) && cache.token === token) cache.token = null;
      return audioRejection(res, "Edge speech", options);
    }
    return responseToBase64(res, "mp3", signal, responseFormat, 1024, options.audio);
  },
};
