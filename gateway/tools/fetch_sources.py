"""Fetch public Git objects for the provider index. Never check out or run vendor code."""
from concurrent.futures import ThreadPoolExecutor
import argparse
import json
import os
from pathlib import Path
import re
import subprocess

manifest = Path(__file__).resolve().parents[1] / "research/sources.lock.json"
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("directory", type=Path, help="private directory for the provider source cache")
parser.add_argument("--check", action="store_true", help="only verify local pinned commits, without network")
args = parser.parse_args()
pins = json.loads(manifest.read_text())
base = args.directory.resolve()
if not args.check:
    base.mkdir(mode=0o700, parents=True, exist_ok=True)


def fetch(pin):
    name, commit = pin["repo"], pin["commit"]
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]*/[A-Za-z0-9][A-Za-z0-9_.-]*", name):
        raise ValueError(name)
    if not re.fullmatch(r"[a-f0-9]{40}", commit):
        raise ValueError(name)
    repo = base / name.replace("/", "--")
    if repo.is_symlink():
        raise RuntimeError(f"Unexpected symlink at {repo}")
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}
    git = ["git", "--no-lazy-fetch", "-C", str(repo)]

    def verify():
        return subprocess.run(git + ["cat-file", "-e", commit+"^{commit}"],
                              env=env, stderr=subprocess.DEVNULL).returncode == 0

    if (repo / ".git").is_dir() and verify():
        return
    if args.check or repo.exists():
        raise RuntimeError(f"Missing commit for {name}. Use an empty directory for a fresh fetch.")
    url = "https://github.com/" + name + ".git"
    subprocess.run(["git", "init", "-q", str(repo)], env=env, check=True)
    subprocess.run(git + ["fetch", "-q", "--depth=1", "--no-tags", "--filter=blob:limit=256k",
                          url, commit + ":refs/heads/research-pin"], check=True, env=env)
    if not verify():
        raise RuntimeError(f"Missing commit for {name}")


with ThreadPoolExecutor(max_workers=4) as pool:
    list(pool.map(fetch, pins))
print("Verified", len(pins), "public Git commits")
