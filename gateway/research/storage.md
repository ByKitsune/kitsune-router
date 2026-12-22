# SQLite dan pencatatan token

## Batas penyimpanan

[Store](../src/store.rs) memisahkan pembacaan snapshot SQLite lama dari penulisan ke berkas milik Rust. Gunakan snapshot tepercaya yang telah ditutup dan sudah melalui checkpoint. Snapshot dapat berupa berkas SQLite atau direktori yang berisi `db/data.sqlite`. Semua perintah berikut dijalankan di `gateway/` dengan jalur contoh.

```sh
cargo run -- inspect /private/snapshot/data.sqlite
cargo run -- plan request.json --database /private/snapshot/data.sqlite
cargo run -- copy-snapshot /private/snapshot/data.sqlite /private/test/rust.sqlite
```

1. `inspect` membuka sumber dengan `mode=ro`, `immutable=1` dan `query_only`. Keluaran hanya memuat versi, jumlah baris per tabel, status baca dan kewajiban API key. Pemeriksaan menolak berkas hilang, symlink pada berkas, hard link di Unix, jurnal atau WAL berisi data, skema tidak didukung, indeks unik peristiwa yang hilang, dan pembatasan kunci API lama yang masih aktif. `immutable` mengandalkan janji operator bahwa tidak ada penulis. Pemeriksaan WAL saja tidak dapat membuktikan hal itu. Jangan menghapus WAL untuk melewati pemeriksaan.
2. `plan` membaca pengaturan strategi, alias, kombo, node, model kustom, model nonaktif, dan status akun dalam satu transaksi. Hanya kolom yang diperlukan diteruskan ke perencana. Nama, prefix, ID akun dan ID model masih bisa mengidentifikasi instalasi. [Proyeksi konfigurasi](../src/store/config.rs) menyimpan kredensial terpisah dari struktur yang dapat diserialisasikan. Pemilihan akun dengan rotasi dalam Rust memakai transaksi `BEGIN IMMEDIATE` untuk membaca akun, menghitung pilihan, merekam `connectionRuntime` dan memperbarui revisi cache. Rencana CLI sendiri tidak mengubah status rotasi.
3. `copy-snapshot` memerlukan berkas tujuan baru dalam direktori privat yang sudah ada. SQLite membaca sumber lewat `VACUUM INTO`. Salinan menyertakan seluruh isi tabel, **termasuk token, kunci dan riwayat lama**. Berkas tujuan menggunakan izin 0600 di Unix dan penanda SQLite `application_id=0x4B525332`. Penanda ini membedakan asal berkas, tanpa enkripsi atau autentikasi. Lindungi direktori, WAL, jurnal dan cadangannya. Di Windows gunakan ACL privat. Jika proses terputus, tujuan mungkin tersisa sebagian. Jangan lanjutkan dengan berkas yang gagal diverifikasi.
4. `Store::create` hanya membuka untuk menulis jika berkas baru atau sudah ditandai oleh Rust dan lolos verifikasi. SQLite menggunakan WAL dan `synchronous=FULL`. `Store::memory` bersifat sementara. Untuk membatalkan uji salinan, hentikan proses Rust dan kembali ke sumber yang tetap terpisah. Perubahan selama uji tidak tersinkron ke sumber. Salinan ini mencakup SQLite saja. Berkas konfigurasi luar, sertifikat, kredensial sistem dan artefak terowongan memerlukan prosedur cadangan masing-masing.

## Versi dan akses

[Generator skema](../tools/export_schema.mjs) menerapkan empat migrasi v1 pada SQLite dalam memori, memeriksa urutan kolom terhadap deklarasi aplikasi, lalu menghasilkan [SQL untuk database kosong](../catalog/schema.sql). Skema ini berisi 14 tabel aplikasi dan 83 kolom, indeks dan trigger. `backupSchemaVersion=6` dan `schemaVersion=4` adalah dua penanda yang berbeda. Database dengan versi lain perlu dimigrasikan oleh versi v1 yang sesuai pada salinan tersendiri sebelum inspeksi. Pemeriksaan Rust mencakup integritas dasar, tabel, versi, indeks peristiwa dan kebijakan akses lama. Pemeriksaan tersebut bukan audit seluruh definisi SQL atau keabsahan setiap payload JSON.

