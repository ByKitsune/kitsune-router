#!/usr/bin/env python3
"""Local Rust -> Bun v1 worker -> OpenAI-compatible HTTP smoke test.

Run after building the binary and standalone worker. All keys and application
state are ephemeral. No pre-existing DATA_DIR or API credentials are inherited.
"""

import argparse
import base64
import hashlib
import contextlib
import http.client
import json
import os
from pathlib import Path
import secrets
import shutil
import signal
import socket
import sqlite3
import subprocess
import tempfile
import threading
import time
from urllib.parse import parse_qs, urlsplit
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


ROOT = Path(__file__).resolve().parents[1]
HOST = "127.0.0.1"
NODE = "openai-compatible-chat-smoke"
PREFIX = "fixture-kitsune"
MODEL = "echo-smoke"
PROMPT = "abcd1234"
USAGE = {"prompt_tokens": 7, "completion_tokens": 2, "total_tokens": 9}


def check(ok, message):
    if not ok:
        raise RuntimeError(message)


def seed(home, port, api_key, upstream_key):
    data = home / "state"
    folder = data / "db"
    folder.mkdir(parents=True, mode=0o700)
    database = folder / "data.sqlite"
    database.touch(mode=0o600, exist_ok=False)
    stamp = "2025-01-01T00:00:00.000Z"
    config = {"prefix": PREFIX, "apiType": "chat",
              "baseUrl": f"http://{HOST}:{port}/fixture/v1"}
    account = {"apiKey": upstream_key, "testStatus": "active",
               "providerSpecificData": {**config, "enabledModels": [MODEL]}}
    with contextlib.closing(sqlite3.connect(database)) as db, db:
        db.executescript((ROOT / "catalog/schema.sql").read_text())
        db.execute("INSERT INTO settings VALUES(1, ?)", (json.dumps({
            "requireApiKey": True, "quotaAwareSelection": False,
            "requireLogin": True, "cloudEnabled": False,
        }),))
        db.execute("INSERT INTO apiKeys(id,key,isActive,createdAt) VALUES('fixture',?,1,?)",
                   (api_key, stamp))
        db.execute("INSERT INTO providerNodes VALUES(?, 'openai-compatible','Mock',?,?,?)",
                   (NODE, json.dumps(config), stamp, stamp))
        db.execute("""INSERT INTO providerConnections
            (id, provider, authType, priority, isActive, name, data, createdAt, updatedAt)
            VALUES('fixture-account',?,'apikey',1,1,'Mock',?,?,?)""",
                   (NODE, json.dumps(account), stamp, stamp))
        db.execute("INSERT INTO kv VALUES('disabledModels',?,?)", (NODE, '["disabled"]'))
    return data, database


