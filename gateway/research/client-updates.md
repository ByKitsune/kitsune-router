# Pembaruan katalog klien

Versi rilis di [halaman CLI Tools](../../src/app/%28dashboard%29/dashboard/cli-tools/%5BtoolId%5D/ToolDetailClient.js) berasal dari [inventaris rilis](../../open-sse/config/clientReleases.json). Tabel menunjukkan perubahan dari d22352d. Tautan menuju tag penerbit atau metadata paket untuk versi tersebut. Versi ini tidak menginstal aplikasi atau mengubah hak langganan.

| Klien | Sebelumnya | Versi diperiksa |
|---|---|---|
| amp | 0.0.1797105643-g70ef0f | [0.0.1797912038-g99059a](https://registry.npmjs.org/@sourcegraph%2famp/0.0.1797912038-g99059a) |
| claude | 2.1.346 | [2.1.355](https://github.com/anthropics/claude-code/releases/tag/v2.1.355) |
| cline | 3.0.76 | [3.0.77](https://registry.npmjs.org/cline/3.0.77) |
| codebuddy-cn | 2.191.0 | [2.191.3](https://registry.npmjs.org/@tencent-ai%2fcodebuddy-code/2.191.3) |
| codex | 0.177.4 | [0.179.0](https://github.com/openai/codex/releases/tag/rust-v0.179.0) |
| commandcode | 1.96.1 | [1.100.1](https://registry.npmjs.org/command-code/1.100.1) |
| copilot-cli | 1.0.125 | [1.0.129](https://registry.npmjs.org/@github%2fcopilot/1.0.129) |
| gemini-cli | 0.73.0 | [0.74.1](https://github.com/google-gemini/gemini-cli/releases/tag/v0.74.1) |
| kilo | 7.8.40 | [7.10.0](https://registry.npmjs.org/@kilocode%2fcli/7.10.0) |
| openclaw | 2026.12.10 | [2026.12.17](https://registry.npmjs.org/openclaw/2026.12.17) |
| opencode | 2.5.1 | [2.6.7](https://github.com/anomalyco/opencode/releases/tag/v2.6.7) |
| qoder-cli | 1.1.111 | [1.2.2](https://registry.npmjs.org/@qoder-ai%2fqodercli/1.2.2) |
| qwen | 0.29.10 | [0.31.0](https://registry.npmjs.org/@qwen-code%2fqwen-code/0.31.0) |
| zed | 1.32.0 | [1.33.0](https://github.com/zed-industries/zed/releases/tag/v1.33.0) |

[Catatan rilis dan perubahan protokol](releases.md) menjelaskan kontrak yang dapat diperiksa. [Profil transport](../../open-sse/config/clientVersions.js) tetap menggunakan pin protokol sebelumnya ketika versi baru belum dibuktikan pada lapisan itu. Mengaku sebagai build lain dapat menciptakan ketidaksesuaian identitas. Versi rilis, header API, SDK yang dibundel dan hak akun diverifikasi secara terpisah.

- Claude Code dan Anthropic menyediakan pilihan eksplisit Opus dan Sonnet 5.6. Tidak ada kenaikan otomatis dari 5.5. Jalur Messages memeriksa parameter, pilihan tool dan reasoning yang didukung. Riwayat berpikir ditangani sebagai data provider. Hasil schema_enforcement_failed tidak ditandai sebagai stop normal.
- Jalur native Responses mempertahankan objek tool, input audio, previous_response_id dan encrypted_content saat protokol cocok. Tidak ada pemutaran ulang otomatis setelah isi jawaban mulai diterima. Klien Codex OAuth masih memerlukan worker.
- [Perubahan Voyage Python](https://github.com/voyage-ai/voyageai-python/blob/v0.6.1/voyageai/api_resources/api_resource.py#L31-L36) memerlukan X-Voyage-Model. Adapter embedding dan Rust menurunkan header ini dari model yang dikirim, terpisah untuk setiap permintaan.
- [Pemeriksaan Google](google.md) berlaku pada alur login dan chat Code Assist. Koneksi API key Gemini memiliki kebijakan aksesnya sendiri. Tidak ada pengujian suspend atau login nyata.
