"""Build the v1 standalone bundle from local sources in a clean directory."""
from pathlib import Path
from tempfile import TemporaryDirectory
import argparse, os, shutil, subprocess, sys

root=Path(__file__).resolve().parents[2]
cli=argparse.ArgumentParser()
cli.add_argument('--output',type=Path,default=root/'gateway/target/worker')
out=cli.parse_args().output.resolve()
if out.exists():
    sys.exit("Choose a new --output directory. Existing worker was left untouched.")
bun=shutil.which("bun")
if not bun:sys.exit("Bun is required to build the compatibility worker")
with TemporaryDirectory(prefix='kitsune-worker-') as tmp:
    work=Path(tmp)/'source'
    work.mkdir(mode=0o700)
    ignore=shutil.ignore_patterns('.env*','.next','.git','node_modules','*.sqlite*','.DS_Store','secrets.*','app-build')
    for d in ('branding','cli','docs','i18n','images','open-sse','public','scripts','src','skills'):
        shutil.copytree(root/d,work/d,ignore=ignore,symlinks=True)
    for f in ('package.json','package-lock.json','jsconfig.json','next.config.mjs','postcss.config.mjs','custom-server.js','shutdown-lifecycle.cjs','LICENSE','README.md','CHANGELOG.md'):
        shutil.copyfile(root/f,work/f)
    home=Path(tmp)/'home'
    home.mkdir(mode=0o700)
    env=dict(PATH=os.environ['PATH'], HOME=str(home), DATA_DIR=str(home/'state'),
             NEXT_TELEMETRY_DISABLED='1',KITSUNE_ROUTER_MIGRATION='skip',
             DISABLE_BACKGROUND_TOKEN_REFRESH='1',KITSUNE_CONTAINER_BUILD='1',
             MODEL_CATALOG_SYNC='off', RUN_LIVE_TESTS='0')
    for name in ('HTTPS_PROXY','HTTP_PROXY','NO_PROXY','SSL_CERT_FILE','BUN_INSTALL_CACHE_DIR'):
        if name in os.environ:env[name]=os.environ[name]
    for args in [['install','--frozen-lockfile','--ignore-scripts'],['run','build']]:
        subprocess.run([bun,*args],cwd=work,env=env,check=True)
    bundle=work/'.next/standalone'
    for f in ('custom-server.js','server.js','cli/hooks/containerEntrypoint.js','.next/BUILD_ID'):
        if not (bundle/f).is_file():sys.exit('Missing '+f)
    shutil.copytree(bundle,out,symlinks=True)
    print(out/'custom-server.js')