def mock_handler(upstream_key, calls):
    class Mock(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            self.connection.settimeout(5)
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length < 65536:
                return self.send_error(400)
            body = json.loads(self.rfile.read(length))
            streaming = body.get("stream") is True
            calls.append(streaming)
            if (self.path != "/fixture/v1/chat/completions"
                    or self.headers.get("Authorization") != f"Bearer {upstream_key}"
                    or self.headers.get("x-api-key") or self.headers.get("cookie")
                    or body.get("model") != MODEL
                    or body["messages"][-1].get("content") != PROMPT):
                return self.send_error(400)
            common = {"id": "chatcmpl-smoke", "created": 1735689600, "model": MODEL}
            pieces = []
            if streaming:
                mime = "text/event-stream"
                for delta, finish in [({"role": "assistant", "content": "ok"}, None),
                                      ({"content": " 🦊"}, None), ({}, "stop")]:
                    pieces.append({"choices": [{"index": 0, "delta": delta, "finish_reason": finish}]})
                pieces.append({"choices": [], "usage": USAGE})
                frames = [json.dumps({**common, "object": "chat.completion.chunk", **part},
                                     ensure_ascii=False) for part in pieces]
                payload = "".join(f"data: {s}\n\n" for s in frames + ["[DONE]"]).encode()
            else:
                mime = "application/json"
                choice = {"index": 0, "message": {"role": "assistant", "content": "ok 🦊"},
                          "finish_reason": "stop"}
                payload = json.dumps({**common, "object": "chat.completion",
                                      "choices": [choice], "usage": USAGE}).encode()
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            for i in range(0, len(payload), 13):
                self.wfile.write(payload[i:i+13])
                self.wfile.flush()

    return Mock


def request(port, path, body=None, key=None, timeout=30):
    headers = {"Content-Type": "application/json"}
    if key:
        headers["Authorization"] = f"Bearer {key}"
    with contextlib.closing(http.client.HTTPConnection(HOST, port, timeout=timeout)) as client:
        client.request("POST" if body else "GET", path, json.dumps(body) if body else None, headers)
        response = client.getresponse()
        return response.status, response.getheader("content-type", ""), response.read(1 << 20)


@contextlib.contextmanager
def gateway(args, home, data, native=None, *, accepted=None):
    with socket.socket() as probe:
        probe.bind((HOST, 0))
        port = probe.getsockname()[1]
    env = {"PATH": os.defpath, "HOME": str(home), "DATA_DIR": str(data),
           "TMPDIR": str(home), "MODEL_CATALOG_SYNC": "off", "NEXT_TELEMETRY_DISABLED": "1",
           "REQUIRE_API_KEY": "true", "DISABLE_BACKGROUND_TOKEN_REFRESH": "1",
           "NODE_ENV": "production", "NO_PROXY": HOST + ",localhost"}
    if accepted:
        env["KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED"] = accepted
    cmd = [args.binary.resolve(strict=True), "serve", "--listen", f"{HOST}:{port}",
           "--worker", args.worker.resolve(strict=True), "--bun", args.bun]
    if native:
        secret, upstream, url=native
        env.update(KITSUNE_GATEWAY_KEY=secret, FIXTURE_KEY=upstream)
        cfg=home/"native.json"
        cfg.write_text(json.dumps({"connections":[{"id":"fixture-account", "provider":NODE,
            "prefix":PREFIX,"url":url,"format":"openai","key_env":"FIXTURE_KEY"}],
            "disabledModels":{NODE:["disabled"]}}))
        cmd=cmd[:4]+["--native",cfg,"--usage-db",home/"usage.sqlite"]
    proc = subprocess.Popen(cmd, cwd=home, env=env, start_new_session=True,
                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            check(proc.poll() is None, "gateway/worker stopped unexpectedly")
            try:
                if request(port, "/api/init", timeout=1)[0] == 200:
                    break
            except (OSError, http.client.HTTPException):
                pass
            time.sleep(0.15)
        else:
            raise RuntimeError("worker startup timed out")
        yield port
    finally:
        if proc.poll() is None:
            proc.terminate()
        try:
            proc.wait(timeout=40)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()
            raise
        # If the gateway itself failed before reaping Bun, retire its private group.
        with contextlib.suppress(ProcessLookupError):
            os.killpg(proc.pid, signal.SIGTERM)
        check(proc.returncode == 0, "unclean gateway shutdown")


def verify(port, key, calls):
    chat = "/v1/chat/completions"
    body = {"model": f"{PREFIX}/{MODEL}", "messages": [{"role": "user", "content": PROMPT}]}
    check(request(port, chat, body)[0] == 401, "anonymous request accepted")
    check(request(port, chat, body, "invalid")[0] == 401, "invalid key accepted")
    status, _, result = request(port, "/v1/messages/count_tokens", body, key)
    check(status == 200 and json.loads(result) == {"input_tokens": 2}, "incorrect token estimate")
    denied = {**body, "model": f"{PREFIX}/disabled"}
    status, _, _ = request(port, chat, denied, key)
    check(status == 403 and not calls, f"disabled-model gate returned {status} or contacted mock")
    print("ok anonymous 401, invalid key 401, count_tokens 2, disabled 403, zero upstream calls")
    status, mime, result = request(port, chat, {**body, "stream": False}, key)
    check(status == 200 and "application/json" in mime, f"chat failed with {status}, calls={calls}")
    reply = json.loads(result)
    check(reply["choices"][0]["message"]["content"] == "ok 🦊", "wrong non-stream content")
    check(reply["usage"]["total_tokens"] == 9, "incorrect usage")
    print("ok authenticated chat 200 with UTF-8 and usage")
    status, mime, result = request(port, chat, {**body, "stream": True,
                                                "stream_options": {"include_usage": True}}, key)
    check(status == 200 and "text/event-stream" in mime, f"stream failed with {status}")
    frames = [line[5:].strip() for line in result.decode().splitlines() if line.startswith("data:")]
    check(frames and frames[-1] == "[DONE]" and frames.count("[DONE]") == 1, "missing SSE terminal")
    chunks = [json.loads(line) for line in frames[:-1]]
    outputs = [c for chunk in chunks for c in chunk.get("choices", [])]
    check("".join(c["delta"].get("content") or "" for c in outputs) == "ok 🦊", "wrong SSE content")
    check(any(c.get("finish_reason") == "stop" for c in outputs), "missing stop reason")
    check(any((c.get("usage") or {}).get("total_tokens") == 9 for c in chunks), "missing final usage")
    check(len(calls) == 2 and calls[-1], "duplicate or missing upstream calls")
    print("ok authenticated SSE 200 with UTF-8, stop, usage and one [DONE]")


def operator_policy(args):
    # Disposable HTTP-only loopback fixture. Generate a URL locally without opening it or exchanging a code.
    with tempfile.TemporaryDirectory(prefix="kitsune-control-") as tmp:
        home = Path(tmp)
        key = "sk-test-" + secrets.token_hex(16)
        data, db = seed(home, 1, key, "mock-key")
        with contextlib.closing(sqlite3.connect(db)) as conn, conn:
            conn.execute("UPDATE settings SET data=json_set(data, '$.requireLogin',json('false'))")
        with gateway(args, home, data, accepted="gemini-cli") as port:
            for provider, enabled in [("gemini-cli", True), ("antigravity", False)]:
                status, _, result = request(port, f"/api/oauth/{provider}/risk-status")
                check(status == 200 and json.loads(result) == {"provider":provider, "enabled":enabled},
                      f"wrong operator status {provider}: {status}")
                path = f"/api/oauth/{provider}/authorize?redirect_uri=http://localhost:{port}/callback"
                status, _, result = request(port, path)
                check(status == (200 if enabled else 403), f"wrong sign-in gate {provider}: {status}")
                if enabled:
                    login = json.loads(result)
                    query = parse_qs(urlsplit(login["authUrl"]).query)
                    digest = hashlib.sha256(login["codeVerifier"].encode()).digest()
                    challenge = base64.urlsafe_b64encode(digest).decode().rstrip("=")
                    check(query["code_challenge_method"] == ["S256"]
                          and query["code_challenge"] == [challenge]
                          and query["state"] == [login["state"]]
                          and query["redirect_uri"] == [f"http://localhost:{port}/callback"],
                          "mismatched sign-in parameters")
            status, _, result = request(port, "/api/usage/keys?period=all&keyId=fixture")
            check(status == 200 and key.encode() not in result, f"key report failed: {status}")
            rows = json.loads(result)["keys"]
            check(len(rows) == 1 and rows[0]["keyId"] == "fixture" and rows[0]["requests"] == 0,
                  "missing unused key")
            status, _, _ = request(port, "/api/usage/stats?period=all&keyId=unknown")
            check(status == 404, f"unknown usage key resolved: {status}")
            print("ok per-provider Google setting and scoped dashboard key reports")
            if os.environ.get("KITSUNE_CHECK_GOOGLE_UI") == "1":
                subprocess.run(["node", ROOT / "tools/google_ui.mjs", str(port)], check=True, timeout=180)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, default=ROOT / "target/debug/kitsune-router")
    parser.add_argument("--worker", type=Path, default=ROOT.parent / ".next/standalone/custom-server.js")
    parser.add_argument("--bun", default="bun")
    args = parser.parse_args()
    args.bun = shutil.which(args.bun)
    check(args.bun and os.path.isabs(args.bun), "Bun missing, supply --bun /absolute/path/to/bun")
    check(not list(args.worker.resolve().parent.glob(".env*")), "use an isolated build without .env files")
    operator_policy(args)
    key = "sk-test-" + secrets.token_hex(16)
    upstream = "sk-mock-" + secrets.token_hex(16)
    calls = []
    with tempfile.TemporaryDirectory(prefix="kitsune-smoke-") as tmp, \
            ThreadingHTTPServer((HOST, 0), mock_handler(upstream, calls)) as server:
        home = Path(tmp).resolve()
        data, db = seed(home, server.server_port, key, upstream)
        # Old app state must not grant operator consent to a new Rust process.
        (data / ".env").write_text("KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED=antigravity,gemini-cli\n")
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            print("Rust + v1 worker")
            with gateway(args, home, data) as port:
                # No OAuth data, even synthetic, is seeded for these checks.
                for path, body in [
                        ("/v1/chat/completions", {"model": "ag/gemini-3.8-flash", "messages": [{"role":"user","content":"test"}]}),
                        ("/v1/chat/completions", {"model": "gc/gemini-3.8-flash", "messages": [{"role":"user","content":"test"}]}),
                        ("/v1/images/generations", {"model":"ag/gemini-3.1-flash-image", "prompt":"test"}),
                        ("/v1/search", {"model":"ag/search", "query":"test"})]:
                    status, _, result = request(port, path, body, key)
                    check(status == 403 and json.loads(result)["error"]["code"] == "official_agent_required"
                          and not calls, f"expected official agent policy for {path}, got {status}")
                print("ok Google default policy, 4 terminal rejections despite an imported .env")
                verify(port, key, calls)
            calls.clear()
            print("Rust standalone")
            url=f"http://{HOST}:{server.server_port}/fixture/v1/chat/completions"
            with gateway(args,home,data,(key,upstream,url)) as port:
                verify(port,key,calls)
                status,_,_=request(port,"/v1beta/models/gemini-3.1-flash-tts-preview:generateContent",{"contents":[]},key)
                check(status==410 and len(calls)==2, "retirement gate must not send upstream")
                print("ok retired Gemini voice 410")
        finally:
            server.shutdown()
            thread.join()
        with contextlib.closing(sqlite3.connect((home/'usage.sqlite').as_uri() + "?mode=ro", uri=True)) as conn:
            rows=conn.execute("SELECT promptTokens,completionTokens FROM usageHistory").fetchall()
            check(rows==[(7,2),(7,2)],f"native usage mismatch {rows}")
            check(conn.execute("SELECT count(*) FROM usageOutbox").fetchone()[0]==0, "pending native usage")
            print("ok native accounting, 2 usageHistory rows, 0 pending")
        with contextlib.closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
            rows = conn.execute("""SELECT promptTokens, completionTokens FROM usageHistory
                WHERE provider=? AND model=? AND connectionId='fixture-account'""", (NODE, MODEL)).fetchall()
            check(rows == [(7, 2), (7, 2)], f"unexpected projected token counts {rows}")
            check(conn.execute("SELECT count(*) FROM usageOutbox").fetchone()[0] == 0, "pending usage")
        print("ok shutdown and accounting, 2 usageHistory rows, 0 pending")


if __name__ == "__main__":
    main()
