# Registri provider Rust

Snapshot di [providers.json](../catalog/providers.json) memuat semua 123 entri dari [registri v1](../../open-sse/providers/registry/index.js), termasuk 11 entri tersembunyi. Rust memuatnya satu kali dengan `include_str!` dan `OnceLock`. Perubahan JSON memerlukan kompilasi ulang. Pembuatan snapshot membutuhkan Node 24. Pemakaian saat gateway berjalan hanya membutuhkan biner Rust.

| Data | Jumlah | Batas pengertian |
| --- | ---: | --- |
| Identitas | 201 | 123 ID kanonis dan 78 alias dari [identity.js](../../open-sse/providers/identity.js) |
| Model | 2.982 | 2.675 LLM, 123 TTS, 93 gambar, 52 embedding, 24 STT, 13 video, 2 audio. Baris memakai kunci provider, ID model dan jenis layanan |
| Nama upstream eksplisit | 91 | Termasuk empat nama yang sama dengan ID publik |
| Model usang | 195 | Tersembunyi dari rekomendasi. Sebagian masih bisa dipilih secara eksplisit sebelum tanggal penghentian |
| Model dengan `routeAvailable=false` | 12 | Satu juga berstatus usang |
| Jadwal penghentian | 120 | Berlaku mulai milidetik yang ditetapkan v1, termasuk nama historis yang tak lagi ada dalam daftar model |
| Transport | 85 utama, 30 alternatif, 86 konfigurasi media dan pencarian | Empat aturan URL tambahan berasal dari executor OpenCode Free |
| Jenis autentikasi utama | 89 API key, 20 OAuth, 9 tanpa autentikasi, 2 cookie, 2 akun layanan, 1 opsional | `auth_modes` menyimpan pilihan tambahan. `credential_fallback` menghubungkan Ollama Search ke Ollama |
| Tabel suara | 35 model, 421 baris suara | Disimpan dalam `tts_models` terpisah dari tabel model umum |

Jumlah di atas mengukur metadata lokal. Ketersediaan akun, akses model di jaringan dan kemampuan menjalankan protokol setiap provider memerlukan pengujian tersendiri. Misalnya, [Topaz](../../open-sse/providers/registry/topaz.js) hanya berisi referensi harga di v1. Azure memerlukan URL koneksi dari operator. Endpoint yang berisi pola URL, tanda tangan, konfigurasi wilayah, token dinamis, alur OAuth atau protokol biner masih membutuhkan executor yang sesuai.

## Aturan pemilihan

- [Catalog::get](../src/catalog.rs) mencocokkan ID atau alias secara persis. Alias penyimpanan dan alias tampilan dapat berbeda. Contohnya, DeepSeek mengiklankan `deepseek/model` pada daftar statis dan `ds/model` setelah ada koneksi. Prefiks koneksi kustom perlu didahulukan oleh pemanggil. ID kanonis `mmf` tetap terpisah dari `mimo-free`, meski tabel model lama berbagi kunci.
- [providerModels.js](../../open-sse/config/providerModels.js) menjadi acuan untuk pencocokan ID literal, alternatif titik dan tanda hubung pada nomor versi, level thinking serta pemetaan model. Pemetaan hanya dilakukan sekali sehingga ID bertingkat seperti `blackboxai/openai/gpt-5.4` tetap utuh. Pemanggil dapat membedakan LLM dan STT dengan `model_with_kind`.
- [disabledModels.js](../../src/shared/utils/disabledModels.js) menjadi acuan untuk penonaktifan berdasarkan nama rute atau nama upstream. Menonaktifkan keluarga review Codex tetap mengizinkan model biasa. Menonaktifkan model biasa juga memblokir review untuk upstream yang sama. Gabungkan daftar penonaktifan dari semua `identities()` dan prefiks kustom sebelum memanggil `is_disabled`.
- [modelLifecycle.js](../../open-sse/providers/modelLifecycle.js) menentukan saat penghentian per jenis layanan. `public_models_at` menyaring status usang, larangan publikasi dan penghentian. Pemanggil masih perlu menyaring izin akun, model yang dinonaktifkan, visibilitas provider dan daftar model hasil penemuan dinamis.
- [chatCore.js](../../open-sse/handlers/chatCore.js) dan [provider.js](../../open-sse/services/provider.js) menentukan format protokol. `endpoint_for_request` memilih transport asli jika didukung model, lalu format tujuan model, lalu transport utama. Permintaan Astra dengan tools dan kebijakan yang mensyaratkan Responses dapat memaksa jalur Responses. [OpenCode Free](../../open-sse/executors/opencode.js) memakai aturan URL tersendiri.

## Regenerasi dan pengujian

Dari direktori `gateway`, gunakan checkout JS tepercaya. Eksportir mengeksekusi modul lokal dan membersihkan variabel lingkungan prosesnya sebelum membaca registri. Hook Node membuka tabel jadwal privat hanya di memori. Eksportir memilih kolom publik secara eksplisit, membuang header autentikasi serta atribut host, dan memeriksa hasil sebelum menulisnya. Ia tidak menyalin objek kredensial atau konfigurasi OAuth.

```sh
node tools/export_providers.mjs --check
node tools/export_providers.mjs --source=..
cargo test --lib catalog::
```

Opsi `--check` membandingkan hasil dengan JSON secara utuh tanpa menulis berkas. Perintah kedua memperbarui snapshot. Setelah perubahan registri, tinjau selisih dan sesuaikan ekspektasi jumlah dalam tes. Tes Rust menelusuri semua identitas, model, jadwal dan konfigurasi endpoint. Tes khusus memeriksa batas waktu penghentian, alias review, level Antigravity, OpenCode, serta perbedaan protokol autentikasi DeepSeek. Tidak ada permintaan jaringan ke penyedia dalam tes tersebut.
