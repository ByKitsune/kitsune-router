# Kitsune Router

**Your models. Your routes.**

Gateway AI local-first yang netral terhadap penyedia, dipelihara dan disponsori [ByKitsune](https://bykitsune.com). Anda memilih model, akun, dan urutan fallback. Tidak perlu akun ByKitsune atau membeli API terkelola. Permintaan tetap dikirim ke upstream yang dipilih; local-first bukan inferensi offline.

[English](../README.md) · [Repositori](https://github.com/ByKitsune/kitsune-router) · [Perubahan](../CHANGELOG.md) · [Migrasi](../docs/MIGRATION.md)

## Penyedia resmi ByKitsune

ByKitsune ditonjolkan sebagai penyedia resmi utama. Di **Providers**, pilih **Connect ByKitsune**, tambahkan kunci dari [dashboard kunci ByKitsune](https://bykitsune.com/dashboard?tab=keys), lalu pilih **Fetch Models**. Base URL API adalah `https://api.bykitsune.com/v1` dengan autentikasi Bearer; gunakan rute `bykitsune/<model-id>` dari katalog yang diambil. Akun dan urutan routing tetap Anda pilih.

Integrasi ini tersedia pada source checkout saat ini.

## Status rilis dan instalasi

**Kitsune Router 1.1.1**. Sebelum memasang, periksa tag rilis, versi paket npm, dan tag image container. [GitHub Release v1.1.1](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1) · [@bykitsune/router@1.1.1](https://www.npmjs.com/package/@bykitsune/router/v/1.1.1) · [ghcr.io/bykitsune/kitsune-router:1.1.1](../DOCKER.md#run-111)

Kandidat sumber 1.1.2 memuat daftar versi klien yang diperiksa pada 12 Desember, pembaruan harga models.dev, dan rute GPT-6.3 Astra untuk Codex dan OpenAI API. [Versi klien](../docs/audit/2026-12-12-client-releases.md) · [Katalog dan harga](../docs/audit/2026-12-12-modelsdev-refresh.md)

### Riwayat rilis November 2026

**Versi 1.0.8 telah dipublikasikan melalui npm, GitHub Release, dan GHCR resmi.** [Catatan publikasi](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) memuat verifikasi integritas, provenance, serta instalasi dan runtime paket publik. Publikasi/runtime GHCR diverifikasi dengan autentikasi; grant pull anonim mengembalikan HTTP 401 tanpa membuktikan pengaturan visibilitas paket.

Patch ini mempertahankan dependensi runtime SQLite/tray. Untuk npm 11.17, tinjau lifecycle CLI yang tepat mengikuti [panduan instalasi](../docs/INSTALLATION.md#npm-1117-script-review); persetujuan sekali pakai hanya berlaku pada instalasi global versi tersebut.

**Riwayat 1.0.7:** npm, GHCR, dan GitHub Release terbit dari `b7f77d07`, tetapi instalasi SQLite/tray berurutan dengan `--no-save` saling memangkas dependensi. Startup offline yang diamati belum mencapai health dalam 30 detik saat memperbaiki runtime; kegagalan database permanen tidak terbukti. Tag dan artefak tetap; lihat catatan di atas.

**Riwayat distribusi 1.0.2 (hasil readback pada saat itu):**

**Container 1.0.2 terbit privat; akses anonim menunggu; npm terblokir.** Sumber tetap `65c8b97d`: 9.041 lulus, 100 dilewati, nol gagal. Recovery `40485038668` menerbitkan GHCR `1.0.2`/`latest`; readback terautentikasi digest/provenance/SPDX dan smoke independen image terbit lulus. Paket masih **private** pada pembacaan terakhir: pemilik memilih Public tetapi belum mengonfirmasi, grant anonim HTTP 401. npm tetap E403/readback publik HTTP 404, penggantian token pengguna belum dikonfirmasi. Perintah npm hanya setelah publikasi npm terverifikasi; sekarang gunakan sumber atau akses container privat yang diizinkan. Tidak ada GitHub Release atau deployment produksi. [Bukti 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md) · [Docker](../DOCKER.md).

Tag tidak dipindahkan: `v1.0.1` di `74583402` lulus SSH/CI, tetapi gate GHCR gagal sebelum login/push, tanpa image kanonis. Perintah npm publish gagal, penyebab belum diketahui; readback publik HTTP 404 pada 2026-10-27, tanpa GitHub Release. `v1.0.0` di `390a6567` tidak menerbitkan npm/GHCR setelah tes migrasi gagal. [Percobaan 1.0.1](../releases/RELEASE_NOTES_v1.0.1.md) · [Kandidat 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md). Jam tes dan diagnostik npm tidak mengubah urutan atau penolakan ownership produksi. Jumlah tes lama bukan bukti 1.0.2; asal 0.x dipertahankan.

### Instalasi

Memerlukan **Node.js >=22.19.0**. Hanya setelah dipublikasikan:

```bash
npm install -g @bykitsune/router@1.1.1
kitsune-router
# Atau: npx @bykitsune/router@1.1.1
```

Dari repositori kanonis yang dikonfirmasi atau checkout yang ada, jalankan di root tanpa subdirektori `app/`:

Hanya untuk instalasi **baru**, buat secret sekali dalam `kitsune-router.source.env` privat di luar checkout (shell POSIX/Bun). `next dev` tidak menjalankan generator launcher; tanpa `JWT_SECRET` acak minimal 32 karakter, login gagal. Saat migrasi pertahankan `JWT_SECRET`, `API_KEY_SECRET`, `MACHINE_ID_SALT` efektif dan `DATA_DIR` absolut. Tinjau file dan ganti nilai contoh hanya untuk instalasi baru; jangan publikasikan atau commit `kitsune-router.source.env`.

Gunakan Bun untuk pengembangan dan produksi dari source. [Instalasi source dengan Bun](../docs/INSTALLATION.md#source-checkout)

```bash
git clone https://github.com/ByKitsune/kitsune-router.git
cd kitsune-router
# Keep runtime secrets outside the checkout and standalone build.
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
  if (error.code !== "EEXIST") throw error; // Preserve an existing installation.
}
BUN
chmod 600 "$kitsune_env"
bun install --frozen-lockfile
bun run check:deps
bun --env-file="$kitsune_env" run dev --hostname 127.0.0.1
```

Atur `INITIAL_PASSWORD` yang kuat sebelum membuka akses. Buka `http://localhost:20128/dashboard`, hubungkan penyedia yang diizinkan, lalu buat/salin key gateway. Base URL klien: `http://localhost:20128/v1`. Pilih model yang benar-benar terdaftar; `/api/health` bukan bukti akses upstream.

## Integrasi

Executable adalah **`kitsune-router`**, sedangkan key penyedia **`kitsunerouter`**. Codex memakai `~/.codex/config.toml`:

```toml
model_provider = "kitsunerouter"
model = "my-route"

[model_providers.kitsunerouter]
name = "Kitsune Router"
base_url = "http://localhost:20128/v1"
wire_api = "responses"
env_key = "KITSUNE_ROUTER_API_KEY"
```

Buat combo contoh `my-route` terlebih dahulu. Variabel menyimpan key yang sudah diterbitkan, bukan membuat key. Claude Code memakai `ANTHROPIC_BASE_URL=http://localhost:20128` dan menambahkan `/v1/messages`. Tinjau preset tanpa menimpa pengaturan lain. [Contoh lengkap](../docs/INTEGRATIONS.md).

## Migrasi dan keamanan

Hentikan gateway lama serta helper-nya, lalu cadangkan **seluruh** direktori privat. Startup dapat memigrasikan `~/.zenrouter` atau `~/.9router` ke `~/.kitsune-router` (padanan `%APPDATA%` di Windows), dengan snapshot SQLite konsisten dan verifikasi file. Sumber tetap ada; tujuan yang sudah ada tidak ditimpa. `DATA_DIR` eksplisit selalu diprioritaskan dan tidak dipindahkan.

Simpan `db/data.sqlite`, `secrets.json`, `machine-id`, `auth/`, dan `mitm/`. Jangan mengganti salt kriptografi atau root sertifikat tepercaya hanya untuk mengganti nama. Tidak semua kredensial dijamin terenkripsi saat disimpan. Variabel baru: `KITSUNE_ROUTER_*`; header: `x-kitsune-router-*`; provider: `kitsunerouter`. `/v1/*` dan port 20128 tidak berubah; alias perintah/provider lama tidak diwajibkan.

Docker tetap memakai volume/mount pada `DATA_DIR` efektif: default `/app/data` atau path absolut kustom yang didukung; hanya linux/amd64. Pada Linux terbatas, hentikan/backup lalu pakai `DATA_DIR` eksplisit ke sumber tanpa relokasi atau minta tinjauan berhak akses; jangan abaikan izin. Verifikasi image; mirror opsional. [Instalasi](../docs/INSTALLATION.md) · [Docker](../DOCKER.md) · [Operasi](../docs/OPERATIONS.md).

Penghematan kompresi bergantung beban kerja. Tidak ada persentase tetap, kuota tak terbatas, atau jaminan selalu tersedia. Estimasi bukan tagihan; harga tidak diketahui bukan gratis. Izin, wilayah, dan ketentuan penyedia tetap berlaku. Tidak ada endpoint Kitsune terkelola bawaan; sinkronisasi lama sudah dihapus. Gate sumber/artefak lokal tidak membuktikan publikasi registry. [Bukti 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md).

## Kredit dan lisensi

Terima kasih kepada penulis/kontributor ZenRouter/9Router termasuk Joy, serta [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI), [RTK](https://github.com/rtk-ai/rtk), [Caveman](https://github.com/JuliusBrussee/caveman), dan [Ponytail](https://github.com/DietrichGebert/ponytail). Pemberitahuan hak cipta dan asal artefak historis dipertahankan. MIT: [LICENSE](../LICENSE).
