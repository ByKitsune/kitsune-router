# Routing, katalog HTTP dan streaming

## Cara memeriksa satu keputusan

Dari direktori `gateway`, jalankan contoh ini dengan Cargo dan dependensi yang sudah tersedia. Data fiktif ini cukup untuk menguji pemilihan tanpa koneksi jaringan, basis data atau kunci provider.

```sh
cargo run --offline -- plan - <<'JSON'
{
  "model": "cepat",
  "body": {"messages": [{"role": "user", "content": "Halo"}]},
  "aliases": {"utama": "cx/gpt-5.4"},
  "combos": [
    {"name": "cepat", "models": ["utama", "cadangan"]},
    {"name": "cadangan", "models": ["ds/deepseek-flash"]}
  ],
  "settings": {"comboStrategy": "round-robin", "comboStickyRoundRobinLimit": 1},
  "connections": [
    {"id": "a", "provider": "codex", "modelLock_gpt-5.4": 2000},
    {"id": "b", "provider": "codex"},
    {"id": "c", "provider": "deepseek"}
  ],
  "nowMs": 1000
}
JSON

cargo run --offline -- retry - <<'JSON'
{"provider":"codex","model":"gpt-5.4","status":429,"nowMs":1000,"retryAfter":3}
JSON
```

Pada rencana pertama, akun `a` masih terkunci. Akun `b` menjadi pilihan pertama Codex, lalu ada cabang DeepSeek. Salin objek `state` hasil rencana sebagai `state` pada masukan berikutnya untuk menguji perputaran urutan. Pada contoh kedua, `cooldownMs` bernilai 3000 dan `retryAtMs` bernilai 4000. Menambah `"committed":true` menghentikan pengulangan.

`plan --database <salinan.db> <masukan.json>` memakai proyeksi dari `Store::routing_snapshot` untuk menggantikan pengaturan, akun, alias dan combo pada berkas masukan. Ikuti [prosedur penyimpanan](storage.md) untuk menyiapkan salinan terisolasi. ID akun dan model pada keluaran tetap merupakan data operasional. Jauhkan dari klien yang tidak berwenang.

## Kontrak perencana

[Perencana](../src/routing.rs) menerima konfigurasi lokal tepercaya dan permintaan klien di dalam `body`. Pisahkan keduanya agar klien tidak dapat mengganti `settings`, `connections`, `state`, jam, atau bukti penagihan. Fungsi `plan` dan `select_accounts` tidak menjalankan HTTP, mengambil token OAuth atau menyimpan keputusan. Nilai `nowMs` dan waktu kunci menggunakan milidetik sejak epoch. Jam sistem berlaku jika `nowMs` tidak diisi.

| Bidang keluaran | Arti dan pemakaian |
| --- | --- |
| `tree` | Simpul `model` menunjuk posisi pada `routes` melalui `index`. Simpul `combo` mempertahankan urutan `members`. Simpul `fusion` memisahkan panel, `judge` dan batas waktu dalam `tuning`. |
| `routes` | Setiap kandidat memuat nama rute, provider kanonik, model, `upstreamModel`, `accountOrder`, status serta `httpStatus`. Baris hakim juga terdapat di sini sehingga mengeksekusi seluruh larik secara berurutan akan salah untuk fusion. |
| `requiredCapabilities` | Kebutuhan dari isi permintaan. Foto, PDF, audio dan video didahulukan saat mengurutkan kandidat. Kebutuhan tools dan pencarian menjadi pembeda berikutnya. |
| `state` | Posisi combo, pemakaian akun dan rotasi proxy yang diusulkan. Perencana menghitung kemajuan cabang utama. Cabang cadangan bersifat hipotetis. Pemanggil perlu menyelaraskan pembaruan ketika ada permintaan bersamaan. |
| `retry` | Ada saat masukan menyertakan `failure`. Hasil ini juga tersedia melalui `retry_decision`. |

