import { getProviderConnections } from "@/lib/localDb";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { VOICE_FETCHERS, fetchElevenLabsVoices } from "open-sse/handlers/ttsCore.js";
import { discardTtsBody, getTtsTransport, readTtsJson } from "open-sse/handlers/ttsProviders/_base.js";

const REGION_NAMES = new Intl.DisplayNames(["en"], { type: "region" });
const LANGUAGE_NAMES = new Intl.DisplayNames(["en"], { type: "language" });

function displayName(names, code) {
  try { return names.of(code); }
  catch { return code; }
}

function groupVoices(voices, deduplicate = false) {
  const byLang = Object.create(null);
  for (const voice of voices) {
    const lang = voice.lang;
    byLang[lang] ??= { code: lang, name: displayName(LANGUAGE_NAMES, lang), voices: [] };
    const group = byLang[lang].voices;
    if (!deduplicate || !group.some(entry => entry.id === voice.id)) group.push(voice);
  }
  const languages = Object.values(byLang).sort((a, b) => a.name.localeCompare(b.name));
  return { languages, byLang };
}

function voiceError(error, signal, fallback) {
  if (signal?.aborted) return { status: 499, error: "Client closed request" };
  if (error?.code === "TTS_HEADER_TIMEOUT") return { status: 408, error: "TTS response headers timed out" };
  return { status: 502, error: fallback };
}

export async function listGenericTtsVoices(provider, { lang, apiKey, signal } = {}) {
  if (!Object.hasOwn(VOICE_FETCHERS, provider)) {
    return { status: 400, error: `Provider '${provider}' does not support voice listing` };
  }
  try {
    signal?.throwIfAborted();
    const fetcher = VOICE_FETCHERS[provider];
    const raw = provider === "elevenlabs" ? await fetcher(apiKey, { signal }) : await fetcher({ signal });
    signal?.throwIfAborted();
    let voices = raw.map(voice => {
      if (provider === "local-device") {
        return {
          id: voice.id, name: voice.name, lang: voice.lang, country: voice.country, gender: voice.gender,
          locale: voice.locale.replace("_", "-"),
          countryName: displayName(REGION_NAMES, voice.country),
          langName: displayName(LANGUAGE_NAMES, voice.lang),
        };
      }
      if (provider === "elevenlabs" || provider === "gemini") {
        const locale = voice.labels?.language || "en";
        const code = locale.split("-")[0];
        return {
          id: voice.voice_id, name: voice.name, locale, lang: code, country: "", countryName: "",
          langName: displayName(LANGUAGE_NAMES, code), gender: voice.labels?.gender || "", category: voice.category,
        };
      }
      const [code, country] = voice.Locale.split("-");
      return {
        id: voice.ShortName,
        name: (voice.FriendlyName || voice.ShortName).replace("Microsoft ", "").replace(/ Online \(Natural\) - /g, " ("),
        locale: voice.Locale, lang: code, country: country || "",
        countryName: displayName(REGION_NAMES, country || code),
        langName: displayName(LANGUAGE_NAMES, code), gender: voice.Gender,
      };
    });
    if (lang) {
      const requested = lang.replace("_", "-").toLowerCase();
      voices = voices.filter(voice => voice.lang.toLowerCase() === requested || voice.locale.toLowerCase() === requested);
    }
    return { data: { voices, ...groupVoices(voices) } };
  } catch (error) {
    return voiceError(error, signal, "Failed to fetch voices");
  }
}

const STORED_VOICE_PROVIDERS = {
  elevenlabs: { name: "ElevenLabs" },
  deepgram: { name: "Deepgram", url: "https://api.deepgram.com/v1/models", scheme: "Token" },
  inworld: { name: "Inworld", url: "https://api.inworld.ai/tts/v1/voices", scheme: "Basic" },
};

function normalizeStoredVoices(provider, data) {
  if (provider === "elevenlabs") {
    return data.flatMap(voice => {
      const primary = voice.labels?.language || "en";
      const verified = (voice.verified_languages || []).map(entry => entry.language).filter(Boolean);
      return [...new Set([primary, ...verified])].map(lang => ({
        id: voice.voice_id, name: voice.name, gender: voice.labels?.gender || "", lang,
        free_users_allowed: voice.category === "premade" || voice.is_owner === true,
      }));
    });
  }
  if (provider === "deepgram") {
    return (data.tts || []).flatMap(model => {
      const id = model.canonical_name || model.name;
      const languages = Array.isArray(model.languages) && model.languages.length
        ? model.languages
        : [model.canonical_name?.split("-").pop() || "en"];
      return languages.map(lang => ({
        id, name: model.name || id,
        gender: model.metadata?.tags?.find(tag => tag === "masculine" || tag === "feminine") || "", lang,
      }));
    });
  }
  return (data.voices || []).flatMap(voice => {
    const languages = Array.isArray(voice.languages) && voice.languages.length ? voice.languages : ["en"];
    return languages.map(lang => ({
      id: voice.voiceId, name: voice.displayName || voice.voiceId, gender: voice.gender || "", lang,
    }));
  });
}

/** Load the same stored-account catalog for the gateway and dashboard routes. */
export async function listStoredTtsVoices(provider, { lang, signal } = {}) {
  if (!Object.hasOwn(STORED_VOICE_PROVIDERS, provider)) return { status: 400, error: "Unsupported voice provider" };
  const config = STORED_VOICE_PROVIDERS[provider];
  try {
    signal?.throwIfAborted();
    const [account] = await getProviderConnections({ provider, isActive: true });
    signal?.throwIfAborted();
    if (!account?.apiKey) return { status: 400, error: `No ${config.name} connection found` };

    const sourcePolicy = account.providerSpecificData || {};
    const proxyOptions = sourcePolicy.proxyPoolId && sourcePolicy.proxyPoolId !== "__none__"
      ? await resolveConnectionProxyConfig(sourcePolicy) : sourcePolicy;
    let upstream;
    if (provider === "elevenlabs") {
      upstream = await fetchElevenLabsVoices(account.apiKey, { credentials: account, proxyOptions, signal });
    } else {
      const transport = getTtsTransport(account, { signal, proxyOptions });
      const response = await transport.fetch(config.url, { headers: { Authorization: `${config.scheme} ${account.apiKey}` } });
      if (!response.ok) {
        discardTtsBody(response);
        return { status: 502, error: `${config.name} voice API returned HTTP ${response.status}` };
      }
      upstream = await readTtsJson(response, signal);
    }
    signal?.throwIfAborted();
    const grouped = groupVoices(normalizeStoredVoices(provider, upstream), true);
    return { data: lang ? { voices: grouped.byLang[lang]?.voices || [] } : grouped };
  } catch (error) {
    return voiceError(error, signal, `Failed to fetch ${config.name} voices`);
  }
}
