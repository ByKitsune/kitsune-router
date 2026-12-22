# Konversi JSON Chat Completions dan Messages

[translate.rs](../src/translate.rs) menyediakan `request(from, to, body)` dari klien menuju upstream dan `response(from, to, body)` untuk arah sebaliknya. Nama protokol yang diterima adalah `openai`, `claude`, dan `anthropic`. Dua nama terakhir menunjuk format Messages. Bila format sama, fungsi menyalin JSON tanpa merombak ekstensi. Penerusan HTTP, autentikasi, pemilihan model dan penanganan SSE terjadi di lapisan lain. Pemanggil harus memakai konverter SSE terpisah atau menolak streaming lintas format. Flag `stream` di permintaan tetap dipertahankan.

## Cakupan

| Aspek | Perilaku |
| --- | --- |
| Riwayat | Teks sistem dan developer masuk ke `system`. Teks sistem di tengah riwayat Messages menjadi instruksi pengguna menurut aturan v1. Header penagihan internal di awal teks sistem dikeluarkan saat pindah ke Chat |
| Konten | Teks, gambar HTTP atau HTTPS, gambar base64 dan dokumen PDF base64. Konversi hanya mengubah struktur JSON. Tidak ada unduhan media |
| Tool | Nama, skema objek, strict, pemilihan tool, paralelisme, ID, argumen objek, hasil dan media hasil. Hasil gagal ditandai `[tool_error]` pada Chat. ID ganda, respons yatim, respons hilang dan argumen JSON rusak menghasilkan kesalahan |
| Kontrol | Batas keluaran modern mendapat prioritas dan dibatasi kapasitas model Anthropic jika tersedia. Nilai bawaan 64.000. Temperature, top-p, top-k, stop, atribusi pengguna, effort dasar dan skema JSON dikonversi. Anggaran thinking manual tidak dipetakan lintas protokol |
| Respons | Satu pilihan JSON lengkap. Alasan selesai dikonversi menjadi selesai normal, batas panjang, pemanggilan tool, atau penolakan. Teks jawaban dipisah dari `reasoning_content` |
| Pemakaian | Token prompt Chat sudah mencakup pembacaan dan penulisan cache. Messages memisahkannya dari input baru. Rincian TTL 5 menit dan 1 jam termasuk dalam total pembuatan cache. Token reasoning termasuk keluaran. Nilai negatif, rincian tak konsisten dan bilangan di luar rentang aman ditolak |

## Batas dan perbedaan dari v1

- Respons Messages bertanda tangan membawa salinan blok asli di `message.reasoning_details` pada hasil Chat. Klien yang mengembalikan riwayat ke Messages harus mempertahankan bidang ini. Teks yang sudah berubah dan bertentangan dengan salinan blok ditolak. Data `redacted_thinking` tidak dijadikan teks. Konverter tidak membuat, mengganti, menguji keaslian atau membuka tanda tangan. Jika riwayat Messages bertanda tangan hendak dikirim ke upstream Chat, gunakan jalur native Messages untuk mempertahankan kontinuitas.
- Mode terjemahan menolak fitur yang tidak bisa diwakili secara aman, termasuk input audio, tool bawaan vendor, beberapa pilihan, objek SSE parsial dan format lain seperti Responses. Riwayat tool yang tidak lengkap gagal tanpa membuat balasan fiktif. Blok yang tidak dikenali tidak diganti dengan teks placeholder.
- Konverter ini tidak menambahkan cache otomatis atau instruksi sistem untuk memaksa JSON. Pemilihan model, validasi fitur per provider, penyesuaian effort terhadap kemampuan masing-masing model, dan pengukuran konsumsi asli tetap menjadi tugas executor. Pemindahan lintas format dapat mengubah batas antarblok teks dan posisi relatif tool, teks dan reasoning. Gunakan protokol asli bila urutan blok harus identik.

## Acuan dan pengujian

Acuan v1 mencakup [Chat ke Messages](../../open-sse/translator/request/openai-to-claude.js), [Messages ke Chat](../../open-sse/translator/request/claude-to-openai.js), [respons JSON](../../open-sse/handlers/chatCore/jsonCompletionOutcome.js), [penanganan balasan lengkap](../../open-sse/handlers/chatCore/nonStreamingHandler.js), [alasan selesai](../../open-sse/translator/concerns/finishReason.js) dan [penghitungan token](../../open-sse/translator/concerns/usage.js). Untuk hitungan cache, konverter mengikuti pemisahan yang diterapkan [jalur streaming v1](../../open-sse/translator/response/openai-to-claude.js) agar konversi bolak-balik tidak menghitung token dua kali.

Jalankan `cargo test --lib translate::` dari direktori `gateway`. Kasus uji memakai dokumen sintetis dan tidak memerlukan kredensial. Keberhasilan tes mengonfirmasi transformasi lokal yang dicakup, tanpa menyatakan kesetaraan penuh seluruh vendor.
