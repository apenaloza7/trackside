#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

echo "[garminDash] Pulling latest changes..."
git pull --ff-only

echo "[garminDash] Updating Python dependencies..."
.venv/bin/pip install -r requirements.txt

echo "[garminDash] Reloading PM2 processes..."
pm2 startOrReload ecosystem.config.js --update-env
pm2 save

echo "[garminDash] Deploy complete."
