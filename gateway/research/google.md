# Kelayakan akun Google Code Assist

Ruang lingkupnya adalah profil OAuth `antigravity` dan `gemini-cli`. Gemini API dengan API key serta Vertex AI memiliki otorisasi sendiri. Pemeriksaan membaca respons terstruktur untuk identitas yang sedang dipakai. Model yang muncul di katalog, nama paket di dashboard, sisa kuota, identitas klien dan level reasoning tidak cukup untuk membuktikan akses.

## Keputusan untuk paket alpha

**Google dapat menangguhkan akses atau memblokir akun secara permanen jika OAuth Antigravity atau Gemini CLI dipakai oleh gateway pihak ketiga.** Pemeriksaan kelayakan dan PKCE tidak memberi izin penggunaan dan tidak menjamin keamanan akun. Gunakan klien resmi, Gemini API key atau Vertex yang diizinkan organisasi.

Kedua profil OAuth tetap tersedia melalui worker dengan persetujuan operator. Persetujuan berlaku untuk **semua koneksi lama dan baru** pada profil yang dipilih, termasuk proses latar seperti penyegaran token. Pengguna dashboard melihat peringatan sebelum login. Header, parameter permintaan, tier, dan alias tidak dapat mengaktifkan profil.

| Nilai `KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED` di proses server | Akses worker |
|---|---|
| Kosong atau tidak diatur | Kedua profil nonaktif, termasuk koneksi lama |
| `gemini-cli` | Hanya Gemini CLI |
| `antigravity` | Hanya Antigravity |
| `antigravity,gemini-cli` | Keduanya |

