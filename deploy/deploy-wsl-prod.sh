#!/usr/bin/env bash
# Pre-pulls a new GHCR image while prod serves traffic, swaps only the chatbot container,
# verifies /healthz, and rolls back to the previous image if startup fails.
set -euo pipefail

TARGET_IMAGE="${TARGET_IMAGE:-}"
SKIP_PULL="${SKIP_PULL:-0}"
PROD_DIR="${PROD_DIR:-/home/tom/projects/smart-nicosia-api-exploration}"
GHCR_USER="${GHCR_USER:-}"
GHCR_TOKEN="${GHCR_TOKEN:-}"
PUBLIC_HEALTH_URL="${PUBLIC_HEALTH_URL:-https://inicosia.chrysostomos-chadjiminas.com/healthz}"

if [ -z "$TARGET_IMAGE" ]; then
  echo "Error: TARGET_IMAGE is required (e.g. ghcr.io/cyens/smart-nicosia-api-exploration-chatbot:sha-...)" >&2
  exit 1
fi

if [ ! -d "$PROD_DIR" ] || [ ! -f "$PROD_DIR/compose.tunnel.yaml" ]; then
  echo "Error: PROD_DIR '$PROD_DIR' does not contain compose.tunnel.yaml" >&2
  exit 1
fi

if [ ! -f "$PROD_DIR/.env" ]; then
  echo "Error: $PROD_DIR/.env not found" >&2
  exit 1
fi

if ! docker info >/dev/null 2>&1; then
  echo "Error: Docker daemon is not reachable" >&2
  exit 1
fi

cd "$PROD_DIR"

local_port=$(grep -E '^[[:space:]]*CHATBOT_LOCAL_PORT=' .env | tail -n 1 | cut -d= -f2- | tr -d '[:space:]\r' || true)
local_port=${local_port:-8000}

if [ "$SKIP_PULL" = "1" ]; then
  echo "==> Using local Docker image $TARGET_IMAGE (SKIP_PULL=1)..."
  if ! docker image inspect "$TARGET_IMAGE" >/dev/null 2>&1; then
    echo "Error: local Docker image '$TARGET_IMAGE' not found" >&2
    exit 1
  fi
else
  # Pull through a throwaway Docker config, never the runner user's own. A login stored there
  # outlives this job, and once the job's token expires ghcr.io answers every later pull with
  # "denied", even for the public base image the next build starts from. The throwaway config
  # sits in a private temp folder and is removed as soon as the pull is done.
  pull_config=$(mktemp -d)
  trap 'rm -rf "$pull_config"' EXIT

  if [ -n "$GHCR_TOKEN" ]; then
    echo "==> Logging in to ghcr.io for this pull only..."
    printf '%s\n' "$GHCR_TOKEN" | DOCKER_CONFIG="$pull_config" docker login ghcr.io -u "${GHCR_USER:-github}" --password-stdin >/dev/null
  fi

  echo "==> Pre-pulling $TARGET_IMAGE while production stays live..."
  DOCKER_CONFIG="$pull_config" docker pull "$TARGET_IMAGE"

  rm -rf "$pull_config"
  trap - EXIT
fi

prev_image=$(docker inspect --format '{{.Config.Image}}' nicosia-chatbot-1 2>/dev/null || true)
if [ -z "$prev_image" ] && [ -f "$PROD_DIR/.deploy-current" ]; then
  prev_image=$(tr -d '[:space:]\r' < "$PROD_DIR/.deploy-current" || true)
fi
echo "    Previous image: ${prev_image:-none}"

if [ -d "$PROD_DIR/.git" ]; then
  if [ -z "$(git -C "$PROD_DIR" status --porcelain --untracked-files=no 2>/dev/null || true)" ]; then
    echo "==> Fast-forwarding $PROD_DIR to origin/main..."
    if ! GIT_TERMINAL_PROMPT=0 git -C "$PROD_DIR" fetch origin main || ! GIT_TERMINAL_PROMPT=0 git -C "$PROD_DIR" pull --ff-only origin main; then
      echo "Warning: git fast-forward failed; continuing with existing compose.tunnel.yaml" >&2
    fi
  else
    echo "Warning: $PROD_DIR has tracked modifications; skipping git pull and using existing compose.tunnel.yaml" >&2
  fi
