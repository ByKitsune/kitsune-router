# Antigravity: "User location is not supported for the API use"

Ketersediaan Antigravity bergantung pada wilayah dan izin akun menurut ketentuan Google. Gunakan panduan ini untuk memeriksa penyebab penolakan di lingkungan Anda. [Panduan operasi](OPERATIONS.md) · [Riwayat rilis](../CHANGELOG.md) · [Migrasi](MIGRATION.md)

## Gejala

Request ke model Gemini via provider Antigravity gagal dengan:

```json
{ "error": { "code": 400, "message": "User location is not supported for the API use.", "status": "FAILED_PRECONDITION" } }
```

Pada laporan 9Router #2742, beberapa model Gemini gagal sementara dua model Claude tetap merespons di akun Google AI Pro yang sama. Gejala dapat berbeda menurut akun dan model. [Laporan operator](https://github.com/decolua/9router/issues/2742)

## Arti pesan

Google melaporkan bahwa permintaan gagal memenuhi syarat lokasi untuk layanan tersebut. Respons 400 ini tidak menyebut sinyal yang memicu keputusan. Pada laporan dari Azure Malaysia, CLI resmi berhasil pada akun yang sama. Catat layanan, model, akun dan jaringan saat membandingkan hasil. [Laporan dan langkah diagnosis](https://github.com/decolua/9router/issues/2742)

## Bedakan lokasi, kuota, dan pembatasan akun

**Google dapat menangguhkan atau memblokir akun secara permanen jika OAuth Antigravity atau Gemini CLI digunakan melalui aplikasi pihak ketiga.** Persetujuan operator saat server dijalankan berlaku untuk semua koneksi pada profil yang dipilih, termasuk yang sudah tersimpan. Persetujuan ini bukan izin dari Google. Lihat [risiko dan cakupan](audit/2026-12-22-js-router.md#google-oauth-risk).

Pada kode `master` setelah rilis 1.1.2, lihat status di **Providers** dan cocokkan `x-request-id` dengan **Usage → Details** jika pencatatan aktif.

| Sinyal | Tindakan |
| --- | --- |
| `400 FAILED_PRECONDITION` dengan pesan lokasi di atas | Periksa kelayakan layanan. Pesan ini bukan bukti bahwa akun diblokir. |
| `403` tanpa alasan kebijakan yang terverifikasi | Periksa akses model, proyek dan asal respons. Penolakan model dapat memicu jeda sementara, bukan penonaktifan seluruh akun. |
| `VALIDATION_REQUIRED` dari layanan Google yang tepercaya | Selesaikan verifikasi di layanan resmi. Jangan membagikan URL verifikasi atau token. |
| `TOS_VIOLATION`, penangguhan, atau kebijakan keamanan yang terverifikasi | Router menghentikan penggunaan koneksi terkait. Hubungi Google atau admin organisasi. Jangan mencoba lagi lewat akun atau proxy lain. |
| `429` atau jendela kuota habis | Tunggu hingga waktu reset yang dikonfirmasi penyedia. Respons yang tidak lengkap tidak membuktikan kuota tersedia. |

Status HTTP 200 di awal stream belum berarti permintaan berhasil. Jika penolakan muncul setelah sebagian keluaran diterima, periksa pemakaian yang sudah tercatat sebelum mengirim ulang. [Panduan operator](OPERATIONS.md#provider-access-decisions)

## Cara isolasi (lakukan ini dulu sebelum menyimpulkan)

1. Jalankan Antigravity CLI/IDE resmi dari mesin yang sama dengan akun, model dan jaringan yang sama.
2. Jika keduanya gagal, periksa ketersediaan layanan untuk akun dan wilayah tersebut dengan administrator atau dukungan Google.
3. Jika hanya router yang gagal, laporkan versi router dan klien resmi, model, waktu percobaan, status HTTP dan `Trajectory ID` atau `TraceID` jika tersedia. Hapus kredensial dan isi permintaan dari log yang dibagikan.

## Pilihan penanganan (hanya sesuai izin dan kebijakan upstream)

1. **Tinjau jaringan koneksi Antigravity** bersama dokumentasi/dukungan Google. Jika organisasi Anda memang berhak memakai layanan dari jaringan yang disetujui, konfigurasi proxy per-koneksi dapat digunakan untuk jaringan tersebut; ini bukan cara memperoleh hak regional baru.
   Kitsune Router mendukung proxy per-connection: isi `connectionProxyEnabled` +
   `connectionProxyUrl` di `providerSpecificData` koneksi tersebut. Traffic chat,
   refresh token, dan provisioning `loadCodeAssist` semuanya lewat proxy ini.
2. **Pilih rute lain yang memang diizinkan** untuk akun/region Anda. Keberhasilan Claude pada satu akun bukan jaminan akses umum atau hak untuk melewati gate Gemini.

## Yang Kitsune Router lakukan untuk error ini

- **Pesan lokasi ini tidak mengunci akun.** Router mengembalikan kesalahan 400 tanpa mencoba akun lain atau menetapkan masa tunggu.
- **`project` harus berasal dari provisioning akun.** Executor memerlukan binding
  project asli sebelum dispatch; kegagalan `loadCodeAssist` tidak diganti dengan
  id buatan. Fallback project yang pernah ada sudah dihapus dalam
  [audit request-safety November 4](audit/30-provider-request-safety-and-catalog-refresh-2026-11-04.md).
  Binding asli di-resolve dan disimpan oleh `src/sse/handlers/chat.js`.
- **Pesan untuk klien** menyertakan petunjuk pemeriksaan lokasi jika pesan asli dari penyedia cocok. Kesalahan jaringan atau autentikasi tidak diubah menjadi kesalahan lokasi.

## Yang TIDAK bisa diperbaiki dari sisi Kitsune Router

- Melewati allowlist regional Google (keputusan server-side per IP/akun).
- Menambah "param location" ke request — parameter seperti itu tidak ada di
  `generateContent`; `x-goog-user-project` adalah quota project, bukan lokasi.
  Header itu bahkan sudah tidak dikirim pada chat request sejak fix 403
  (Google menolak third-party caller dengan 403 saat header itu ada) —
  project hanya dikirim di field `project` pada body envelope.