Atur variabel di shell yang menjalankan [launcher](../README.md#perubahan-untuk-akun-google). Mulai ulang worker setiap kali mengubah nilai. Untuk mencabut persetujuan, hapus nama profil dan mulai ulang. Launcher Rust meneruskan pilihan proses secara eksplisit, termasuk nilai kosong. Menyalin `$DATA_DIR/.env` dari instalasi lain tidak memberi persetujuan pada launcher ini. Untuk server Bun yang dijalankan langsung, periksa juga `$DATA_DIR/.env`. Langkah ini tidak mencabut izin di sisi Google.

Buka [dashboard pada localhost](http://localhost:20128/dashboard/providers) di komputer yang sama. Pilih profilnya dan tinjau peringatan sebelum masuk. Callback memakai `localhost`, jadi pertahankan nama host ini saat membuka dashboard. Login baru memakai [PKCE S256](../../src/lib/oauth/utils/googlePkce.js) dengan state sekali pakai yang berlaku lima menit di proses worker yang sama. Setelah restart atau pertukaran kode gagal, mulai login baru.

## Ketentuan dan tier

- [FAQ resmi Antigravity](https://antigravity.google/docs/faq.md), bagian *Can I use third-party software …*, membedakan menjalankan agen resmi dari menggunakan token di perangkat lunak pihak ketiga. Google menyebut kemungkinan penangguhan akses Antigravity jika token atau hak akun digunakan langsung di luar runtime resmi, agen dijadikan proxy model mentah atau hak individual dibagikan. Lihat juga [ketentuan Antigravity](https://antigravity.google/terms).
- [Ketentuan Gemini CLI pada revisi yang ditinjau](https://github.com/google-gemini/gemini-cli/blob/153967b395520a79fb9c1839eaa47c0fb73764c0/docs/resources/tos-privacy.md#L10-L14) menyatakan akses langsung dari perangkat lunak pihak ketiga ke layanan seperti Code Assist memakai OAuth Gemini CLI dapat mengakibatkan penangguhan atau penghentian akun. Lisensi kode sumber klien dan hak penggunaan layanan berbeda.
- [Daftar model](https://antigravity.google/docs/models.md) dan [paket personal](https://antigravity.google/docs/plans.md) membedakan Pro berbayar, trial biasa, trial dengan perangkat premium tertentu, Ultra, Free dan Plus. Pada dokumen yang diperiksa, Helium dan Hydrogen tercantum untuk semua paket. Neon dan Carbon memiliki syarat tambahan untuk Pro. Model Claude 5.5 mensyaratkan Pro non-trial pada kolom Pro. Argon, Gemini 3.8/3.7/3.6 Flash dan 3.1 Pro tercantum hanya pada kolom enterprise. Nama tampilan tidak menetapkan ID model di jaringan.
- [Paket organisasi](https://antigravity.google/docs/enterprise.md) dan [model untuk bisnis](https://antigravity.google/docs/business/models.md) membedakan katalog organisasi, kuota dasar, kendali admin dan pembayaran sesuai pemakaian. Misalnya, akses model mitra pada paket Team dapat memerlukan aktivasi admin dan kredit terpisah. Jangan menyamakan trial dengan langganan berbayar atau paket personal dengan Workspace.

Dokumen publik di atas diperiksa 22 Desember 2026 UTC. Identitas konten dicatat agar perubahan setelah tanggal itu dapat dikenali. Tidak ada akun Google yang diperiksa. Temuan ini menunjukkan risiko desain v1. Penyebab kasus penangguhan tertentu memerlukan keterangan provider tentang akun tersebut.

| Dokumen publik | SHA-256 respons |
|---|---|
| FAQ | `9f1a666133af169726e7f10a2bc9dec95630f1ff857f1d5e11d8149c83fe610f` |
| Models | `d86706e9eb8de47757094d7fbf4099d5a3ccd0487c8ecb86659d1c240f52f330` |
| Plans | `7523f1a2ec85189a0677f51aafe32569eff578c69bde3ae1c0d8731a2f38258c` |
| Enterprise | `3be11b51b87d9a71fb98fca696ec693191bc56a22c2e24e0d2ccaaeee55e3df6` |
| Business models | `a13e4bd29075136123191b0b1ee0e51496935555621fdf5f718a240628e46e6d` |

### Migrasi dari v1 ke klien resmi

1. Hentikan penggunaan rute `ag/` dan `gc/` di instalasi lama, termasuk pada combo dan otomasi. Matikan pengalihan DNS Antigravity lama dari instalasi yang mengaktifkannya. Paket ini tidak mengubah DNS komputer Anda atau mencabut sesi pada server Google.
2. Periksa aplikasi yang diizinkan pada [halaman koneksi akun Google](https://myaccount.google.com/connections). Cabut koneksi yang tidak lagi diperlukan. Jika akses sudah dibatasi, gunakan jalur verifikasi atau banding resmi. Jangan mengganti identitas klien atau akun untuk mengulangi akses yang ditolak.
3. Untuk inferensi HTTP, buat koneksi Gemini API key terpisah atau gunakan konfigurasi Vertex yang disetujui organisasi. Periksa ulang model, akses, privasi dan penagihan sebelum memindahkan alias atau combo. Gateway tidak mengalihkan permintaan ke proyek berbayar secara otomatis.
4. Untuk menjalankan klien Google yang sudah terpasang, gunakan `./gateway/start.sh agent antigravity` atau `./gateway/start.sh agent gemini-cli` dari terminal interaktif. Program membuka `agy` atau `gemini` sebagai proses terpisah tanpa argumen atau penerusan kunci router. Klien mengelola kredensialnya sendiri. Tidak ada endpoint HTTP untuk menjalankan agen tersebut.

### Bagian yang dilindungi

[Launcher Rust](../src/compat.rs), [server](../../custom-server.js) dan [inisialisasi Next](../../src/instrumentation.js) mengaktifkan pembatasan untuk worker bawaan. [Pemeriksaan profil](../../open-sse/services/antigravityAccess.js) berlaku sebelum pemilihan kredensial di chat, gambar dan pencarian serta pada alat translator. Tanpa persetujuan operator, kedua profil ditolak di [route OAuth](../../src/app/api/oauth/%5Bprovider%5D/%5Baction%5D/route.js). Dalam keadaan ini, penyegaran token, pembacaan kuota dan akses katalog terkait juga dibatasi. Status tersedia di `GET /api/oauth/{provider}/risk-status`. Pengalihan DNS Antigravity baru ditolak. Mode native menolak profil Code Assist dan penggantian proyek melalui badan permintaan Gemini. Instalasi eksternal yang dituju dengan `--backend` menerapkan kebijakannya sendiri. Tidak ada jaminan bahwa instalasi lama atau penyedia URL kustom menjalankan pembatasan ini.

## Bukti dari sumber

- [Tipe Code Assist](https://github.com/google-gemini/gemini-cli/blob/153967b395520a79fb9c1839eaa47c0fb73764c0/packages/core/src/code_assist/types.ts#L82-L156) membedakan `currentTier`, `paidTier`, `allowedTiers`, `ineligibleTiers` dan `cloudaicompanionProject`. Daftar ID di klien hanya mencakup sebagian kemungkinan. [Pemilihan tier](https://github.com/google-gemini/gemini-cli/blob/153967b395520a79fb9c1839eaa47c0fb73764c0/packages/core/src/code_assist/setup.ts#L214-L250) mendahulukan `paidTier.id` ketika tersedia, lalu `currentTier.id`. Nama dan ID memiliki fungsi berbeda.
- [Alur pendaftaran](https://github.com/google-gemini/gemini-cli/blob/153967b395520a79fb9c1839eaa47c0fb73764c0/packages/core/src/code_assist/setup.ts#L250-L310) memisahkan tawaran pendaftaran dari status aktif. [Penanganan tier yang tidak tersedia](https://github.com/google-gemini/gemini-cli/blob/153967b395520a79fb9c1839eaa47c0fb73764c0/packages/core/src/code_assist/setup.ts#L318-L365) juga menunjukkan situasi saat pengguna harus menyelesaikan validasi di sisi Google. [Catatan rilis v0.52.0](https://github.com/google-gemini/gemini-cli/blob/153967b395520a79fb9c1839eaa47c0fb73764c0/docs/changelogs/index.md#L335-L353) menyebut perbaikan pesan saat akun tidak mempunyai tier Code Assist.
- [Dokumentasi kuota Gemini CLI](https://github.com/google-gemini/gemini-cli/blob/153967b395520a79fb9c1839eaa47c0fb73764c0/docs/resources/quota-and-pricing.md#L10-L39) membedakan metode autentikasi dan paket langganan. Tabel tersebut tidak menetapkan izin setiap akun terhadap model tertentu. [Metadata Antigravity di Kitsune](../../open-sse/providers/metadata/antigravityModels.js#L8-L47) menyimpan rujukan ke [model](https://antigravity.google/docs/models.md), [paket](https://antigravity.google/docs/plans.md) dan [enterprise](https://antigravity.google/docs/enterprise.md). Bukti dari repositori lebih lama daripada halaman resmi yang diperiksa di atas.
- [Validator Google](https://github.com/google-gemini/gemini-cli/blob/153967b395520a79fb9c1839eaa47c0fb73764c0/packages/core/src/utils/googleQuotaErrors.ts#L122-L165) memeriksa domain dan `ErrorInfo.reason` untuk `VALIDATION_REQUIRED`. [Pengendalian layanan dalam VPC](https://github.com/google-gemini/gemini-cli/blob/153967b395520a79fb9c1839eaa47c0fb73764c0/packages/core/src/code_assist/server.ts#L590-L599) mengenali `SECURITY_POLICY_VIOLATED`. [Konfigurasi galat Kitsune](../../open-sse/config/errorConfig.js#L76-L95) memuat alasan pelanggaran ketentuan yang dikenal. [Directory User](https://github.com/googleapis/google-api-python-client/blob/66adda091c795bee356fa5289e3093226c92ad7d/docs/dyn/admin_directory_v1.users.html#L213-L214) mendokumentasikan flag `suspended`. Itu bukti administratif terpisah. Gateway tidak menghubungi Directory API dan tidak menganggap flag tersebut selalu tersedia dari Code Assist.

## Perilaku adapter yang diuji terisolasi

Setelah persetujuan operator, worker memeriksa kelayakan akun dan proyek sebelum mengirim chat. Tanpa persetujuan, proses berhenti sebelum pemilihan kredensial. Tidak ada upaya menyamarkan gateway sebagai aplikasi Google.

Dalam pengujian terisolasi, akses yang terverifikasi disimpan hingga lima menit untuk kombinasi koneksi, provider, token dan kebijakan proxy yang sama. Lookup yang gagal sementara disimpan selama 30 detik. Penolakan terstruktur tertentu dan 403 dari inferensi menahan kredensial di memori sampai invalidasi, penggusuran dari cache atau proses dihentikan. Model yang sudah dipetakan harus ada persis di katalog lengkap untuk proyek dan kredensial tersebut. Katalog yang terpotong, ambigu, model internal atau model yang ditandai tidak tersedia tidak cukup. Izin model dan akses akhir tetap ditentukan pihak penyedia.

[Penilai murni](../../open-sse/services/googleEligibility.js) tidak membaca token, jam sistem atau jaringan. Pemanggil memasok data untuk akun, kredensial, proyek dan kebijakan proxy yang sama. Hasilnya menyediakan `state`, `eligible`, `reason`, `tierId`, `httpStatus` dan `shouldFallback: false`. ID tier dipakai secara internal. Pesan untuk klien tidak perlu mengungkap ID akun, proyek, tautan validasi atau isi respons Google.

| Keadaan | Makna dan tindakan |
| --- | --- |
| `eligible` | Tier aktif diketahui, proyek terikat dan persyaratan eksplisit cocok. Otorisasi akhir tetap ditentukan provider. |
| `tier_mismatch` | ID aktif berbeda dari syarat operator yang diberikan. Hentikan permintaan dengan 403. Tidak ada peringkat paket buatan gateway. |
| `restricted` | Ada larangan yang berlaku pada tier terkait, persetujuan syarat ditolak, status akun ditangguhkan, atau penolakan kebijakan terstruktur. Jangan mencoba akun atau jalur alternatif. |
| `validation_required` | Pengguna perlu melakukan validasi resmi. Hentikan permintaan. Jangan menyimpan atau meneruskan tautan dari metadata galat. |
| `refresh_required` | Bukti positif lama perlu diperbarui untuk identitas yang sama. Data lama tidak mengizinkan inferensi. |
| `missing` | Tier atau proyek tidak tersedia. Penanda `no_tier` diperlakukan sebagai ketiadaan izin. |
| `unavailable` | Pemeriksaan gagal, respons tidak dapat dipercaya atau proyek yang diberikan tidak cocok. Kegagalan ini tidak membuktikan penangguhan permanen. |

[Provisi proyek](../../open-sse/services/projectId.js) membedakan identitas berdasarkan akun, provider, kredensial serta kebijakan proxy. [Handler chat](../../src/sse/handlers/chat.js) memeriksa kembali hak akses sebelum inferensi dan dapat menerapkan pembatasan tambahan dari operator. `providerStrategies[provider].allowedTiers` adalah filter konfigurasi operator. `allowedTiers` dari respons Google hanya menunjukkan pilihan pendaftaran. [Pemantauan kuota v1](../../open-sse/services/usage/google.js) dapat menampilkan `Free` atau `Unknown` sebagai label cadangan. Penilai tidak membaca label tersebut.

Saat login eksplisit, [Antigravity](../../src/lib/oauth/providers/antigravity.js) dan [Gemini CLI](../../src/lib/oauth/providers/gemini-cli.js) menyimpan proyek sah yang sudah diterbitkan. Respons lama tanpa ID tier dapat membuktikan ikatan proyek saja. Jika proyek belum ada, `googleOnboardingTier` memerlukan tepat satu tawaran eksplisit dengan `isDefault === true` dan ID yang valid. Tawaran ambigu, ID duplikat, `no_tier`, kebutuhan proyek yang harus disediakan pengguna, penolakan syarat atau pembatasan memblokir pendaftaran otomatis. Gateway tidak memilih `legacy-tier` atau `standard-tier` saat server tidak menawarkan pilihan. Ini kebijakan konservatif gateway. ID tersebut tetap dapat diterima jika diberikan secara sah oleh provider. Hanya operasi tertunda yang valid boleh dipantau. Pengguna harus menyelesaikan langkah persetujuan atau verifikasi langsung di provider.

`googlePolicyDenial` hanya memeriksa struktur galat yang dikenal dan paling banyak 32 detail pada tiap galat. Ia membedakan pembatasan dari kuota biasa, pesan bebas dan argumen alat. Ketiadaan penolakan terstruktur tidak otomatis membuktikan bahwa akun dapat digunakan. Kegagalan 403 perlu diproses sebelum refresh, pengalihan akun dan fallback kombo. Header `x-should-retry: false` menandai respons terminal.

## Verifikasi tanpa akun asli

Jalankan dari akar proyek dengan dependensi tes lokal.

```sh
bun --no-env-file tests/node_modules/vitest/vitest.mjs run --config tests/vitest.config.js \
  tests/unit/google-eligibility.test.js tests/unit/antigravity-oauth-login-safety.test.js \
  tests/unit/google-oauth-project-safety.test.js tests/unit/google-client-metadata-20261112.test.js \
  tests/unit/deep-provider-services-initial-oauth-redirects.test.js
```

Pengujian menggunakan data sintetis, tiruan panggilan OAuth dan server loopback untuk uji pengalihan. [Tes kelayakan](../../tests/unit/google-eligibility.test.js) juga menjalankan isi kelas Antigravity lama dalam lingkungan terisolasi karena modul konfigurasi CLI interaktif tidak tersedia di checkout. Verifikasi ini tidak mencakup login langsung, hak atas model pada akun riil atau pengujian antarmuka CLI interaktif.
