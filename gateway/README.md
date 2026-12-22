# Kitsune Router Rust · 2.0.0-alpha.1

Cabang `master` melanjutkan [Kitsune Router v1.1.2, d22352d](https://github.com/ByKitsune/kitsune-router/tree/d22352d95756d17b859d95511e6d01c7c83aaa5e). Seluruh 123 preset tetap ada, termasuk 11 preset tersembunyi. Empat baris Claude 5.6 ditambahkan ke dua profil, sehingga katalog berisi 2.982 baris model. Jumlah itu mencakup model usang dan beragam jenis layanan.

**Status alpha, belum setara 1:1.** Dua mode dijalankan secara terpisah. Belum ada perpindahan otomatis dari native ke worker sesudah permintaan dikirim. Mekanisme tersebut bisa menggandakan eksekusi dan tagihan.

| | Kompatibilitas | Rust mandiri |
|---|---|---|
| Cara kerja | Axum menerima HTTP, menyaring header hop dan bukti asal, membatasi unggahan dan meneruskan respons bertahap dari worker Bun lokal | Axum, Tokio, Reqwest dan SQLite menangani jalur yang sudah dipindahkan |
| Fitur | Semua route dikirim ke aplikasi Next v1 yang disertakan, termasuk dashboard, layanan media dan OAuth dengan pembatasan Google di bawah | 9 penangan GET, 14 POST dengan batas per protokol, 26 preflight. 212 operasi lainnya masih memerlukan worker |
| Konfigurasi | Gunakan dashboard worker atau instance v1 di loopback | Berkas JSON tepercaya dan variabel lingkungan untuk kunci |
| Penyimpanan | DATA_DIR terpisah dengan format v1 | Memori, atau SQLite milik Rust jika memakai `--usage-db` |
| Batas | Worker masih menjalankan logika aplikasi. Gateway tidak menjembatani upgrade WebSocket atau CONNECT. Auth, streaming, pembatalan dan header proxy harus diuji per klien | Belum ada login OAuth, refresh, eksekusi fusion, kuota live, harga dinamis lengkap, proxy pool dan dashboard native |

## Perubahan untuk akun Google

**Pemakaian OAuth Antigravity atau Gemini CLI di gateway pihak ketiga dapat membuat akun ditangguhkan atau diblokir permanen.** Kecocokan tier, proyek dan versi tidak menghilangkan risiko ini. Kedua profil nonaktif secara bawaan. Gemini API key dan Vertex tetap terpisah. Gateway tidak memindahkan permintaan ke rute berbayar secara otomatis.

Setelah membaca [ketentuan dan dampaknya pada akun yang tersimpan](research/google.md), operator yang menerima risiko dapat mengaktifkan satu profil atau keduanya pada worker. Untuk satu profil, gunakan hanya `gemini-cli` atau `antigravity`. Untuk keduanya, jalankan perintah berikut dari root setelah build.

```sh
KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED=antigravity,gemini-cli ./gateway/start.sh
```

Hapus variabel itu dan mulai ulang untuk menonaktifkan keduanya. Mode Rust mandiri belum menyediakan OAuth. Jika menggunakan `--backend` dengan aplikasi eksternal, atur kebijakan pada aplikasi tersebut.

Untuk membuka agen resmi secara terpisah dari terminal interaktif, gunakan salah satu perintah berikut setelah memasang klien dari penerbit. Perintah menjalankan `agy` atau `gemini` di PATH. Gateway tidak menerima atau mengirimkan percakapan agen.

```sh
./gateway/start.sh agent antigravity
./gateway/start.sh agent gemini-cli
```

## Menjalankan paket Linux x86-64

Dari folder hasil ekstraksi, periksa versi dan jalankan perencana offline. Pengujian ini tidak membutuhkan Bun maupun akun provider.

```sh
./gateway/start.sh --version
./gateway/start.sh providers deepseek
./gateway/start.sh routes /v1/messages
./gateway/start.sh plan gateway/examples/plan.json
./gateway/start.sh releases
```

Untuk mode kompatibilitas, pasang Bun di PATH. Versi pengujian adalah 1.4.5. Jalankan `./gateway/start.sh` kemudian buka [dashboard lokal](http://localhost:20128/dashboard). Launcher menggunakan `$XDG_DATA_HOME/kitsune-router-rust-alpha` atau `~/.local/share/kitsune-router-rust-alpha` ketika DATA_DIR kosong. Bila DATA_DIR sudah diatur, nilainya harus berupa path absolut. Pakai direktori baru untuk pengujian. Startup worker dapat menjalankan migrasi skema pada direktori yang ditunjuk. Impor otomatis dari direktori instalasi lama dimatikan.

Untuk pengujian lokal dengan instance v1 terisolasi, jalankan `./gateway/start.sh serve --backend 127.0.0.1:20128 --listen 127.0.0.1:20129`. Gunakan hanya worker lokal yang Anda kelola. Akhiri server dengan Ctrl+C. Tidak ada permintaan yang dikirim otomatis ke provider oleh contoh CLI offline.

## Membangun dari source

Dari root repositori, gunakan Rust stable, Cargo, compiler C untuk SQLite dan zstd, serta Python 3 dan Bun jika membutuhkan worker. Pengujian memakai Rust 1.100.1. Rust menyertakan katalog statis dalam binary.

```sh
cargo build --locked --release --manifest-path gateway/Cargo.toml
python3 gateway/tools/build_worker.py
./gateway/start.sh
```

Script build menyalin sumber aplikasi ke direktori sementara, menjalankan instalasi dependency terkunci dan menghasilkan `gateway/target/worker`. Pilih `--output` baru bila sudah ada hasil build. Jalankan `./gateway/start.sh serve --worker /path/custom-server.js` dengan DATA_DIR absolut untuk lokasi nonstandar.

## Rust mandiri

Siapkan kunci lokal acak setidaknya 16 byte melalui pengelola secret. Kunci klien terpisah dari kunci provider. Contoh berikut membutuhkan Ollama lokal dengan model llama3.2 untuk inferensi. Pengujian daftar model dan estimasi token bisa dilakukan sepenuhnya offline.

```sh
export KITSUNE_GATEWAY_KEY="$(openssl rand -hex 32)"
./gateway/start.sh serve --native gateway/examples/ollama.json --usage-db "$PWD/kitsune-alpha.sqlite"
```

Dari proses lain yang mewarisi kunci yang sama, misalnya tab terminal yang diberi nilai melalui pengelola secret, panggil endpoint berikut.

```sh
curl -sS -H "Authorization: Bearer $KITSUNE_GATEWAY_KEY" http://127.0.0.1:20128/v1/models
curl -sS -N -H "Authorization: Bearer $KITSUNE_GATEWAY_KEY" \
  -H 'Content-Type: application/json' http://127.0.0.1:20128/v1/api/chat \
  -d '{"model":"local","messages":[{"role":"user","content":"Halo"}],"stream":true}'
```

[Contoh beberapa provider](examples/profiles.json) menunjukkan pemetaan alias, combo dan URL kustom. Hapus profil yang tidak dipakai dari salinan konfigurasi Anda atau sediakan variabel lingkungan untuk setiap `key_env`. URL konfigurasi harus menunjuk ke operasi lengkap, kecuali Gemini menggunakan basis `.../models`. Transport bawaan mendukung HTTPS dan HTTP loopback. Tujuan, kunci, serta kebijakan routing berasal dari konfigurasi operator. Jangan memuat konfigurasi dari pengguna API.

- Chat Completions dan Messages mendukung konversi JSON dan SSE dua arah untuk subset yang diuji. Satu pilihan Chat didukung. Kesalahan skema Claude dipertahankan sebagai `schema_enforcement_failed` agar konsumen tidak menerima sukses palsu. Ini merupakan perluasan format Chat.
- Responses, compact, Gemini, Ollama, audio, embedding dan gambar memakai profil wire yang cocok. Data biner STT diproses sebagai multipart. Search, fetch dan video memerlukan URL khusus yang menerima bentuk permintaan Kitsune. Konversi media khusus vendor tetap di worker.
- Pada v1, klien Code Assist diperiksa terpisah dari Gemini API key. Jangan mengisi tier secara manual untuk menyimulasikan hak akun. Lihat [pemeriksaan Google](research/google.md). Ketidakcocokan proyek, bukti akun tidak lengkap dan penolakan dapat menghentikan permintaan yang sebelumnya dicoba. Penolakan otorisasi tidak dialihkan ke akun lain. Tidak ada klaim bahwa penyebab suspend sudah dibuktikan atau risiko suspend telah hilang.
- Native membatasi percobaan ulang ke penolakan 429 yang lengkap dan berukuran kecil tanpa sinyal pemakaian atau pelanggaran kebijakan. Timeout, error jaringan, 401, 403 dan keluaran yang mulai dikirim tidak diputar ulang. Sebagian adapter lama memiliki kebijakan lainnya.
- `inspect PATH` dan `plan --database PATH FILE` membaca snapshot v1 yang sudah dihentikan dan di-checkpoint. `copy-snapshot PATH SALINAN` membuat salinan privat lengkap, termasuk kredensial. Perlakukan sebagai secret. `project-usage PATH` memproses satu batch peristiwa yang berasal dari database native baru. Penghitungan harga belum lengkap. Data impor v1 tidak diproyeksikan oleh Rust.

## Bukti dan batas pengujian

| Bukti | Isi |
|---|---|
| [Matriks endpoint](research/endpoints.md) | 164 jalur, 261 kombinasi metode HTTP dan jalur, serta tautan ke handler |
| [Matriks transport](research/transports.md) | Pembentukan sampel permintaan tanpa jaringan. Ada sampel yang berhasil dibentuk untuk 57 preset. Angka ini tidak membuktikan keberhasilan inferensi |
| [Indeks provider](research/providers.md) dan [20 tinjauan khusus](research/special.md) | 103 preset punya rujukan eksternal. Untuk 20 sisanya tidak ada repositori SDK yang dipetakan. Antigravity memiliki dokumen resmi tambahan. Definisi devin-cli, trae dan windsurf tetap di luar registri aktif |
| [Metadata](research/registry.md), [perilaku SDK](research/sdk.md), [rilis](research/releases.md) dan [14 pembaruan klien](research/client-updates.md) | Commit, versi, sumber dan bukti teknis. Versi dashboard berbeda dari identitas aplikasi, API dan SDK pada request |
| [Routing](research/routing.md), [penerjemahan](research/translation.md), [SQLite](research/storage.md) | Pemetaan model, kemampuan, kebijakan kegagalan, streaming, penyimpanan dan batas cakupan |
| [Kajian 9router](research/9router.md) | Indeks issue dan commit November–Desember 2026, perubahan terpilih serta batas implementasi |
| [Catatan validasi](research/validation.md) | Hasil tes dan cara mengulanginya |

Belum ada pengujian dengan kredensial atau kuota nyata. Implementasi server tertutup tidak tersedia untuk diperiksa. Pengujian lokal tidak dapat membuktikan bahwa semua tier, paket langganan, akun, wilayah atau hak akses pihak ketiga didukung. Gunakan API dan metode autentikasi yang diizinkan provider.
