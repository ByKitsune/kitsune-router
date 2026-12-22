# Dua puluh integrasi yang perlu diverifikasi terhadap layanan aslinya

Catatan ini mengikuti kode JS Kitsune Router pada revisi `d22352d`. Angka model adalah jumlah baris statis sebelum penyaringan. Label, tanggal penghentian, domain, dan perilaku server yang disebut dalam komentar menggambarkan asumsi v1. Belum ada konfirmasi langsung dari penyedia dalam penelusuran ini. Tidak ada permintaan ke akun, endpoint privat atau sistem autentikasi mereka.

Rujukan tes di bawah menunjukkan perilaku yang diperiksa kode tes JS. Peninjauan awal dilakukan dengan membaca sumber. Hasil uji berikutnya dicatat terpisah di [validasi](validation.md). Di sisi Rust, `cargo test --lib catalog::` memeriksa identitas, deklarasi model, penulisan ulang, penghentian dan konfigurasi endpoint secara lokal. `cargo test --test compat` menguji penerusan ke server tiruan pada loopback. Keduanya tidak membuktikan bahwa kredensial diterima, penagihan benar atau protokol privat masih berfungsi.

## Cara membaca validasi dan streaming

- **Saat menambah koneksi**. [validate/route.js](../../src/app/api/providers/validate/route.js#L273) memeriksa layanan pencarian dan media sebelum memilih cabang khusus atau [pemeriksaan umum](../../src/app/api/providers/validate/route.js#L633). Pemeriksaan umum untuk format OpenAI mencoba GET daftar model. Respons 401/403 ditolak, 2xx diterima. Bila hasil ambigu atau GET gagal, v1 dapat mencoba POST chat satu token dengan model bawaan. Semua status POST selain 401/403 bisa lolos, termasuk kesalahan server. Percobaan chat ini berpotensi mengonsumsi kuota.
- **Saat menguji ulang**. [testUtils.js](../../src/app/api/providers/%5Bid%5D/test/testUtils.js#L912) memilih jalur API key/cookie atau OAuth. [Jalur umum API key](../../src/app/api/providers/%5Bid%5D/test/testUtils.js#L869) menerima status selain 401/403 dari `validateUrl`. Jalur khusus dapat lebih ketat. [Jalur OAuth](../../src/app/api/providers/%5Bid%5D/test/testUtils.js#L352) mempunyai kasus yang hanya memeriksa keberadaan token. Bedakan tiga indikator pada UI, yaitu kredensial tersimpan, pemeriksaan akses berhasil, dan inferensi berhasil.
- **Chat standar**. [Pemilihan executor](../../open-sse/executors/index.js#L29) memakai [DefaultExecutor](../../open-sse/executors/default.js) untuk provider tanpa executor khusus. [chatCore.js](../../open-sse/handlers/chatCore.js#L249) memilih JSON atau SSE sesuai permintaan klien. Bila `forceStream` aktif, upstream bisa tetap mengirim SSE dan [gateway menggabungkan hasil](../../open-sse/handlers/chatCore.js#L856) untuk klien JSON. Kunci API statis pada jalur ini memakai Bearer tanpa refresh OAuth.
- **Identitas dan penghentian**. [identity.js](../../open-sse/providers/identity.js), [providerModels.js](../../open-sse/config/providerModels.js#L108) dan [modelLifecycle.js](../../open-sse/providers/modelLifecycle.js#L104) membedakan alias, model publik, ID upstream, status usang dan jadwal penghentian. ID yang mengandung beberapa garis miring tetap satu nama model setelah prefiks provider dilepas. [Peta refresh](../../open-sse/services/tokenRefresh.js#L166) berbeda dari daftar executor yang dapat memperbarui token saat percobaan inferensi gagal.

## Gateway Chat berbasis kunci API

### 1. ByKitsune · `bykitsune`

- [Registri](../../open-sse/providers/registry/bykitsune.js#L22) menunjuk ke API tim Kitsune di `api.bykitsune.com/v1/chat/completions`. Kunci Bearer dipakai untuk POST chat dan GET `/v1/models`. Kedua jalur validasi mensyaratkan respons sukses, lihat [penambahan](../../src/app/api/providers/validate/route.js#L402) dan [pengujian ulang](../../src/app/api/providers/%5Bid%5D/test/testUtils.js#L689).
- Daftar statis sengaja kosong. Gunakan katalog akun dan pertahankan namespace asli saat meneruskan model. `passthroughModels` dan `preserveReasoningControls` mempertahankan pilihan kanal, batas reasoning, pengaturan nonaktif, serta visibilitas. Mendukung JSON dan SSE melalui jalur standar.
- [Tes provider](../../tests/unit/bykitsune-provider.test.js#L67) mencakup nama model, kunci wajib, delta, pemakaian akhir dan katalog ditolak. [Tes reasoning](../../tests/unit/bykitsune-reasoning-relay.test.js) memeriksa kontrol lintas kanal. Risiko utama ialah mengiklankan kemampuan atau model yang hanya tersedia bagi akun lain. Validasi katalog per akun tetap diperlukan.

### 2. FTStoresz · `ftstoresz`

- [Registri](../../open-sse/providers/registry/ftstoresz.js#L11) berisi satu model `ft-ai-unsensor`, Bearer statis dan POST `ai.ftstoresz.com/v1/chat/completions`. Tidak ada penggantian nama model atau pemaksaan SSE. Tersedia jalur JSON dan SSE standar.
- Penambahan memakai pemeriksaan umum dengan GET `/v1/models` dan kemungkinan POST chat. Uji ulang memakai `validateUrl` generik. [Tes FTStoresz](../../tests/unit/ftstoresz-provider.test.js#L10) memeriksa pendaftaran dan model bawaan. Dukungan penggunaan token, penghentian SSE, tool dan batas keluaran dari akun nyata masih belum diuji.

### 3. Blackbox · `blackbox`, `bb`

- [Registri](../../open-sse/providers/registry/blackbox.js#L21) memetakan seluruh 13 nama publik ke namespace `blackboxai/vendor/model`, misalnya `gpt-5.4` menjadi `blackboxai/openai/gpt-5.4`. Chat memakai `api.blackbox.ai/v1/chat/completions`, Bearer statis, kontrol reasoning bergaya OpenAI dan pilihan JSON/SSE standar.
- [Penambahan](../../src/app/api/providers/validate/route.js#L476) justru POST ke `/chat/completions` tanpa `/v1` dengan model `gpt-4o`, lalu menerima 200 atau 400. [Uji ulang](../../src/app/api/providers/%5Bid%5D/test/testUtils.js#L821) membutuhkan GET `/v1/models` sukses. Uji tambah bisa menerima payload yang ditolak dan model pemeriksaan berbeda dari daftar 13 model.
- [Tes resolusi](../../tests/unit/refresh-oauth-catalog-resolution.test.js#L67) dan [metadata](../../tests/unit/refresh-oauth-catalog-metadata.test.js#L46) mencocokkan nama publik, kemampuan dan harga dengan ID upstream. Perlu memeriksa perbedaan kedua jalur validasi dan hak akses tiap vendor.

### 4. API.airforce · `api-airforce`, `af`, `airforce`

- [Registri](../../open-sse/providers/registry/api-airforce.js#L18) memakai Bearer walaupun masuk kategori free tier. POST `api.airforce/v1/chat/completions` memakai header tetap untuk referer dan judul. Lima model memakai ID asli, termasuk nama bernamespace serta `claude-opus-5.5` dan `claude-sonnet-5.5`. Label `catalog_id` berbeda dari ID untuk chat.
- JSON dan SSE serta pemeriksaan kunci memakai jalur umum, dengan `/v1/models` untuk uji ulang. [Tes resolusi](../../tests/unit/refresh-oauth-catalog-resolution.test.js#L75) mencakup dua nama Claude. Label free tier tidak memastikan biaya nol, jatah, tool atau ketersediaan bagi setiap akun.

### 5. Bazaarlink · `bazaarlink`, `bzl`, `bazaar-link`

- [Registri](../../open-sse/providers/registry/bazaarlink.js#L17) memuat 29 ID dengan `auto:free` di urutan awal. Model diteruskan sesuai ID lokal tanpa meminjam alias gateway lain. URL chat dan model memakai prefiks khusus `bazaarlink.ai/api/v1/`. Bearer statis, JSON/SSE dan pemeriksaan kunci mengikuti jalur umum.
- [Tes resolusi](../../tests/unit/refresh-oauth-catalog-resolution.test.js#L70) menguji lima ID. [Tes metadata](../../tests/unit/refresh-oauth-catalog-metadata.test.js#L103) memeriksa harga. Pemilihan model aktual saat `auto:free` dipakai serta biaya layanan selain rute itu belum dapat dipastikan.

### 6. BluesMinds · `bluesminds`, `bm`, `blue-sminds`

- [Registri](../../open-sse/providers/registry/bluesminds.js#L1) menyimpan 14 model dan menandai provider sebagai tersembunyi. ID tersimpan tetap relevan bagi koneksi lama. Bearer statis, POST `api.bluesminds.com/v1/chat/completions`, nama model tanpa pemetaan khusus, dan GET `/v1/models` mengikuti jalur umum.
- [Snapshot URL](../../tests/translator/__snapshots__/golden-url-header.test.js.snap#L73) mencatat URL yang sama untuk JSON dan SSE. Tidak ditemukan tes khusus akun BluesMinds di `tests/unit`. Pertahankan status tersembunyi dan jangan menganggap daftar lama sebagai bukti layanan aktif.

### 7. LLM7 · `llm7`, `llm-7`

- [Registri](../../open-sse/providers/registry/llm7.js#L18) memuat delapan model dan mengizinkan nama tambahan. Kapitalisasi `DeepSeek-V4.1-Flash` penting. POST `api.llm7.io/v1/chat/completions` memakai Bearer statis dan pilihan JSON/SSE standar.
- Penambahan mengikuti jalur umum. [Pengujian ulang](../../src/app/api/providers/%5Bid%5D/test/testUtils.js#L848) memakai URL dasar koneksi jika ada, menambahkan `/models` dan mensyaratkan 2xx. Konfigurasi host yang berbeda dapat membuat hasil pemeriksaan tidak mewakili inferensi.
- [Tes resolusi](../../tests/unit/refresh-oauth-catalog-resolution.test.js#L77) memeriksa kapitalisasi. [Tes metadata](../../tests/unit/refresh-oauth-catalog-metadata.test.js#L158) bahkan menandai jalur berautentikasi sebagai belum diverifikasi. Kemampuan dan tarif katalog publik perlu dipisahkan dari hasil akun.

### 8. TokenRouter · `tokenrouter`, `tr`

- [Registri](../../open-sse/providers/registry/tokenrouter.js#L17) memuat 141 baris, memperbolehkan nama tambahan dan menyediakan pengambilan katalog GET `api.tokenrouter.com/v1/models` dengan kunci Bearer. Chat standar memakai `/v1/chat/completions`. Nama seperti `openai/gpt-6.1-sol` tetap utuh. [Pengatur reasoning](../../open-sse/translator/concerns/thinkingUnified.js#L637) menghilangkan `none` dan `auto` serta meneruskan level hingga `max`.
- [Dua jalur media](../../open-sse/providers/registry/tokenrouter.js#L174) memakai `/v1/embeddings` dan `/v1/images/generations`. JSON/SSE berlaku pada chat. Validasi kunci memakai jalur umum. Tarif publik tidak menentukan daftar model yang diizinkan oleh kunci.
- [Tes registri gateway](../../tests/unit/refresh-gateway-registry.test.js#L16), [pemetaan media](../../tests/unit/media-model-mapping.test.js) dan [transport gambar](../../tests/unit/account-image-transport.test.js) memberi titik uji. Uji ketersediaan chat, embedding dan gambar secara terpisah.

## Layanan khusus media dan pencarian

### 9. NanoBanana · `nanobanana`, `nb`

- [Registri](../../open-sse/providers/registry/nanobanana.js#L21) menyimpan URL chat generik, tetapi jenis layanannya hanya gambar. Dua model `nanobanana-flash` dan `nanobanana-pro` berbagi [adapter asinkron](../../open-sse/handlers/imageProviders/nanobanana.js#L10) yang memakai Bearer dan tidak membaca parameter `_model` saat membangun payload. Ukuran menjadi rasio aspek, `n` menjadi jumlah gambar, dan adanya gambar masukan memilih mode edit.
- Adapter POST ke `/api/v1/nanobanana/generate`, membaca `taskId`, lalu memeriksa `record-info` setiap [1,5 detik hingga 120 detik](../../open-sse/handlers/imageProviders/_base.js#L18). Nilai `successFlag` 1 menandai selesai, 2 atau 3 menandai gagal. Hasil berupa URL gambar melalui JSON. Sinyal pembatalan diteruskan saat polling.
- [Pemeriksaan media](../../src/app/api/providers/validate/route.js#L68) tidak mengenali skema autentikasi dari `imageConfig` yang minimal sehingga berlanjut ke GET `/v1/models`. [Pengujian ulang](../../src/app/api/providers/%5Bid%5D/test/testUtils.js#L764) memakai URL yang sama. [Tes transport](../../tests/unit/account-image-transport.test.js) dan [pembatalan](../../tests/unit/usage-core-cancellation.test.js) relevan. Perbedaan Flash dan Pro di server serta pembebanan tugas yang dibatalkan masih terbuka.

### 10. Xquik · `xquik`

- [Registri](../../open-sse/providers/registry/xquik.js#L15) hanya menyediakan `webSearch` bertipe `x`. API key statis masuk header `x-api-key`. [Pemanggil](../../open-sse/handlers/search/callers.js#L357) mengirim GET `/api/v1/x/tweets/search` dengan kueri, batas hasil, bahasa dan kursor opsional. `queryType` dibatasi pada `Latest` atau `Top`. Bawaan lima hasil, maksimum 100.
- [Normalisasi JSON](../../open-sse/handlers/search/normalizers.js#L202) memetakan postingan, URL, media, waktu dan kursor lanjutan. Tidak ada Chat atau SSE. [Validasi saat menambah](../../src/app/api/providers/validate/route.js#L19) memakai GET `/api/v1/credits` dan menolak 401/403. Jalur umum uji ulang mencari transport Chat yang tidak tersedia bagi Xquik, sehingga perlu pengujian khusus agar kedua jalur konsisten.
- [Tes Xquik](../../tests/unit/xquik-search-provider.test.js#L56) memeriksa kunci di header, paginasi dan kredit. Konfigurasi menyebut satu kredit per hasil. Tidak ada dasar untuk mengubah kredit menjadi USD tanpa tarif akun.

## OAuth, akun organisasi dan token per layanan

### 11. Antigravity · `antigravity`, `ag`

**Catatan cakupan.** Profil OAuth Google Code Assist tersedia melalui worker setelah [persetujuan risiko](google.md). Simulasi tidak membuktikan izin akun riil.

- [OAuth](../../src/lib/oauth/providers/antigravity.js#L27) memakai authorization code Google dengan akses offline. [Registri](../../open-sse/providers/registry/antigravity.js#L93) menetapkan tenggang refresh lima menit. [Executor](../../open-sse/executors/antigravity.js#L470) dan layanan token memakai pembaruan Google. Akun perlu project yang benar-benar disediakan. [Uji koneksi](../../src/app/api/providers/%5Bid%5D/test/testUtils.js#L385) memanggil Cloud Code Assist `loadCodeAssist` dan dapat mengulang setelah refresh pada 401.
- Dari 33 baris, empat berstatus usang. Model `gemini-3.8-flash` memilih varian yang terdaftar menurut effort dan memakai medium secara bawaan. [Executor](../../open-sse/executors/antigravity.js#L171) membungkus konten bersama project dan model, menerapkan batas thinking, lalu memilih `generateContent` atau `streamGenerateContent` dengan SSE. Gambar selalu memakai mode biasa. [Pencarian](../../open-sse/providers/registry/antigravity.js#L111) mempunyai endpoint grounding tersendiri.
- [Tes level thinking](../../tests/unit/antigravity-thinking-tier-transport.test.js#L91), [stabilitas project](../../tests/unit/antigravity-project-stability.test.js) dan [generasi gambar](../../tests/unit/antigravity-image-generation.test.js) mencakup aturan berbeda. Registri menampilkan peringatan risiko. Penyiapan project, izin, batas kuota dan perubahan protokol internal tetap belum teruji pada akun nyata.

### 12. CodeBuddy China · `codebuddy-cn`, `cbcn`

- [Registri](../../open-sse/providers/registry/codebuddy-cn.js#L20) mendukung API key atau [OAuth perangkat](../../src/lib/oauth/providers/codebuddy-cn.js#L9) dengan polling. Kedua mode memakai Bearer. [Pembaruan token CN](../../open-sse/services/tokenRefresh/providers.js#L592) dipisahkan dari internasional di layanan refresh. [Executor umum](../../open-sse/executors/default.js#L422) tidak mencantumkan CodeBuddy dalam daftar khusus untuk refresh saat permintaan gagal.
- [Executor CN](../../open-sse/executors/codebuddy-cn.js#L17) memaksa SSE ke `copilot.tencent.com/v2/chat/completions`. Permintaan dengan effort eksplisit dapat menambah ringkasan reasoning. Mode off menghapus effort. V1 juga dapat mengganti bagian instruksi sistem yang dikenali sebagai identitas agen. Ini perubahan semantik yang perlu ditinjau secara terpisah. Ada 27 baris model, lima usang. Kuota diambil dari layanan billing terpisah.
- [Uji ulang OAuth](../../src/app/api/providers/%5Bid%5D/test/testUtils.js#L113) hanya memeriksa keberadaan token. API key mengikuti pemeriksaan umum. [Tes kanal](../../tests/unit/codebuddy-channel-headers.test.js), [katalog CN](../../tests/unit/codebuddy-cn-catalog-sync.test.js) dan [bonus berkala](../../tests/unit/codebuddy-cn-bonus-recurring.test.js) membantu menguji regresi. Token ada belum memastikan akses model atau ketersediaan kuota.

### 13. CodeBuddy International · `codebuddy-intl`, `cbai`

- [Registri](../../open-sse/providers/registry/codebuddy-intl.js#L21) memisahkan 35 model dan domain `www.codebuddy.ai` dari CN. Mendukung API key atau [OAuth perangkat](../../src/lib/oauth/providers/codebuddy-intl.js#L6), Bearer serta [refresh internasional](../../open-sse/services/tokenRefresh/providers.js#L646) dengan konteks regional tersendiri. Kunci, katalog dan atribusi penggunaan antarwilayah harus terisolasi.
- [Executor internasional](../../open-sse/executors/codebuddy-intl.js#L16) selalu mengirim SSE, mengatur effort dan ringkasan, menyatukan system/developer ke instruksi awal dengan tambahan identitas dari v1, lalu mengubah string pengguna menjadi blok teks. Chat memakai `/v2/chat/completions`. Klien JSON menerima hasil agregasi. Perubahan instruksi dapat mengubah jawaban.
- [Uji OAuth](../../src/app/api/providers/%5Bid%5D/test/testUtils.js#L114) hanya mengecek keberadaan token. API key melalui pemeriksaan umum. [Tes konfigurasi](../../tests/unit/codebuddy-intl-test-config.test.js), [kanal](../../tests/unit/codebuddy-channel-headers.test.js) dan [model per wilayah](../../tests/unit/refresh-codebuddy-published-models.test.js) mendokumentasikan variasi tersebut. Hak model tiap wilayah belum diverifikasi secara langsung.

### 14. Cursor · `cursor`, `cu`

- Meski kategori registri OAuth, [alur aktual](../../src/lib/oauth/providers/cursor.js#L5) mengimpor token dan membutuhkan identitas mesin pada koneksi. [Executor](../../open-sse/executors/cursor.js#L1173) menonaktifkan refresh. [Uji OAuth](../../src/app/api/providers/%5Bid%5D/test/testUtils.js#L98) hanya melihat keberadaan token. Koneksi yang lolos tetap dapat gagal jika identitas mesin tidak ada atau akses dicabut.
- [Registri](../../open-sse/providers/registry/cursor.js#L61) memuat 25 model dan beberapa endpoint. Jalur [execute](../../open-sse/executors/cursor.js#L767) memilih AgentService Run dan menolak peran atau konten yang tidak dapat diwakili dengan 400. Pembungkus HTTP/2 dan protobuf menangani frame agen, gambar, tool dan pembatalan. Pemanggilan tool yang tidak dideklarasikan atau rangkaian tool yang tidak lengkap dapat menghasilkan kesalahan. Keluaran dikembalikan dalam format OpenAI JSON atau SSE. [Daftar model akun](../../open-sse/services/cursorModels.js#L41) memakai GetUsableModels pada layanan agen.
- [Tes protokol agen](../../tests/unit/cursor-agent-proto.test.js), [model](../../tests/unit/cursor-models.test.js), [visi](../../tests/unit/cursor-vision-contracts.test.js) dan [pembatalan](../../tests/unit/cursor-cancellation.test.js) memberi cakupan lokal. Versi protobuf, hak penggunaan, dukungan proksi HTTP/2 dan kecocokan akun masih perlu diverifikasi.

### 15. Grok CLI · `grok-cli`, `gcli`, `gb`, `grok-build`

- [OAuth perangkat xAI](../../src/lib/oauth/providers/grok-cli.js#L11) menyimpan token dan waktu kedaluwarsa. [Registri](../../open-sse/providers/registry/grok-cli.js#L90) menetapkan tenggang refresh lima menit. [Layanan refresh](../../open-sse/services/tokenRefresh.js#L175) memakai handler xAI. [Uji koneksi](../../src/app/api/providers/%5Bid%5D/test/testUtils.js#L129) menggunakan GET `/v1/user`. Status 402 tetap mengaktifkan koneksi dengan peringatan bahwa kredit habis. Daftar model dan billing memakai jalur berbeda dari inferensi.
- Tujuh nama statis mencakup varian effort `grok-4.5`. [Executor](../../open-sse/executors/grok-cli.js#L420) membangun permintaan Responses, memaksa `stream=true` serta `store=false`, mengatur level yang didukung, menormalisasi tool dan membuang referensi respons tersimpan. Riwayat reasoning terenkripsi asli perlu tetap utuh. SSE internal diagregasi untuk klien JSON.
- [Tes executor](../../tests/unit/grok-cli-executor.test.js#L49), [validasi akun](../../tests/unit/grok-cli-oauth-probe.test.js) dan [frame kuota](../../tests/unit/grok-cli-quota-frame.test.js) membedakan layanan langganan ini dari API xAI biasa. Akses `/user` belum menjamin akses Responses, kredit atau kompatibilitas model tertentu.

### 16. Kimchi · `kimchi`

- [Registri](../../open-sse/providers/registry/kimchi.js#L18) menyediakan API key dan token dari [alur browser](../../src/lib/oauth/providers/kimchi.js#L5). Tidak ada refresh token pada hasil pemetaan. [Uji ulang OAuth](../../src/app/api/providers/%5Bid%5D/test/testUtils.js#L117) dan [API key](../../src/app/api/providers/%5Bid%5D/test/testUtils.js#L855) memeriksa daftar penyedia CAST AI dengan Bearer. Penambahan manual API key dapat melalui pemeriksaan Chat umum.
- Ada 18 baris, satu usang, ditambah model dinamis untuk LLM dan input gambar. [Katalog](../../open-sse/services/kimchiModels.js#L21) membatasi cache berdasarkan endpoint, token, dan organisasi. [Executor](../../open-sse/executors/kimchi.js#L103) mengizinkan endpoint Kimchi milik koneksi, mengirim identitas organisasi, menggabungkan instruksi sistem dan membersihkan bidang tak kompatibel. Model berbasis Anthropic mendapat penyaringan reasoning tambahan. Riwayat `reasoning_content` yang lebih panjang dari delapan karakter dibuang. Chat memakai JSON atau SSE sesuai klien.
- [Tes Kimchi](../../tests/unit/kimchi.test.js), [penyaringan reasoning](../../tests/unit/kimchi-strip-reasoning.test.js) dan [cakupan klien](../../tests/unit/refresh-kimchi-client-scope.test.js) relevan. Risiko utamanya ialah perbedaan hak akses antarorganisasi dan hilangnya konteks selama pembersihan riwayat.

### 17. Qoder · `qoder`, `qd`

- [OAuth perangkat](../../src/lib/oauth/providers/qoder.js#L5) dan PAT merupakan dua alur berbeda. [Executor](../../open-sse/executors/qoder.js#L646) menonaktifkan refresh token perangkat meski registri mencantumkan URL refresh. [Layanan kredensial](../../open-sse/services/qoderModels.js#L160) menukar PAT dengan token tugas berumur terbatas, menyimpan hasil sementara dan menangani pemulihan identitas.
- Dari 14 baris statis, lima usang. Kunci model dapat digunakan ulang dengan nama berbeda. [Pembuatan permintaan](../../open-sse/executors/qoder.js#L175) memerlukan konfigurasi model milik akun, mencoba penyegaran katalog jika tak ditemukan, lalu gagal jika konfigurasi tetap tidak tersedia. [Transport Qoder](../../open-sse/executors/qoder.js#L573) memerlukan pengodean dan penandatanganan khusus. Jika identitas akun tidak tersedia untuk tahap itu, executor dapat mengembalikan 401. Payload agen selalu meminta streaming. [Pembaca SSE](../../open-sse/executors/qoder.js#L388) memeriksa frame pertama untuk mendeteksi kegagalan, membuka pembungkus data, dan mempertahankan kegagalan sebagai kesalahan.
- [Validasi PAT baru](../../src/app/api/providers/validate/route.js#L618) juga memerlukan katalog yang berisi model. [Uji PAT tersimpan](../../src/app/api/providers/%5Bid%5D/test/testUtils.js#L828) memeriksa keberhasilan pertukaran token. [Uji OAuth](../../src/app/api/providers/%5Bid%5D/test/testUtils.js#L85) memeriksa userinfo. [Tes pemulihan PAT](../../tests/unit/qoder-pat-recovery.test.js#L32), [siklus model](../../tests/unit/qoder-catalog-lifecycle.test.js) dan [billing](../../tests/unit/qoder-billing.test.js) penting karena tiga validasi itu mengukur hal berbeda.

## Sesi web dan integrasi lama

### 18. Grok Web · `grok-web`, `gw`

- [Registri](../../open-sse/providers/registry/grok-web.js#L16) memakai cookie sesi, tanpa alur refresh OAuth. [Penambahan](../../src/app/api/providers/validate/route.js#L526) dan [pengujian ulang](../../src/app/api/providers/%5Bid%5D/test/testUtils.js#L776) memakai POST percakapan sementara. Respons di luar 401/403 dapat dianggap valid, termasuk pembatasan laju. Uji ini dapat mengonsumsi kuota.
- Ada 12 model statis. [Executor](../../open-sse/executors/grok-web.js#L228) memilih model dan mode berdasarkan tabel, merangkai pesan menjadi teks dan mengembalikan 400 untuk kueri kosong. Walaupun registri memperbolehkan nama tambahan, nama yang tidak dikenal jatuh ke `grok-4.1-fast`. [Pembaca NDJSON](../../open-sse/executors/grok-web.js#L75) mengubah peristiwa percakapan menjadi SSE Chat atau hasil JSON. Lampiran, gambar dan pemanggilan tool tidak dapat diasumsikan setara dengan Chat.
- [Tes validasi cookie](../../tests/unit/web-cookie-validation.test.js#L73) mendokumentasikan perlakuan terhadap 400 dan 429. Penggantian model tak dikenal, masa berlaku sesi dan perubahan format web merupakan risiko. Jalur ini berbeda dari Grok CLI maupun API xAI.

### 19. Perplexity Web · `perplexity-web`, `pw`

- [Registri](../../open-sse/providers/registry/perplexity-web.js#L16) mengategorikan kredensial sebagai cookie sesi. [Executor](../../open-sse/executors/perplexity-web.js#L448) juga menerima access token yang sudah tersedia dan mendahulukannya. Tidak ada handler refresh khusus. [Penambahan](../../src/app/api/providers/validate/route.js#L580) melakukan POST ke endpoint percakapan dan menolak 401/403. [Pengujian ulang](../../src/app/api/providers/%5Bid%5D/test/testUtils.js#L794) membutuhkan sesi sukses dengan data pengguna.
- [Tujuh ID](../../open-sse/executors/perplexity-web.js#L12) menjadi mode dan preferensi model. GPT, Sonnet dan Opus memiliki pilihan thinking. [Kueri awal](../../open-sse/executors/perplexity-web.js#L197) merangkum instruksi, riwayat dan deskripsi tool sebagai teks referensi saja. Kueri panjang dipotong menjadi 96.000 karakter terakhir. Sesi lanjutan memakai ID percakapan sementara dengan batas 200 entri dan satu jam. SSE web diterjemahkan menjadi SSE Chat atau JSON.
- [Tes Perplexity Web](../../tests/unit/perplexity-web.test.js) memeriksa bentuk kueri, sesi, pemetaan model, pilihan autentikasi dan kesalahan. [Kunci cache sesi](../../open-sse/executors/perplexity-web.js#L41) hanya menggunakan riwayat pesan. Untuk pemakaian beberapa akun, sertakan konteks koneksi sebelum menggunakan kembali ID percakapan. Dampak pemotongan kueri dan stabilitas kontrak web belum terverifikasi.

### 20. MMF · `mmf` dan relasinya dengan `mimo-free`

- [MMF](../../open-sse/providers/registry/mmf.js#L4) mempunyai ID kanonis sendiri dan kategori API key, tetapi transport ditandai `noAuth`. [MiMo Free](../../open-sse/providers/registry/mimo-free.js#L1) memakai `mmf` sebagai alias penyimpanan. Keduanya tersembunyi dan berbagi satu model `mimo-auto` yang sudah ditandai usang. Komentar v1 menyatakan layanan gratis berakhir.
- [Peta executor](../../open-sse/executors/index.js#L53) mengarahkan keduanya ke [executor lama](../../open-sse/executors/mimo-free.js#L130). Tidak diperlukan kredensial pengguna. Kode lama mengelola token sementara internal, memodifikasi instruksi sistem dan mencoba memperbarui sesi sekali setelah 401/403. Format keluaran mengikuti permintaan JSON/SSE. Pemeriksaan umum `noAuth` dapat menerima konfigurasi tanpa bukti layanan tersedia.
- [Tes MiMo Free](../../tests/unit/mimo-free.test.js) dan [identitas](../../tests/unit/metadata-identity-pricing.test.js) mendokumentasikan mekanisme lama. Simpan referensi historis demi migrasi dan pertahankan status tersembunyi. Belum ada dasar untuk mengiklankan layanan ini sebagai rute aktif.
