#!/usr/bin/env bash
set -euo pipefail

REPO="${OPENCODE_UNLIMITED_REPO:-SofyanEkaFebriyanto/opc-ulmt}"
REF="${OPENCODE_UNLIMITED_REF:-main}"
ARCHIVE="${OPENCODE_UNLIMITED_ARCHIVE:-}"
APP_ROOT="${OPENCODE_UNLIMITED_APP:-}"
REF_SET=0
NO_WARP=0
NO_PATH=0

usage() {
  cat <<'EOF'
opencode-unlimited setup for Linux

Usage:
  ./setup-linux.sh [options]
  curl -fsSL https://raw.githubusercontent.com/SofyanEkaFebriyanto/opc-ulmt/main/setup-linux.sh | bash

Options:
  --ref <ref>       git ref or tag to download when running standalone (default: main)
  --archive <path>  use a local .tar.gz or a URL instead of GitHub (for offline/testing)
  --no-warp         install OpenCode-Unlimited only; skip WARP and the watcher
  --no-path         do not edit shell profiles or ~/.local/bin
  -h, --help        show this help

Environment:
  OPENCODE_UNLIMITED_REPO   owner/repo used for downloads
  OPENCODE_UNLIMITED_REF    default ref (main)
  OPENCODE_UNLIMITED_ARCHIVE default archive path or URL
  OPENCODE_UNLIMITED_APP     install directory for the extracted app
EOF
}

ok() { printf '  \033[32m[+]\033[0m %s\n' "$1"; }
info() { printf '      \033[90m%s\033[0m\n' "$1"; }
warn() { printf '  \033[33m[!]\033[0m %s\n' "$1"; }
fail() { printf '  \033[31m[x]\033[0m %s\n' "$1" >&2; exit 1; }

need_arg() {
  [ "$#" -ge 2 ] || fail "$1 needs a value"
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --ref)
      need_arg "$@"
      REF="$2"
      REF_SET=1
      shift 2
      ;;
    --archive)
      need_arg "$@"
      ARCHIVE="$2"
      shift 2
      ;;
    --no-warp)
      NO_WARP=1
      shift
      ;;
    --no-path)
      NO_PATH=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      fail "unknown option: $1"
      ;;
  esac
done

HOME_DIR="${HOME:-}"
[ -n "$HOME_DIR" ] || fail "HOME is not set"
DATA_ROOT="${XDG_DATA_HOME:-$HOME_DIR/.local/share}"
CONFIG_ROOT="${XDG_CONFIG_HOME:-$HOME_DIR/.config}"
TMP_DIR=""

cleanup() {
  if [ -n "$TMP_DIR" ] && [ -d "$TMP_DIR" ]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT

fetch() {
  url="$1"
  out="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fL --retry 3 --connect-timeout 15 -o "$out" "$url"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$out" "$url"
  else
    fail "curl or wget is required to download $url"
  fi
}

effective_url() {
  url="$1"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL -o /dev/null -w '%{url_effective}' "$url"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O /dev/null --server-response "$url" 2>&1 | awk '/Location: /{print $2}' | tail -n 1 | tr -d '\r'
  else
    fail "curl or wget is required"
  fi
}

sha256_file() {
  file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print $1}'
  else
    fail "sha256sum or shasum is required"
  fi
}

node_ok() {
  command -v node >/dev/null 2>&1 || return 1
  node -e 'const p=process.versions.node.split(".").map(Number);process.exit(p[0]>22||(p[0]===22&&p[1]>=5)?0:1)' >/dev/null 2>&1
}

add_profile_path() {
  dir="$1"
  [ "$NO_PATH" -eq 1 ] && return 0
  profile=""
  case "$(basename "${SHELL:-}")" in
    zsh) profile="$HOME_DIR/.zshrc" ;;
    bash)
      if [ -f "$HOME_DIR/.bash_profile" ]; then
        profile="$HOME_DIR/.bash_profile"
      elif [ -f "$HOME_DIR/.bashrc" ]; then
        profile="$HOME_DIR/.bashrc"
      else
        profile="$HOME_DIR/.profile"
      fi
      ;;
    *) profile="$HOME_DIR/.profile" ;;
  esac
  if [ -n "$profile" ] && ! grep -F "$dir" "$profile" >/dev/null 2>&1; then
    printf '\n# opencode-unlimited setup\nexport PATH="%s:$PATH"\n' "$dir" >> "$profile"
    ok "PATH updated in $profile: $dir"
  fi
}

