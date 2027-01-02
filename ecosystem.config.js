// PM2 process config for self-hosting (e.g. Raspberry Pi or Linux server).
// Reads HOST, PORT, and TZ from .env when present.
// Start with: pm2 start ecosystem.config.js && pm2 save
const fs = require("fs");
const path = require("path");

function loadDotEnv(filePath) {
  const vars = {};
  if (!fs.existsSync(filePath)) return vars;
  for (const rawLine of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (key) vars[key] = val;
  }
  return vars;
}

const envFile = loadDotEnv(path.join(__dirname, ".env"));
const HOST = process.env.HOST || envFile.HOST || "127.0.0.1";
const PORT = process.env.PORT || envFile.PORT || "8081";
const TZ = process.env.TZ || envFile.TZ || "America/New_York";

const PYTHON = path.join(__dirname, ".venv", "bin", "python");
const UVICORN = path.join(__dirname, ".venv", "bin", "uvicorn");

module.exports = {
  apps: [
    {
      name: "garmin-web",
      cwd: __dirname,
      script: UVICORN,
      args: `backend.main:app --host ${HOST} --port ${PORT}`,
      interpreter: "none",
      exec_mode: "fork",
      instances: 1,
      autorestart: true,
      max_memory_restart: "300M",
      env: {
        TZ,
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
      cron_restart: "0 8,14,22 * * *",
      max_memory_restart: "200M",
      env: {
        TZ,
        PYTHONUNBUFFERED: "1",
      },
    },
  ],
};