`ready` berarti ada identitas yang memenuhi pemeriksaan lokal. Dispatcher masih memeriksa protokol, kredensial dan tujuan. `unbound` berarti metadata akun tidak diberikan pada simulasi biasa. Daftar akun kosong menghasilkan `noCredentials` untuk provider yang memerlukan kredensial. Status lain meliputi `disabled` (403), `retired` (410) dan `blocked` (429 atau 503). Pembatalan sebelum pemilihan menghasilkan rencana kosong dengan status 499.

### Urutan resolusi

1. Nama tanpa garis miring diperiksa sebagai combo, lalu alias dan terakhir nama model langsung. Awalan bawaan mengalahkan awalan node kustom. Pemisahan di garis miring pertama mempertahankan ID seperti `lab/org/family/model`. Batas 24 tingkat dan 512 kunjungan mengendalikan perluasan graf. Siklus ditolak. Subgraf yang sama dapat dipakai oleh dua cabang.
2. [Pemeriksaan kemampuan](../src/routing/capabilities.rs) memperhitungkan media di percakapan dan hasil tool. Properti `capabilities[route]` dapat memberi informasi yang belum tersedia di katalog. Jika pengguna mengaktifkan `settings.capacityAdapter` untuk kebutuhan yang tidak terlayani, kandidat tambahan diberi tanda `capacityAdapter`. Prioritas mempertahankan urutan relatif pada tingkat kemampuan yang sama. Penyusunan panel fusion tidak menjalankan hakim atau menggabungkan keluaran.
3. [Pemilihan akun](../src/routing/accounts.rs) menyaring akun nonaktif, `excludeConnectionIds`, kebijakan akses Claude dan kunci `modelLock_<id>`. Pemetaan upstream menjaga cakupan keluarga review dan Spark. Pada mode simulasi biasa, provider tanpa autentikasi dapat memakai akun virtual `noauth`. Jika kumpulan proxy diwajibkan, kegagalan menemukan proxy tidak membuka akses langsung.
4. Mode `configuredProfilesOnly` dipakai gateway mandiri. Mode ini hanya memilih ID profil yang benar-benar dikonfigurasi, termasuk untuk provider tanpa autentikasi. Jika `models` berisi nama model, kecocokan literal juga berlaku untuk alias dan akun yang dipilih secara khusus. Ketiadaan profil menghasilkan `noCredentials`.
5. Snapshot kuota dapat dipasok melalui `quotaSnapshots[id].usage.quotas`, `quotaSnapshots[id].quotas` atau `connections[].quotas`. Angka yang tidak diketahui tidak dianggap nol. Kuota yang sudah melewati waktu reset tidak memblokir. Dari beberapa jendela yang memblokir satu akun dipilih waktu pemulihan terakhir yang diketahui. Dari beberapa akun dipilih waktu pertama yang memungkinkan percobaan baru. Tanpa waktu yang dapat dipercaya, `retryAtMs` dapat bernilai null.
6. `retryConnectionId` dan `preferredConnectionId` hanya dapat memilih anggota yang masih memenuhi syarat. Strategi `fill-first`, `round-robin` dan `session-sticky` menggunakan prioritas, waktu pemakaian atau hash sesi sesuai pengaturan. Posisi akun untuk pengulangan eksplisit tidak memajukan rotasi.

Referensi logika awal ada di [model.js](../../src/sse/services/model.js), [combo.js](../../open-sse/services/combo.js), [capacityAdapter.js](../../open-sse/services/capacityAdapter.js), [auth.js](../../src/sse/services/auth.js) dan [quotaAwareSelection.js](../../src/sse/services/quotaAwareSelection.js).

## Kecocokan akun Gemini dan Antigravity

**Catatan cakupan.** Profil OAuth Google Code Assist tersedia melalui worker setelah [persetujuan risiko](google.md). Simulasi tidak membuktikan izin akun riil.

[Aturan akun](../src/routing/policy.rs) membedakan tiga hal. Langganan menetapkan hak akun. Tingkat penalaran seperti `high` memilih varian model. Kuota membatasi pemakaian varian atau keluarga dalam suatu periode. Kuota positif tidak membuktikan hak akses. Nilai `service_tier`, teks prompt, header klien, nama tampilan, nama model dan pilihan onboarding `allowedTiers` dari Google tidak dapat menaikkan hak akun.

