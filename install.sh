#!/usr/bin/env bash
set -e

# ==============================================================================
# Kitsune Router by ByKitsune — Your models. Your routes.
# https://github.com/ByKitsune/kitsune-router
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/ByKitsune/kitsune-router/js/install.sh | bash
#   curl -fsSL https://raw.githubusercontent.com/ByKitsune/kitsune-router/js/install.sh | bash -s -- --dir ~/.kitsune-router/app --source --branch js
#
# Options:
#   --dir PATH      Custom install directory (default: ~/.kitsune-router/app for source fallback)
#   --source        Build from the JS checkout instead of the registry
#   --branch NAME   Git branch to clone (default: js)
#   --help          Show help
#   --no-build      Skip build step when using source fallback
#   --skip-deps     Skip system dependency auto-install
#   --runtime NAME  Accepted for compatibility; only 'bun' is supported (Node.js/npm support removed)
#
# Features (inspired by hermes-agent zero-config):
#   - Auto-detects OS/arch, handles Linux/macOS/WSL/Termux
#   - Auto-installs missing deps: git, curl, Bun (>=1.4.4)
#   - Bun is the only supported runtime (Node.js/npm support removed)
#   - Non-interactive safe (curl | bash), handles sudo gracefully
#   - Re-runs fast-forward clean source checkouts; never discard local work
# ==============================================================================

# Guard against env leakage (like hermes)
if [ -n "${PYTHONPATH:-}" ]; then unset PYTHONPATH; fi
if [ -n "${NODE_PATH:-}" ] && [[ "$NODE_PATH" == *".hermes"* ]]; then unset NODE_PATH; fi

# Colors
BOLD="\033[1m"
GREEN="\033[38;2;85;219;156m"
BLUE="\033[38;2;75;114;164m"
CYAN="\033[38;2;77;162;255m"
CORAL="\033[38;2;232;93;63m"
YELLOW="\033[38;2;255;215;49m"
GRAY="\033[38;2;148;163;184m"
RED="\033[38;2;248;113;113m"
RESET="\033[0m"

# Configuration
REPO_URL="https://github.com/ByKitsune/kitsune-router.git"
KITSUNE_ROUTER_HOME="${KITSUNE_ROUTER_HOME:-$HOME/.kitsune-router}"
INSTALL_DIR=""
INSTALL_DIR_EXPLICIT=false
BRANCH="js"
SOURCE_ONLY=false
SKIP_BUILD=false
SKIP_DEPS=false
MIN_BUN_VERSION=1.4.4
INSTALL_BUN_VERSION=1.4.5
RUNTIME=""
BUN_CMD=""
BUN_CLI_CMD=""
SOURCE_CLI_CMD=""

if [ -n "${KITSUNE_ROUTER_INSTALL_DIR:-}" ]; then
  INSTALL_DIR="$KITSUNE_ROUTER_INSTALL_DIR"
  INSTALL_DIR_EXPLICIT=true
fi

# Detect non-interactive (curl | bash)
if [ -t 0 ]; then IS_INTERACTIVE=true; else IS_INTERACTIVE=false; fi

# Parse args
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir|--branch)
      if [ "$#" -lt 2 ] || [ -z "$2" ] || [[ "$2" == --* ]]; then
        printf '%s requires a non-empty value\n' "$1" >&2
        exit 1
      fi
      if [ "$1" = --dir ]; then INSTALL_DIR="$2"; INSTALL_DIR_EXPLICIT=true; else BRANCH="$2"; fi
      shift 2
      ;;
    --source) SOURCE_ONLY=true; shift ;;
    --no-build) SKIP_BUILD=true; shift ;;
    --skip-deps) SKIP_DEPS=true; shift ;;
    --runtime)
      case "${2:-}" in
        bun) shift 2 ;;
        node) printf '%s\n' 'Node.js runtime support has been removed; Kitsune Router now requires Bun (>=1.4.4). Re-run without --runtime or with --runtime bun.' >&2; exit 1 ;;
        *) printf '%s\n' '--runtime requires bun (the only supported runtime)' >&2; exit 1 ;;
      esac
      ;;
    -h|--help)
      echo "Kitsune Router Installer"
      echo ""
      echo "Usage: install.sh [OPTIONS]"
      echo "  --dir PATH     Install directory for source fallback (default: ~/.kitsune-router/app)"
      echo "  --source       Build from source. A clean legacy master can migrate to js"
      echo "  --branch NAME  Git branch (default: js)"
      echo "  --no-build     Skip build step"
      echo "  --skip-deps    Skip system dependency auto-install"
      echo "  --runtime NAME Only 'bun' is supported (Node.js support removed)"
      echo "  -h, --help     Show help"
      exit 0
      ;;
    *) echo -e "${YELLOW}Unknown option: $1${RESET}"; exit 1 ;;
  esac
