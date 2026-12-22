# Tinjauan 9router pada November dan Desember 2026

Kitsune berasal dari basis lama 9router. Rute, kredensial, penyimpanan dan tampilan kedua proyek sudah berbeda. Kajian ini membandingkan [Kitsune d22352d](https://github.com/ByKitsune/kitsune-router/tree/d22352d95756d17b859d95511e6d01c7c83aaa5e) dengan [changelog 9router hingga v0.6.5](https://github.com/decolua/9router/blob/e6214d74f5830fb8f2301cdf449d471031f0e154/CHANGELOG.md). Fokusnya pada masalah yang dapat direproduksi di jalur Kitsune dan perubahan yang bisa diverifikasi tanpa akun produksi.

[Indeks audit](9router-index.json) mencatat 255 commit yang dapat dijangkau dari `e6214d7` sejak 1 November 2026 UTC dan 283 [issue yang dibuat sepanjang periode](https://github.com/decolua/9router/issues?q=is%3Aissue%20created%3A2026-11-01..2026-12-22) hingga pemeriksaan pada 22 Desember. Ada 166 issue November dan 117 issue Desember. Tanggal Desember terakhir masih berjalan. Indeks menyimpan nomor, waktu dan status laporan tanpa menyalin isi, log atau kredensial pelapor. Jumlah ini mengukur cakupan pencarian. Hanya sebagian laporan ditelusuri hingga implementasi dan diuji di Kitsune.

## Perubahan yang diterapkan

| Laporan dan referensi | Perilaku yang diperiksa |
|---|---|
| [#6244](https://github.com/decolua/9router/issues/6244) dan [#6247](https://github.com/decolua/9router/issues/6247) | Untuk model impor OpenAI-compatible, buka Configure capabilities dan aktifkan Audio jika model menerima masukan audio. Pilihan tersimpan bersama Vision dan Reasoning. [Tes penyimpanan](../../tests/unit/custom-model-capabilities-3752.test.js) memisahkan model dengan ID sama pada dua provider dan layanan transkripsi. [Tes pengiriman](../../tests/unit/vision-capability-routing.test.js) memeriksa konten WAV dan PNG hingga payload Chat terakhir. |
| [#6212](https://github.com/decolua/9router/issues/6212) dan [bbeb1c1](https://github.com/decolua/9router/commit/bbeb1c1) | [Resolusi combo](../../src/sse/services/model.js) mencari satu model yang dapat menerima seluruh modalitas. Audio dan gambar dari dua model berbeda tidak disatukan. [Tes](../../tests/unit/9router-model-routing.test.js) mencakup siklus dan combo bertingkat. Penelusuran dibatasi 24 tingkat dan 512 nama. |
| [#6196](https://github.com/decolua/9router/issues/6196) dan [#5592](https://github.com/decolua/9router/issues/5592) | [Worker](../../open-sse/utils/stream.js) dan [Chat SSE Rust](../src/native/chat_stream.rs) mengoreksi `stop` menjadi `tool_calls` ketika panggilan memiliki ID dan nama lengkap. `length` dan `content_filter` tetap utuh. Rust menghapus penanda `[DONE]` ganda dan menutup penanda yang sudah ada saat EOF. Rust tidak membuat keberhasilan baru untuk stream yang putus. Koreksi Rust memakai satu baris data per event dengan batas 256 KiB dan 128 alat aktif. |
| [#6133](https://github.com/decolua/9router/issues/6133) dan [#6134](https://github.com/decolua/9router/issues/6134) | [Kontrak Desember](../../tests/unit/9router-december-contracts.test.js) menguji perbaikan nama properti Kiro yang sama dengan kata kunci JSON Schema. Pengujian Responses juga memastikan `response.incomplete` tidak diikuti galat buatan. |
| [#6135](https://github.com/decolua/9router/issues/6135) | [Pengujian beberapa model](../../src/app/api/providers/%5Bid%5D/test-models/route.js) memulai satu permintaan awal, kemudian paling banyak empat serentak. Hasil tetap sesuai urutan masukan. [Timeout](../../tests/unit/provider-model-probe-alias.test.js) pada satu model tidak membatalkan hasil model lain. |
| [#6173](https://github.com/decolua/9router/issues/6173) dan [bf14ea9](https://github.com/decolua/9router/commit/bf14ea9) | [Dashboard](../../src/app/%28dashboard%29/dashboard/providers/utils.js) menampilkan provider dengan akun siap pakai terlebih dahulu. Akun nonaktif tidak dihitung sebagai tersambung. [Regresi urutan dan filter](../../tests/unit/providers-status-filter.test.js). |
| [#6226](https://github.com/decolua/9router/issues/6226), [#6227](https://github.com/decolua/9router/issues/6227) dan [#6228](https://github.com/decolua/9router/issues/6228) | [Laporan per kunci](9router-usage.md) menambahkan `GET /api/usage/keys` serta filter `keyId` pada statistik. Laporan mencakup kunci yang belum digunakan tanpa menampilkan nilai rahasia. Pencatatan gambar membedakan jumlah gambar, token dan biaya yang belum diketahui. |
| [131e447](https://github.com/decolua/9router/commit/131e447) | [Persetujuan terpisah untuk Antigravity dan Gemini CLI](google.md), peringatan penangguhan, tantangan PKCE sekali pakai dan pemeriksaan kelayakan. Kunci API Gemini tetap terpisah. |
| [4f40dfc](https://github.com/decolua/9router/commit/4f40dfc), [a7b31e5](https://github.com/decolua/9router/commit/a7b31e5) dan [a5d7cf8](https://github.com/decolua/9router/commit/a5d7cf8) | [Penerjemahan](9router-translation.md) mempertahankan namespace alat Codex dan pasangan panggilan dengan hasilnya, memperbaiki pemilihan batas keluaran Claude serta pengenalan DeepSeek V4.1. |

## Cakupan changelog

| Rilis upstream | Pokok pemeriksaan |
|---|---|
| 0.5.116, 0.5.119, 0.5.123 | [Regresi November](9router-november.md) mencakup hasil alat Gemini, format Mistral, zstd, OpenCode dan penutupan SSE. Lihat juga [konversi hasil galat Zed](9router-translation.md). |
| 0.5.128, 0.5.131 | [Perubahan protokol klien](client-updates.md), skema alat dan riwayat Claude. Versi rilis, protokol API dan versi SDK diperiksa terpisah. |
| 0.6.1, 0.6.2 | Akun, katalog, pelaporan pemakaian dan pemisahan konfigurasi Codex dari OpenAI API. Pemeriksaan berlaku untuk registri Kitsune. |
| 0.6.3, 0.6.5 | Performa tampilan, penyortiran, katalog, autentikasi Google, modalitas, penerjemahan alat dan statistik per kunci. |

## Batas penerapan

- [#6120](https://github.com/decolua/9router/issues/6120) sudah memiliki [pemeriksaan kemampuan refresh](../../tests/unit/executor-can-refresh.test.js). [#6193](https://github.com/decolua/9router/issues/6193) membahas rute CommandCode yang berbeda dari kontrak `/alpha/generate` di Kitsune.
- Gaya halaman pada [#6252](https://github.com/decolua/9router/issues/6252) menggunakan elemen yang berbeda. [#6254](https://github.com/decolua/9router/issues/6254) belum direproduksi pada Windows.
- Batas pemakaian keras per akun [#6243](https://github.com/decolua/9router/issues/6243), anggaran serta daftar izin model per kunci, penyimpanan ulang tanda tangan lintas permintaan dan semua provider baru khusus 9router belum dipindahkan. Menampilkan statistik per kunci tidak membatasi pemakaian.
- Sebagian besar perbaikan bekerja pada worker. [Matriks endpoint](endpoints.md) memisahkan jalur native dan worker. [Validasi](validation.md) menjelaskan cakupan pengujian lokal.
