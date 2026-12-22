# Pemeriksaan transport tanpa jaringan

Untuk 57 dari 123 provider, Rust dapat membentuk sedikitnya satu permintaan contoh dari deklarasi katalog dan kunci dummy. 66 provider lain belum memiliki contoh native. Kedua preset OAuth Google Code Assist tersedia melalui worker setelah persetujuan risiko. Sebuah konfigurasi URL kustom tidak dihitung sebagai dukungan preset.

Pemeriksaan ini mencakup pemilihan transport, pembuatan URL, header dan struktur awal request. Tidak ada permintaan yang dikirim. Penilaian belum mencakup akses akun, dukungan semua model, status layanan, negosiasi fitur, isi multipart atau respons. Contoh model di [native.json](native.json) dapat berupa placeholder. Panah menunjukkan kebutuhan konversi. Bukti eksternal berasal dari [indeks sumber](providers.md).

| Provider | Auth v1 | Permintaan contoh yang dapat dibentuk | Referensi luar |
|---|---|---|---|
| [alicode](../../open-sse/providers/registry/alicode.js) | apikey | openai, claude → openai | 1 |
| [alicode-intl](../../open-sse/providers/registry/alicode-intl.js) | apikey | openai, claude → openai | 1 |
| [alims-intl](../../open-sse/providers/registry/alims-intl.js) | apikey | openai, claude → openai | 2 |
| [alitp-intl](../../open-sse/providers/registry/alitp-intl.js) | apikey | openai, claude → openai | 2 |
| [anthropic](../../open-sse/providers/registry/anthropic.js) | apikey | openai → claude, claude | 2 |
| [antigravity](../../open-sse/providers/registry/antigravity.js) | oauth | [worker dengan persetujuan risiko](google.md) | 0 |
| [api-airforce](../../open-sse/providers/registry/api-airforce.js) | apikey | openai, claude → openai | 0 |
| [assemblyai](../../open-sse/providers/registry/assemblyai.js) | apikey | worker | 1 |
| [aws-polly](../../open-sse/providers/registry/aws-polly.js) | apikey | worker | 1 |
| [azure](../../open-sse/providers/registry/azure.js) | apikey | worker | 3 |
| [baidu](../../open-sse/providers/registry/baidu.js) | apikey | openai, claude → openai | 1 |
| [bazaarlink](../../open-sse/providers/registry/bazaarlink.js) | apikey | openai, claude → openai | 0 |
| [black-forest-labs](../../open-sse/providers/registry/black-forest-labs.js) | apikey | worker | 1 |
| [blackbox](../../open-sse/providers/registry/blackbox.js) | apikey | openai, claude → openai | 0 |
| [bluesminds](../../open-sse/providers/registry/bluesminds.js) | apikey | openai, claude → openai | 0 |
| [brave-search](../../open-sse/providers/registry/brave-search.js) | apikey | worker | 1 |
| [bykitsune](../../open-sse/providers/registry/bykitsune.js) | apikey | openai, claude → openai | 0 |
| [byteplus](../../open-sse/providers/registry/byteplus.js) | apikey | openai, claude → openai | 1 |
| [cartesia](../../open-sse/providers/registry/cartesia.js) | apikey | worker | 1 |
| [cerebras](../../open-sse/providers/registry/cerebras.js) | apikey | openai, claude → openai | 1 |
| [chutes](../../open-sse/providers/registry/chutes.js) | apikey | openai, claude → openai | 1 |
| [claude](../../open-sse/providers/registry/claude.js) | oauth | worker | 3 |
| [cline](../../open-sse/providers/registry/cline.js) | oauth | worker | 1 |
| [clinepass](../../open-sse/providers/registry/clinepass.js) | oauth | worker | 1 |
| [cloudflare-ai](../../open-sse/providers/registry/cloudflare-ai.js) | apikey | worker | 1 |
| [codebuddy-cn](../../open-sse/providers/registry/codebuddy-cn.js) | oauth | worker | 0 |
| [codebuddy-intl](../../open-sse/providers/registry/codebuddy-intl.js) | oauth | worker | 0 |
| [codex](../../open-sse/providers/registry/codex.js) | oauth | worker | 1 |
| [cohere](../../open-sse/providers/registry/cohere.js) | apikey | openai, claude → openai | 1 |
| [comfyui](../../open-sse/providers/registry/comfyui.js) | apikey | worker | 1 |
| [commandcode](../../open-sse/providers/registry/commandcode.js) | apikey | worker | 1 |
| [coqui](../../open-sse/providers/registry/coqui.js) | none | worker | 1 |
| [cursor](../../open-sse/providers/registry/cursor.js) | oauth | worker | 0 |
| [deepgram](../../open-sse/providers/registry/deepgram.js) | apikey | worker | 1 |
| [deepseek](../../open-sse/providers/registry/deepseek.js) | apikey | openai, claude | 3 |
| [edge-tts](../../open-sse/providers/registry/edge-tts.js) | none | worker | 1 |
| [elevenlabs](../../open-sse/providers/registry/elevenlabs.js) | apikey | worker | 1 |
| [exa](../../open-sse/providers/registry/exa.js) | apikey | worker | 1 |
| [fal-ai](../../open-sse/providers/registry/fal-ai.js) | apikey | worker | 1 |
| [featherless](../../open-sse/providers/registry/featherless.js) | apikey | openai, claude → openai | 1 |
| [firecrawl](../../open-sse/providers/registry/firecrawl.js) | apikey | worker | 1 |
| [fireworks](../../open-sse/providers/registry/fireworks.js) | apikey | openai, claude → openai, embedding | 1 |
| [fish-audio](../../open-sse/providers/registry/fish-audio.js) | apikey | worker | 1 |
| [ftstoresz](../../open-sse/providers/registry/ftstoresz.js) | apikey | openai, claude → openai | 0 |
| [gemini](../../open-sse/providers/registry/gemini.js) | apikey | gemini | 1 |
| [gemini-cli](../../open-sse/providers/registry/gemini-cli.js) | oauth | [worker dengan persetujuan risiko](google.md) | 1 |
| [github](../../open-sse/providers/registry/github.js) | oauth | worker | 2 |
| [gitlab](../../open-sse/providers/registry/gitlab.js) | oauth | worker | 1 |
| [glm](../../open-sse/providers/registry/glm.js) | apikey | openai | 1 |
| [glm-cn](../../open-sse/providers/registry/glm-cn.js) | apikey | openai, claude → openai | 2 |
| [google-pse](../../open-sse/providers/registry/google-pse.js) | apikey | worker | 2 |
| [google-tts](../../open-sse/providers/registry/google-tts.js) | none | worker | 1 |
| [grok-cli](../../open-sse/providers/registry/grok-cli.js) | oauth | worker | 0 |
| [grok-web](../../open-sse/providers/registry/grok-web.js) | cookie | worker | 0 |
| [groq](../../open-sse/providers/registry/groq.js) | apikey | openai, claude → openai, stt | 1 |
| [huggingface](../../open-sse/providers/registry/huggingface.js) | apikey | worker | 1 |
| [hyperbolic](../../open-sse/providers/registry/hyperbolic.js) | apikey | openai, claude → openai | 1 |
| [iflow](../../open-sse/providers/registry/iflow.js) | oauth | worker | 1 |
| [inworld](../../open-sse/providers/registry/inworld.js) | apikey | worker | 1 |
| [jina-ai](../../open-sse/providers/registry/jina-ai.js) | apikey | embedding | 1 |
| [jina-reader](../../open-sse/providers/registry/jina-reader.js) | apikey | worker | 1 |
| [kilo-gateway](../../open-sse/providers/registry/kilo-gateway.js) | apikey | openai, claude → openai | 1 |
| [kilocode](../../open-sse/providers/registry/kilocode.js) | oauth | worker | 1 |
| [kimchi](../../open-sse/providers/registry/kimchi.js) | oauth | worker | 0 |
| [kimi](../../open-sse/providers/registry/kimi.js) | oauth | worker | 1 |
| [kiro](../../open-sse/providers/registry/kiro.js) | oauth | worker | 2 |
| [linkup](../../open-sse/providers/registry/linkup.js) | apikey | worker | 1 |
| [llm7](../../open-sse/providers/registry/llm7.js) | apikey | openai, claude → openai | 0 |
| [local-device](../../open-sse/providers/registry/local-device.js) | none | worker | 1 |
| [mimo-free](../../open-sse/providers/registry/mimo-free.js) | none | worker | 1 |
| [minimax](../../open-sse/providers/registry/minimax.js) | apikey | openai, image | 2 |
| [minimax-cn](../../open-sse/providers/registry/minimax-cn.js) | apikey | openai | 2 |
| [mistral](../../open-sse/providers/registry/mistral.js) | apikey | openai, claude → openai, embedding | 1 |
| [mmf](../../open-sse/providers/registry/mmf.js) | none | worker | 0 |
| [morph](../../open-sse/providers/registry/morph.js) | apikey | openai, claude → openai | 1 |
| [nanobanana](../../open-sse/providers/registry/nanobanana.js) | apikey | worker | 0 |
| [nebius](../../open-sse/providers/registry/nebius.js) | apikey | openai, claude → openai, embedding | 1 |
| [nvidia](../../open-sse/providers/registry/nvidia.js) | apikey | openai, claude → openai, embedding, tts | 1 |
| [ollama](../../open-sse/providers/registry/ollama.js) | apikey | ollama | 2 |
| [ollama-local](../../open-sse/providers/registry/ollama-local.js) | optional | ollama, embedding, tts | 2 |
| [ollama-search](../../open-sse/providers/registry/ollama-search.js) | apikey | worker | 2 |
| [openai](../../open-sse/providers/registry/openai.js) | apikey | openai, claude → openai, openai-responses, compact, image, embedding, stt, tts | 3 |
| [opencode](../../open-sse/providers/registry/opencode.js) | none | worker | 1 |
| [opencode-go](../../open-sse/providers/registry/opencode-go.js) | apikey | openai, claude, openai-responses, gemini | 1 |
| [opencode-zen](../../open-sse/providers/registry/opencode-zen.js) | apikey | openai, claude, openai-responses, gemini | 1 |
| [openrouter](../../open-sse/providers/registry/openrouter.js) | apikey | openai, claude → openai, image, embedding | 3 |
| [paraloncloud](../../open-sse/providers/registry/paraloncloud.js) | apikey | openai, claude → openai, embedding | 1 |
| [perplexity](../../open-sse/providers/registry/perplexity.js) | apikey | openai, claude → openai | 1 |
| [perplexity-agent](../../open-sse/providers/registry/perplexity-agent.js) | apikey | openai-responses | 1 |
| [perplexity-web](../../open-sse/providers/registry/perplexity-web.js) | cookie | worker | 0 |
| [playht](../../open-sse/providers/registry/playht.js) | apikey | worker | 1 |
| [poolside](../../open-sse/providers/registry/poolside.js) | apikey | openai, claude → openai | 1 |
| [qoder](../../open-sse/providers/registry/qoder.js) | oauth | worker | 0 |
| [recraft](../../open-sse/providers/registry/recraft.js) | apikey | image | 1 |
| [runwayml](../../open-sse/providers/registry/runwayml.js) | apikey | worker | 1 |
| [sambanova](../../open-sse/providers/registry/sambanova.js) | apikey | openai, claude → openai | 1 |
| [sdwebui](../../open-sse/providers/registry/sdwebui.js) | apikey | worker | 1 |
| [searchapi](../../open-sse/providers/registry/searchapi.js) | apikey | worker | 1 |
| [searxng](../../open-sse/providers/registry/searxng.js) | none | worker | 1 |
| [selfhosted-embedding](../../open-sse/providers/registry/selfhosted-embedding.js) | apikey | embedding | 2 |
| [selfhosted-stt](../../open-sse/providers/registry/selfhosted-stt.js) | apikey | stt | 2 |
| [selfhosted-tts](../../open-sse/providers/registry/selfhosted-tts.js) | apikey | worker | 1 |
| [serper](../../open-sse/providers/registry/serper.js) | apikey | worker | 1 |
| [siliconflow](../../open-sse/providers/registry/siliconflow.js) | apikey | openai, claude → openai | 1 |
| [stability-ai](../../open-sse/providers/registry/stability-ai.js) | apikey | worker | 1 |
| [tavily](../../open-sse/providers/registry/tavily.js) | apikey | worker | 1 |
| [tencent](../../open-sse/providers/registry/tencent.js) | apikey | openai, claude → openai | 2 |
| [together](../../open-sse/providers/registry/together.js) | apikey | openai, claude → openai | 1 |
| [tokenrouter](../../open-sse/providers/registry/tokenrouter.js) | apikey | openai, claude → openai, image, embedding | 0 |
| [topaz](../../open-sse/providers/registry/topaz.js) | apikey | worker | 1 |
| [tortoise](../../open-sse/providers/registry/tortoise.js) | none | worker | 1 |
| [venice](../../open-sse/providers/registry/venice.js) | apikey | openai, claude → openai, image, embedding | 1 |
| [vercel-ai-gateway](../../open-sse/providers/registry/vercel-ai-gateway.js) | apikey | openai, claude → openai, image, embedding | 1 |
| [vertex](../../open-sse/providers/registry/vertex.js) | service_account | worker | 2 |
| [vertex-partner](../../open-sse/providers/registry/vertex-partner.js) | service_account | worker | 4 |
| [volcengine-ark](../../open-sse/providers/registry/volcengine-ark.js) | apikey | openai, claude → openai | 2 |
| [voyage-ai](../../open-sse/providers/registry/voyage-ai.js) | apikey | embedding | 1 |
| [xai](../../open-sse/providers/registry/xai.js) | oauth | worker | 2 |
| [xiaomi-mimo](../../open-sse/providers/registry/xiaomi-mimo.js) | apikey | openai, claude | 1 |
| [xiaomi-tokenplan](../../open-sse/providers/registry/xiaomi-tokenplan.js) | apikey | openai, claude | 1 |
| [xquik](../../open-sse/providers/registry/xquik.js) | apikey | worker | 0 |
| [youcom](../../open-sse/providers/registry/youcom.js) | apikey | worker | 1 |
| [zed](../../open-sse/providers/registry/zed.js) | oauth | worker | 1 |
