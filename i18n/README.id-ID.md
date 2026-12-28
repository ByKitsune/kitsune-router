# Kitsune Router

**Your models. Your routes.**

Kitsune Router menghubungkan aplikasi Anda ke berbagai penyedia AI lewat satu gateway lokal. Anda memilih model, akun, dan urutan rute cadangan. [ByKitsune](https://bykitsune.com) memelihara dan mensponsori proyek ini, tetapi Anda tidak perlu membuat akun ByKitsune atau membeli layanan API-nya. Permintaan tetap dikirim ke penyedia yang Anda pilih, jadi menjalankan gateway secara lokal tidak berarti model bekerja luring.

[English](../README.md) · [Repositori](https://github.com/ByKitsune/kitsune-router) · [Perubahan](../CHANGELOG.md) · [Migrasi](../docs/MIGRATION.md)

## Status rilis dan instalasi

**Kitsune Router 1.1.2** sudah terbit di [GitHub](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) dan [registri npm](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2). Gunakan **Bun 1.4.4 atau lebih baru** untuk memasang dan menjalankannya. Periksa versi dengan `bun --version`. Node.js dan npm tidak lagi didukung untuk instalasi.

- **Ingin memakai versi rilis?** Pilih salah satu cara menjalankan CLI di bawah.
- **Ingin mencoba [perbaikan setelah 1.1.2](#perubahan-di-master-setelah-112)?** Jalankan kode JavaScript dari cabang `master` dan catat commit-nya. Nomor versi masih 1.1.2. [Perubahan di kode sumber](../docs/audit/2026-12-28-upstream-reconciliation.md) tidak ada dalam paket tersebut dan belum menjadi rilis atau deployment baru.
- **Sudah punya data?** Sebelum memasang versi baru, hentikan gateway, proses pendamping, dan semua penulis SQLite. Cadangkan **seluruh** `DATA_DIR` beserta berkas rahasia eksternal. Ikuti [panduan pembaruan](../docs/audit/2026-12-22-js-router.md#updating-a-running-source-installation), bukan langkah pembuatan rahasia baru.

### Instalasi

Untuk menjalankan versi rilis hanya di komputer ini, tanpa instalasi global:

```bash
bunx @bykitsune/router@1.1.2 --host 127.0.0.1
```

Atau pasang secara global. Bun hanya menjalankan skrip instalasi paket tepercaya. Tinjau `postinstall` sebelum memberi izin karena skrip ini menyiapkan data privat dan paket untuk ikon di baki sistem.

```bash
bun add -g @bykitsune/router@1.1.2
kitsune-router --check-install
kitsune-router --host 127.0.0.1
```

`--check-install` memeriksa kelengkapan paket tanpa menyalakan server. Tanpa `--host 127.0.0.1`, CLI dapat menerima koneksi dari jaringan lain.

### Menjalankan kode sumber untuk pertama kali

Contoh ini untuk **instalasi baru** dengan shell POSIX, dari direktori induk yang belum berisi `kitsune-router.source.env`. Jalankan perintah dari root repositori setelah `cd`. Berbeda dari CLI, `next dev` tidak membuat kunci rahasia. Login dasbor memerlukan `JWT_SECRET` acak minimal 32 karakter. Simpan berkas yang dihasilkan di luar repositori. Jangan membagikan atau memasukkannya ke Git.

```bash
git clone https://github.com/ByKitsune/kitsune-router.git
cd kitsune-router
# Simpan rahasia di luar repositori dan hasil build.
kitsune_env="$(dirname "$PWD")/kitsune-router.source.env"
bun - "$kitsune_env" "$PWD/.data" <<'BUN'
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const values = {
  JWT_SECRET: randomBytes(32).toString("hex"),
  API_KEY_SECRET: randomBytes(32).toString("hex"),
  MACHINE_ID_SALT: randomBytes(32).toString("hex"),
  INITIAL_PASSWORD: randomBytes(24).toString("hex"),
  DATA_DIR: process.argv[3],
};
try {
  writeFileSync(process.argv[2], Object.entries(values).map(([key, value]) =>
    `${key}=${JSON.stringify(value)}`).join("\n") + "\n", { flag: "wx", mode: 0o600 });
} catch (error) {
  if (error.code !== "EEXIST") throw error; // Jangan timpa berkas yang sudah ada.
}
BUN
chmod 600 "$kitsune_env"
bun install --frozen-lockfile
bun run check:deps
bun --env-file="$kitsune_env" run dev --hostname 127.0.0.1
```

Untuk menjalankan ulang, gunakan berkas yang sama dengan `--env-file`. Untuk [build produksi](../docs/INSTALLATION.md#source-checkout), jalankan `bun run build` tanpa membawa rahasia ke hasil build. Jalankan server dengan `HOSTNAME=127.0.0.1 bun --env-file="$kitsune_env" .next/standalone/custom-server.js`. Gunakan `DATA_DIR` absolut karena server ini berpindah direktori kerja.

## Integrasi

1. Tetapkan `INITIAL_PASSWORD` yang kuat sebelum membuka akses. Buka `http://localhost:20128/dashboard`. Untuk instalasi baru dari kode sumber, gunakan kata sandi yang dibuat di berkas privat tadi. Sebelum mengizinkan akses jarak jauh, wajibkan kunci API dan gunakan HTTPS dengan autentikasi.
2. Di **Providers**, hubungkan akun yang boleh Anda gunakan melalui gateway. **Google dapat menangguhkan akun atau memblokirnya secara permanen** jika Anda menggunakan OAuth Gemini CLI atau Antigravity lewat gateway pihak ketiga. Kedua profil ini nonaktif secara bawaan. [Persetujuan eksplisit saat server dijalankan](../docs/audit/2026-12-22-js-router.md#google-oauth-risk) mencakup semua akun lama dan baru pada profil yang dipilih. Persetujuan ini bukan izin dari Google. Kunci Gemini API dan otorisasi Vertex AI terpisah dari pengaturan tersebut.
3. Di **Endpoint → API Keys**, salin atau buat **kunci API gateway**. Simpan nilainya di variabel lingkungan klien `KITSUNE_ROUTER_API_KEY`. Jangan berikan kunci penyedia atau token OAuth kepada klien. Menetapkan variabel itu saja tidak membuat kunci.
4. Periksa gateway dan daftar model. Gunakan ID model chat persis seperti yang dikembalikan `/v1/models` atau nama combo yang sudah Anda buat. Baik `/api/health` maupun daftar model tidak membuktikan bahwa akun Anda dapat memakai model tertentu. Pengujian model bisa dikenai biaya.

```bash
curl http://localhost:20128/api/health
curl http://localhost:20128/v1/models \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY"
```

Untuk klien yang kompatibel dengan OpenAI, gunakan `http://localhost:20128/v1`. Nama perintahnya **`kitsune-router`**, tetapi ID penyedia di konfigurasi klien adalah **`kitsunerouter`**. Contoh `~/.codex/config.toml` untuk Codex:

```toml
model_provider = "kitsunerouter"
model = "my-route"

[model_providers.kitsunerouter]
name = "Kitsune Router"
base_url = "http://localhost:20128/v1"
wire_api = "responses"
env_key = "KITSUNE_ROUTER_API_KEY"
```

`my-route` bukan model bawaan. Buat combo itu terlebih dahulu atau ganti dengan ID model aktif. Untuk Claude Code, gunakan `ANTHROPIC_BASE_URL=http://localhost:20128` **tanpa** `/v1` dan isi `ANTHROPIC_AUTH_TOKEN` dengan kunci gateway. Claude Code menambahkan `/v1/messages` sendiri. Tinjau perubahan tanpa menimpa pengaturan lain. [Contoh integrasi](../docs/INTEGRATIONS.md)

## Penyedia resmi ByKitsune

Di kode sumber saat ini, ByKitsune ditandai sebagai penyedia resmi di **Providers**. Penanda ini tidak mengubah prioritas rute. Jika Anda memilih ByKitsune, klik **Connect ByKitsune**, masukkan kunci dari [dasbor ByKitsune](https://bykitsune.com/dashboard?tab=keys), lalu pilih **Fetch Models**. Gateway memakai autentikasi Bearer ke `https://api.bykitsune.com/v1`. Di klien, gunakan rute `bykitsune/<model-id>` dari katalog akun Anda dan tetap gunakan kunci gateway.

## Perubahan di `master` setelah 1.1.2

- **Memilih API untuk tiap model.** Saat mengedit model chat kustom di simpul yang kompatibel dengan OpenAI, buka **Upstream API**. Pilih **Chat Completions** atau **Responses API** untuk menetapkan satu protokol. **Match Chat and Responses clients** mengikuti protokol klien Chat dan Responses. Untuk klien lain, opsi ini mengikuti pengaturan simpul. Pilih **Provider default** untuk menghapus pengaturan khusus model. Simpan sebelum menguji. URL dasar dan kunci simpul tidak berubah.
- **Menyiapkan Pi.** Di **CLI Tools → Pi**, pilih model satu per satu atau klik **Add all active models**. Periksa tujuan, kunci, dan batas tiap model sebelum menerapkan perubahan. Cadangkan `~/.pi/agent/models.json` terlebih dahulu. Jika `PI_CODING_AGENT_DIR` berisi jalur absolut, gunakan `models.json` di direktori itu. Dasbor mengedit berkas di komputer yang menjalankan gateway, bukan di perangkat yang membuka dasbor.
- **Menghubungkan klien Ollama.** Kirim `POST /v1/api/chat` dengan kunci gateway, bukan `POST /api/chat`. Secara bawaan respons berupa aliran NDJSON. Gunakan `stream: false` untuk menerima satu objek JSON.
- **Mengistirahatkan akun.** Di **Providers → Edit Connection → Pause routing until**, pilih waktu mendatang sesuai zona waktu peramban. Kosongkan kolom untuk melanjutkan lebih awal. Jeda hanya berlaku saat memilih akun untuk permintaan baru. Permintaan yang sudah terkirim tidak dibatalkan, dan batas kuota atau pembatasan penyedia tetap berlaku.
- **Menelusuri permintaan yang gagal.** Jika pencatatan detail sudah aktif, ikuti tautan dari **Console log** ke **Usage → Details**. Cari nilai `x-request-id` persis, termasuk huruf besar dan kecil, untuk melihat setiap upaya dan jalur combo. [Detail permintaan](../docs/OPERATIONS.md#trace-a-failed-request) berisi metadata, bukan arsip prompt.
- **Menghindari tagihan ganda.** Status HTTP 200 tidak menjamin aliran respons selesai. Jika sudah ada keluaran atau biaya, atau jika belum jelas apakah penyedia menerima pekerjaan itu, gateway tidak mengirim ulang lewat akun atau anggota combo lain. Patuhi `x-should-retry: false`. Sebelum mengirim permintaan baru, periksa riwayat dan tagihan penyedia, terutama untuk pembuatan gambar. Jangan gunakan akun lain untuk mengakali penolakan karena izin atau kebijakan.
- **Memeriksa pemakaian per kunci.** Di **Usage → Select API key**, saring [permintaan yang masih tersimpan](../docs/OPERATIONS.md#per-key-usage-reports) dengan `keyId`, bukan nilai rahasia kunci. Di **Custom**, pilih 1–60 hari kalender termasuk tanggal awal dan akhir, paling lambat hari ini menurut zona waktu gateway. Jika penyedia hanya melaporkan total token, rincian masukan dan keluaran tidak diketahui, bukan nol. Bedakan biaya yang dilaporkan penyedia, kredit yang terpakai, dan estimasi berdasarkan tarif.
- **Menjaga format keluaran.** Jika suatu alur kerja butuh format yang ketat, buat [pengecualian Token Saver](../docs/OPERATIONS.md#token-saver-scope) untuk combo itu saja. Pilih fitur yang ingin dilewati. Aturan tetap berlaku pada combo bertingkat dan tidak mengaktifkan fitur yang sudah dimatikan.

## Migrasi dan keamanan

Pertahankan nilai `JWT_SECRET`, `API_KEY_SECRET`, `MACHINE_ID_SALT`, dan jalur absolut `DATA_DIR` yang dipakai instalasi lama. Cadangan privat harus mencakup `db/data.sqlite`, `secrets.json`, `machine-id`, `auth/`, dan `mitm/`. Ekspor basis data saja tidak cukup. Jangan mengganti salt atau sertifikat akar tepercaya hanya untuk mengubah nama aplikasi.

Tanpa `DATA_DIR` eksplisit, gateway dapat menyalin data dari `~/.zenrouter` atau `~/.9router` yang sudah berhenti ke `~/.kitsune-router` (di bawah `%APPDATA%` pada Windows). Proses ini memverifikasi snapshot SQLite dan berkas salinan, mempertahankan sumber, serta tidak menimpa instalasi yang sudah ada. Jika pemeriksaan kepemilikan gagal di Linux, jangan lewati pemeriksaan itu. Setelah menghentikan proses dan membuat cadangan, gunakan `DATA_DIR` absolut untuk tetap memakai lokasi lama atau minta administrator memeriksanya.

Versi 1.1.2 memakai `bun:sqlite` dan [skema 8](../docs/MIGRATION.md#schema-8-client-keys-in-usage-records). Sediakan ruang untuk snapshot sebelum pembaruan. Kunci klien disamarkan di riwayat penggunaan, tetapi konfigurasi dan cadangan lama masih bisa berisi kredensial lengkap. Perbaikan di `master` tidak menaikkan versi skema. Tarif baru tidak otomatis mengubah biaya lama. Lihat pratinjau di **Usage → Update usage estimates** sebelum menerapkan perubahan. Estimasi bukan tagihan, dan harga yang tidak diketahui bukan berarti gratis.

**Docker:** periksa akses, tag, dan digest `ghcr.io/bykitsune/kitsune-router` untuk `linux/amd64` secara terpisah. Rilis paket tidak menjamin image tersedia atau dapat diunduh secara anonim. Pertahankan volume lama di `DATA_DIR` yang sama (`/app/data` secara bawaan atau jalur absolut yang Anda tetapkan). Untuk akses jarak jauh, gunakan HTTPS dengan autentikasi. Tidak ada endpoint Kitsune terkelola bawaan atau sinkronisasi otomatis ke cloud. [Docker](../DOCKER.md) · [Instalasi](../docs/INSTALLATION.md) · [Operasi](../docs/OPERATIONS.md)

Variabel baru memakai awalan `KITSUNE_ROUTER_*` dan header tambahan memakai `x-kitsune-router-*`. `/v1/*` dan port 20128 tetap sama. Jangan mengandalkan alias perintah atau ID penyedia lama. Penghematan kompresi bergantung pada beban kerja. Tidak ada jaminan persentase tertentu, kuota tak terbatas, atau layanan selalu tersedia. Ketentuan penyedia, termasuk izin dan wilayah, tetap berlaku.

## Arsip distribusi

**1.1.1:** [GitHub Release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1) · [Paket npm](https://www.npmjs.com/package/@bykitsune/router/v/1.1.1) · [Docker 1.1.1](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/DOCKER.md#run-111). Versi 1.1.2 kemudian menambahkan rute GPT-6.3 Astra untuk akun Codex dan OpenAI API yang memenuhi syarat, serta memperbarui [versi klien](../docs/audit/2026-12-12-client-releases.md) dan [katalog serta harga models.dev](../docs/audit/2026-12-12-modelsdev-refresh.md) berdasarkan pemeriksaan 12 Desember.

### Riwayat rilis November 2026

- **1.0.8** terbit melalui npm, GitHub Release, dan GHCR resmi. [Catatan publikasi](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) mencakup verifikasi integritas, asal paket, instalasi, dan pengujian saat dijalankan. GHCR diverifikasi dengan autentikasi. Permintaan akses anonim menghasilkan HTTP 401, tanpa membuktikan pengaturan visibilitas paket. Perbaikan mempertahankan dependensi SQLite dan baki sistem. [Persetujuan skrip npm 11.17](../docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md#npm-1117-review-and-transaction-scope) saat itu berlaku sekali untuk instalasi global versi tersebut.
- **1.0.7** terbit dari `b7f77d07` melalui npm, GHCR, dan GitHub Release. Instalasi SQLite dan baki sistem secara berurutan dengan `--no-save` saling menghapus dependensi. Pada pengujian luring, gateway belum siap dalam 30 detik saat memperbaiki dependensi. Itu bukan bukti kerusakan permanen basis data. Tag dan artefak tetap dipertahankan.

### Percobaan rilis sebelumnya

- **1.0.2** (`65c8b97d`): 9.041 tes lulus, 100 dilewati, tidak ada yang gagal. Proses pemulihan `40485038668` menerbitkan GHCR `1.0.2` dan `latest`. Verifikasi digest, asal artefak, dan SPDX dengan autentikasi serta uji terpisah atas image terbit berhasil. Saat itu paket masih privat. Pemilik memilih Public, tetapi belum ada konfirmasi. Akses anonim menghasilkan HTTP 401, npm E403, dan pembacaan registri publik HTTP 404. Penggantian token belum terkonfirmasi. Tidak ada GitHub Release atau deployment produksi. [Bukti 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md)
- **[1.0.1](../releases/RELEASE_NOTES_v1.0.1.md)** (`74583402`): SSH/CI berhasil, tetapi pemeriksaan GHCR gagal sebelum login dan push. Tidak ada image resmi. Publikasi npm gagal tanpa penyebab yang diketahui, registri publik mengembalikan HTTP 404 pada 2026-10-27, dan GitHub Release tidak dibuat. **1.0.0** (`390a6567`) tidak terbit di npm atau GHCR setelah tes migrasi gagal. Tag lama tidak dipindahkan. Perbaikan jam tes dan diagnostik npm tidak mengubah urutan maupun pemeriksaan kepemilikan di produksi. Hasil tes versi lama bukan bukti untuk 1.0.2. Catatan asal versi 0.x tetap dipertahankan.

## Kredit dan lisensi

Terima kasih kepada penulis/kontributor ZenRouter/9Router termasuk Joy, serta [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI), [RTK](https://github.com/rtk-ai/rtk), [Caveman](https://github.com/JuliusBrussee/caveman), dan [Ponytail](https://github.com/DietrichGebert/ponytail). Pemberitahuan hak cipta dan asal artefak historis dipertahankan. MIT: [LICENSE](../LICENSE).
