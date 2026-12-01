#!/usr/bin/env bash
# Manage isolated dev / feature preview builds in WSL2 Docker with optional quick-tunnel links.
set -euo pipefail

if [ -n "${PREVIEW_REPO_ROOT:-}" ]; then
  REPO_ROOT="$PREVIEW_REPO_ROOT"
else
  SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]:-$0}")" && pwd)
  REPO_ROOT=$(cd -- "$SCRIPT_DIR/.." && pwd)
fi
COMPOSE_FILE="$REPO_ROOT/compose.preview.yaml"

usage() {
  cat <<'EOF'
Usage:
  deploy/preview.sh up [slot] [--port PORT] [--env-file PATH] [--no-tunnel]
  deploy/preview.sh down [slot]
  deploy/preview.sh url [slot]
  deploy/preview.sh ls

Slots & default ports:
  dev   -> 127.0.0.1:8110
  feat  -> 127.0.0.1:8120
  other -> 127.0.0.1:8130
EOF
}

default_port_for() {
  case "$1" in
    dev) echo "8110" ;;
    feat) echo "8120" ;;
    *) echo "8130" ;;
  esac
}

sanitize_slot() {
  local raw="${1:-feat}"
  raw=$(printf '%s' "$raw" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9-]+/-/g; s/^-+//; s/-+$//')
  printf '%s' "${raw:-feat}"
}

has_auth_in_env() {
  local f="$1"
  [ -f "$f" ] || return 1
  grep -Eq '^[[:space:]]*(CHATBOT_USERS|CHATBOT_PASSWORD)[[:space:]]*=[[:space:]]*[^[:space:]#]+' "$f"
}

resolve_env_file() {
  local explicit="$1"
  local use_tunnel="$2"
  if [ -n "$explicit" ]; then
    if [ ! -f "$explicit" ]; then
      echo "Error: env file not found: $explicit" >&2
      exit 1
    fi
    printf '%s' "$explicit"
    return
  fi

  local local_env="$REPO_ROOT/.env"
  local wsl_prod_env="$HOME/projects/smart-nicosia-api-exploration/.env"

  if [ -f "$local_env" ] && { has_auth_in_env "$local_env" || [ "$use_tunnel" = "0" ]; }; then
    printf '%s' "$local_env"
    return
  fi
  if [ -f "$wsl_prod_env" ]; then
    printf '%s' "$wsl_prod_env"
    return
  fi
  if [ -f "$local_env" ]; then
    printf '%s' "$local_env"
    return
  fi
  echo "Error: no .env file found in $REPO_ROOT or $HOME/projects/smart-nicosia-api-exploration" >&2
  exit 1
}

find_tunnel_url() {
  local project="$1"
  docker compose -p "$project" -f "$COMPOSE_FILE" --profile tunnel logs --no-color tunnel 2>/dev/null \
    | grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' | tail -n 1 || true
}

