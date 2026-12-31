#!/usr/bin/env sh
set -eu

# Allow one-off commands such as:
#   docker compose run --rm trackside garmin-mcp-auth
if [ "$#" -gt 0 ]; then
  exec "$@"
fi

HOST="${HOST:-0.0.0.0}"
PORT="${PORT:-8081}"
ENABLE_SYNC_SCHEDULER="${ENABLE_SYNC_SCHEDULER:-true}"

SCHEDULER_PID=""
cleanup() {
  if [ -n "$SCHEDULER_PID" ]; then
    kill "$SCHEDULER_PID" 2>/dev/null || true
  fi
}
trap cleanup TERM INT EXIT

if [ "$ENABLE_SYNC_SCHEDULER" = "true" ] || [ "$ENABLE_SYNC_SCHEDULER" = "1" ]; then
  python /app/scripts/sync_scheduler.py &
  SCHEDULER_PID=$!
fi

uvicorn backend.main:app --host "$HOST" --port "$PORT" &
SERVER_PID=$!

wait "$SERVER_PID"