### Sumber bukti dan keputusan terminal

- Untuk `antigravity` dan `gemini-cli`, perencana membutuhkan ID tier aktif dan proyek Code Assist yang terkait dengan kredensial itu. Bukti berasal dari respons akun yang telah diautentikasi. Urutan pengambilan adalah `paidTier.id`, lalu `currentTier.id`. Kedua properti dapat berada pada baris koneksi, `providerSpecificData`, atau `subscriptionInfo` di salah satu tempat tersebut. Nilai kosong, `NO_TIER`, nama dengan spasi dan bentuk data yang rusak tidak memberi izin. Periksa juga [aturan Code Assist v1](../../open-sse/services/googleEligibility.js).
- Perencana membandingkan `projectId` akun dengan `cloudaicompanionProject` jika keduanya ada. [Proyeksi SQLite](../src/store/config.rs) hanya menyimpan hasil pemeriksaan sebagai `projectAvailable` dan `projectMismatch`. Tautan validasi, ID proyek dan respons OAuth lengkap tidak disertakan dalam keluaran.
- Pemanggil internal juga dapat menyertakan hasil verifikasi akun `googleEligibility` dengan `eligible: true`, `state: "eligible"` dan `tierId` terverifikasi. Pemanggil harus mengaitkan bukti itu dengan kredensial dan proyek yang sama. Bukti kedaluwarsa melalui `expiresAt`, bertanda `stale`, bertentangan atau tidak tersedia menghentikan pemilihan untuk akun tersebut. Tidak ada pemeriksaan akun Google langsung dari perencana Rust. Bukti harus diperbarui oleh integrasi terpercaya setiap kali kredensial atau proyek berubah.
- `suspended`, `policyDenied`, penolakan autentikasi, `hasAcceptedTos: false`, serta `ineligibleTiers` yang menyasar tier aktif atau yang diwajibkan menghentikan permintaan. Penolakan atas penawaran lain tidak membatalkan langganan aktif. Bila tier aktif belum diketahui, daftar ketidaklayakan mencegah pemakaian akun.
- API Gemini dengan API key memakai kontrak kredensial tersendiri. Tidak ada kewajiban proyek atau langganan Code Assist otomatis untuk `gemini`. Aturan operator tetap dapat mewajibkan tier atau proyek yang diketahui. `accountTier` pada profil tepercaya dapat dipakai untuk provider di luar Code Assist.

Akun dengan tier yang tidak cocok dikeluarkan **sebelum** rotasi. Bila tidak ada akun yang cocok, akun yang dipilih secara eksplisit tidak memenuhi syarat atau ada penolakan kebijakan aktif, keputusan menjadi terminal. Status `policyDenied` memakai HTTP 403. Bukti yang belum lengkap atau konflik proyek menghasilkan `eligibilityUnavailable` dengan HTTP 503. Keduanya menyertakan `terminal: true`. Semua `accountOrder` pada rencana tersebut dikosongkan dan posisi rotasi dikembalikan, termasuk pada cabang combo. Ini juga berarti satu cabang cadangan yang ditolak dapat menghentikan combo secara keseluruhan. Pisahkan akun yang sedang ditinjau dari konfigurasi aktif dan tangani penolakan melalui administrator layanan.

### Aturan operator

Aturan opsional berada di `settings.providerStrategies[providerId]` dengan ID provider kanonik. `requiredTierId` menetapkan satu ID. `allowedTiers` di lokasi ini membatasi pilihan operator. `tierRequirements` memetakan ID model atau `*` ke satu ID tier atau larik ID tier yang diizinkan. Semua aturan yang cocok harus terpenuhi. `requireKnownTier` dan `projectRequired` meminta bukti eksplisit. `allowedModels` serta `deniedModels` juga dapat didefinisikan per akun. Larangan aktif pada `entitlementDenials[connectionId][model]` berlaku sampai waktu yang diberikan. ID dicocokkan persis tanpa menebak urutan paket.

Contoh pengujian memakai nama tier fiktif. Gunakan data contoh ini hanya untuk simulasi lokal. Tidak ada pemetaan model ke paket Google yang diasumsikan oleh gateway.