done

# Helpers
log_info()    { echo -e "${CYAN}→${RESET} $1"; }
log_success() { echo -e "${GREEN}✓${RESET} $1"; }
log_warn()    { echo -e "${YELLOW}⚠${RESET} $1"; }
log_error()   { echo -e "${RED}✗${RESET} $1"; }
log_step()    { echo -e "${BLUE}▸${RESET} ${BOLD}$1${RESET}"; }

prompt_yes_no() {
  local q="$1" def="${2:-yes}" ans="" suffix="[Y/n]"
  case "$def" in [nN]*) suffix="[y/N]";; esac
  if [ "$IS_INTERACTIVE" = true ]; then
    read -r -p "$q $suffix " ans || ans=""
  elif [ -r /dev/tty ] && [ -w /dev/tty ]; then
    printf "%s %s " "$q" "$suffix" > /dev/tty
    IFS= read -r ans < /dev/tty || ans=""
  else
    ans=""
  fi
  ans="${ans#"${ans%%[![:space:]]*}"}"; ans="${ans%"${ans##*[![:space:]]}"}"
  if [ -z "$ans" ]; then case "$def" in [yY]*) return 0;; *) return 1;; esac; fi
  case "$ans" in [yY]|[yY][eE][sS]) return 0;; *) return 1;; esac
}

is_termux() { [ -n "${TERMUX_VERSION:-}" ] || [[ "${PREFIX:-}" == *"com.termux/files/usr"* ]]; }
is_wsl() { grep -qi microsoft /proc/version 2>/dev/null || [ -n "${WSL_DISTRO_NAME:-}" ]; }

# Resolve install layout
resolve_install_layout() {
  if [ "$INSTALL_DIR_EXPLICIT" = true ]; then
    log_info "Install dir: $INSTALL_DIR (explicit)"
    return 0
  fi
  INSTALL_DIR="$KITSUNE_ROUTER_HOME/app"
}

get_link_dir() {
  if is_termux && [ -n "${PREFIX:-}" ]; then echo "$PREFIX/bin"
  elif [ "$(id -u 2>/dev/null || echo 1000)" -eq 0 ] && [ -d "/usr/local/bin" ]; then echo "/usr/local/bin"
  else echo "$HOME/.local/bin"
  fi
}

# Banner
print_banner() {
  echo ""
  echo -e "${CORAL}${BOLD} Kitsune Router${RESET} ${GRAY}by ByKitsune${RESET}"
  echo -e "${BOLD} Your models. Your routes.${RESET}"
  echo -e "${GRAY} A provider-neutral AI gateway${RESET}"
  echo -e "${GRAY} https://github.com/ByKitsune/kitsune-router${RESET}"
  echo ""
}

# OS detection
detect_os() {
  local uname_s
  uname_s="$(uname -s)"
  case "$uname_s" in
    Linux*)
      if is_termux; then OS="android"; DISTRO="termux"
      else
        OS="linux"
        if [ -f /etc/os-release ]; then . /etc/os-release; DISTRO="$ID"; else DISTRO="unknown"; fi
      fi
      ;;
    Darwin*) OS="macos"; DISTRO="macos" ;;
    CYGWIN*|MINGW*|MSYS*) OS="windows"; DISTRO="windows" ;;
    *) OS="unknown"; DISTRO="unknown" ;;
  esac
  ARCH="$(uname -m)"
  log_success "Detected: ${OS}/${DISTRO} (${ARCH})"
  if [ "$OS" = "windows" ]; then
    log_warn "Native Windows detected — WSL2 or Docker is strongly recommended."
    log_info "  WSL: wsl --install"
    log_info "  Docker: docker run -p 20128:20128 -v kitsune-router-data:/app/data ghcr.io/bykitsune/kitsune-router:latest"
  fi
  if is_wsl; then log_info "WSL detected — using Linux flow"; fi
}

