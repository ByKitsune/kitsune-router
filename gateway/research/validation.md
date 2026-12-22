# Validasi Kitsune Router Rust 2.0.0-alpha.1

Uji lokal di Linux x86-64 menggunakan Rust 1.100.1, Node 24.22.3, Bun 1.4.5, Python 3, SQLite dan Chromium pada 22 Desember 2026 UTC. Pengujian adapter memakai data sintetis. Tidak ada login provider, penggunaan kuota berbayar atau pengujian perilaku suspensi dengan akun riil.

## Hasil

| Pemeriksaan | Hasil dan batas |
|---|---|
| Rust | 113 tes lulus, terdiri dari 104 tes pustaka, 3 tes CLI dan 6 tes integrasi. Format, Clippy dengan peringatan sebagai galat, serta kompilasi release lulus. |
| Katalog statis | Ekspor ulang skema, route dan provider sesuai sumber. 123 preset, 2.982 baris model, 120 jadwal penghentian, 164 jalur dan 261 operasi. |
| HTTP Rust dengan worker tiruan | Salah satu tes mengulang seluruh 261 kombinasi metode dan jalur. Cakupan meliputi penerusan HTTP, batas badan, header, byte biner, SSE dan pembatalan. Hasil ini tidak menguji fungsi internal seluruh handler Next. |
| Adapter aplikasi | 3.625 tes lulus, 14 dilewati dari 243 berkas terpilih. Uji kompatibilitas Bun tambahan lulus 3/3. Jalur penting mencakup Claude, Codex, Google, kredensial, katalog, alat, SSE, gambar, embedding dan pencarian. |
| OAuth Google | Tes memakai kredensial sintetis untuk menguji status akses, pengikatan state, penolakan replay, tier, proyek dan kebijakan proxy. Pengujian worker produksi mengaktifkan Gemini CLI saja, memeriksa URL otorisasi lokal beserta tantangan S256, memastikan Antigravity tetap nonaktif dan tidak membuka URL login. |
| Laporan penggunaan | Server lokal mengembalikan kunci yang belum dipakai dengan jumlah nol dan menolak ID asing. Nilai rahasia kunci tidak ikut dikirim. Regresi penyamaran label dan statistik lulus 64/64 dalam empat berkas terarah. |
| Validator proyek | Pemeriksaan identitas merek, alias, metadata provider, URL OAuth, lint dan cakupan i18n lulus. Terjemahan Indonesia mencakup 1.953 dari 1.953 teks UI yang dideteksi. |
| CLI resmi | Pengujian dengan pengganti lokal memeriksa pemilihan program, TTY, lingkungan dan kode keluar. Klien Google asli, login, Windows dan macOS belum diuji. |
| Perbandingan worker | 58/58 respons sesuai antara worker dari branch ini dan worker yang sama melalui Rust. Meliputi GET, OPTIONS dan POST tanpa izin atau rusak. Perbandingan ini menguji lapisan HTTP. Belum ada pembandingan seluruh alur dengan instalasi v1 asli. |
| Inferensi end-to-end | Mode kompatibilitas dan native lulus untuk autentikasi, penolakan model nonaktif, estimasi token, JSON, streaming SSE UTF-8, penyelesaian dan pencatatan pemakaian. Per mode ada tepat dua panggilan lokal yang sah, dua entri riwayat, nol entri tertunda. Tanpa persetujuan operator, worker mengembalikan 403 untuk empat kasus Code Assist pada chat, gambar dan pencarian meskipun direktori data berisi berkas .env yang mengaktifkan profil. Native mengembalikan 410 untuk TTS yang usang. |

**Uji regresi.** Dua putaran pengembangan masih membaca modul dan fixture yang berbeda versi ketika sumber sedang diperbarui. Kelompok pertama lulus 92/92 di lima berkas setelah perbaikan. Sesudah perubahan akhir pada penyamaran kunci dan status kegagalan skema Claude, pengujian ulang seluruh 29 berkas terdampak beserta satu berkas regresi baru lulus 874/874. Pengujian mencakup JSON, agregasi SSE, respons bertahap serta pencatatan penggunaan. Kelompok yang tumpang tindih tidak dijumlahkan.

