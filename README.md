# garminDash

Personal Garmin training dashboard, scheduled sync service, and AI Coach built for a Raspberry Pi 5 (2 GB RAM) behind Tailscale.

- **Backend:** FastAPI + SQLite (WAL) + `taxuspt/garmin_mcp` + Anthropic Claude API (`Auto | Fast | Coach` routing, ~20 core MCP tools + on-demand search across all 150+ tools, approval gate for workout pushes).
- **Frontend:** Mobile-first React + Vite + TypeScript PWA compiled on your Mac into `backend/static/` (zero Node runtime on the Pi).
- **Hosting:** PM2 on `127.0.0.1:8081` (alongside `homeDash` on `:8080`) + `tailscale serve` HTTPS + PM2 scheduled sync daily at 2:00 PM and 10:00 PM (`America/New_York`).

---

## Local Development (Mac)

```bash
# 1. Create Python 3.12 virtual environment and install backend deps
python3.12 -m venv .venv   # or: uv venv --python 3.12 .venv
.venv/bin/pip install -r requirements.txt

# 2. Configure environment
cp .env.example .env
# Add ANTHROPIC_API_KEY when ready (Dashboard + Garmin Sync work without it)

# 3. Build frontend static bundle
cd frontend && npm install && npm run build && cd ..

# 4. Run server locally
.venv/bin/python -m uvicorn backend.main:app --host 127.0.0.1 --port 8081 --reload
```

Open `http://127.0.0.1:8081` (or run `cd frontend && npm run dev` for hot reload on `:5173`, proxying `/api` to `:8081`).

---

## Deploy on Raspberry Pi 5 (2 GB RAM)

```bash
git clone <your-private-repo-url> ~/garminDash
cd ~/garminDash

# 1. Python venv + deps (no Node needed on Pi)
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt

# 2. One-time Garmin auth (or copy ~/.garminconnect from Mac)
.venv/bin/garmin-mcp-auth
chmod 600 ~/.garminconnect/*

# 3. Configure secrets
cp .env.example .env
chmod 600 .env
# Edit .env and add ANTHROPIC_API_KEY

# 4. Start with PM2 (alongside homeDash)
pm2 start ecosystem.config.js
pm2 save

# 5. Expose privately over Tailscale HTTPS (blocks home Wi-Fi LAN)
tailscale serve --bg http://127.0.0.1:8081
```

Future updates from your Mac:
```bash
# On Mac: rebuild frontend if changed, commit & push
cd frontend && npm run build && cd ..
git add -A && git commit -m "update" && git push

# On Pi:
cd ~/garminDash && ./scripts/deploy.sh
```