# Network check
check_network() {
  if ! command -v curl >/dev/null 2>&1; then return 0; fi
  log_info "Checking connectivity..."
  local ok=true
  for url in "https://registry.npmjs.org/" "https://github.com/" "https://bun.sh/"; do
    if ! curl -fsSI --max-time 8 "$url" >/dev/null 2>&1; then
      log_warn "Cannot reach $url"; ok=false
    fi
  done
  if [ "$ok" = true ]; then log_success "Network OK"; else log_warn "Some hosts unreachable — install may fail, check proxy/DNS"; fi
}

# Check curl
ensure_curl() {
  if command -v curl >/dev/null 2>&1; then return 0; fi
  log_warn "curl not found — required for downloads"
  if [ "$SKIP_DEPS" = true ]; then log_error "curl missing and --skip-deps set"; exit 1; fi
  local sudo_cmd=""; [ "$(id -u 2>/dev/null || echo 1000)" -ne 0 ] && command -v sudo >/dev/null 2>&1 && sudo_cmd="sudo"
  case "$DISTRO" in
    ubuntu|debian) $sudo_cmd apt-get update -qq && $sudo_cmd apt-get install -y -qq curl || true ;;
    fedora) $sudo_cmd dnf install -y curl || true ;;
    arch) $sudo_cmd pacman -S --noconfirm curl || true ;;
    termux) pkg install -y curl || true ;;
    macos) command -v brew >/dev/null 2>&1 && brew install curl || true ;;
  esac
  command -v curl >/dev/null 2>&1 || { log_error "curl still missing — install manually"; exit 1; }
  log_success "curl installed"
}

# Git
attempt_install_git() {
  log_info "Attempting to install git..."
  local sudo_cmd=""; [ "$(id -u 2>/dev/null || echo 1000)" -ne 0 ] && command -v sudo >/dev/null 2>&1 && sudo_cmd="sudo"
  case "$OS" in
    macos)
      if command -v brew >/dev/null 2>&1; then brew install git >/dev/null 2>&1 || true; command -v git >/dev/null 2>&1 && return 0; fi
      if command -v xcode-select >/dev/null 2>&1; then
        log_info "Requesting Xcode Command Line Tools (provides git)..."
        xcode-select --install >/dev/null 2>&1 || true
        local waited=0; while [ $waited -lt 300 ]; do command -v git >/dev/null 2>&1 && git --version >/dev/null 2>&1 && return 0; sleep 5; waited=$((waited+5)); done
      fi
      return 1
      ;;
    linux|android)
      case "$DISTRO" in
        ubuntu|debian) $sudo_cmd env DEBIAN_FRONTEND=noninteractive apt-get update -qq >/dev/null 2>&1 || true; $sudo_cmd apt-get install -y -qq git >/dev/null 2>&1 || true ;;
        fedora) $sudo_cmd dnf install -y git >/dev/null 2>&1 || true ;;
        arch) $sudo_cmd pacman -S --noconfirm git >/dev/null 2>&1 || true ;;
        termux) pkg install -y git >/dev/null 2>&1 || true ;;
        *) return 1 ;;
      esac
      command -v git >/dev/null 2>&1 && return 0; return 1
      ;;
    *) return 1 ;;
  esac
}

check_git() {
  log_step "Checking git"
  if command -v git >/dev/null 2>&1 && git --version >/dev/null 2>&1; then log_success "git $(git --version | awk '{print $3}') found"; return 0; fi
  log_warn "git not found"
  if [ "$SKIP_DEPS" = true ]; then log_error "git required for source fallback"; return 1; fi
  if attempt_install_git; then log_success "git $(git --version | awk '{print $3}') installed"; return 0; fi
  log_warn "Could not auto-install git"
  case "$OS" in
    linux) case "$DISTRO" in ubuntu|debian) log_info "  sudo apt install git";; fedora) log_info "  sudo dnf install git";; arch) log_info "  sudo pacman -S git";; esac ;;
    macos) log_info "  xcode-select --install  # or brew install git" ;;
    android) log_info "  pkg install git" ;;
  esac
  return 1
}