install_node() {
  NODE_DIR="$DATA_ROOT/opencode-unlimited/node"
  if [ -x "$NODE_DIR/bin/node" ] && "$NODE_DIR/bin/node" -e 'const p=process.versions.node.split(".").map(Number);process.exit(p[0]>22||(p[0]===22&&p[1]>=5)?0:1)' >/dev/null 2>&1; then
    export PATH="$NODE_DIR/bin:$PATH"
    add_profile_path "$NODE_DIR/bin"
    ok "node $("$NODE_DIR/bin/node" --version) (user-local)"
    return 0
  fi

  case "$(uname -s):$(uname -m)" in
    Linux:x86_64|Linux:amd64) node_os="linux-x64" ;;
    Linux:aarch64|Linux:arm64) node_os="linux-arm64" ;;
    *) fail "no prebuilt Node.js for $(uname -s) $(uname -m); install Node.js 22.5+ manually" ;;
  esac

  TMP_DIR="${TMP_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/ocu-setup.XXXXXX")}"
  node_tmp="$TMP_DIR/node"
  mkdir -p "$node_tmp"
  sums="$node_tmp/node-shasums.txt"
  info "downloading Node.js LTS checksums"
  fetch "https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt" "$sums"
  node_file="$(awk -v s="-$node_os.tar.xz" '$2 ~ s {print $2; exit}' "$sums")"
  [ -n "$node_file" ] || fail "could not find a Node.js build for $node_os"
  node_hash="$(awk -v f="$node_file" '$2 == f {print $1; exit}' "$sums")"
  info "downloading $node_file"
  fetch "https://nodejs.org/dist/latest-v24.x/$node_file" "$node_tmp/$node_file"
  actual="$(sha256_file "$node_tmp/$node_file")"
  [ "$actual" = "$node_hash" ] || fail "Node.js checksum mismatch for $node_file"
  tar -xJf "$node_tmp/$node_file" -C "$node_tmp"
  src="$node_tmp/${node_file%.tar.xz}"
  [ -x "$src/bin/node" ] || fail "Node.js archive did not contain bin/node"
  rm -rf "$NODE_DIR"
  mkdir -p "$(dirname "$NODE_DIR")"
  mv "$src" "$NODE_DIR"
  export PATH="$NODE_DIR/bin:$PATH"
  add_profile_path "$NODE_DIR/bin"
  ok "node $("$NODE_DIR/bin/node" --version) installed to $NODE_DIR"
}

ensure_node() {
  if node_ok; then
    ok "node $(node --version)"
    return 0
  fi
  warn "Node.js 22.5+ is missing or too old; installing a user-local copy"
  install_node
  node -e 'const p=process.versions.node.split(".").map(Number);process.exit(p[0]>22||(p[0]===22&&p[1]>=5)?0:1)' >/dev/null 2>&1 \
    || fail "installed Node.js is still below 22.5"
}

latest_tag() {
  repo_url="$1"
  tag="$(effective_url "$repo_url/releases/latest" | sed 's#.*/tag/##')"
  case "$tag" in
    v[0-9]*) printf '%s\n' "$tag" ;;
    *) fail "could not resolve the latest release of $repo_url" ;;
  esac
}

