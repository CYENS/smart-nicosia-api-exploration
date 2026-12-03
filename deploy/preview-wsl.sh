#!/usr/bin/env bash
# Manages native WSL full-stack preview instances and Cloudflare Quick Tunnels via systemd --user.
set -euo pipefail

export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
export DBUS_SESSION_BUS_ADDRESS="unix:path=${XDG_RUNTIME_DIR}/bus"

PREVIEW_ROOT="${NICOSIA_PREVIEW_ROOT:-$HOME/nicosia-previews}"
APPS_DIR="$PREVIEW_ROOT/apps"
STATE_DIR_BASE="$PREVIEW_ROOT/state"
PORT_MIN=8100
PORT_MAX=8299
PORT_SPAN=$((PORT_MAX - PORT_MIN + 1))

usage() {
  cat <<'EOF'
Usage:
  preview-wsl.sh deploy-dir <id> <source_dir> [commit_sha]
  preview-wsl.sh stop <id>
  preview-wsl.sh list
  preview-wsl.sh gc [max_age_hours]
  preview-wsl.sh logs <id> [app|tunnel]
EOF
}

validate_id() {
  local id="$1"
  if [[ ! "$id" =~ ^[a-z0-9][a-z0-9-]{0,31}$ ]]; then
    echo "Error: invalid preview id '$id' (must match ^[a-z0-9][a-z0-9-]{0,31}$)" >&2
    exit 1
  fi
}

