"""Render coverage from the checked-in route inventory and Rust offline request checks."""
import json
from pathlib import Path
from collections import Counter
from urllib.parse import quote
root=Path(__file__).resolve().parents[1]
out=root/'research'
routes=json.loads((root/'catalog/routes.json').read_text())['routes']
native=json.loads((out/'native.json').read_text())
sources=json.loads((out/'providers.json').read_text())
assert set(x['provider'] for x in native)==set(k for k,p in sources.items() if p['registered'])
post={
'chat/completions':'Chat Completions', 'messages':'Messages','messages/count_tokens':'estimasi UTF-16',
'responses':'Responses','responses/compact':'compact', 'api/chat':'Ollama',
'embeddings':'embedding kompatibel OpenAI','audio/speech':'TTS kompatibel OpenAI',
'audio/transcriptions':'STT multipart kompatibel OpenAI','images/generations':'gambar kompatibel OpenAI',
'videos/generations':'URL video eksplisit','search':'URL pencarian eksplisit','web/fetch':'URL fetch eksplisit'
}
def module(path,method):
    if method=='OPTIONS':return 'CORS'
    if method=='GET' and path in ('/api/init','/api/health','/api/tags','/api/v1','/api/v1/models','/api/v1/models/info','/api/v1/models/[...model]','/api/v1beta/models','/api/v1beta/models/[...path]'):return 'lokal'
    if method=='POST':
        if path=='/api/v1beta/models/[...path]':return 'Gemini generateContent dan streamGenerateContent'
        if path.startswith('/api/v1/'):return post.get(path[8:],'worker')
    return 'worker'
rows=[]
counts=Counter()
for route in routes:
    path=route['path']
    for method in route['methods']:
        m=module(path,method)
        counts[m if m in ('CORS','lokal','worker') else 'inference']+=1
        rows.append(f"| {method} | [{path}](../../src/app/{quote(path[1:])}/route.js) | {m} |")
total=sum(counts.values())
assert total==261 and len(routes)==164
head=['# Matriks endpoint','',
    f"Dari {total} operasi yang diekspor pada {len(routes)} jalur, mode mandiri memiliki {counts['lokal']} penangan GET lokal, {counts['inference']} penangan POST dengan cakupan terbatas dan {counts['CORS']} preflight OPTIONS. Sebanyak {counts['worker']} operasi lain mengandalkan worker.",
    '', 'Pada mode kompatibilitas semua permintaan diteruskan ke v1. Uji penerusan memeriksa jalur, metode, query dan badan dengan worker simulasi. Uji ini tidak membuktikan kesetaraan perilaku tiap handler. Kolom terakhir menyebut implementasi yang ada di mode mandiri. Cakupan autentikasi, model, format, telemetry, header dan error masih dapat berbeda. API dashboard, aset dan halaman Next di luar direktori API juga melewati worker.',
    '', 'Alias seperti /v1, /v1/v1, /responses dan /codex dilacak oleh [normalisasi](../src/paths.rs). Urutan pemilihan mendahulukan segmen tetap sebelum parameter dan wildcard.',
    '','| HTTP | Source v1 | Mode Rust mandiri |','|---|---|---|']
(out/'endpoints.md').write_text('\n'.join(head+rows)+'\n')
data=[]
active=0
for p in sorted(native,key=lambda row:row['provider']):
    name=p['provider']
    sample=p['builtRequests']
    active+=int(bool(sample))
    descriptions=', '.join(x['input'] if x['input']==x['transport'] else x['input']+' → '+x['transport'] for x in sample)
    if name in ("antigravity", "gemini-cli"):
        descriptions = "[worker dengan persetujuan risiko](google.md)"
    refs=sources[name]['external']
    data.append(f"| [{name}](../../open-sse/providers/registry/{name}.js) | {p['auth']} | {descriptions or 'worker'} | {len(refs)} |")
(out/'transports.md').write_text('\n'.join(['# Pemeriksaan transport tanpa jaringan','',
    f"Untuk {active} dari {len(native)} provider, Rust dapat membentuk sedikitnya satu permintaan contoh dari deklarasi katalog dan kunci dummy. {len(native)-active} provider lain belum memiliki contoh native. Kedua preset OAuth Google Code Assist tersedia melalui worker setelah persetujuan risiko. Sebuah konfigurasi URL kustom tidak dihitung sebagai dukungan preset.",
    '',
    'Pemeriksaan ini mencakup pemilihan transport, pembuatan URL, header dan struktur awal request. Tidak ada permintaan yang dikirim. Penilaian belum mencakup akses akun, dukungan semua model, status layanan, negosiasi fitur, isi multipart atau respons. Contoh model di [native.json](native.json) dapat berupa placeholder. Panah menunjukkan kebutuhan konversi. Bukti eksternal berasal dari [indeks sumber](providers.md).',
    '', '| Provider | Auth v1 | Permintaan contoh yang dapat dibentuk | Referensi luar |','|---|---|---|---|']+data)+'\n')
print('Operations',dict(counts),'Presets with sample request',active)