install_warp_binaries() {
  WARP_BIN="$DATA_ROOT/opencode-unlimited/warp/bin"
  if [ -x "$WARP_BIN/wgcf" ] && [ -x "$WARP_BIN/wireproxy" ]; then
    ok "wgcf and wireproxy already present"
    return 0
  fi

  if [ -d "$HOME_DIR/.9router-warp/bin" ]; then
    mkdir -p "$WARP_BIN"
    chmod 700 "$WARP_BIN"
    for name in wgcf wireproxy; do
      if [ -f "$HOME_DIR/.9router-warp/bin/$name" ]; then
        cp -f "$HOME_DIR/.9router-warp/bin/$name" "$WARP_BIN/$name"
        chmod 700 "$WARP_BIN/$name"
        ok "warp binary reused: $name"
      fi
    done
    if [ -x "$WARP_BIN/wgcf" ] && [ -x "$WARP_BIN/wireproxy" ]; then
      return 0
    fi
  fi

  case "$(uname -m)" in
    x86_64|amd64) arch="amd64" ;;
    aarch64|arm64) arch="arm64" ;;
    *) fail "no prebuilt wgcf/wireproxy for $(uname -m); install both in PATH or set OPENCODE_UNLIMITED_WGCF/OPENCODE_UNLIMITED_WIREPROXY" ;;
  esac

  TMP_DIR="${TMP_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/ocu-setup.XXXXXX")}"
  wgcf_tag="$(latest_tag https://github.com/ViRb3/wgcf)"
  wire_tag="$(latest_tag https://github.com/pufferffish/wireproxy)"
  wgcf_asset="wgcf_${wgcf_tag#v}_linux_${arch}"
  wire_asset="wireproxy_linux_${arch}.tar.gz"

  info "downloading $wgcf_asset"
  fetch "https://github.com/ViRb3/wgcf/releases/download/$wgcf_tag/$wgcf_asset" "$TMP_DIR/$wgcf_asset"
  fetch "https://github.com/ViRb3/wgcf/releases/download/$wgcf_tag/checksums.txt" "$TMP_DIR/wgcf-sums.txt"
  wgcf_hash="$(awk -v f="$wgcf_asset" '$2 == f {print $1; exit}' "$TMP_DIR/wgcf-sums.txt")"
  [ -n "$wgcf_hash" ] || fail "could not find a wgcf checksum for $wgcf_asset"
  [ "$(sha256_file "$TMP_DIR/$wgcf_asset")" = "$wgcf_hash" ] || fail "wgcf checksum mismatch"

  info "downloading $wire_asset"
  fetch "https://github.com/pufferffish/wireproxy/releases/download/$wire_tag/$wire_asset" "$TMP_DIR/$wire_asset"
  fetch "https://github.com/pufferffish/wireproxy/releases/download/$wire_tag/checksums.txt" "$TMP_DIR/wire-sums.txt"
  wire_hash="$(awk -v f="$wire_asset" '$2 == f {print $1; exit}' "$TMP_DIR/wire-sums.txt")"
  [ -n "$wire_hash" ] || fail "could not find a wireproxy checksum for $wire_asset"
  [ "$(sha256_file "$TMP_DIR/$wire_asset")" = "$wire_hash" ] || fail "wireproxy checksum mismatch"

  mkdir -p "$TMP_DIR/wire"
  tar -xzf "$TMP_DIR/$wire_asset" -C "$TMP_DIR/wire"
  [ -f "$TMP_DIR/wire/wireproxy" ] || fail "wireproxy archive did not contain the binary"
  mkdir -p "$WARP_BIN"
  chmod 700 "$WARP_BIN"
  cp -f "$TMP_DIR/$wgcf_asset" "$WARP_BIN/wgcf"
  cp -f "$TMP_DIR/wire/wireproxy" "$WARP_BIN/wireproxy"
  chmod 700 "$WARP_BIN/wgcf" "$WARP_BIN/wireproxy"
  ok "wgcf $wgcf_tag and wireproxy $wire_tag installed"
}