fi

echo "==> Swapping nicosia-chatbot-1 to $TARGET_IMAGE (cloudflared untouched)..."
CHATBOT_IMAGE="$TARGET_IMAGE" docker compose -f compose.tunnel.yaml up -d --no-deps --no-build chatbot

cloudflared_running=$(docker inspect --format '{{.State.Running}}' nicosia-cloudflared-1 2>/dev/null || echo false)
if [ "$cloudflared_running" != "true" ]; then
  echo "==> Starting nicosia-cloudflared-1..."
  CHATBOT_IMAGE="$TARGET_IMAGE" docker compose -f compose.tunnel.yaml up -d --no-deps cloudflared
fi

echo "==> Waiting for http://127.0.0.1:${local_port}/healthz ..."
healthy=0
for _ in $(seq 1 30); do
  if curl -fsS --max-time 3 "http://127.0.0.1:${local_port}/healthz" >/dev/null 2>&1; then
    healthy=1
    break
  fi
  sleep 2
done

if [ "$healthy" = "1" ]; then
  printf '%s\n' "$TARGET_IMAGE" > "$PROD_DIR/.deploy-current"
  docker tag "$TARGET_IMAGE" ghcr.io/cyens/smart-nicosia-chatbot:latest >/dev/null 2>&1 || true
  docker image prune -f --filter "until=72h" >/dev/null 2>&1 || true

  # Keep the 5 most recent local nicosia-chatbot:sha-* tags for fast rollbacks; remove older ones.
  kept=0
  while IFS= read -r old_img; do
    [ -n "$old_img" ] || continue
    kept=$((kept + 1))
    if [ "$kept" -le 5 ] || [ "$old_img" = "$TARGET_IMAGE" ] || [ "$old_img" = "$prev_image" ]; then
      continue
    fi
    docker rmi "$old_img" >/dev/null 2>&1 || true
  done < <(docker images --format '{{.CreatedAt}}|{{.Repository}}:{{.Tag}}' nicosia-chatbot 2>/dev/null \
    | grep '^[^|]*|nicosia-chatbot:sha-' | sort -r | cut -d'|' -f2)

  public_status="skipped"
  if [ -n "$PUBLIC_HEALTH_URL" ]; then
    if public_body=$(curl -fsS --max-time 10 "$PUBLIC_HEALTH_URL" 2>&1); then
      public_status="OK (${public_body})"
    else
      public_status="warning: ${public_body}"
      echo "Warning: public healthcheck ($PUBLIC_HEALTH_URL) failed: ${public_body}" >&2
    fi
  fi

  echo "Deployed $TARGET_IMAGE cleanly. Public health: $public_status"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    {
      echo "### Production WSL2 Deploy Complete"
      echo ""
      echo "- **Image:** \`${TARGET_IMAGE}\`"
      echo "- **Previous image:** \`${prev_image:-none}\`"
      echo "- **Local health:** \`http://127.0.0.1:${local_port}/healthz\` OK"
      echo "- **Public health (${PUBLIC_HEALTH_URL}):** ${public_status}"
    } >> "$GITHUB_STEP_SUMMARY"
  fi
  exit 0
fi

echo "Error: healthcheck failed for $TARGET_IMAGE on 127.0.0.1:${local_port}/healthz" >&2
docker compose -f compose.tunnel.yaml logs --tail=50 chatbot >&2 || true

if [ -n "$prev_image" ] && [ "$prev_image" != "$TARGET_IMAGE" ]; then
  echo "==> Rolling back to $prev_image..." >&2
  CHATBOT_IMAGE="$prev_image" docker compose -f compose.tunnel.yaml up -d --no-deps --no-build chatbot
  for _ in $(seq 1 20); do
    if curl -fsS --max-time 3 "http://127.0.0.1:${local_port}/healthz" >/dev/null 2>&1; then
      echo "Rollback to $prev_image succeeded." >&2
      break
    fi
    sleep 2
  done
fi

exit 1
