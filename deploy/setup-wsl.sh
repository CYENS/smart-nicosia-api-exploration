#!/usr/bin/env bash
# Sets up the Nicosia digital twin inside Ubuntu WSL2 with Docker Compose and a Named Cloudflare Tunnel.
# See deploy/wsl-cloudflare.md. Safe to re-run: skips completed steps.
set -euo pipefail

REPO=${REPO:-https://github.com/CYENS/smart-nicosia-api-exploration.git}
BRANCH=${BRANCH:-main}
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

if ! command -v docker >/dev/null || ! docker info >/dev/null 2>&1; then
  echo "Docker is not running or not reachable from this WSL2 distro."
  echo "  - If using Docker Desktop: open Docker Desktop -> Settings -> Resources -> WSL Integration and enable your Ubuntu distro."
  echo "  - If using Docker Engine inside WSL2: enable systemd in /etc/wsl.conf and start docker (sudo systemctl enable --now docker)."
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "Docker Compose v2 ('docker compose') is required. Update Docker Desktop or install docker-compose-plugin."
  exit 1
fi

if [ -f "$PWD/compose.tunnel.yaml" ]; then
  DIR="$PWD"
elif [ -f "$SCRIPT_DIR/../compose.tunnel.yaml" ]; then
  DIR=$(cd "$SCRIPT_DIR/.." && pwd)
else
  DIR=${DIR:-$HOME/smart-nicosia}
  if [ ! -d "$DIR/.git" ]; then
    git clone --branch "$BRANCH" "$REPO" "$DIR"
  fi
fi

cd "$DIR"

if [ ! -f .env ]; then
  session_secret=$(openssl rand -hex 32)
  (umask 077 && cat > .env <<EOF
COMPOSE_FILE=compose.tunnel.yaml
ANTHROPIC_API_KEY=
GOOGLE_MAPS_API_KEY=
CHATBOT_USERS=
CHATBOT_SESSION_SECRET=${session_secret}
CHATBOT_ADMIN_PASSWORD=
CHATBOT_COLLECT=1
CHATBOT_TRUST_PROXY=1
CLOUDFLARE_TUNNEL_TOKEN=
EOF
  )
fi

missing=()
for key in ANTHROPIC_API_KEY CHATBOT_USERS CHATBOT_ADMIN_PASSWORD CLOUDFLARE_TUNNEL_TOKEN; do
  val=$(grep -E "^${key}=" .env | tail -n 1 | cut -d= -f2- || true)
  if [ -z "${val//[[:space:]]/}" ]; then
    missing+=("$key")
  fi
done

if [ ${#missing[@]} -gt 0 ]; then
  echo
  echo "Created/checked $DIR/.env. Fill in these required values before starting:"
  for key in "${missing[@]}"; do
    echo "  - $key"
  done
  echo
  echo "Tips:"
  echo "  1. Generate a colleague login hash for CHATBOT_USERS:"
  echo "       uv run python -m chatbot.auth hash cyens"
  echo "     (or with Docker: docker run --rm -it ghcr.io/cyens/smart-nicosia-chatbot:latest /app/.venv/bin/python -m chatbot.auth hash cyens)"
  echo "  2. In Cloudflare Zero Trust -> Networks -> Tunnels, create a Cloudflared tunnel,"
  echo "     copy its token into CLOUDFLARE_TUNNEL_TOKEN, and set its Public Hostname service to:"
  echo "       HTTP -> chatbot:8000"
  echo "  3. Re-run: bash $DIR/deploy/setup-wsl.sh"
  exit 0
fi

local_port=$(grep -E '^CHATBOT_LOCAL_PORT=' .env | tail -n 1 | cut -d= -f2- || true)
local_port=${local_port:-8000}

docker compose -f compose.tunnel.yaml up -d --build </dev/null

echo "Waiting for chatbot healthcheck on http://127.0.0.1:${local_port}/healthz ..."
healthy=0
for _ in $(seq 1 30); do
  if curl -fsS -m 2 "http://127.0.0.1:${local_port}/healthz" >/dev/null 2>&1; then
    healthy=1
    break
  fi
  sleep 2
done

echo
if [ "$healthy" = "1" ]; then
  echo "Ready locally at http://127.0.0.1:${local_port} and externally via your Cloudflare Tunnel hostname."
else
  echo "Containers started, but /healthz did not respond within 60 s (first build/warm-up may still be finishing)."
fi
echo "Logs: cd $DIR && docker compose -f compose.tunnel.yaml logs -f chatbot cloudflared"