port_in_use() {
  local port="$1"
  local self_id="$2"

  # Check active/claimed ports in other preview metadata files.
  local meta
  for meta in "$STATE_DIR_BASE"/*/meta.json; do
    [ -f "$meta" ] || continue
    local other_id
    other_id=$(basename "$(dirname "$meta")")
    [ "$other_id" = "$self_id" ] && continue
    local other_port
    other_port=$(jq -r '.port // empty' "$meta" 2>/dev/null || true)
    if [ "$other_port" = "$port" ]; then
      return 0
    fi
  done

  # Check actual listening sockets.
  if ss -ltnH 2>/dev/null | awk '{print $4}' | grep -qE "(:|\\.)${port}$"; then
    return 0
  fi

  return 1
}

allocate_port() {
  local id="$1"
  local meta="$STATE_DIR_BASE/$id/meta.json"
  if [ -f "$meta" ]; then
    local existing
    existing=$(jq -r '.port // empty' "$meta" 2>/dev/null || true)
    if [[ "$existing" =~ ^[0-9]+$ ]] && [ "$existing" -ge "$PORT_MIN" ] && [ "$existing" -le "$PORT_MAX" ]; then
      echo "$existing"
      return 0
    fi
  fi

  local offset=0
  if [[ "$id" =~ ^pr-([0-9]+)$ ]]; then
    offset=$((10#${BASH_REMATCH[1]} % PORT_SPAN))
  else
    local cksum_val
    cksum_val=$(printf '%s' "$id" | cksum | awk '{print $1}')
    offset=$((cksum_val % PORT_SPAN))
  fi

  local i candidate
  for ((i = 0; i < PORT_SPAN; i++)); do
    candidate=$((PORT_MIN + ((offset + i) % PORT_SPAN)))
    if ! port_in_use "$candidate" "$id"; then
      echo "$candidate"
      return 0
    fi
  done

  echo "Error: no free ports in ${PORT_MIN}..${PORT_MAX}" >&2
  exit 1
}

cmd_deploy_dir() {
  local id="${1:-}"
  local source_dir="${2:-}"
  local commit_sha="${3:-}"
  if [ -z "$id" ] || [ -z "$source_dir" ]; then
    usage >&2
    exit 1
  fi
  validate_id "$id"

  if [ ! -d "$source_dir" ]; then
    echo "Error: source directory '$source_dir' does not exist" >&2
    exit 1
  fi
  source_dir=$(cd "$source_dir" && pwd)

  if [ -z "$commit_sha" ] && [ -d "$source_dir/.git" ]; then
    commit_sha=$(git -C "$source_dir" rev-parse --short=12 HEAD 2>/dev/null || true)
  fi

  mkdir -p "$APPS_DIR" "$STATE_DIR_BASE/$id"
  local app_dir="$APPS_DIR/$id"
  local state_dir="$STATE_DIR_BASE/$id"
  local port
  port=$(allocate_port "$id")

  echo "==> Syncing source to $app_dir (port $port)..."
  mkdir -p "$app_dir"
  rsync -a --delete \
    --exclude='.git' \
    --exclude='.venv' \
    --exclude='chatbot/web/node_modules' \
    --exclude='data/*.duckdb*' \
    --exclude='data/chatbot_cache' \
    --exclude='data/memory' \
    --exclude='.env' \
    --exclude='.pytest_cache' \
    --exclude='__pycache__' \
    --exclude='.claude' \
    "$source_dir/" "$app_dir/"
  mkdir -p "$app_dir/data"

  echo "==> Building frontend in $app_dir/chatbot/web..."
  (
    cd "$app_dir/chatbot/web"
    npm ci --no-audit --no-fund
    npx vite build --outDir ../static --emptyOutDir
  )

  echo "==> Syncing Python environment in $app_dir..."
  (
    cd "$app_dir"
    uv sync --frozen --no-dev
  )

  echo "==> Writing systemd environment ($state_dir/env)..."
  (
    umask 077
    cat > "$state_dir/env" <<EOF
CHATBOT_HOST=127.0.0.1
CHATBOT_PORT=${port}
CHATBOT_TRUST_PROXY=1
CHATBOT_COLLECT=0
COLLECTOR_DB=${app_dir}/data/smart_nicosia.duckdb
CHATBOT_COMMIT=${commit_sha}
EOF
  )

  echo "==> Starting nicosia-preview-app@${id}.service..."
  systemctl --user restart "nicosia-preview-app@${id}.service"

  local local_ok=0
  local i
  for ((i = 1; i <= 45; i++)); do
    if curl -fsS --max-time 2 "http://127.0.0.1:${port}/healthz" >/dev/null 2>&1; then
      local_ok=1
      break
    fi
    sleep 1
  done

  if [ "$local_ok" != "1" ]; then
    echo "Error: local chatbot healthcheck failed on 127.0.0.1:${port}/healthz after 45s" >&2
    journalctl --user -u "nicosia-preview-app@${id}.service" -n 40 --no-pager >&2 || true
    exit 1
  fi
  echo "    Local healthcheck OK: http://127.0.0.1:${port}/healthz"

  echo "==> Starting nicosia-preview-tunnel@${id}.service..."
  : > "$state_dir/tunnel.log"
  systemctl --user restart "nicosia-preview-tunnel@${id}.service"

  local tunnel_url=""
  for ((i = 1; i <= 30; i++)); do
    tunnel_url=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$state_dir/tunnel.log" | tail -n 1 || true)
    if [ -n "$tunnel_url" ]; then
      break
    fi
    sleep 1
  done

  if [ -z "$tunnel_url" ]; then
    echo "Error: cloudflared did not publish a trycloudflare.com URL within 30s" >&2
    tail -n 40 "$state_dir/tunnel.log" >&2 || true
    exit 1
  fi
  echo "    Tunnel URL registered: $tunnel_url"

  local public_ok=0
  for ((i = 1; i <= 15; i++)); do
    if curl -fsS --max-time 5 "${tunnel_url}/healthz" >/dev/null 2>&1; then
      public_ok=1
      break
    fi
    sleep 2
  done

  if [ "$public_ok" = "1" ]; then
    echo "    Public healthcheck OK: ${tunnel_url}/healthz"
  else
    echo "Warning: local healthcheck OK and tunnel URL registered (${tunnel_url}), but public DNS/edge check timed out (propagation may still be completing)." >&2
  fi

  local now_epoch now_iso
  now_epoch=$(date +%s)
  now_iso=$(date -u +%Y-%m-%dT%H:%M:%SZ)

  jq -n \
    --arg id "$id" \
    --argjson port "$port" \
    --arg url "$tunnel_url" \
    --arg commit "$commit_sha" \
    --argjson started_at "$now_epoch" \
    --arg started_at_iso "$now_iso" \
    --arg app_dir "$app_dir" \
    '{id: $id, port: $port, url: $url, commit: $commit, started_at: $started_at, started_at_iso: $started_at_iso, app_dir: $app_dir}' \
    > "$state_dir/meta.json"

  echo
  echo "Preview ready:"
  echo "  ID:     $id"
  echo "  Port:   $port"
  echo "  Commit: ${commit_sha:-unknown}"
  echo "  URL:    $tunnel_url"

  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    {
      echo "preview_id=$id"
      echo "preview_port=$port"
      echo "preview_url=$tunnel_url"
    } >> "$GITHUB_OUTPUT"
  fi
}

cmd_stop() {
  local id="${1:-}"
  if [ -z "$id" ]; then
    usage >&2
    exit 1
  fi
  validate_id "$id"

  systemctl --user stop "nicosia-preview-tunnel@${id}.service" "nicosia-preview-app@${id}.service" 2>/dev/null || true
  systemctl --user reset-failed "nicosia-preview-tunnel@${id}.service" "nicosia-preview-app@${id}.service" 2>/dev/null || true
  rm -rf "$APPS_DIR/$id" "$STATE_DIR_BASE/$id"
  echo "Stopped and cleaned up preview '$id'."
}

cmd_list() {
  echo "| ID | Port | App | Tunnel | Commit | URL |"
  echo "| :--- | :--- | :--- | :--- | :--- | :--- |"

  local meta found=0
  for meta in "$STATE_DIR_BASE"/*/meta.json; do
    [ -f "$meta" ] || continue
    found=1
    local id port url commit app_state tunnel_state
    id=$(jq -r '.id // "-"' "$meta")
    port=$(jq -r '.port // "-"' "$meta")
    url=$(jq -r '.url // "-"' "$meta")
    commit=$(jq -r '.commit // "-"' "$meta")
    [ -z "$commit" ] && commit="-"
    app_state=$(systemctl --user is-active "nicosia-preview-app@${id}.service" 2>/dev/null || true)
    tunnel_state=$(systemctl --user is-active "nicosia-preview-tunnel@${id}.service" 2>/dev/null || true)
    echo "| \`$id\` | $port | $app_state | $tunnel_state | \`${commit:0:12}\` | $url |"
  done

  if [ "$found" = "0" ]; then
    echo "| *(none)* | - | - | - | - | - |"
  fi
}

