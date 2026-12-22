"""Run release probes against a disposable, local worker and loopback model."""
from contextlib import contextmanager
import http.client
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
TARGET = HERE.parent / 'target'
BINARY = TARGET / 'release/kitsune-router'
WORKER = TARGET / 'worker/custom-server.js'
BUN = shutil.which(os.environ.get('KITSUNE_BUN', 'bun'))
if not BUN or not BINARY.is_file() or not WORKER.is_file():
    sys.exit('Build gateway/target/worker and the Rust release binary, then put Bun on PATH.')

def reserve():
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        return probe.getsockname()[1]

@contextmanager
def run(command, port, cwd, env):
    p = subprocess.Popen(command, cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
    try:
        until = time.monotonic() + 75
        while time.monotonic() < until:
            if p.poll() is not None:
                raise RuntimeError('Test process failed to start')
            conn = http.client.HTTPConnection('127.0.0.1', port, timeout=2)
            try:
                conn.request('GET', '/api/init')
                if conn.getresponse().read() == b'Initialized':
                    break
            except (OSError, http.client.HTTPException):
                pass
            finally:
                conn.close()
            time.sleep(0.1)
        else:
            raise TimeoutError('Local test process was not ready')
        yield
    finally:
        if p.poll() is None:
            p.terminate()
        try:
            p.wait(timeout=35)
        except subprocess.TimeoutExpired:
            p.kill()
            p.wait()
            raise
        if p.returncode != 0:
            raise RuntimeError('Unclean test process shutdown')

with tempfile.TemporaryDirectory(prefix='kitsune-check-') as tmp:
    home = Path(tmp)
    worker_port = reserve()
    env = dict(PATH=os.defpath, HOME=tmp, TMPDIR=tmp, DATA_DIR=str(home/'data'),
               HOSTNAME='127.0.0.1', PORT=str(worker_port), NEXT_TELEMETRY_DISABLED='1',
               DISABLE_BACKGROUND_TOKEN_REFRESH='1', MODEL_CATALOG_SYNC='off',
               KITSUNE_ROUTER_MIGRATION='skip', REQUIRE_API_KEY='true', NO_PROXY='127.0.0.1')
    cmd = [BUN, '--no-env-file', '--preload', './cli/hooks/containerEntrypoint.js', WORKER]
    with run(cmd, worker_port, WORKER.parent, env):
        port = reserve()
        cmd = [BINARY, 'serve', '--listen', f'127.0.0.1:{port}', '--backend', f'127.0.0.1:{worker_port}']
        with run(cmd, port, home, env):
            subprocess.run([sys.executable, HERE/'compare_worker.py', '--worker', str(worker_port),
                            '--gateway', str(port)], check=True)
subprocess.run([sys.executable, HERE/'inference_smoke.py', '--worker', WORKER,
                '--binary', BINARY, '--bun', BUN], check=True)
