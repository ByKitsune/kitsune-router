# Pemakaian dan pelaporan kunci

Perbandingan dengan [9router v0.6.5](https://github.com/decolua/9router/commit/e6214d74f5830fb8f2301cdf449d471031f0e154) mencakup perubahan November dan Desember 2026 di bawah. Implementasi ini ada di worker kompatibilitas Kitsune. Rust mandiri belum menyediakan laporan dashboard ini.

| Perubahan upstream | Penerapan di Kitsune |
|---|---|
| [5c916b6 · laporan kunci](https://github.com/decolua/9router/commit/5c916b6) | [Endpoint baru](../../src/app/api/usage/keys/route.js) dan [statistik per kunci](../../src/app/api/usage/stats/route.js) memeriksa sesi dashboard atau token CLI lokal sebelum membaca filter. Cakupan berlaku pada total, rincian, histogram latensi, permintaan terbaru dan sepuluh menit terakhir. |
| [d7e1bda · gambar](https://github.com/decolua/9router/commit/d7e1bda) | [Handler gambar](../../src/sse/handlers/imageGeneration.js) mencatat setiap keberhasilan sekali lewat antrean persisten. Tanpa pengukuran, `token_counts_missing` bernilai benar dan biaya tetap `null`. Pembuatan stream saja tidak menandakan keberhasilan. Token terukur yang berasal dari provider tetap diutamakan. |
| [2851212 · urutan grup](https://github.com/decolua/9router/commit/2851212) | [Tabel dashboard](../../src/shared/components/UsageStats.js) mengurutkan grup menurut jumlah atau label yang ditampilkan. Nama kunci yang sama dapat memiliki ID berbeda. Biaya yang belum diketahui tetap berada di bawah harga yang tercatat. |
| [f19abe4 · koneksi SSE](https://github.com/decolua/9router/commit/f19abe4) | [Pembersihan stream](../../src/app/api/usage/stream/route.js) sudah menangani abort, cancel, kegagalan enqueue dan penghentian worker. Tes lama dijalankan kembali. |
| [6e3c16a · pembulatan grafik](https://github.com/decolua/9router/commit/6e3c16a) | [Format angka](../../src/shared/utils/format.js) sudah mendukung K, M, B dan T melalui Intl. Tes tambahan memeriksa kedua sisi ambang pembulatan. Kitsune menampilkan `1B` tanpa nol desimal. |
| [fe0d1a2 · output Claude](https://github.com/decolua/9router/commit/fe0d1a2) | [Pembaca statistik](../../src/app/%28dashboard%29/dashboard/usage/components/requestDetailUsage.js) sudah menerima `output_tokens` dan `completion_tokens`. |
| [16693f0 · pemilihan kunci uji](https://github.com/decolua/9router/commit/16693f0) | [Pengujian model](../../src/app/api/models/test/ping.js) memilih kunci aktif pertama. Skema kunci lokal belum memuat daftar izin model per kunci milik 9router. Pembatasan tersebut belum dipindahkan di sini. |

## Laporan

Gunakan sesi dashboard terautentikasi. Gunakan ID internal yang diperoleh dari laporan dan simpan nilai rahasia kunci di luar URL.

- `GET /api/usage/keys?period=7d` menampilkan objek `{period, keys}`. Setiap baris memuat `keyId`, `keyName`, `requests`, `promptTokens`, `completionTokens`, `cost` dan `lastUsed`. Kunci nonaktif tetap tercantum. Kunci yang tidak dipakai dalam periode tersebut bernilai nol dengan `lastUsed: null`.
- `GET /api/usage/keys?period=30d&keyId=ID` membatasi laporan pada satu kunci.
- `GET /api/usage/stats?period=30d&keyId=ID` menampilkan rincian. Indikator aktif, tertunda dan galat global dikosongkan karena tidak dapat diatribusikan ke satu kunci.

Label cadangan untuk kunci tanpa nama menggunakan nilai tersamarkan di tampilan statistik. Kunci satu karakter disamarkan sepenuhnya.

Periode yang diterima ialah `today`, `24h`, `7d` (bawaan), `30d`, `60d` dan `all`. Periode kalender memakai zona waktu server. Rentang `24h` bergulir. ID kosong, ID berulang atau periode tidak sah menghasilkan 400. ID tidak ditemukan menghasilkan 404. Laporan memakai riwayat tersimpan dengan stempel waktu UTC yang sah. Data tanpa kunci, kunci yang sudah dihapus dan ringkasan harian tanpa riwayat terperinci tidak masuk laporan per kunci. Waktu kueri meningkat seiring volume riwayat yang dipilih.

## Bukti lokal

Pengujian dengan SQLite sementara dan data sintetis mencakup [isolasi laporan](../../tests/unit/usage-key-report.test.js), [biaya dan pengelompokan](../../tests/unit/reconciliation-usage-pricing-ui.test.js), [pencatatan gambar](../../tests/unit/codex-image-usage-persistence.test.js), [proyeksi SQLite](../../tests/unit/usage-stats-overlay.test.js), [stream](../../tests/unit/usage-stream-listener-leak.test.js), [format grafik](../../tests/unit/usage-compact-notation.test.js) dan [rincian permintaan](../../tests/unit/request-details-tab.test.js). Kelompok awal lulus 468 tes di 26 berkas. Setelah penambahan tes untuk nama kunci dan proyeksi, kelompok enam berkas lulus 69 tes dan kelompok dua berkas tampilan lulus 38 tes. Sebagian pengujian saling tumpang tindih.
