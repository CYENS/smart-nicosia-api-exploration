#!/usr/bin/env bash
# Nightly hot snapshot of DuckDB + collector_controls.json, optionally uploaded via rclone.
set -euo pipefail

APP_DIR=${APP_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}
BACKUP_DIR=${BACKUP_DIR:-$HOME/backups/smart-nicosia}
BACKUP_KEEP_DAYS=${BACKUP_KEEP_DAYS:-14}
BACKUP_REMOTE=${BACKUP_REMOTE:-}
HEALTHCHECK_BACKUP_URL=${HEALTHCHECK_BACKUP_URL:-}

cd "$APP_DIR"
if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

ts=$(date -u +%Y%m%dT%H%M%SZ)
stage=$(mktemp -d)
container_tmp="/tmp/backup-$$"
trap 'rm -rf "$stage"' EXIT

mkdir -p "$BACKUP_DIR"

docker compose exec -T chatbot mkdir -p "$container_tmp"
docker compose exec -T chatbot /app/.venv/bin/python -m collector.backup "$container_tmp/smart_nicosia.duckdb"
docker compose cp "chatbot:${container_tmp}/smart_nicosia.duckdb" "$stage/smart_nicosia.duckdb"
docker compose cp "chatbot:${container_tmp}/collector_controls.json" "$stage/collector_controls.json" 2>/dev/null || true
docker compose exec -T chatbot rm -rf "$container_tmp"

archive="${BACKUP_DIR}/smart-nicosia-${ts}.tar.gz"
tar -C "$stage" -czf "$archive" .

if [ -n "$BACKUP_REMOTE" ] && command -v rclone >/dev/null; then
  rclone copy "$archive" "$BACKUP_REMOTE"
fi

find "$BACKUP_DIR" -maxdepth 1 -type f -name 'smart-nicosia-*.tar.gz' -mtime +"$BACKUP_KEEP_DAYS" -delete

if [ -n "$HEALTHCHECK_BACKUP_URL" ]; then
  curl -fsS -m 10 --retry 3 "$HEALTHCHECK_BACKUP_URL" >/dev/null || true
fi

echo "Backup written: $archive"
