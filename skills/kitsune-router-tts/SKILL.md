---
name: kitsune-router-tts
description: Convert user-authorized text to speech through Kitsune Router, including Ollama Local. Discover supported routes and voices, choose the correct identifiers, and validate raw-audio or base64 JSON output without assuming provider options are interchangeable.
---

# Kitsune Router — Text-to-speech

Use this skill for narration, voiceovers or reading text aloud. Start with the [entry skill](https://raw.githubusercontent.com/ByKitsune/kitsune-router/refs/heads/master/skills/kitsune-router/SKILL.md) if the gateway is not configured. Voice cloning or additional provider features are not implied by this endpoint.

## Authenticate and discover

`KITSUNE_ROUTER_URL` is the gateway origin without `/v1`; use HTTPS remotely. Reuse `KITSUNE_ROUTER_KEY` securely when gateway key enforcement is enabled. It is not a provider key; provider credentials stay in the dashboard. Never print keys, place them in query strings or enable shell tracing. A ready health probe and model listing do not establish provider quota or entitlement. Send only the text/audio generation the user authorized.

These examples use Bash, curl and jq:

```bash
set -euo pipefail
: "${KITSUNE_ROUTER_URL:?Set the gateway origin first}"
kr_base="${KITSUNE_ROUTER_URL%/}"
kr_auth=()
if [ -n "${KITSUNE_ROUTER_KEY:-}" ]; then
  kr_auth=(-H "Authorization: Bearer ${KITSUNE_ROUTER_KEY}")
fi
curl --fail-with-body --silent --show-error --connect-timeout 10 --max-time 30 \
  "${kr_auth[@]}" "$kr_base/v1/models/tts" | jq '.data[] | {id, name, owned_by}'
```

Select a TTS ID from this installation and store it in `KITSUNE_TTS_MODEL`. Inspect its metadata, explicitly disambiguating TTS from identically named chat models:

```bash
: "${KITSUNE_TTS_MODEL:?Select an advertised TTS model}"
curl --fail-with-body --silent --show-error --connect-timeout 10 --max-time 30 \
  "${kr_auth[@]}" --get "$kr_base/v1/models/info" \
  --data-urlencode "id=$KITSUNE_TTS_MODEL" --data-urlencode 'kind=tts'
```

If metadata supplies `voicesUrl`, fetch that relative URL against the same trusted gateway origin with the same authentication. The public voice route accepts `provider=elevenlabs`, `deepgram`, `inworld`, `edge-tts` or `local-device`, and optional `lang` filtering. For example, when that provider is configured:

```bash
curl --fail-with-body --silent --show-error --connect-timeout 10 --max-time 30 \
  "${kr_auth[@]}" --get "$kr_base/v1/audio/voices" \
  --data-urlencode 'provider=edge-tts' --data-urlencode 'lang=en' \
  | jq '.data[] | {name, lang, model}'
```

Use the returned **`data[].model`**, not merely its `id`, as the full speech route. Never pass upstream keys through internal voice-list query parameters. Catalog/voice requests can require configured upstream access and can fail independently of the local health probe.

## Understand the model/voice contract

`POST /v1/audio/speech` requires JSON `model` and nonempty `input`. Choose a **file speech** route, not a Realtime session or a transcription model. Use `language`, `style`, `speed` and `instructions` only where supported. The following voice and encoding rules describe current source; check the deployed revision before relying on post-1.1.2 controls.

- OpenAI: specify the speech model **and** voice, as `<provider>/<tts-model>/<voice>` or an explicit model with a separate body `voice`. Do not rely on a bare voice: there is no active default OpenAI file model. OpenAI and self-hosted speech take numeric `speed` from 0.25 to 4. OpenAI `tts-1` and `tts-1-hd` do not accept `instructions`.
- ElevenLabs: use `elevenlabs/<model_id>` with a separate body `voice` for IDs starting with `eleven_`. The `<voice_id>` and `<model_id>/<voice_id>` route tails also work. A voice embedded in the route takes precedence. Do not send conflicting `language` and `language_code` values.
- Deepgram: use the returned Aura route or a configured `flux-<voice>-<language>` selector as-is. The model fixes the voice and language. Do not override either or select a Nova transcription model. Flux speed steps are 0.05 within language-specific ranges; `expressivity` and `normalize_volume` are Flux controls, not Aura controls.
- Gemini 3.8 Flash and Flash Lite TTS: keep the exact transcript in `input` and delivery directions in `style` or `instructions`. Do not prepend them to the narration or request numeric `speed`.
- Google Translate speech: the selector is a language, not a Cloud TTS voice. Stay within 200 characters. A length rejection does not authorize splitting the text across multiple calls.
- Fish Audio: check the selected model before requesting speed or volume changes. Do not upgrade a free model to a paid one to enable a rejected option.
- Ollama Local: use an installed model tag such as `ollama-local/phonon:en` and an optional nonempty `voice`. It needs an active registered connection even if its API key is optional. Discovery does not install a tag. Redirects and relays unable to enforce redirect refusal are rejected.

Select one `response_format` in the query or body; the query wins. Use `json` for a base64 envelope, not as an audio codec. For raw output, the OpenAI and Deepgram adapters accept `mp3`, `opus`, `aac`, `flac`, `wav` or `pcm`; ElevenLabs and Fish Audio accept `mp3`, `opus`, `wav` or `pcm`. Gemini and Ollama Local default to WAV and also accept PCM, not MP3. Only ElevenLabs accepts a native `output_format` such as `mp3_22050_32` here; it must match the raw codec or be wrapped with `response_format=json`. An accepted option does not guarantee model entitlement or transcoding. Do not request SSE for file audio.

## Generate and save

Set `KITSUNE_TTS_MODEL` to the chosen full route and `KITSUNE_TTS_TEXT` to the authorized text. Set `KITSUNE_TTS_VOICE` only for a route taking a separate voice ID; leave it unset for a voice already in the route. Use a fresh private directory. JSON output makes format validation explicit:

```bash
: "${KITSUNE_TTS_TEXT:?Set the text to speak}"
(umask 077
  jq -n --arg model "$KITSUNE_TTS_MODEL" --arg input "$KITSUNE_TTS_TEXT" \
    --arg voice "${KITSUNE_TTS_VOICE:-}" \
    '{model: $model, input: $input} + (if $voice == "" then {} else {voice: $voice} end)' > speech-request.json
  curl --fail-with-body --silent --show-error --connect-timeout 10 --max-time 180 \
    "${kr_auth[@]}" -H 'Content-Type: application/json' \
    --data-binary @speech-request.json "$kr_base/v1/audio/speech?response_format=json" \
    --output speech-response.json
)
```

Check status before interpreting output. This example shows the JSON shape only; the base64 value is abbreviated and is not playable:

```json
{"audio":"SUQzBAAAA...","format":"mp3"}
```

Require a nonempty `audio` string and a recognized audio `format`; decode base64 to a private temporary file, check actual audio bytes, then rename to an unused user-approved destination with the matching extension. Do not print full base64, private narration or the request body in logs.

For raw output replace `?response_format=json` with the supported encoding, for example `?response_format=wav`, and change the output to a private `.part` file. Check the actual `Content-Type` (for example `audio/mpeg` for MP3 or `audio/wav` for WAV) and the bytes. Raw PCM has no WAV header; confirm the sample format, rate and channels before playback. Never rename JSON, HTML or mismatched bytes as audio.

Some adapters stream binary output while others buffer it. Read to a clean end within a client size and time budget, checking `Content-Length` when it applies to the received bytes. An interrupted stream can contain a playable prefix even though synthesis did not deliver a complete file. Discard or label it partial and do not replay the POST.

## Failure and platform limits

A timeout or interrupted connection does not prove synthesis was unbilled or stopped upstream. Do not automatically replay the POST, split text into a large batch, change paid voice/model tiers, or send additional text without user intent. The gateway may perform configured account/combo fallback.

For 400, inspect route/voice and input; for gateway 401, verify the gateway key; provider access failures require connection or entitlement repair. For 429/503, inspect `Retry-After` within the task deadline. Stop on `x-should-retry: false` or `usage_acceptance_failed`. Report the HTTP status/code with secrets removed. A provider can meter characters or report a charge even if audio validation fails. Preserve measured zeroes; do not turn missing usage or a character count into a token or dollar estimate.

NoAuth providers still obey gateway authentication. Local-device speech requires a compatible OS voice backend and tools such as ffmpeg on the gateway host; it is not a browser/client speaker API and may be unavailable on headless Linux. Local/self-hosted TTS endpoints must be configured and reachable. A successful catalog lookup alone is not a usable audio artifact.
