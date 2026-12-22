# Penerjemahan permintaan dan riwayat alat

Perbandingan dengan [changelog 9router hingga v0.6.5](https://github.com/decolua/9router/blob/e6214d74f5830fb8f2301cdf449d471031f0e154/CHANGELOG.md). Perubahan berikut berlaku di worker JavaScript yang disertakan dengan gateway Rust.

| Referensi upstream | Temuan dan perubahan di Kitsune |
|---|---|
| [6 November · hasil alat Gemini](https://github.com/decolua/9router/commit/ef2af4defaf5b72af93964c0d565b5fca43b0aee) | [Konverter Gemini](../../open-sse/translator/request/gemini-to-openai.js) sudah mempertahankan beberapa hasil dan teks lanjutan. Tes baru memeriksa dua panggilan bernama sama dengan hasil dalam urutan terbalik. |
| [11 November · status galat Zed](https://github.com/decolua/9router/commit/7372d38d7f7dda206b8168da32b730abff325bb6) | [Konverter Messages](../../open-sse/translator/request/openai-to-claude.js) sudah menambahkan boolean `is_error`. Kini nilai eksplisit `status: "error"` juga dikenali pada pesan alat dan blok hasil. |
| [18 Desember · DeepSeek dan pasangan alat](https://github.com/decolua/9router/commit/a7b31e526d0c4be386d5b8b59abc6acc2b16a8ac) | [Pencocokan model](../../open-sse/providers/capabilities.js) mengenali ejaan V4.1 dengan spasi, garis bawah dan V41. [Pemotongan riwayat](../../open-sse/services/capacityAdapter.js) sebelumnya membuang bagian tengah meski konteks cukup. Kini riwayat yang muat dipertahankan. Jika perlu dipangkas, grup panggilan beserta hasilnya dipertahankan atau dibuang bersama. Instruksi tetap pada urutan semula. |
| [20 Desember · namespace Codex](https://github.com/decolua/9router/commit/4f40dfc48bc35c92497ee3fa8c438026f719af9d) | [Pemetaan per permintaan](../../open-sse/translator/concerns/responsesNamespaces.js) memberi nama sementara pada fungsi dan alat kustom di Chat, Claude dan Gemini. Pemetaan mencakup `additional_tools`, riwayat dan pilihan alat bernama. Keluaran JSON dan event SSE mengembalikan nama, namespace, ID panggilan dan masukan asli. Responses native tetap mempertahankan pembungkus semula. |
| [21 Desember · batas keluaran](https://github.com/decolua/9router/commit/a5d7cf858ca767e87673b6dc3fa3457939642b7b) | [Dari Claude ke Chat](../../open-sse/translator/request/claude-to-openai.js), termasuk jalur lanjutan ke Responses, batas keluaran menggunakan nilai model dan provider yang sudah dipilih. Permintaan di bawah batas tetap utuh. Nilai eksplisit dipertahankan saat batas belum diketahui. |

## Kegagalan skema Claude 5.6

Jika provider mengembalikan `schema_enforcement_failed`, API Responses menghasilkan status `failed` dengan kode yang sama. JSON akhir tidak memuat hasil yang gagal validasi. Event `response.failed` menyimpan informasi pemakaian. Delta yang sudah terkirim melalui SSE tetap dapat terlihat oleh konsumen. Periksa status akhir sebelum memakai hasil terstruktur. [Regresi JSON, agregasi dan streaming](../../tests/unit/claude-schema-failure-responses.test.js).

## Batas

- Deklarasi yang bertentangan, namespace bertingkat dan daftar pembatas alat yang tidak dapat dipetakan ditolak secara lokal. Nama tanpa identitas yang dapat dibuktikan tidak dipetakan ke namespace lain. Konverter tingkat rendah tanpa konteks pemetaan tetap menolak pembungkus namespace.
- Estimasi token untuk pemilihan model cadangan tidak menghitung byte gambar sebagai teks. Ukuran media aktual dan jatah token ditentukan oleh provider. Jika instruksi dan pertukaran terbaru saja sudah melebihi jatah, keduanya tetap dipertahankan.
- Pemilihan effort Muse Ember, penyimpanan ulang tanda tangan lintas permintaan dan penambahan provider baru berada di luar perubahan penerjemah ini. Pemeriksaan memakai data sintetis tanpa mengirim permintaan ke akun provider.

## Regresi

Sebelum perbaikan, 11 dari 12 kasus awal untuk alias, pemotongan dan batas keluaran gagal. Setelah perbaikan, 37 tes dalam tiga berkas di bawah lulus. Pengujian adapter yang lebih luas meluluskan 568 tes dalam 62 berkas. Cakupannya tumpang tindih.

```sh
bun --no-env-file run test --maxWorkers=2 --testTimeout=30000 \
  tests/unit/upstream-capacity-regression.test.js \
  tests/unit/responses-namespace-boundary.test.js \
  tests/unit/responses-namespace-roundtrip.test.js
```