# Bun runtime selection
version_at_least() {
  local ver="${1#v}"
  [[ "$ver" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]] || return 1
  local major="${BASH_REMATCH[1]}" minor="${BASH_REMATCH[2]}" patch="${BASH_REMATCH[3]}"
  if [ "$major" -gt "$2" ]; then return 0; fi
  [ "$major" -eq "$2" ] || return 1
  if [ "$minor" -gt "$3" ]; then return 0; fi
  [ "$minor" -eq "$3" ] && [ "$patch" -ge "$4" ]
}

select_bun_runtime() {
  local bun_cmd version major minor patch
  bun_cmd=$(command -v bun) || return 1
  version=$("$bun_cmd" --version 2>/dev/null) || return 1
  IFS=. read -r major minor patch <<< "$MIN_BUN_VERSION"
  version_at_least "$version" "$major" "$minor" "$patch" || return 1
  RUNTIME="bun"
  BUN_CMD="$bun_cmd"
  export PATH="${BUN_CMD%/*}:$PATH"
}

check_runtime() {
  log_step "Checking Bun (>=${MIN_BUN_VERSION})"
  if select_bun_runtime; then
    log_success "Bun $("$BUN_CMD" --version) found ($BUN_CMD)"
    return 0
  fi
  if [ "$SKIP_DEPS" = false ] && ! is_termux; then
    log_info "Installing Bun v${INSTALL_BUN_VERSION}..."
    if (set -o pipefail; curl -fsSL https://bun.com/install | bash -s -- "bun-v${INSTALL_BUN_VERSION}") >/dev/null 2>&1; then
      export PATH="${BUN_INSTALL:-$HOME/.bun}/bin:$PATH"
      if select_bun_runtime; then
        log_success "Bun $("$BUN_CMD" --version) installed"
        return 0
      fi
    fi
  fi
  log_error "Kitsune Router requires the Bun runtime (>=${MIN_BUN_VERSION}): install Bun (https://bun.sh/install). Node.js/npm are no longer supported."
  return 1
}

# Replace the directory entry, never redirect through an existing package symlink.
create_bun_launcher() {
  local cli_src="$1" cli_link="$2" temporary quoted_bun quoted_cli
  case "$BUN_CMD" in /*) ;; *) return 1 ;; esac
  case "$cli_src" in /*) ;; *) return 1 ;; esac
  case "$cli_link" in /*) ;; *) return 1 ;; esac
  [ -f "$cli_src" ] || return 1
  [ ! -d "$cli_link" ] || { log_error "Launcher destination is a directory: $cli_link"; return 1; }
  mkdir -p -- "${cli_link%/*}" || return 1
  temporary=$(mktemp "${cli_link}.XXXXXX") || return 1
  quoted_bun=${BUN_CMD//\'/\'\\\'\'}
  quoted_cli=${cli_src//\'/\'\\\'\'}
  if ! printf '#!/bin/sh\n# Kitsune Router Bun launcher (managed by install.sh)\nexec '\''%s'\'' --no-env-file '\''%s'\'' "$@"\n' "$quoted_bun" "$quoted_cli" > "$temporary" ||
     ! chmod 755 "$temporary" || ! mv -f -- "$temporary" "$cli_link"; then
    rm -f -- "$temporary"
    return 1
  fi
}

# Install kitsune-router globally via Bun (published @bykitsune/router package)
install_via_bun_global() {
  log_step "Installing Kitsune Router CLI via Bun"
  log_info "Using selected Bun runtime..."
  local global_bin global_listing global_dir cli_src link_dir previous_launcher="" global_cli
  global_bin=$("$BUN_CMD" pm -g bin) || return 1
  case "$global_bin" in /*) ;; *) log_error "Bun global bin directory must be absolute"; return 1 ;; esac
  global_cli="$global_bin/kitsune-router"
  # Bun refuses to replace regular files (EEXIST). Retire only our own
  # wrapper before asking Bun to recreate its managed package symlink.
  if [ -f "$global_cli" ] && [ ! -L "$global_cli" ] &&
     grep -Fqx '# Kitsune Router Bun launcher (managed by install.sh)' "$global_cli"; then
    previous_launcher=$(mktemp "${global_cli}.previous.XXXXXX") || return 1
    if ! mv -f -- "$global_cli" "$previous_launcher"; then
      rm -f -- "$previous_launcher"
      return 1
    fi
  fi
  if ! "$BUN_CMD" add -g @bykitsune/router >/dev/null 2>&1; then
    if [ -n "$previous_launcher" ]; then
      if [ ! -e "$global_cli" ] && [ ! -L "$global_cli" ]; then
        mv -f -- "$previous_launcher" "$global_cli" || { log_error "Previous launcher retained at $previous_launcher"; return 1; }
      else
        log_warn "Previous launcher retained at $previous_launcher; Bun changed the destination before failing"
      fi
    fi
    log_warn "bun add -g failed"
    return 1
  fi
  # Resolve the installed package, not the bin: it may already be our launcher.
  global_listing=$("$BUN_CMD" pm -g ls) || return 1
  global_dir=${global_listing%%$'\n'*}
  case "$global_dir" in
    /*' node_modules'*) global_dir=${global_dir% node_modules*} ;;
    *) log_warn "Could not locate Bun global packages"; return 1 ;;
  esac
  cli_src="$global_dir/node_modules/@bykitsune/router/cli.js"
  create_bun_launcher "$cli_src" "$global_bin/kitsune-router" || return 1
  link_dir=$(get_link_dir)
  create_bun_launcher "$cli_src" "$link_dir/kitsune-router" || return 1
  if [ -n "$previous_launcher" ]; then rm -f -- "$previous_launcher" || return 1; fi
  BUN_CLI_CMD="$link_dir/kitsune-router"
  export PATH="$link_dir:$PATH"
  log_success "Installed via bun"
  return 0
}

directory_is_empty() {
  [ -d "$1" ] && [ ! -L "$1" ] || return 1
  local entry
  for entry in "$1"/* "$1"/.[!.]* "$1"/..?*; do
    if [ -e "$entry" ] || [ -L "$entry" ]; then return 1; fi
  done
  return 0
}

source_checkout_is_clean() {
  local status marker marker_path
  if ! status=$(git -C "$INSTALL_DIR" status --porcelain=v1 --untracked-files=all --ignore-submodules=none); then
    log_error "Cannot inspect checkout state at $INSTALL_DIR; no update attempted"
    return 1
  fi
  if [ -n "$status" ]; then
    log_error "Checkout has tracked changes or untracked files: $INSTALL_DIR. Preserve them before updating."
    return 1
  fi
  for marker in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-apply rebase-merge sequencer; do
    marker_path=$(git -C "$INSTALL_DIR" rev-parse --git-path "$marker") || return 1
    case "$marker_path" in /*) ;; *) marker_path="$INSTALL_DIR/$marker_path" ;; esac
    if [ -e "$marker_path" ] || [ -L "$marker_path" ]; then
      log_error "Checkout has an unfinished Git operation ($marker); resolve it before updating"
      return 1
    fi
  done
  return 0
}

prepare_source_checkout() {
  if ! command -v git >/dev/null 2>&1; then
    log_error "git is required for source install but not found"
    return 1
  fi
  if [ -z "$INSTALL_DIR" ] || [ -L "$INSTALL_DIR" ] || { [ -e "$INSTALL_DIR" ] && [ ! -d "$INSTALL_DIR" ]; }; then
    log_error "Install directory must be a real directory, not an empty path, file or symbolic link: $INSTALL_DIR"
    return 1
  fi
  case "$BRANCH" in ""|-*) log_error "Invalid source branch: $BRANCH"; return 1 ;; esac
  git check-ref-format "refs/heads/$BRANCH" >/dev/null 2>&1 || { log_error "Invalid source branch: $BRANCH"; return 1; }
  mkdir -p -- "$INSTALL_DIR" || return 1
  INSTALL_DIR=$(cd -- "$INSTALL_DIR" && pwd -P) || return 1

  if [ -e "$INSTALL_DIR/.git" ] || [ -L "$INSTALL_DIR/.git" ]; then
    local checkout_root current_branch before_head fetched_head start_branch migrate=false
    if [ -L "$INSTALL_DIR/.git" ]; then
      log_error "Refusing a symbolic-link Git directory at $INSTALL_DIR"
      return 1
    fi
    checkout_root=$(git -C "$INSTALL_DIR" rev-parse --show-toplevel) || return 1
    checkout_root=$(cd -- "$checkout_root" && pwd -P) || return 1
    [ "$checkout_root" = "$INSTALL_DIR" ] || { log_error "Install directory is not the checkout root"; return 1; }
    current_branch=$(git -C "$INSTALL_DIR" symbolic-ref --quiet --short HEAD) || { log_error "Detached checkout; select $BRANCH manually before updating"; return 1; }
    start_branch=$current_branch
    if [ "$current_branch" != "$BRANCH" ]; then
      # Only explicit source updates may move an old JS checkout. A branch
      # that already contains the Rust gateway must never be repurposed.
      if [ "$SOURCE_ONLY" = true ] && [ "$current_branch" = master ] && [ "$BRANCH" = js ] &&
         ! git -C "$INSTALL_DIR" cat-file -e HEAD:gateway/Cargo.toml 2>/dev/null &&
         ! git -C "$INSTALL_DIR" show-ref --verify --quiet refs/heads/js; then
        migrate=true
      else
        log_error "Checkout is on $current_branch, not $BRANCH; no branch switch attempted"
        return 1
      fi
    fi
    source_checkout_is_clean || return 1
    before_head=$(git -C "$INSTALL_DIR" rev-parse --verify HEAD) || return 1
    log_info "Fetching origin branch $BRANCH for $INSTALL_DIR..."
    local refspec="refs/heads/$BRANCH"
    if [ "$migrate" = true ]; then refspec="refs/heads/js:refs/remotes/origin/js"; fi
    if ! git -C "$INSTALL_DIR" fetch --no-tags origin "$refspec"; then
      log_error "Fetch failed; checkout retained without update or default-branch fallback"
      return 1
    fi
    fetched_head=$(git -C "$INSTALL_DIR" rev-parse --verify 'FETCH_HEAD^{commit}') || return 1
    if ! git -C "$INSTALL_DIR" merge-base --is-ancestor "$before_head" "$fetched_head"; then
      log_error "origin/$BRANCH is not a fast-forward of this checkout; local commits retained, resolve manually"
      return 1
    fi
    # Recheck after the network operation. Do not hide changes in an automatic
    # stash, overwrite ignored files, or merge a different concurrently selected branch.
    source_checkout_is_clean || return 1
    current_branch=$(git -C "$INSTALL_DIR" symbolic-ref --quiet --short HEAD) || return 1
    [ "$current_branch" = "$start_branch" ] && [ "$(git -C "$INSTALL_DIR" rev-parse --verify HEAD)" = "$before_head" ] || { log_error "Checkout changed during fetch; no update attempted"; return 1; }
    if [ "$migrate" = true ]; then
      # A --depth 1 master clone normally fetches only master. Retain its
      # existing refspecs and add js, then create a *new* local branch.
      if ! git -C "$INSTALL_DIR" config --get-all remote.origin.fetch | grep -Eq '^\+?refs/heads/(js|\*):refs/remotes/origin/(js|\*)$'; then
        git -C "$INSTALL_DIR" remote set-branches --add origin js || return 1
      fi
      git -C "$INSTALL_DIR" checkout --no-overwrite-ignore --no-track -b js "$fetched_head" || return 1
      git -C "$INSTALL_DIR" branch --set-upstream-to=origin/js js || return 1
      log_success "Migrated to origin/js. Local master remains at $before_head."
      return 0
    fi
    if ! git -C "$INSTALL_DIR" -c merge.autoStash=false merge --ff-only --no-edit --no-overwrite-ignore "$fetched_head"; then
      log_error "Fast-forward update refused; existing files retained. Resolve the checkout manually."
      return 1
    fi
  else
    if ! directory_is_empty "$INSTALL_DIR"; then
      log_error "Non-Git install directory is not empty: $INSTALL_DIR. Choose an empty --dir; no files were removed."
      return 1
    fi
    log_info "Cloning $REPO_URL (branch: $BRANCH) to $INSTALL_DIR..."
    if ! git clone --depth 1 --branch "$BRANCH" -- "$REPO_URL" "$INSTALL_DIR"; then
      log_error "Clone failed; no default-branch retry or directory cleanup attempted. Review $INSTALL_DIR before retrying."
      return 1
    fi
  fi
}

# Source fallback: clone an empty directory or fast-forward a clean checkout.
install_via_source() {
  log_step "Installing source branch $BRANCH"
  prepare_source_checkout || return 1
  local link_dir; link_dir="$(get_link_dir)"
  mkdir -p -- "$link_dir" || return 1
  cd -- "$INSTALL_DIR" || return 1

  local pm="$BUN_CMD"

  log_info "Installing dependencies ($pm install)..."
  if ! "$pm" install --frozen-lockfile; then log_error "bun install failed; locked dependencies were not replaced"; return 1; fi

  if [ "$SKIP_BUILD" = false ]; then
    log_info "Building Kitsune Router ($pm run build)..."
    local build_args=(--bun run build --silent)
    if ! "$pm" "${build_args[@]}"; then
      log_error "Production build failed; source installation is incomplete. Review the build before retrying."
      return 1
    else
      log_success "Build completed"
    fi
  else
    log_warn "Skipped build (--no-build)"
  fi

  # Link binary
  local cli_src="$INSTALL_DIR/cli/cli.js"
  local cli_link="$link_dir/kitsune-router"
  # Pin source verification independently of the selected runtime's PATH.
  SOURCE_CLI_CMD="$cli_link"
  if [ ! -f "$cli_src" ]; then cli_src="$INSTALL_DIR/cli.js"; fi
  [ -f "$cli_src" ] || { log_error "Source CLI missing"; return 1; }
  create_bun_launcher "$cli_src" "$cli_link" || return 1
  log_success "Linked $cli_link → $cli_src"

  # Ensure link dir in PATH for current session
  export PATH="$link_dir:$PATH"
  return 0
}

ensure_path() {
  local link_dir; link_dir="$(get_link_dir)"
  case ":$PATH:" in *":$link_dir:"*) return 0;; esac
  log_warn "$link_dir is not in PATH"
  log_info "Add to your shell profile:"
  echo -e "  ${GRAY}export PATH=\"\$HOME/.local/bin:\$PATH\"${RESET}"
  # Also hint for fish, zsh
  if [ -f "$HOME/.zshrc" ]; then log_info "  echo 'export PATH=\"\$HOME/.local/bin:\$PATH\"' >> ~/.zshrc"; fi
  if [ -f "$HOME/.bashrc" ]; then log_info "  echo 'export PATH=\"\$HOME/.local/bin:\$PATH\"' >> ~/.bashrc"; fi
  export PATH="$link_dir:$PATH"
}

kitsune_router_version() {
  local cli_cmd="$SOURCE_CLI_CMD"
  if [ -z "$cli_cmd" ]; then cli_cmd="${BUN_CLI_CMD:-}"; fi
  if [ -z "$cli_cmd" ]; then cli_cmd=$(command -v kitsune-router) || return 1; fi
  "$cli_cmd" --version 2>/dev/null || "$cli_cmd" -v 2>/dev/null
}

verify_install() {
  log_step "Verifying installation"
  local link_dir; link_dir="$(get_link_dir)"
  # Refresh PATH
  export PATH="$link_dir:$PATH"
  export PATH="$HOME/.bun/bin:$PATH"

  local cli_cmd="$SOURCE_CLI_CMD"
  if [ -z "$cli_cmd" ]; then cli_cmd="${BUN_CLI_CMD:-}"; fi
  if [ -z "$cli_cmd" ]; then cli_cmd=$(command -v kitsune-router || true); fi
  if [ -n "$cli_cmd" ]; then
    local ver
    if ! ver=$(kitsune_router_version); then log_error "kitsune-router could not run with the selected Bun runtime"; return 1; fi
    # --version exits before loading the gateway. A source checkout with a
    # missing/failed build must never be reported as a working installation.
    if [ -n "$SOURCE_CLI_CMD" ]; then
      "$cli_cmd" --check-install || return 1
    fi
    log_success "Kitsune Router found: $ver ($cli_cmd)"
    return 0
  fi
  # Check link exists but not in PATH
  if [ -x "$link_dir/kitsune-router" ]; then
    log_warn "kitsune-router binary exists at $link_dir/kitsune-router but not in PATH"
    ensure_path
    if command -v kitsune-router >/dev/null 2>&1 && kitsune_router_version >/dev/null; then log_success "Now found after PATH fix"; return 0; fi
  fi
  if [ -x "$INSTALL_DIR/cli/cli.js" ]; then
    log_warn "CLI found at $INSTALL_DIR/cli/cli.js but not linked"
    create_bun_launcher "$INSTALL_DIR/cli/cli.js" "$link_dir/kitsune-router" || return 1
    SOURCE_CLI_CMD="$link_dir/kitsune-router"
    verify_install
    return $?
  fi
  log_error "kitsune-router command not found after install"
  log_info "Try: export PATH=\"\$HOME/.local/bin:\$PATH\" && kitsune-router --help"
  log_info "Or check logs above for errors"
  return 1
}

# Main
main() {
  print_banner
  resolve_install_layout
  detect_os
  ensure_curl
  check_network
  check_git || true
  if ! check_runtime; then
    log_error "A working Bun >=${MIN_BUN_VERSION} is required. No package installation attempted."
    return 1
  fi

  echo ""
  local installed=false

  if [ "$SOURCE_ONLY" = true ]; then
    install_via_source || return 1
    installed=true
  elif install_via_bun_global; then
    installed=true
  else
    log_warn "Global package install failed — falling back to source"
    if install_via_source; then installed=true; else log_error "Source install also failed"; fi
  fi

  echo ""
  if [ "$installed" = true ] && verify_install; then
    echo ""
    echo -e "${GREEN}${BOLD}✓ Kitsune Router successfully installed!${RESET}"
    # Show version if possible
    local ver; ver=$(kitsune_router_version || echo "")
    if [ -n "$ver" ]; then echo -e "  ${GRAY}Version: $ver${RESET}"; fi
  else
    echo ""
    log_error "Kitsune Router installation failed"
    echo -e "  ${GRAY}Check output above. Try manual steps:${RESET}"
    echo -e "  ${GRAY}  bun add -g @bykitsune/router  # or${RESET}"
    echo -e "  ${GRAY}  git clone $REPO_URL $INSTALL_DIR && cd $INSTALL_DIR && bun install --frozen-lockfile && bun run build${RESET}"
    return 1
  fi

  # Next steps
  echo ""
  echo -e "${BLUE}─────────────────────────────────────────────────────────────${RESET}"
  echo -e "${BOLD}🚀 Get Started with Kitsune Router:${RESET}"
  echo ""
  echo -e "  1. Start the gateway:"
  echo -e "     ${GREEN}${BOLD}kitsune-router${RESET}  ${GRAY}# or: kitsune-router --port 20128${RESET}"
  echo ""
  echo -e "  2. Dashboard:"
  echo -e "     ${CYAN}${BOLD}http://localhost:20128${RESET}  ${GRAY}(auto-opens)${RESET}"
  echo -e "     ${GRAY}API: http://localhost:20128/v1${RESET}"
  echo ""
  echo -e "  3. Use with AI tools:"
  echo -e "     ${GRAY}Claude Code:${RESET} ${BOLD}export ANTHROPIC_BASE_URL=http://localhost:20128${RESET}"
  echo -e "     ${GRAY}Codex/Cursor:${RESET} ${BOLD}export OPENAI_BASE_URL=http://localhost:20128/v1${RESET}"
  echo -e "     ${GRAY}API Key:${RESET} ${BOLD}Create a key in Dashboard → API Keys${RESET}"
  echo ""
  echo -e "  4. Manage:"
  echo -e "     ${GRAY}kitsune-router status  # health${RESET}"
  echo -e "     ${GRAY}kitsune-router start   # background${RESET}"
  echo -e "     ${GRAY}kitsune-router stop    # stop${RESET}"
  echo -e "     ${GRAY}kitsune-router --help  # all options${RESET}"
  echo ""
  echo -e "  ${GRAY}Docs: https://github.com/ByKitsune/kitsune-router#readme${RESET}"
  echo -e "  ${GRAY}Issues: https://github.com/ByKitsune/kitsune-router/issues${RESET}"
  echo -e "${BLUE}─────────────────────────────────────────────────────────────${RESET}"
  echo ""
  ensure_path
}

main "$@"
