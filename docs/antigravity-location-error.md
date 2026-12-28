# Antigravity: "User location is not supported for the API use"

Ketersediaan Antigravity bergantung pada wilayah dan izin akun menurut ketentuan Google. Gunakan panduan ini untuk memeriksa penyebab penolakan di lingkungan Anda. [Panduan operasi](OPERATIONS.md) · [Riwayat rilis](../CHANGELOG.md) · [Migrasi](MIGRATION.md)

## Gejala

Request ke model Gemini via provider Antigravity gagal dengan:

```json
{ "error": { "code": 400, "message": "User location is not supported for the API use.", "status": "FAILED_PRECONDITION" } }
```

Pada laporan 9Router #2742, beberapa model Gemini gagal sementara dua model Claude tetap merespons di akun Google AI Pro yang sama. Gejala dapat berbeda menurut akun dan model. [Laporan operator](https://github.com/decolua/9router/issues/2742)

## Arti pesan

Google melaporkan bahwa permintaan tidak memenuhi syarat lokasi untuk layanan tersebut. Respons 400 ini tidak menjelaskan dasar keputusan Google. Dalam laporan dari Azure Malaysia, CLI resmi berhasil pada akun yang sama. Keberhasilan itu tidak membuktikan bahwa Google mengizinkan akses melalui aplikasi pihak ketiga. Catat layanan, model, akun dan jaringan saat membandingkan hasil. [Laporan dan langkah diagnosis](https://github.com/decolua/9router/issues/2742)

## Bedakan lokasi, kuota, dan pembatasan akun

**Google dapat menangguhkan atau memblokir akun secara permanen jika OAuth Antigravity atau Gemini CLI digunakan melalui aplikasi pihak ketiga.** Kedua profil OAuth ini nonaktif secara bawaan. Jika operator menerima risikonya, `KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED` harus menyebut profil yang dipilih (`antigravity`, `gemini-cli` atau keduanya dipisahkan koma) di lingkungan peluncuran server. Mulai ulang server setelah perubahan. Persetujuan berlaku untuk **semua koneksi lama dan baru** pada profil tersebut. Header klien dan `DATA_DIR/.env` tidak dapat memberikan persetujuan.

Persetujuan operator bukan izin dari Google dan tidak mengatasi pembatasan wilayah. Utamakan klien resmi. Kunci API Gemini dan Vertex AI memiliki persyaratan akses tersendiri. [Risiko dan cakupan](audit/2026-12-22-js-router.md#google-oauth-risk) · [Pemeriksaan otorisasi Google](audit/2026-12-28-upstream-reconciliation.md#google-authorization)

Pada `master` setelah rilis 1.1.2, periksa status koneksi di **Providers**. Jika pencatatan aktif, cocokkan `x-request-id` dengan **Usage → Details**.

| Sinyal | Tindakan |
| --- | --- |
| `400 FAILED_PRECONDITION` dengan pesan di atas, atau `UNSUPPORTED_LOCATION` saat pemeriksaan akses | Periksa apakah Google menyediakan layanan itu untuk akun dan wilayah Anda. Keduanya bukan bukti pemblokiran akun. |
| `403 official_agent_required` | Router menolak penggunaan profil OAuth sebelum menghubungi Google. Gunakan klien resmi. Ini bukan hasil pemeriksaan lokasi oleh Google. |
| `403` tanpa bukti pembatasan akun | Periksa izin Cloud Platform, lisensi, proyek, model dan asal respons. Penolakan khusus model dapat memicu jeda untuk kredensial, proyek dan model itu, bahkan jika proxy berubah. |
| `THIRD_PARTY_MODEL_ACCESS_RESTRICTED` | Google menolak akses pihak ketiga ke model tersebut. Hentikan permintaan. Jangan mengganti identitas klien, akun atau proxy. Pesan ini saja tidak menandakan penangguhan akun. |
| `needs_reauth` setelah Google menolak kredensial, misalnya `invalid_grant` yang terkonfirmasi | Jika akses masih diizinkan, masuk lagi ke akun yang sama untuk memperoleh otorisasi baru. Mengaktifkan ulang koneksi atau mengirim ulang token lama tidak cukup. |
| `VALIDATION_REQUIRED` dari layanan Google yang tepercaya | Selesaikan verifikasi di layanan resmi. Jangan membagikan URL verifikasi atau token. |
| `restricted`, `TOS_VIOLATION`, penangguhan atau kebijakan keamanan yang terverifikasi | Router menghentikan penggunaan koneksi terkait. Hubungi Google atau admin organisasi. Masuk kembali tidak menghapus pembatasan ini. Jangan mencoba lagi lewat akun atau proxy lain. |
| `429 RESOURCE_EXHAUSTED` tanpa bukti kuota atau waktu pemulihan yang sah | Router menghentikan permintaan tanpa mencoba akun lain, memeriksa ulang kuota atau menambah hitungan kegagalan model. Jangan menebak waktu reset. |
| Jendela kuota terkonfirmasi habis | Tunggu hingga waktu reset yang dikonfirmasi penyedia. Jika beberapa jendela berlaku untuk akun dan model yang sama, perhatikan waktu reset terakhir. Data yang tidak lengkap bukan bukti bahwa kuota tersedia. |
| `503 insufficient_credits` dari Antigravity | Periksa ketentuan biaya di layanan resmi. Router tidak otomatis beralih ke kredit berbayar. Penolakan ini bukan penangguhan akun. |

Status HTTP 200 di awal stream belum berarti permintaan berhasil. Penolakan dapat muncul pada bagian akhir. Jika ada keluaran, pemakaian, hasil yang belum pasti atau `x-should-retry: false`, jangan kirim ulang secara otomatis. Periksa riwayat penyedia dan pemakaian lokal. [Panduan operator](OPERATIONS.md#provider-access-decisions)

## Cara isolasi (lakukan ini dulu sebelum menyimpulkan)

1. Pastikan akun tidak berstatus `restricted` dan Google mengizinkan penggunaan layanan tersebut. Jika ada permintaan verifikasi, selesaikan dahulu melalui Google.
2. Untuk membandingkan hasil, gunakan Antigravity CLI/IDE resmi dari mesin yang sama dengan akun, model dan jaringan yang sama. Gunakan contoh singkat tanpa data pribadi, bukan salinan permintaan yang mungkin sudah diproses. Pengujian model dapat memakai kuota.
3. Jika keduanya gagal, periksa ketersediaan layanan untuk akun dan wilayah tersebut dengan administrator atau dukungan Google.
4. Jika hanya router yang gagal, catat versi router dan klien resmi, model, waktu percobaan, status HTTP dan `x-request-id`. Berikan `Trajectory ID` atau `TraceID`, bila ada, hanya melalui kanal dukungan resmi. Hapus kredensial, URL verifikasi dan isi permintaan dari log yang dibagikan.

## Pilihan penanganan (hanya sesuai izin dan kebijakan upstream)

1. **Tinjau jaringan koneksi Antigravity** bersama dokumentasi/dukungan Google. Jika organisasi Anda memang berhak memakai layanan dari jaringan yang disetujui, konfigurasi proxy per-koneksi dapat digunakan untuk jaringan tersebut; ini bukan cara memperoleh hak regional baru.
   Pengaturan `connectionProxyEnabled` dan `connectionProxyUrl` di
   `providerSpecificData` berlaku untuk koneksi tersimpan. Pengiriman chat,
   pembaruan token dan pemeriksaan proyek `loadCodeAssist` mengikuti kebijakan
   jaringan koneksi itu. Jangan menganggap proses masuk OAuth awal memakai
   proxy per koneksi yang sama.
2. **Pilih layanan yang memang diizinkan** untuk akun dan wilayah Anda saat membuat permintaan baru. Keberhasilan Claude pada satu akun bukan jaminan akses umum atau hak untuk melewati pembatasan Gemini.

## Yang Kitsune Router lakukan untuk error ini

- **Pesan lokasi ini tidak mengunci akun.** Router mengembalikan kesalahan 400 tanpa mencoba akun atau anggota combo lain, memperbarui token untuk mengulang permintaan, atau menetapkan masa tunggu.
- **Router memeriksa akses sebelum mengirim permintaan.** Koneksi harus aktif, token tidak boleh kedaluwarsa, dan cakupan OAuth yang tercatat harus mencakup Cloud Platform. Izin identitas atau AICode saja tidak cukup. Jika data cakupan lama tidak tersedia, router tetap harus memverifikasi akses ke Google.
- **`project` harus berasal dari Google.** `open-sse/services/projectId.js` mencocokkan proyek, tingkat layanan yang aktif dan ID model yang tepat dalam katalog lengkap akun tersebut. `src/sse/handlers/chat.js` hanya menyimpan proyek yang terverifikasi untuk koneksi yang sesuai. Kegagalan `loadCodeAssist` tidak menghasilkan ID buatan. Mekanisme pengganti itu dihapus dalam [audit request-safety November 4](audit/30-provider-request-safety-and-catalog-refresh-2026-11-04.md).
- **Pemeriksaan pasif tidak mendaftarkan akun.** Proyek tersimpan, sisa kuota atau tawaran tingkat layanan belum membuktikan hak akses. Jika pemeriksaan gagal karena DNS atau batas waktu, akses belum terverifikasi, bukan berarti akun diblokir. Router tidak beralih identitas untuk melewati pemeriksaan.
- **Pesan untuk klien** menyertakan petunjuk pemeriksaan lokasi jika pesan asli dari penyedia cocok. Kesalahan jaringan atau autentikasi tidak diubah menjadi kesalahan lokasi.

## Yang TIDAK bisa diperbaiki dari sisi Kitsune Router

- Mengubah keputusan Google tentang kelayakan wilayah atau hak akses akun. Versi klien yang tercantum di katalog bukan izin untuk mengubah identitas klien.
- Menambahkan parameter lokasi ke `generateContent` pada rute ini. `x-goog-user-project` menunjukkan proyek kuota, bukan lokasi. Sejak perbaikan 403, router tidak mengirim header tersebut pada permintaan chat Antigravity. ID proyek dikirim dalam kolom `project` di badan permintaan.
