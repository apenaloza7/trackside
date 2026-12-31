# Trackside (`garminDash`)

Self-hosted Garmin training dashboard, scheduled sync service, and AI Coach built around [**`Taxuspt/garmin_mcp`**](https://github.com/taxuspt/garmin_mcp) — designed to run privately on a Raspberry Pi, Linux box, NAS, or Mac and be accessed from your iPhone as a Home Screen PWA behind Tailscale.

> **Why I built this:** I originally ran [`Taxuspt/garmin_mcp`](https://github.com/taxuspt/garmin_mcp) through **Claude Desktop** and loved having Claude analyze my Garmin runs and build workouts — but I wanted a lightweight mobile-first interface I could pull up on my phone **on the go, whenever** (after a run, on the couch, or at the track) without needing my laptop.

<p align="center">
  <table>
    <tr>
      <td align="center">
        <img src="docs/screenshots/today.png" alt="Trackside Today Dashboard (Light Mode)" width="195" /><br />
        <sub><b>Today Dashboard</b><br />Readiness, 14d baselines & 7d volume</sub>
      </td>
      <td align="center">
        <img src="docs/screenshots/activity-splits.png" alt="Trackside Activity Detail Drawer" width="195" /><br />
        <sub><b>Activity Details</b><br />Cached HR zones & mile splits</sub>
      </td>
      <td align="center">
        <img src="docs/screenshots/coach.png" alt="Trackside AI Coach (Dark Mode)" width="195" /><br />
        <sub><b>AI Coach</b><br />Claude chat, memory & tool calls</sub>
      </td>
      <td align="center">
        <img src="docs/screenshots/workouts.png" alt="Trackside Visual Workout Builder (Dark Mode)" width="195" /><br />
        <sub><b>Workout Builder</b><br />Visual steps & one-tap watch push</sub>
      </td>
    </tr>
  </table>
</p>

## Features

- **Today Dashboard:** Training Readiness hero with 14-day personal baselines, sleep, HRV, Body Battery, weekly volume, and tap-to-expand activity details (mile splits, elevation, and HR zone breakdown cached locally in SQLite).
- **AI Training Coach (Optional):** Multi-thread Claude chat (`Auto | Fast | Coach` model routing) with persistent **Coach Memory**, a compact local **Running Digest**, and on-demand search across 150+ Garmin MCP tools.
- **Visual Workout Builder & Write Gate:** Coach-designed workouts are saved as editable drafts with a visual step editor (warmup, intervals, pace/HR targets, cooldown, calendar date) and require one-tap approval before pushing to Garmin Connect.
- **System Status & Spend Observability:** Built-in status sheet tracking uptime, scheduled sync history, Garmin OAuth token health, and monthly Claude API spend.
- **Works Without an Anthropic Key:** The Dashboard, Garmin Sync, and Activity Details work out of the box with **zero AI setup**. Add `ANTHROPIC_API_KEY` whenever you want to enable the Coach tab (prompt caching + Haiku/Sonnet routing typically keeps personal usage to pennies per month).

## Architecture

- **Backend:** FastAPI + SQLite (WAL) + [`Taxuspt/garmin_mcp`](https://github.com/taxuspt/garmin_mcp) + Anthropic Claude API
- **Frontend:** Mobile-first React + Vite + TypeScript PWA pre-compiled into `backend/static/` (no Node.js runtime needed on the host)
- **Networking:** Bound to `127.0.0.1:8081` by default — designed to sit behind `tailscale serve` HTTPS

---

## Quickstart

### Option 1: Docker Compose (Recommended — Pi, Linux, Mac, NAS)

Works on both `arm64` (Raspberry Pi 5 / Apple Silicon) and `amd64` with built-in scheduled syncs (2:00 PM & 10:00 PM in your `TZ`):

```bash
git clone https://github.com/apenaloza7/garminDash.git garminDash
cd garminDash

# 1. Create your environment file
cp .env.example .env
chmod 600 .env
# Edit .env to set TZ (and optional ANTHROPIC_API_KEY)

# 2. One-time Garmin Connect login (writes tokens to ~/.garminconnect)
mkdir -p ~/.garminconnect
docker compose run --rm trackside garmin-mcp-auth
chmod 600 ~/.garminconnect/*

# 3. Start Trackside in the background
docker compose up -d --build

# 4. (Optional) Expose privately to your iPhone via Tailscale HTTPS
tailscale serve --bg http://127.0.0.1:8081
```

Open `http://127.0.0.1:8081` (or your Tailscale HTTPS URL on your phone).

To update later:
```bash
git pull --ff-only && docker compose up -d --build
```

---

### Option 2: Bare-Metal Raspberry Pi / Linux with PM2 (Zero Node Runtime for Frontend)

```bash
git clone https://github.com/apenaloza7/garminDash.git ~/garminDash
cd ~/garminDash

# 1. Python 3.12 venv + backend deps (pre-built frontend is already in backend/static/)
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt

# 2. One-time Garmin auth (or copy ~/.garminconnect from another machine)
.venv/bin/garmin-mcp-auth
chmod 600 ~/.garminconnect/*

# 3. Configure secrets and timezone
cp .env.example .env
chmod 600 .env
# Edit .env (set TZ and optional ANTHROPIC_API_KEY)

# 4. Start web server + 2 PM / 10 PM scheduled sync with PM2
pm2 start ecosystem.config.js
pm2 save

# 5. Expose privately over Tailscale HTTPS (keeps LAN & internet blocked)
tailscale serve --bg http://127.0.0.1:8081
```

To update on the Pi later:
```bash
cd ~/garminDash && ./scripts/deploy.sh
```

---

### Option 3: Local Development (Mac / Linux)

```bash
# 1. Python 3.12 virtual environment
python3.12 -m venv .venv   # or: uv venv --python 3.12 .venv
.venv/bin/pip install -r requirements.txt

# 2. Configure environment & Garmin auth
cp .env.example .env
.venv/bin/garmin-mcp-auth

# 3. Build frontend static bundle (only needed after editing frontend/)
cd frontend && npm install && npm run build && cd ..

# 4. Run backend with auto-reload
.venv/bin/python -m uvicorn backend.main:app --host 127.0.0.1 --port 8081 --reload
```

Open `http://127.0.0.1:8081` (or run `cd frontend && npm run dev` for Vite hot reload on `:5173`, proxying `/api` to `:8081`).

---

## Install on iPhone (Add to Home Screen PWA)

No Xcode, Swift, or Apple Developer account required:

1. Enable Tailscale on your host (`tailscale serve --bg http://127.0.0.1:8081`) and on your iPhone.
2. Open your Tailscale HTTPS URL (`https://<your-machine>.<your-tailnet>.ts.net`) in **Safari**.
3. Tap the **Share** button → **Add to Home Screen** → **Add**.

Trackside launches fullscreen with its own Home Screen icon (`apple-touch-icon.png`) and mobile bottom navigation bar.

---

## Environment Variables (`.env`)

| Variable | Default | Description |
|---|---|---|
| `ANTHROPIC_API_KEY` | *(empty)* | Optional. Enables the AI Coach tab. Dashboard & Garmin sync work without it. |
| `CLAUDE_FAST_MODEL` | `claude-haiku-5-5` | Model used for `Fast` mode and quick lookups in `Auto` mode. |
| `CLAUDE_COACH_MODEL` | `claude-sonnet-5-6` | Model used for `Coach` mode and complex planning/workout design. |
| `HOST` | `127.0.0.1` | Bind host for Uvicorn (keep `127.0.0.1` outside Docker). |
| `PORT` | `8081` | Server port (read by FastAPI, PM2, and Docker Compose). |
| `TZ` | `America/New_York` | Timezone for daily health dates and 2 PM / 10 PM scheduled syncs. |
| `DB_PATH` | `data/activities.db` | Path to local SQLite database. |
| `GARMIN_TOKENS_DIR` | `~/.garminconnect` | Directory storing Garmin OAuth tokens created by `garmin-mcp-auth`. |
| `SYNC_HOURS` | `14,22` | *(Docker only)* Comma-separated 24h hours for scheduled syncs. |

---

## Security Warning

- **No built-in authentication:** The FastAPI backend does **not** include a login or user-auth layer. It is designed strictly for **single-user personal self-hosting** on localhost (`127.0.0.1`) behind a private tunnel such as [Tailscale Serve](https://tailscale.com/kb/1312/serve) or a private VPN.
- **Never expose port `8081` directly to the public internet.** Doing so would expose your personal Garmin health/activity data and allow anyone to make requests against your `ANTHROPIC_API_KEY`.
- **Protect local credentials:** Keep `.env` and `~/.garminconnect/*` readable only by your user (`chmod 600 .env ~/.garminconnect/*`), and never commit `.env`, `data/`, or Garmin token files to git.

---

## Credits

- Built around [**`Taxuspt/garmin_mcp`**](https://github.com/taxuspt/garmin_mcp) by **Alexandre Domingues** (MIT License) — the Garmin Connect MCP server that powers all telemetry sync, tool discovery, and workout uploads in this project.

---

## Disclaimer & License

- **Unofficial project:** This is an independent, unofficial personal project and is **not affiliated with, endorsed by, or sponsored by Garmin Ltd.** or its subsidiaries. Garmin Connect access relies on unofficial community tooling ([`Taxuspt/garmin_mcp`](https://github.com/taxuspt/garmin_mcp)) — intended for personal, single-user self-hosting only.
- **License:** Released under the [MIT License](LICENSE).
