// Google Translate TTS (no auth) — scrape token + batchexecute RPC
import { discardTtsBody, getTtsTransport, readTtsText, UA } from "./_base.js";
import { audioRejection } from "../audioTransport.js";
import { MediaBodyError } from "../../utils/mediaBody.js";

let _idx = 0;

async function getToken(fetch, signal) {
  const res = await fetch("https://translate.google.com/", { signal, headers: { "User-Agent": UA } });
  if (!res.ok) { discardTtsBody(res); throw new Error(`Google translate fetch failed: ${res.status}`); }
  const html = await readTtsText(res, signal);
  const fSid = html.match(/"FdrFJe":"(.*?)"/)?.[1];
  const bl = html.match(/"cfb2h":"(.*?)"/)?.[1];
  if (!fSid || !bl) throw new Error("Failed to parse Google token");
  return { "f.sid": fSid, bl };
}

export default {
  noAuth: true,
  async synthesize(text, model, credentials, _responseFormat, options = {}) {
    const { fetch, signal } = getTtsTransport(credentials, options);
    const lang = model || "en";
    const token = await getToken(fetch, signal);
    const rpcId = "jQ1olc";
    const reqId = (++_idx * 100000) + Math.floor(1000 + Math.random() * 9000);
    const query = new URLSearchParams({
      rpcids: rpcId,
      "f.sid": token["f.sid"],
      bl: token.bl,
      hl: lang,
      "soc-app": 1, "soc-platform": 1, "soc-device": 1,
      _reqid: reqId,
      rt: "c",
    });
    const payload = [text, lang, null, "undefined", [0]];
    const body = new URLSearchParams();
    body.append("f.req", JSON.stringify([[[rpcId, JSON.stringify(payload), null, "generic"]]]));
    const res = await fetch(`https://translate.google.com/_/TranslateWebserverUi/data/batchexecute?${query}`, {
      signal,
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "Referer": "https://translate.google.com/" },
      body: body.toString(),
    });
    if (!res.ok) return audioRejection(res, "Google Speech", options);
    const data = await readTtsText(res, signal);
    // Batch responses have a variable prelude and may include other RPCs.
    // Only the requested entry can supply speech; never retry a null result.
    for (const [line] of data.matchAll(/^[\t ]*\[[^\n]*/gm)) {
      const records = JSON.parse(line);
      const entry = records.find(record => Array.isArray(record) && record[1] === rpcId);
      if (!entry) continue;
      const clip = typeof entry[2] === "string" ? JSON.parse(entry[2]) : null;
      if (Array.isArray(clip) && typeof clip[0] === "string" && clip[0].length >= 100) {
        return { base64: clip[0], format: "mp3" };
      }
      break;
    }
    throw new MediaBodyError("invalid_media_body", "Google Translate returned no speech audio");
  },
};
