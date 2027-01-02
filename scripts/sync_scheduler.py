#!/usr/bin/env python3
"""Lightweight scheduled sync loop for Docker containers.

Triggers the running local FastAPI server at the configured hours (default:
8:00, 14:00, and 22:00 in TZ) using the same `pm2_cron` trigger so scheduled sync
status appears identically in the System Status sheet.
"""
from __future__ import annotations

import logging
import os
import signal
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] sync-scheduler: %(message)s",
)
logger = logging.getLogger(__name__)

_RUNNING = True


def _handle_stop(signum: int, _frame: object) -> None:
    global _RUNNING
    logger.info("Received signal %s, shutting down scheduler.", signum)
    _RUNNING = False


def _parse_sync_hours(raw: str) -> list[int]:
    hours: list[int] = []
    for part in raw.split(","):
        part = part.strip()
        if not part:
            continue
        try:
            hour = int(part)
            if 0 <= hour <= 23:
                hours.append(hour)
        except ValueError:
            continue
    return sorted(set(hours)) or [8, 14, 22]


def _load_tz(tz_name: str) -> ZoneInfo:
    try:
        return ZoneInfo(tz_name)
    except (ZoneInfoNotFoundError, KeyError, ValueError):
        logger.warning("Unknown TZ %r, falling back to UTC", tz_name)
        return ZoneInfo("UTC")


def _next_run_time(now: datetime, hours: list[int]) -> datetime:
    for hour in hours:
        candidate = now.replace(hour=hour, minute=0, second=0, microsecond=0)
        if candidate > now:
            return candidate
    tomorrow = (now + timedelta(days=1)).replace(
        hour=hours[0], minute=0, second=0, microsecond=0
    )
    return tomorrow


def _trigger_sync(port: int) -> None:
    url = f"http://127.0.0.1:{port}/api/sync?trigger=pm2_cron"
    req = urllib.request.Request(url, method="POST", data=b"")
    try:
        with urllib.request.urlopen(req, timeout=180) as resp:
            body = resp.read().decode("utf-8", errors="replace")
            logger.info("Scheduled sync finished (%s): %s", resp.status, body[:300])
    except (urllib.error.URLError, TimeoutError) as exc:
        logger.warning("Scheduled sync request failed: %s", exc)


def main() -> int:
    signal.signal(signal.SIGTERM, _handle_stop)
    signal.signal(signal.SIGINT, _handle_stop)

    tz_name = os.getenv("TZ", "America/New_York").strip() or "America/New_York"
    port = int(os.getenv("PORT", "8081"))
    hours = _parse_sync_hours(os.getenv("SYNC_HOURS", "8,14,22"))
    tz = _load_tz(tz_name)

    logger.info(
        "Scheduler active for hours %s (%s), targeting 127.0.0.1:%d",
        ", ".join(f"{h:02d}:00" for h in hours),
        tz.key,
        port,
    )

    while _RUNNING:
        now = datetime.now(tz)
        nxt = _next_run_time(now, hours)
        sleep_s = max(1.0, (nxt - now).total_seconds())
        logger.info("Next scheduled sync at %s", nxt.isoformat())

        deadline = time.monotonic() + sleep_s
        while _RUNNING and time.monotonic() < deadline:
            remaining = deadline - time.monotonic()
            time.sleep(min(remaining, 15.0))

        if not _RUNNING:
            break
        _trigger_sync(port)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
