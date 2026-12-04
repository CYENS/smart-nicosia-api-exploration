#!/usr/bin/env bash
set -euo pipefail

if [ -n "${LIVEKIT_URL:-}" ] && [ -n "${LIVEKIT_API_KEY:-}" ] && [ -n "${LIVEKIT_API_SECRET:-}" ]; then
  /app/.venv/bin/chatbot &
  chatbot_pid=$!
  /app/.venv/bin/chatbot-livekit start &
  livekit_pid=$!

  shutdown() {
    kill -TERM "$livekit_pid" "$chatbot_pid" 2>/dev/null || true
    wait "$livekit_pid" 2>/dev/null || true
    wait "$chatbot_pid" 2>/dev/null || true
  }
  trap shutdown SIGTERM SIGINT

  wait -n "$chatbot_pid" "$livekit_pid"
  status=$?
  shutdown
  exit "$status"
fi

exec /app/.venv/bin/chatbot