`Store::require_api_key` mengikuti `REQUIRE_API_KEY=true` atau `settings.requireApiKey` dengan nilai aman `true` saat kolom hilang. `validate_api_key` mencocokkan nilai lengkap dengan parameter SQL dan hanya menerima baris aktif. Integrasi HTTP perlu memanggil pemeriksaan ini secara eksplisit untuk sumber akun SQLite. Berkas konfigurasi native dan opsi penyimpanan pemakaian adalah dua hal terpisah. Memberikan `--usage-db` saja tidak memindahkan pengaturan otorisasi snapshot ke server.

## Pengukuran dan ketahanan

[Pengukur](../src/meter.rs) menyalin potongan respons ke klien sambil membaca penghitung yang dikenal. Pembaca menerima JSON OpenAI Chat, Responses, Anthropic, Gemini, SSE dan NDJSON Ollama. Batas pembacaan adalah 256 KiB per bingkai SSE atau baris NDJSON dan 2 MiB per respons JSON. Kompresi, format buram, bingkai terlalu besar, dan data tanpa penghitung tetap diteruskan. Penghitung yang hilang atau parsial diberi tanda terpisah dari nol terukur. Pengukur membaca penanda galat SSE dan JSON, serta mendeteksi aliran Ollama yang berakhir setelah `done: false`. Pembaca SSE melanjutkan pengamatan pada peristiwa berikut setelah bingkai yang terlalu besar.

- Anthropic mengirim pembacaan dan pembuatan cache di luar jumlah input. Pembaca menggabungkannya satu kali dan memperbarui keluaran kumulatif dari `message_delta`. OpenAI dan Gemini sudah menyertakan bagian cache di dalam input. Gemini menambahkan token pemikiran ke keluaran kandidat. Rincian penulisan cache OpenAI diperiksa terhadap total yang dilaporkan.
- [Penerimaan pemakaian](../src/store/usage.rs) memakai satu `eventId` per percobaan, memeriksa duplikasi di `usageHistory` dan `usageOutbox`, lalu menerima baris dalam transaksi. Trigger memperbarui ukuran serta kedalaman antrean. Batas masukan 128 KiB, rekaman 256 KiB, antrean 100.000 peristiwa dan 128 MiB. Waktu disimpan dalam UTC dengan milidetik. Tanggal harian mengikuti zona waktu lokal. API key mentah, isi percakapan, argumen alat dan kesalahan provider tidak disalin oleh pengukur.
- Saat aliran selesai, komit dijalankan di pekerja yang memungkinkan operasi pemblokiran. Respons dengan panjang diketahui menunggu komit sebelum potongan terakhir. Pada respons lain, kegagalan tulis menjadi galat aliran saat penutupan. Byte yang telanjur terkirim tidak bisa ditarik kembali. Gateway tidak mengulang permintaan berbayar akibat galat pencatatan. Jika klien terputus, pencatatan dilakukan sebisanya selama runtime masih berjalan. Proses yang mati sebelum komit tetap bisa kehilangan catatan.
- Pengukuran dimulai saat respons HTTP tersedia. Galat transport sebelum header diterima tidak menghasilkan rekaman. Pengukur belum memasok endpoint atau latensi per permintaan. Biaya tanpa tarif terverifikasi bernilai `null`. Penghitungan dan pemulihan tarif masih memerlukan lapisan harga v1.

## Proyeksi native

[Proyektor Rust](../src/store/projection.rs) hanya berjalan pada database yang dibuat baru oleh versi Rust ini. Inisialisasi memberi UUID penyimpanan di `_meta.nativeUsageStore`. Penerimaan menyalinnya ke `rustStore` pada peristiwa yang baru diterima. Pemeriksaan juga menolak proyeksi jika sudah ada penanda `appVersion` milik v1. Salinan yang dibuat dengan `copy-snapshot` kehilangan izin proyeksi pada berkas tujuan. Sumber tetap utuh. Penanda ini membedakan asal data dalam penggunaan normal dan tidak melindungi dari pengubahan berkas oleh pihak yang memiliki akses tulis langsung.

