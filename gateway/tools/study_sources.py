"""Index protocol fields in pinned Git objects. Do not execute any external code."""
from concurrent.futures import ThreadPoolExecutor
import json, re, subprocess as sp, sys
from pathlib import Path
from urllib.parse import quote

root=Path(__file__).resolve().parents[1]
repos=Path(sys.argv[1])
target=root/'research'
spec=json.loads((target/'sources.lock.json').read_text())
catalog={p['id']:p for p in json.loads((root/'catalog/providers.json').read_text())['providers']}
tokens={
'transport':r'/chat/completions|/v1/messages|/responses|/embeddings|/v1beta/models|streamGenerateContent|generateContent|/api/chat|/api/generate|/audio/speech|/text-to-speech|/images/generations|/rerank|/transcriptions|/search|/extract|/scrape|/v1/listen|/tts|/predict|/web_search|/v1/speak|/v1/chat|/prompt|/invoke|/synthesize|/completions|/generate|/v1/responses',
'auth':r'api_key|apiKey|authorization|bearer|x-api-key|x-goog-api-key|api-key|access_token|authHeader|secret_access_key|xi-api-key|x-subscription-token|anthropic-version|anthropic-beta|x-request-id|token_type|credentials|subscription-key|authScheme|env|openai-compatible|SpeechSynthesisUtterance|SpeechSynthesisVoice',
'input':r'messages|contents|prompt|response_format|tools|tool_choice|tool_calls|input_audio|audio_url|input|instructions|max_tokens|max_output_tokens|reasoning_effort|temperature|voice_id|text|query|image_url|dimensions|file|instances|synthesis_input',
'stream':r'text/event-stream|stream_options|streaming|stream|server_sent_events|iter_lines|\[DONE\]|message_start|content_block_delta|message_stop|functionCall|response\.completed|response\.failed|response\.output_text\.delta|response\.incomplete|generate_content_stream|application/x-ndjson|eventsource|websocket|delta|is_final|finish_reason|finishReason|output_audio|done_reason|audio_content|audioContent|task_id|poll_url|readableStream',
'opaque':r'thoughtSignature|thought_signature|signature_delta|encrypted_content|reasoning_content|reasoning_details|redacted_thinking|signature|thinking|encryptedContent|function_call_output|tool_use_id|tool_call_id|response_id|previous_response_id',
'accounting':r'usageMetadata|usage_metadata|usage|input_tokens|output_tokens|prompt_tokens|completion_tokens|eval_count|prompt_eval_count|token_count|totalTokenCount|billable_units|cache_read_input_tokens|cache_creation_input_tokens|retry-after|status_code|rate_limit_error|429|too_many_requests|rateLimitError|error_code'
}
rx=re.compile('|'.join('(?P<'+k+'>'+r'(?<![\w])(?:'+v+r')(?![\w]))' for k,v in tokens.items()),re.I)

def fields(b):
    result={}
    if not b or b'\0' in b:return result
    for i,line in enumerate(b.decode('utf-8','replace').splitlines(),1):
        if len(line)>2000:continue
        for m in rx.finditer(line):
            result.setdefault(m.lastgroup,{}).setdefault(m.group(),i)
    return result

def repo_scan(s):
    name,sha=s['repo'],s['commit']
    git=['git','--no-lazy-fetch','-C',str(repos/name.replace('/','--'))]
    ls=sp.check_output(git+['ls-tree','-r',sha],text=True).splitlines()
    files={}
    for line in ls:
        meta,path=line.split('\t',1)
        if not meta.startswith('100') or not re.search(r'\.(py|tsx?|jsx?|rs|go|java|kt|md|mdx|rb|ya?ml|proto|ipynb|cs|mjs|php|cjs|vue|cpp|sh|rst|swift|bs|toml)$',path,re.I):continue
        if re.search(r'(^|/)(fixtures?|vendor|node_modules|tests?|__tests__|mocks?|snapshots?|dist|build|changelogs?)(/|$)|(_test|\.test|\.spec|\.min)\.|(LICENSE|CHANGELOG|SECURITY|lock\.yaml)',path,re.I):continue
        files[path]=meta.split()[-1]
    proc=sp.Popen(git+['cat-file','--batch'],stdin=sp.PIPE,stdout=sp.PIPE)
    cache={}
    def read(f):
        if f in cache:return cache[f]
        proc.stdin.write((files[f]+'\n').encode());proc.stdin.flush()
        hdr=proc.stdout.readline().split()
        if hdr[-1]==b'missing':cache[f]=None;return None
        data=proc.stdout.read(int(hdr[-1]));proc.stdout.read(1)
        cache[f]=fields(data)
        return cache[f]
    entries=[]
    for pid,pattern in s['match'].items():
        filt=re.compile(pattern,re.I)
        def weight(f):
            p=f.lower()
            return 16*bool(re.search(r'client|transform|chat|completions|message|responses|generative|generate_content|embedding|speech|transcrib|audio|stream|api[./_]|search|tts|inference|protocol|provider|llm|create|request',p))+10*bool(re.search(r'client\.|chat\.|stream\.|responses\.|messages\.|types\.|completions\.|transformation\.|search\.|api\.|README\.md$',p,re.I))-2*p.count('/')-3*('example' in p)-7*('docs/' in p)
        paths=sorted([p for p in files if filt.search(p)],key=lambda f:(-weight(f),f))[:55]
        ranked=[]
        for p in paths:
            m=read(p)
            if m:ranked.append((p,m))
        if not ranked:continue
        evidence=[]
        seen=set()
        while ranked and len(evidence)<5:
            def rank(item):
                p,ms=item
                return weight(p)*.1+sum(dict(transport=10,auth=3,input=1,stream=4,opaque=6,accounting=3)[k] for k,v in ms.items() for name in v if name.lower() not in seen)
            best=max(ranked,key=rank);ranked.remove(best)
            p,ms=best
            facts={k:{n:i for n,i in v.items() if n.lower() not in seen} for k,v in ms.items()}
            facts={k:v for k,v in facts.items() if v}
            if not facts:continue
            seen.update(n.lower() for v in facts.values() for n in v)
            evidence.append({'file':p,'url':f'https://github.com/{name}/blob/{sha}/{quote(p)}','fields':facts})
        entries.append((pid,{'repo':name,'commit':sha,'type':s['type'],'files_scanned':sum(cache[p] is not None for p in paths),'evidence':evidence}))
    proc.stdin.close()
    assert proc.wait()==0
    return entries