```sh
cargo run --offline -- plan - <<'JSON'
{
  "model": "ag/gemini-3.8-flash",
  "body": {"reasoning_effort":"high"},
  "settings": {"providerStrategies": {"antigravity": {
    "tierRequirements": {"gemini-3.8-flash-high":["contoh-B"]}
  }}},
  "connections": [
    {"provider":"antigravity","id":"satu","projectId":"demo-satu","currentTier":{"id":"contoh-A"}},
    {"provider":"antigravity","id":"dua","projectId":"demo-dua","currentTier":{"id":"contoh-B"}}
  ]
}
JSON
```

Hanya akun `dua` yang cocok. Menambahkan `preferredConnectionId` bernilai `satu` menghasilkan penolakan. Mengubah tier dengan header klien tidak mengubah hasil. Varian model yang bertentangan dengan tingkat penalaran eksplisit juga ditolak. [Katalog Antigravity](../../open-sse/providers/registry/antigravity.js) menjadi acuan varian. [Kuota v1](../../src/sse/services/antigravityQuota.js) memisahkan keluarga Argon, Gemini, serta Claude dan GPT. Jendela yang sudah lewat atau tidak mempunyai waktu reset yang valid tidak dijadikan dasar untuk mengunci semua model.

### Prioritas penolakan

`policy_denied` memeriksa status HTTP serta bidang galat terstruktur di bawah `body`, `data`, `response`, `error`, `details` dan `errors`. Semua 401 dan 403 menghentikan pengulangan pada jalur Rust. Kode kebijakan dan suspensi juga menang ketika perantara mengembalikan 429 atau 5xx bersama petunjuk kuota. Keluaran `retry_decision` untuk kasus ini adalah `stop` tanpa cooldown atau penggantian akun. Penggolong perlu menerima isi galat yang lengkap dan dibatasi ukuran. Ketiadaan sinyal penolakan pada respons yang terpotong tidak membuktikan izin untuk mengulang. Tidak ada jaminan bahwa layanan akan menerima permintaan atau bahwa akun akan terhindar dari penangguhan.

## Kegagalan dan penagihan

[Penggolong kegagalan](../src/routing/retry.rs) menggunakan [accountFallback.js](../../open-sse/services/accountFallback.js) sebagai acuan. Keluaran memuat `action`, `reason`, status, `cooldownMs`, `retryAtMs`, `lockScope` dan `backoffLevel`. Tindakan yang tersedia adalah `stop`, `sameAccount`, `nextAccount` dan `nextModel`. Masukan `retryAfter` menerima detik atau tanggal HTTP. Untuk sebagian besar provider batas cooldown eksplisit adalah enam jam. Tanpa petunjuk reset, pembatasan kuota biasa dimulai pada dua detik, naik dua kali lipat dan dibatasi lima menit.

Bukti pembatalan, komitmen ke klien, pemakaian berbayar, status penerimaan yang tidak pasti dan kegagalan akuntansi mencegah pengiriman ulang. Informasi tersebut perlu berasal dari dispatcher. Pemanggil juga dapat memberi `sameAccountRetried`, `hasNextAccount`, `hasNextModel`, `attempts`, `maxAttempts` dan `deadlineMs`. Penggolong hanya menyarankan tindakan. [Runtime mandiri](../src/native.rs) membatasi tindakan yang benar-benar dijalankan. Pengulangan setelah gagalnya transport, eksekusi panel fusion, proxy khusus dan penyegaran OAuth memerlukan perlakuan terpisah. Periksa dukungan runtime sebelum memindahkan trafik nyata.

## Permukaan HTTP lokal

[ingress.rs](../src/ingress.rs) menggunakan metadata katalog, profil, model kustom, target alias, combo dan daftar model nonaktif. Metadata publik dipilih per kolom. URL upstream, kunci, nama variabel rahasia dan isi penuh profil tidak disalin. Jalur `/v1`, `/v1/models`, filter jenis, pencarian ID bertingkat, `/v1/models/info?id=...`, `/v1beta/models` dan `/api/tags` dilayani secara lokal. Daftar Gemini pada mode mandiri memerlukan protokol Gemini. Daftar statis Ollama mengikuti data kompatibilitas v1 dan tidak membuktikan model telah terpasang. Penemuan model secara langsung dari akun dan daftar suara khusus provider memerlukan layanan lain.

