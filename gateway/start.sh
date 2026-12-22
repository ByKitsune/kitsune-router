#!/bin/sh
set -eu
umask 077
dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
bin="$dir/target/release/kitsune-router"
worker="$dir/target/worker/custom-server.js"
if [ ! -x "$bin" ]; then
    echo "Build the Rust binary first. See gateway/README.md." >&2
    exit 1
fi
if [ "$#" -gt 0 ]; then
    exec "$bin" "$@"
fi
if [ ! -f "$worker" ]; then
    echo "Build the worker with python3 gateway/tools/build_worker.py." >&2
    exit 1
fi
: "${DATA_DIR:=${XDG_DATA_HOME:-$HOME/.local/share}/kitsune-router-rust-alpha}"
export DATA_DIR
mkdir -p -- "$DATA_DIR"
exec "$bin" serve --worker "$worker"