all_refs={}
with ThreadPoolExecutor(max_workers=4) as pool:
    for result in pool.map(repo_scan,spec):
        for pid,ref in result:all_refs.setdefault(pid,[]).append(ref)
doc=['# Indeks kontrak provider','',
    'Setiap baris merujuk ke branch Rust yang berangkat dari commit d22352d. Kolom eksternal berisi hasil pemindaian statis pada commit publik yang dikunci di [sources.lock.json](sources.lock.json). Angka di samping nama protokol menunjukkan jumlah model dalam katalog. Definisi yang tidak didaftarkan tetap dipisahkan.',
    '',
    'Buka [providers.json](providers.json) untuk lokasi baris per field, header, URL, model streaming, varian transport, dan adapter media. Bukti eksternal menunjukkan adanya suatu simbol di berkas. Simbol yang sama dapat memiliki semantik berbeda. SDK, contoh, proyek terkait dan adapter pihak ketiga tidak membuktikan perilaku server, dukungan paket langganan, izin penggunaan atau kesetaraan versi. Istilah signature dapat pula merujuk ke tanda tangan metode. Baca [catatan SDK](sdk.md) untuk pemeriksaan manual. OAuth untuk dua profil Code Assist memerlukan persetujuan risiko pada worker. Lihat [batas penggunaan Google](google.md).',
    '',
    '| Provider | Protokol awal · model | Auth | Layanan | Bukti eksternal terpilih |','|---|---|---|---|---|']
index={}
for pid in sorted(set(catalog)|{'trae','windsurf','devin-cli'}):
    p=catalog.get(pid,{})
    files=[f'open-sse/providers/registry/{pid}.js',f'open-sse/executors/{pid}.js']
    local={f:fields((root.parent/f).read_bytes()) for f in files if (root.parent/f).exists()}
    refs=all_refs.get(pid,[])
    item={'registered':pid in catalog,'internal':local,'external':refs}
    item.update({k:p[k] for k in ['auth','auth_modes','service_kinds','hidden','alias','transport','transports','executor_transports','media','models_url','validate_url','credential_fallback','usage','usage_apikey'] if k in p})
    index[pid]=item
    name='['+pid+'](../../'+files[0]+')'
    t=(p.get('transport')or{}).get('format','media')+' · '+str(len(p['models'])) if p else 'tidak terdaftar'
    links=[]
    for ref in refs:
        ev=ref['evidence'][0]
        row=min(min(v.values())for v in ev['fields'].values())
        links.append(f"[{ref['type']} · {ref['repo']}]({ev['url']}#L{row})")
    doc.append('| '+' | '.join([name,t,', '.join(p.get('auth_modes',[])),', '.join(p.get('service_kinds',[])),'<br>'.join(links)or 'Tanpa repositori eksternal terpetakan'])+' |')
(target/'providers.json').write_text(json.dumps(index,indent=2,ensure_ascii=False)+'\n')
(target/'providers.md').write_text('\n'.join(doc)+'\n')
print('registered',len(catalog),'linked',sum(bool(index[p]['external']) for p in catalog),'repos',len({r['repo']for p in index.values()for r in p['external']}))
print('internal only:',*[pid for pid in catalog if not index[pid]['external']])