download_root() {
  APP_ROOT="${APP_ROOT:-$DATA_ROOT/opencode-unlimited/app}"
  TMP_DIR="${TMP_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/ocu-setup.XXXXXX")}"
  archive_file="$TMP_DIR/repo.tar.gz"

  if [ -n "$ARCHIVE" ]; then
    case "$ARCHIVE" in
      http://*|https://*) info "downloading $ARCHIVE"; fetch "$ARCHIVE" "$archive_file" ;;
      *) [ -f "$ARCHIVE" ] || fail "archive not found: $ARCHIVE"; cp -f "$ARCHIVE" "$archive_file" ;;
    esac
  else
    info "downloading $REPO@$REF"
    fetch "https://codeload.github.com/$REPO/tar.gz/$REF" "$archive_file" \
      || fail "download failed; the repo may be empty or the ref may not exist"
  fi

  mkdir -p "$TMP_DIR/extract"
  tar -xzf "$archive_file" -C "$TMP_DIR/extract" || fail "archive is not a valid .tar.gz"
  src=""
  for candidate in "$TMP_DIR/extract"/*; do
    if [ -d "$candidate" ]; then
      src="$candidate"
      break
    fi
  done
  [ -n "$src" ] || fail "archive did not contain a directory"
  [ -f "$src/bin/opencode-unlimited" ] || fail "archive does not look like $REPO"
  rm -rf "$APP_ROOT"
  mkdir -p "$(dirname "$APP_ROOT")"
  mv "$src" "$APP_ROOT"
  chmod +x "$APP_ROOT/bin/opencode-unlimited" 2>/dev/null || true
  ROOT="$APP_ROOT"
}

resolve_root() {
  script_file="${BASH_SOURCE[0]:-}"
  local_root=""
  if [ -n "$script_file" ] && [ -f "$script_file" ]; then
    local_root="$(cd "$(dirname "$script_file")" && pwd)"
  fi
  if [ "$REF_SET" -eq 0 ] && [ -z "$ARCHIVE" ] && [ -n "$local_root" ] \
    && [ -f "$local_root/bin/opencode-unlimited" ] && [ -f "$local_root/lib/warp-engine.js" ]; then
    ROOT="$local_root"
    ok "using the checkout at $ROOT"
    return 0
  fi
  download_root
}

ensure_path() {
  [ "$NO_PATH" -eq 1 ] && return 0
  add_profile_path "$ROOT/bin"
  mkdir -p "$HOME_DIR/.local/bin"
  ln -sf "$ROOT/bin/opencode-unlimited" "$HOME_DIR/.local/bin/opencode-unlimited" 2>/dev/null \
    && ok "symlinked $HOME_DIR/.local/bin/opencode-unlimited" || true
}

run_cli() {
  node "$ROOT/bin/opencode-unlimited" "$@"
}

printf '==> opencode-unlimited setup (Linux)\n'
resolve_root
ensure_node
chmod +x "$ROOT/bin/opencode-unlimited" 2>/dev/null || true
ensure_path

if [ "$NO_WARP" -eq 0 ]; then
  install_warp_binaries
fi

run_cli install || fail "opencode-unlimited install failed"
ok "OpenCode-Unlimited installed"

warp_failed=0
watch_failed=0
legacy_warp=0
if [ "$NO_WARP" -eq 0 ] && command -v systemctl >/dev/null 2>&1 \
  && systemctl is-active --quiet warp-rotator 2>/dev/null; then
  legacy_warp=1
  warn "legacy warp-rotator is active; leaving the current route untouched"
  info "migrate first:  sudo systemctl disable --now warp-rotator"
  info "then:           opencode-unlimited warp migrate"
  info "and:            opencode-unlimited watch start"
fi
if [ "$NO_WARP" -eq 0 ] && [ "$legacy_warp" -eq 0 ]; then
  run_cli warp backend auto >/dev/null 2>&1 || true
  if run_cli warp on; then
    ok "WARP tunnel is on"
  else
    warn "WARP could not be started; the install itself is still usable"
    info "retry later: opencode-unlimited warp on"
    warp_failed=1
  fi
  if [ "$warp_failed" -eq 0 ]; then
    if run_cli watch start; then
      ok "watcher started"
    else
      warn "watcher could not be started; retry: opencode-unlimited watch start"
      watch_failed=1
    fi
  fi
elif [ "$NO_WARP" -eq 0 ]; then
  info "WARP and watcher left alone until the legacy rotator is migrated"
else
  info "WARP and watcher skipped (--no-warp)"
fi

printf '\n'
if [ "$legacy_warp" -eq 1 ]; then
  info "OpenCode-Unlimited is installed; the current WARP route is still in use"
  ok "setup complete"
  exit 0
fi
if [ "$warp_failed" -eq 0 ] && [ "$watch_failed" -eq 0 ]; then
  run_cli warp status || true
  run_cli watch status || true
  printf '\n'
  info "next: opencode-unlimited status"
  ok "setup complete"
  exit 0
fi

info "install is complete; WARP needs attention"
info "diagnose: opencode-unlimited warp doctor"
exit 1