## Cara mengulang

Jalankan dari akar checkout. Gunakan direktori kerja baru tanpa rahasia atau berkas lingkungan akun milik pengguna. Tes perbandingan memerlukan build worker yang sesuai dengan checkout. Paket Linux sudah menyertakan binary dan worker. Untuk checkout sumber, ikuti [petunjuk build](../README.md) dahulu.

```sh
cargo fmt --manifest-path gateway/Cargo.toml --all --check
cargo clippy --manifest-path gateway/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path gateway/Cargo.toml --locked --all-targets
node gateway/tools/export_schema.mjs --check
node gateway/tools/export_routes.mjs --check
node gateway/tools/export_providers.mjs --check
node scripts/generate-provider-identity.mjs --check
python3 gateway/tools/verify.py
```

Untuk suite aplikasi, pasang dependensi pengujian dari kedua manifest. Sediakan Chromium bila hendak mengulang tes browser.

```sh
bun install --frozen-lockfile --ignore-scripts
(cd tests && bun install --frozen-lockfile --ignore-scripts)
PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium gateway/tools/test_adapters.sh
bun run test:compat
KITSUNE_CHECK_GOOGLE_UI=1 PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium python3 gateway/tools/verify.py
```

Variabel opsional `KITSUNE_CHECK_GOOGLE_UI=1` menambahkan [pengujian dashboard Chromium](../tools/google_ui.mjs) pada worker sementara. Browser memblokir koneksi keluar serta permintaan otorisasi dan pertukaran token. Tes memeriksa dua peringatan, satu profil nonaktif dan pembatalan dialog masuk untuk profil yang diaktifkan.

[Perbandingan HTTP](../tools/compare_worker.py) memakai port loopback sementara, database kosong dan pengamanan API key. Perbandingan mengabaikan sejumlah nilai yang selalu berubah termasuk waktu dan ID permintaan. [Pengujian inferensi](../tools/inference_smoke.py) memakai database sementara, kredensial acak dan server model lokal. Proses dihentikan sebelum pemeriksaan data pemakaian. Keduanya dipanggil lewat [verify.py](../tools/verify.py).

## Cara memeriksa sumber provider

Daftar sumber terpilih berisi 89 commit dari repositori publik. Seluruh commit tersebut tersedia dan terverifikasi di cache lokal saat penelitian. Sebagian repositori berisi SDK atau integrasi pihak ketiga. Pemindaian statis memprioritaskan sampai 55 berkas relevan per pasangan provider dan repositori dari clone dangkal dengan batas blob 256 KiB. Berkas tes, hasil build dan sebagian berkas besar dikecualikan. Kajian changelog dan peninjauan manual dicatat terpisah di [rilis](releases.md) dan [kontrak SDK](sdk.md). 65 rilis memiliki bukti tag, sedangkan 24 sumber belum memiliki bukti rilis yang cocok melalui pemeriksaan tersebut. Indeks ini tidak membuktikan bahwa seluruh implementasi upstream sudah dibaca atau direproduksi.

Cache Git pihak ketiga tidak dibundel. Perintah pertama di bawah mengunduh data publik ke direktori baru dan memerlukan jaringan. Gunakan Git yang mendukung `--no-lazy-fetch`. Ketersediaan commit lama bergantung pada penerbit. Perintah ketiga memperbarui indeks lokal.

```sh
python3 gateway/tools/fetch_sources.py ../provider-sources
python3 gateway/tools/fetch_sources.py ../provider-sources --check
python3 gateway/tools/study_sources.py ../provider-sources
./gateway/start.sh matrix > gateway/research/native.json
python3 gateway/tools/coverage.py
```