cmd_up() {
  local slot="feat"
  local port=""
  local env_file=""
  local use_tunnel="1"

  if [ $# -gt 0 ] && [[ "${1:-}" != --* ]]; then
    slot="$1"
    shift
  fi
  slot=$(sanitize_slot "$slot")

  while [ $# -gt 0 ]; do
    case "$1" in
      --port)
        port="${2:?--port requires a value}"
        shift 2
        ;;
      --env-file)
        env_file="${2:?--env-file requires a path}"
        shift 2
        ;;
      --no-tunnel)
        use_tunnel="0"
        shift
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      *)
        echo "Unknown option: $1" >&2
        usage
        exit 1
        ;;
    esac
  done

  port="${port:-$(default_port_for "$slot")}"
  env_file=$(resolve_env_file "$env_file" "$use_tunnel")

  if [ "$use_tunnel" = "1" ] && ! has_auth_in_env "$env_file"; then
    echo "Refusing to open a public quick tunnel without CHATBOT_USERS or CHATBOT_PASSWORD in $env_file." >&2
    echo "Pass --no-tunnel for localhost-only access, or pass --env-file with auth configured." >&2
    exit 1
  fi

  local project="nicosia-preview-${slot}"
  local commit=""
  if git -C "$REPO_ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    commit=$(git -C "$REPO_ROOT" rev-parse --short=12 HEAD 2>/dev/null || true)
  fi

  export PREVIEW_SLOT="$slot"
  export PREVIEW_PORT="$port"
  export PREVIEW_CONTEXT="$REPO_ROOT"
  export PREVIEW_ENV_FILE="$env_file"
  export CHATBOT_COMMIT="$commit"

  local profile_args=()
  if [ "$use_tunnel" = "1" ]; then
    profile_args=(--profile tunnel)
  fi

  echo "Building and starting preview '$slot' ($project) on 127.0.0.1:$port..."
  docker compose -p "$project" -f "$COMPOSE_FILE" "${profile_args[@]}" up -d --build --remove-orphans

  local cid
  cid=$(docker compose -p "$project" -f "$COMPOSE_FILE" ps -q chatbot)
  if [ -z "$cid" ]; then
    echo "Error: chatbot container did not start for $project" >&2
    exit 1
  fi

  echo "Waiting for preview '$slot' healthcheck..."
  local healthy="0"
  for _ in $(seq 1 40); do
    local st
    st=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" 2>/dev/null || true)
    if [ "$st" = "healthy" ]; then
      healthy="1"
      break
    fi
    if [ "$st" = "exited" ] || [ "$st" = "dead" ]; then
      echo "Container stopped unexpectedly ($st). Recent logs:" >&2
      docker logs --tail 40 "$cid" >&2 || true
      exit 1
    fi
    sleep 2
  done

  if [ "$healthy" != "1" ]; then
    echo "Timed out waiting for healthy chatbot container. Recent logs:" >&2
    docker logs --tail 40 "$cid" >&2 || true
    exit 1
  fi

  local tunnel_url=""
  if [ "$use_tunnel" = "1" ]; then
    echo "Waiting for quick-tunnel HTTPS URL..."
    for _ in $(seq 1 20); do
      tunnel_url=$(find_tunnel_url "$project")
      if [ -n "$tunnel_url" ] && docker compose -p "$project" -f "$COMPOSE_FILE" --profile tunnel logs --no-color tunnel 2>/dev/null | grep -q "Registered tunnel connection"; then
        break
      fi
      sleep 2
    done
  fi

  echo ""
  echo "Preview '$slot' is ready:"
  echo "  Local URL : http://127.0.0.1:${port}"
  if [ "$use_tunnel" = "1" ]; then
    if [ -n "$tunnel_url" ]; then
      echo "  Public URL: ${tunnel_url}"
    else
      echo "  Public URL: (pending; check with: deploy/preview.sh url $slot)"
    fi
  fi
}

cmd_down() {
  local slot
  slot=$(sanitize_slot "${1:-feat}")
  local project="nicosia-preview-${slot}"
  export PREVIEW_SLOT="$slot"
  export PREVIEW_CONTEXT="$REPO_ROOT"
  export PREVIEW_ENV_FILE="$REPO_ROOT/.env.example"
  docker compose -p "$project" -f "$COMPOSE_FILE" --profile tunnel down --remove-orphans
}

cmd_url() {
  local slot
  slot=$(sanitize_slot "${1:-feat}")
  local project="nicosia-preview-${slot}"
  local cid
  cid=$(docker compose -p "$project" -f "$COMPOSE_FILE" ps -q chatbot 2>/dev/null || true)
  if [ -z "$cid" ]; then
    echo "Preview '$slot' is not running." >&2
    exit 1
  fi
  local host_port
  host_port=$(docker port "$cid" 8000/tcp 2>/dev/null | head -n 1 | awk -F: '{print $NF}')
  local tunnel_url
  tunnel_url=$(find_tunnel_url "$project")
  echo "Preview '$slot':"
  if [ -n "$host_port" ]; then
    echo "  Local URL : http://127.0.0.1:${host_port}"
  fi
  if [ -n "$tunnel_url" ]; then
    echo "  Public URL: ${tunnel_url}"
  fi
}

cmd_ls() {
  docker ps --filter "name=nicosia-preview-" --format "table {{.Names}}\t{{.Image}}\t{{.Ports}}\t{{.Status}}"
}

cmd="${1:-help}"
shift || true
case "$cmd" in
  up) cmd_up "$@" ;;
  down) cmd_down "$@" ;;
  url) cmd_url "$@" ;;
  ls|list) cmd_ls ;;
  -h|--help|help) usage ;;
  *)
    echo "Unknown command: $cmd" >&2
    usage
    exit 1
    ;;
esac
