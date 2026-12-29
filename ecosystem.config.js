// PM2 process config for Raspberry Pi 5 (2 GB RAM) alongside homeDash (:8080).
// Start with: pm2 start ecosystem.config.js && pm2 save
const path = require("path");

const PYTHON = path.join(__dirname, ".venv", "bin", "python");
const UVICORN = path.join(__dirname, ".venv", "bin", "uvicorn");

module.exports = {
  apps: [
    {
      name: "garmin-web",
      cwd: __dirname,
      script: UVICORN,
      args: "backend.main:app --host 127.0.0.1 --port 8081",
      interpreter: "none",
      exec_mode: "fork",
      instances: 1,
      autorestart: true,
      max_memory_restart: "300M",
      env: {
        TZ: "America/New_York",
        PYTHONUNBUFFERED: "1",
      },
    },
    {
      name: "garmin-sync",
      cwd: __dirname,
      script: "scripts/sync_worker.py",
      interpreter: PYTHON,
      exec_mode: "fork",
      instances: 1,
      autorestart: false,
      cron_restart: "0 14,22 * * *",
      max_memory_restart: "200M",
      env: {
        TZ: "America/New_York",
        PYTHONUNBUFFERED: "1",
      },
    },
  ],
};