Setelah transaksi penerimaan berhasil, pengukur mencoba memproyeksikan maksimal 32 peristiwa dalam transaksi terpisah. `Store::project_usage(limit)` menerima batas 1 sampai 256 dan mengembalikan jumlah baris riwayat baru. Pemanggilan ulang sesudah restart dapat memproses sisa antrean yang memenuhi syarat. Contoh perintah untuk satu batch pada berkas native yang sudah ada adalah `cargo run -- project-usage /private/test/usage.sqlite --limit 128`. Peristiwa tanpa penanda yang sesuai, berstatus percobaan ulang atau masih disewa oleh pekerja lain dilewati. Salinan impor dan database Rust lama tanpa penanda menghasilkan nol. Hindari pemakaian salinan impor untuk pencatatan native jangka panjang karena antrean tersebut tidak dikuras oleh Rust.

Dalam satu transaksi, proyektor menulis `usageHistory`, menjumlahkan `usageDaily`, menaikkan `totalRequestsLifetime` dan menghapus baris yang selesai dari antrean. Indeks unik `eventId` mencegah penghitungan ulang. Agregat harian memuat kelompok provider, model, akun, API key dan endpoint mengikuti [rumus v1](../../src/lib/db/repos/usageRepo.js#L209-L245). Kunci mentah disisihkan, sehingga kelompok API key memakai `local-no-key`. Endpoint yang belum diberikan masuk kelompok `Unknown`. Biaya dan komponen yang mengandung satu nilai tak diketahui tetap `null`, sementara `costCoverage` melacak subtotal terukur dan jumlah permintaan tanpa tarif secara terpisah.

Kegagalan proyeksi membatalkan satu batch, mempertahankan antrean yang sudah diterima serta menghasilkan peringatan umum. Klien tidak dipaksa mengulangi inferensi. Kesalahan yang terus berulang bisa membuat antrean penuh. Periksa kepemilikan dan konsistensi agregat pada salinan privat sebelum pemulihan. Proyektor menolak menimpa agregat harian tanpa penanda asal atau dengan jumlah permintaan yang berubah di luar transaksi Rust.

## Verifikasi lokal

```sh
node tools/export_schema.mjs --check
cargo test --offline --lib store::
cargo test --offline --lib meter::
```

Generator memerlukan Node dengan `node:sqlite`. Pengujian memakai database sintetis dan respons HTTP buatan dalam proses. Cakupan mencakup sumber yang tetap identik secara byte, salinan privat, penolakan WAL, sensor kredensial, rotasi, transaksi batal, perlombaan penerimaan, deduplikasi setelah proyeksi, kapasitas penuh, fragmentasi satu byte, pemutusan klien, cache, serta penghitung rusak.

## Uji terintegrasi dengan pekerja v1

Setelah biner debug dan pekerja standalone dibangun, jalankan [uji inferensi lokal](../tools/inference_smoke.py) dari `gateway/` dengan Bun di PATH. Opsi `--worker`, `--binary` dan `--bun` menerima lokasi alternatif.

```sh
python3 tools/inference_smoke.py
```

Skrip membuat HOME, DATA_DIR, SQLite, kunci dan server HTTP sementara. Sinkronisasi katalog serta penyegaran token latar dimatikan. Seluruh alamat uji memakai loopback. Permintaan anonim dan kunci keliru ditolak dengan 401. Penghitungan delapan karakter menghasilkan estimasi dua token. Model nonaktif menghasilkan 403. Keempat kasus tersebut tidak boleh memanggil provider. Chat JSON dan SSE melewati Rust dan pekerja Bun ke provider simulasi dengan kunci yang berbeda dari kunci masuk. Pengujian memeriksa teks UTF-8, akhir aliran, penggunaan dan jumlah panggilan. Sesudah penghentian gateway, skrip memeriksa dua baris riwayat masing-masing tujuh token input dan dua token output serta antrean kosong. Uji ini memverifikasi pencatatan melalui pekerja v1. Pencatatan native diuji terpisah oleh pengujian Rust.