[Perkiraan Anthropic](../../src/app/api/v1/messages/count_tokens/route.js) menjumlahkan satuan UTF-16 dari sistem, tools dan isi blok yang sesuai, lalu membulatkan hasil pembagian empat ke atas. Angka ini hanya perkiraan. Pengukuran pemakaian mengikuti data dari upstream. Pembatas laju memakai dua jendela tetap per proses yang dipengaruhi `V1_RATE_LIMIT_RPM` dan `V1_RATE_LIMIT_BURST`. Nilai bawaan masing-masing 600 per menit dan 120 per detik. Identitas disimpan sebagai hash acak per proses. Saat 2.000 identitas aktif terpenuhi, pendatang baru berbagi satu jendela tambahan. Penolakan 429 menyertakan `Retry-After` dan informasi sisa permintaan. Pembanding v1 ada di [v1Limiter.js](../../src/lib/rateLimit/v1Limiter.js) dan [models/route.js](../../src/app/api/v1/models/route.js).

## Streaming lintas format

[sse.rs](../src/sse.rs) mengubah OpenAI Chat Completions ke Anthropic Messages dan sebaliknya. Jalur satu format dapat meneruskan tubuh asli. Penerjemah membaca potongan secara bertahap, mendukung LF, CRLF, CR, BOM awal, komentar dan beberapa baris data. Blok pertama dapat dikirim sebelum upstream selesai. Penutupan klien menjatuhkan stream upstream. Peristiwa terminal sukses ditahan sampai EOF agar meter mendapat kesempatan menyimpan pemakaian, termasuk penghitung cache dari awal pesan dan angka akhir yang menyusul `finish_reason`.

Konversi mendukung satu pilihan, teks, `reasoning_content`, tanda tangan dalam `reasoning_details`, pemikiran tersamarkan dan argumen tool terfragmentasi. ID serta nama tool dibatasi 1.024 byte per nilai, jumlah tool 128, jumlah blok 8.192, bingkai input 256 KiB, antrean argumen yang belum dapat dibuka 256 KiB, dan hasil satu bingkai 2 MiB. Urutan pembukaan tool mengikuti kemunculan pertama. Ekstensi tanda tangan bergantung pada kemampuan klien mempertahankan `reasoning_details`. Tool internal provider dan kutipan tidak dijadikan panggilan fungsi klien.

Streaming ini tidak mengubah audio, gambar, Responses, Gemini atau banyak pilihan lintas format. Bingkai rusak, batas terlampaui, kegagalan transport dan akhir tanpa sinyal protokol menghasilkan peristiwa galat yang tidak menyalin diagnostik upstream. Penerjemah tidak menerbitkan terminal sukses setelah galat. Jika upstream tidak menutup koneksi setelah sinyal selesai, terminal tertunda sampai koneksi berakhir. Batas waktu koneksi tetap menjadi tanggung jawab lapisan HTTP. Referensi v1 tersedia di [openai-to-claude.js](../../open-sse/translator/response/openai-to-claude.js) dan [claude-to-openai.js](../../open-sse/translator/response/claude-to-openai.js).

## Pemeriksaan lokal

```sh
cargo test --offline --lib -- routing:: ingress:: sse::
cargo clippy --offline --lib --tests -- -D warnings
```

Tes memeriksa antara lain siklus dan subgraf, batas ekspansi, rotasi, penguncian lintas alias, reset kuota, pemisahan keluarga, pembatalan, katalog tersembunyi, kebocoran kredensial, jendela laju, Unicode terpecah per byte, tool paralel, tanda tangan, penggunaan cache, EOF terpotong dan penghentian upstream saat klien pergi. Tes ini memakai data buatan dan katalog lokal. Kecocokan penuh dengan layanan berbayar, OAuth aktif dan perilaku seluruh klien masih membutuhkan pengujian terpisah.
