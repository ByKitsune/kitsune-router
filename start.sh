#!/usr/bin/env bash
set -euo pipefail

# Build locally without tagging or publishing a release. Build before stopping
# the running gateway so a failed build leaves the existing service untouched.
PROJECT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
IMAGE="${KITSUNE_ROUTER_IMAGE:-ghcr.io/bykitsune/kitsune-router:local}"
CONTAINER="${KITSUNE_ROUTER_CONTAINER:-kitsune-router}"
DATA_VOLUME="${KITSUNE_ROUTER_DATA_VOLUME:-kitsune-router-data}"
PORT="${KITSUNE_ROUTER_PORT:-20128}"
BIND_ADDRESS="${KITSUNE_ROUTER_BIND_ADDRESS:-127.0.0.1}"
ENV_FILE="${KITSUNE_ROUTER_ENV_FILE:-$PROJECT_DIR/.env}"
CREATE_ARGS=(create --name "$CONTAINER" -p "$BIND_ADDRESS:$PORT:20128")
CONTAINER_DATA_DIR=/app/data
CONTAINER_SHUTDOWN_DEADLINE_MS=

# Match the server's default and round a custom millisecond deadline up to
# whole seconds. Keep five seconds for the process to exit before Docker kills it.
stop_timeout_seconds() {
  local deadline=$1 existing=${2:-null} timeout
  timeout=$(printf '%s\n' "$deadline" | awk '
    BEGIN { seconds = 20 }
    /^[[:space:]]*[+]?[0-9]+([.][0-9]*)?([eE][+-]?[0-9]+)?[[:space:]]*$/ {
      ms = $0 + 0
      if (ms > 15000 && ms <= 2147483647 && ms == int(ms)) seconds = int((ms + 999) / 1000) + 5
    }
    END { print seconds }
  ')
  if [[ "$existing" == -1 ]] || { [[ "$existing" =~ ^[1-9][0-9]{0,9}$ ]] && (( existing > timeout )); }; then
    timeout=$existing
  fi
  printf '%s\n' "$timeout"
}

if [[ -f "$ENV_FILE" ]]; then
  # Docker --env-file is literal, not shell/dotenv syntax: no quote removal,
  # interpolation or evaluation. Last assignment wins; a bare key inherits the
  # invoking environment. Read only, and validate before stopping any service.
  first_line=true
  while IFS= read -r line || [[ -n "$line" ]]; do
    if [[ "$first_line" == true ]]; then line="${line#$'\xef\xbb\xbf'}"; first_line=false; fi
    line="${line%$'\r'}"
    line="${line#"${line%%[!$' \t']*}"}"
    [[ -z "$line" || "$line" == \#* ]] && continue
    key="${line%%=*}"
    if [[ -z "$key" || "$key" == *[[:space:]]* ]]; then
      printf '%s\n' 'Invalid Docker env-file key; review the private file before restarting.' >&2
      exit 1
    fi
    if [[ "$key" == DATA_DIR ]]; then
      if [[ "$line" == *=* ]]; then CONTAINER_DATA_DIR="${line#*=}"
      else CONTAINER_DATA_DIR="${DATA_DIR:-/app/data}"; fi
    elif [[ "$key" == KITSUNE_ROUTER_SHUTDOWN_DEADLINE_MS ]]; then
      if [[ "$line" == *=* ]]; then CONTAINER_SHUTDOWN_DEADLINE_MS="${line#*=}"
      else CONTAINER_SHUTDOWN_DEADLINE_MS="${KITSUNE_ROUTER_SHUTDOWN_DEADLINE_MS:-}"; fi
    fi
  done < "$ENV_FILE"
  CREATE_ARGS+=(--env-file "$ENV_FILE")
elif [[ -n "${KITSUNE_ROUTER_ENV_FILE:-}" ]]; then
  printf 'Configured environment file not found: %s\n' "$ENV_FILE" >&2
  exit 1
fi

# An explicit invoking DATA_DIR wins over the env file. Pass the exact resolved
# container path so Docker and the volume target cannot diverge.
if [[ ${DATA_DIR+x} ]]; then CONTAINER_DATA_DIR="$DATA_DIR"; fi
CONTAINER_DATA_DIR="${CONTAINER_DATA_DIR:-/app/data}"
while [[ "$CONTAINER_DATA_DIR" != / && "$CONTAINER_DATA_DIR" == */ ]]; do CONTAINER_DATA_DIR="${CONTAINER_DATA_DIR%/}"; done
case "$CONTAINER_DATA_DIR" in
  /*) ;;
  *) printf '%s\n' 'DATA_DIR must be an absolute container path.' >&2; exit 1 ;;
esac
case "/${CONTAINER_DATA_DIR#/}/" in
  *'/../'*|*'/./'*|*'//'*) printf '%s\n' 'DATA_DIR must be a normalized absolute container path.' >&2; exit 1 ;;
esac
if [[ "$CONTAINER_DATA_DIR" == / || "$CONTAINER_DATA_DIR" == /app || "$CONTAINER_DATA_DIR" == *:* || "$CONTAINER_DATA_DIR" == *[[:cntrl:]]* ]]; then
  printf '%s\n' 'DATA_DIR is not a usable persistent container mount target.' >&2
  exit 1
fi
CREATE_ARGS+=(-e "DATA_DIR=$CONTAINER_DATA_DIR" -e PORT=20128 -e HOSTNAME=0.0.0.0)
if [[ ${KITSUNE_ROUTER_SHUTDOWN_DEADLINE_MS+x} ]]; then
  CONTAINER_SHUTDOWN_DEADLINE_MS="$KITSUNE_ROUTER_SHUTDOWN_DEADLINE_MS"
  CREATE_ARGS+=(-e "KITSUNE_ROUTER_SHUTDOWN_DEADLINE_MS=$CONTAINER_SHUTDOWN_DEADLINE_MS")
fi
CREATE_ARGS+=(--stop-timeout "$(stop_timeout_seconds "$CONTAINER_SHUTDOWN_DEADLINE_MS")")
if [[ ! "$CONTAINER" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]+$ ]]; then
  printf '%s\n' 'KITSUNE_ROUTER_CONTAINER must be a valid Docker container name.' >&2
  exit 1
fi

LOCK="${TMPDIR:-/tmp}/kitsune-router-start-$UID-$CONTAINER.lock"
if ! (umask 077; mkdir -- "$LOCK"); then
  printf '%s\n' 'Another update is in progress for this container name.' >&2
  exit 1
fi

previous_id=
previous_running=
previous_schema=
candidate_id=
candidate_may_write=false
ready=false
state_generation() {
  # Inspect the stopped volume without running gateway initialization, writing
  # any state or giving the helper network access.
  docker run --rm --network none --entrypoint bun \
    --mount "type=volume,source=$DATA_VOLUME,target=/state,readonly" "$IMAGE_ID" --no-env-file -e '
    import { Database } from "bun:sqlite";
    import { createHash } from "node:crypto";
    import { existsSync } from "node:fs";
    const file = "/state/db/data.sqlite";
    if (!existsSync(file)) {
      console.log("absent");
    } else {
      const db = new Database(file, { readonly: true });
      const schema = db.query("SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name").all();
      const metadata = schema.some(row => row.type === "table" && row.name === "_meta") ?
        db.query("SELECT key, value FROM _meta WHERE key IN (?, ?, ?) ORDER BY key")
          .all("schemaVersion", "backupSchemaVersion", "appVersion") : [];
      db.close();
      console.log(createHash("sha256").update(JSON.stringify([schema, metadata])).digest("hex"));
    }
  '
}

cleanup() {
  local status=$? previous_name current_schema
  trap - EXIT INT TERM
  if [[ "$ready" != true ]]; then
    # Remove only the replacement created by this invocation. If it cannot
    # be removed, keep the previous container stopped to avoid two writers.
    if [[ -n "$candidate_id" ]] && ! docker rm -f "$candidate_id" >/dev/null; then
      printf '%s\n' 'Could not remove the replacement. The previous container was retained for recovery.' >&2
    elif [[ -n "$previous_id" ]]; then
      previous_name=$(docker container inspect --format '{{.Name}}' "$previous_id") || previous_name=
      if [[ "$previous_name" == "/$CONTAINER" ]] || docker rename "$previous_id" "$CONTAINER"; then
        if [[ "$previous_running" == true ]]; then
          current_schema="$previous_schema"
          if [[ "$candidate_may_write" == true ]]; then current_schema=$(state_generation) || current_schema=; fi
          if [[ "$candidate_may_write" == true && ( -z "$current_schema" || "$current_schema" != "$previous_schema" ) ]]; then
            printf '%s\n' 'The SQLite generation changed or could not be verified. The previous container was retained stopped for recovery.' >&2
          elif ! docker start "$previous_id" >/dev/null; then
            printf '%s\n' 'The previous container was restored but could not be started.' >&2
          fi
        fi
      else
        printf '%s\n' 'The previous container was retained under its temporary name.' >&2
      fi
    fi
  fi
  rmdir -- "$LOCK"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

docker build -t "$IMAGE" "$PROJECT_DIR"
IMAGE_ID=$(docker image inspect --format '{{.Id}}' "$IMAGE")
# Select only lifecycle fields from the running container and leave credentials private.
if existing=$(docker container inspect --format '{{.Id}} {{.State.Running}} {{json .Config.StopTimeout}}{{range .Config.Env}}{{if eq (index (split . "=") 0) "KITSUNE_ROUTER_SHUTDOWN_DEADLINE_MS"}} {{index (split . "=") 1}}{{end}}{{end}}' "$CONTAINER" 2>/dev/null); then
  read -r previous_id previous_running previous_timeout previous_deadline <<< "$existing"
  if [[ "$previous_running" == true ]]; then
    docker stop --timeout "$(stop_timeout_seconds "$previous_deadline" "$previous_timeout")" "$previous_id"
    previous_schema=$(state_generation)
    if [[ -z "$previous_schema" ]]; then
      printf '%s\n' 'Could not verify the stopped SQLite generation.' >&2
      exit 1
    fi
  fi
  docker rename "$previous_id" "$CONTAINER-previous-$$"
fi
candidate_id=$(docker "${CREATE_ARGS[@]}" -v "$DATA_VOLUME:$CONTAINER_DATA_DIR" "$IMAGE_ID")
candidate_may_write=true
docker start "$candidate_id" >/dev/null

deadline=$((SECONDS + 60))
while [[ "$(docker container inspect --format '{{.State.Running}}' "$candidate_id")" == true ]]; do
  if docker exec "$candidate_id" bun --no-env-file -e '
    const result = await fetch("http://127.0.0.1:20128/api/health", { signal: AbortSignal.timeout(1500) });
    if (!result.ok || (await result.json()).ok !== true) process.exit(1);
  ' >/dev/null 2>&1; then
    docker update --restart unless-stopped "$candidate_id" >/dev/null
    ready=true
    break
  fi
  if (( SECONDS >= deadline )); then break; fi
  sleep 1
done
if [[ "$ready" != true ]]; then
  printf '%s\n' 'The replacement did not pass /api/health.' >&2
  exit 1
fi

# The replacement owns the volume now. Remove only the stopped previous
# container, leaving the persistent volume untouched.
if [[ -n "$previous_id" ]] && ! docker rm "$previous_id" >/dev/null; then
  printf '%s\n' 'The replacement is healthy. The stopped previous container was retained.' >&2
fi
printf '%s\n' "$candidate_id"
