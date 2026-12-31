#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

echo "[Trackside] Pulling latest changes..."
git pull --ff-only

echo "[Trackside] Updating Python dependencies..."
.venv/bin/pip install -r requirements.txt

echo "[Trackside] Reloading PM2 processes..."
pm2 startOrReload ecosystem.config.js --update-env
pm2 save

echo "[Trackside] Deploy complete."