cmd_gc() {
  local max_age_hours="${1:-48}"
  if [[ ! "$max_age_hours" =~ ^[0-9]+$ ]]; then
    echo "Error: max_age_hours must be an integer" >&2
    exit 1
  fi

  local now_epoch cutoff
  now_epoch=$(date +%s)
  cutoff=$((now_epoch - max_age_hours * 3600))

  local meta
  for meta in "$STATE_DIR_BASE"/*/meta.json; do
    [ -f "$meta" ] || continue
    local id started_at
    id=$(jq -r '.id // empty' "$meta")
    started_at=$(jq -r '.started_at // 0' "$meta")
    if [ -n "$id" ] && [[ "$started_at" =~ ^[0-9]+$ ]] && [ "$started_at" -lt "$cutoff" ]; then
      echo "Garbage-collecting stale preview '$id' (started_at=$started_at < cutoff=$cutoff)..."
      cmd_stop "$id"
    fi
  done
}

cmd_logs() {
  local id="${1:-}"
  local target="${2:-app}"
  if [ -z "$id" ]; then
    usage >&2
    exit 1
  fi
  validate_id "$id"

  case "$target" in
    app)
      journalctl --user -u "nicosia-preview-app@${id}.service" -n 80 --no-pager
      ;;
    tunnel)
      local log_file="$STATE_DIR_BASE/$id/tunnel.log"
      if [ -f "$log_file" ]; then
        tail -n 80 "$log_file"
      else
        journalctl --user -u "nicosia-preview-tunnel@${id}.service" -n 80 --no-pager
      fi
      ;;
    *)
      echo "Error: log target must be 'app' or 'tunnel'" >&2
      exit 1
      ;;
  esac
}

subcmd="${1:-}"
[ -n "$subcmd" ] || { usage >&2; exit 1; }
shift

case "$subcmd" in
  deploy-dir) cmd_deploy_dir "$@" ;;
  stop) cmd_stop "$@" ;;
  list) cmd_list "$@" ;;
  gc) cmd_gc "$@" ;;
  logs) cmd_logs "$@" ;;
  -h|--help|help) usage ;;
  *)
    echo "Unknown subcommand: $subcmd" >&2
    usage >&2
    exit 1
    ;;
esac
