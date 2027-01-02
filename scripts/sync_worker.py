#!/usr/bin/env python3
"""PM2 scheduled sync entrypoint (runs daily at 8 AM, 2 PM, and 10 PM in your configured TZ).

Prefers triggering the already-running garmin-web process at HOST:PORT so
it reuses the warm MCP session with minimal RAM. Falls back to standalone sync
if garmin-web is offline.
"""
from __future__ import annotations

import asyncio
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR))

from backend.config import settings
from backend.db import Database
from backend.mcp_client import GarminMCPClient
from backend.sync import SyncService


def trigger_running_server() -> dict | None:
    url = f"http://{settings.host}:{settings.port}/api/sync?trigger=pm2_cron"
    req = urllib.request.Request(url, method="POST", data=b"")
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError):
        return None


async def run_standalone() -> dict:
    db = Database(settings.db_path)
    mcp = GarminMCPClient(settings)
    await db.init()
    try:
        service = SyncService(settings, db, mcp)
        return await service.run_sync(trigger="pm2_cron")
    finally:
        await mcp.close()
        await db.close()


def main() -> int:
    result = trigger_running_server()
    if result is not None:
        print(f"[garmin-sync] Completed via garmin-web: {result}")
        return 0

    print("[garmin-sync] garmin-web unreachable; running standalone sync...")
    result = asyncio.run(run_standalone())
    print(f"[garmin-sync] Completed standalone: {result}")
    return 0 if result.get("status") != "error" else 1


if __name__ == "__main__":
    raise SystemExit(main())
