"""Compare an EMPTY, isolated v1 worker with the Rust gateway pointing at it.
No authentication, real models, mutations, OAuth flows or redirects.
Run only on fresh local test data with v1 API key protection enabled.
"""
import argparse, http.client, json, sys
from pathlib import Path

def call(port,method,path):
    client=http.client.HTTPConnection('127.0.0.1',port,timeout=30)
    try:
        client.request(method,path,b'{' if method=='POST' else None,
            {'Content-Type':'application/json','Host':f'127.0.0.1:{args.gateway}'})
        r=client.getresponse()
        b=r.read()
        ct=r.getheader('content-type','').split(';')[0]
        obj=json.loads(b) if b and 'json' in ct else b
        headers={h:r.getheader(h) for h in ['location','access-control-allow-methods','access-control-allow-headers','access-control-allow-origin']}
        return (r.status,ct,headers,normalized(obj))
    finally:
        client.close()

def normalized(v):
    if isinstance(v,list):return list(map(normalized,v))
    if isinstance(v,dict):
        return {k:normalized(val) for k,val in v.items() if k not in {
          'uptimeSeconds','timestamp','databaseMs','created','request_id','upstream_request_id','requestId','modified_at'}}
    return v

parser=argparse.ArgumentParser()
parser.add_argument('--worker',type=int,required=True)
parser.add_argument('--gateway',type=int,required=True)
args=parser.parse_args()
cases=[('GET',p) for p in ['/api/init','/api/health','/api/auth/status','/dashboard','/api/tags','/v1','/v1/models','/api/v1/models?kind=embedding','/v1/v1/models?kind=tts','/v1/models/info','/v1beta/models','/api/providers','/api/combos','/api/keys','/api/settings','/api/usage/stats','/api/usage/keys','/api/usage/stats?keyId=fixture','/api/oauth/antigravity/risk-status','/api/oauth/gemini-cli/risk-status']]
paths=json.loads((Path(__file__).resolve().parents[1]/'catalog/routes.json').read_text())['routes']
cases += [('OPTIONS',r['path'][4:].replace('[...model]','lab/m').replace('[...path]','sample:generateContent').replace('[id]','sample')) for r in paths if r['path'].startswith('/api/v1') and 'OPTIONS' in r['methods']]
cases += [('POST',p) for p in ['/v1/chat/completions','/v1/messages','/v1/messages/count_tokens','/v1/responses','/responses','/codex/responses','/v1/responses/compact','/v1/embeddings','/v1/images/generations','/v1/audio/speech','/v1/api/chat','/v1/videos/generations','/v1/search','/v1/web/fetch','/v1beta/models/example:generateContent']]
bad=0
for method,path in cases:
    a=call(args.worker,method,path)
    b=call(args.gateway,method,path)
    changed=[k for k,x,y in zip(['status','content-type','redirect/CORS','body'],a,b) if x!=y]
    ok=not changed and a[0]<500 and (method!='POST' or a[0] in (400,401,403,404,405,415,422))
    bad+=int(not ok)
    print('ok' if ok else 'FAIL',method,path,a[0],b[0],','.join(changed),flush=True)
print(len(cases)-bad,'/',len(cases),'matching')
sys.exit(int(bool(bad)))
