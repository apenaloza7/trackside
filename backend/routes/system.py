from __future__ import annotations

import asyncio
import json
import os
import platform
import socket
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Request

router = APIRouter(prefix="/api/system", tags=["system"])


def _parse_timestamp_to_utc(value: Any) -> datetime | None:
    """Safely parse epoch seconds, epoch milliseconds, or ISO strings into UTC datetime."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        if value <= 0:
            return None
        ts = value / 1000.0 if value > 1e12 else float(value)
        try:
            return datetime.fromtimestamp(ts, tz=timezone.utc)
        except (OSError, OverflowError, ValueError):
            return None
    if isinstance(value, str):
        raw = value.strip()
        if not raw:
            return None
        try:
            parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=timezone.utc)
            return parsed.astimezone(timezone.utc)
        except ValueError:
            return None
    return None


def _display_path(path: Path) -> str:
    try:
        home = Path.home()
        rel = path.resolve().relative_to(home.resolve())
        return f"~/{rel}"
    except Exception:
        return str(path)


async def _collect_pm2_status(now_utc: datetime) -> dict[str, Any]:
    """Query `pm2 jlist` with a short timeout; gracefully degrade if PM2 is absent."""
    try:
        proc = await asyncio.create_subprocess_exec(
            "pm2",
            "jlist",
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except FileNotFoundError:
        return {
            "available": False,
            "processes": [],
            "error": None,
        }
    except OSError as exc:
        return {
            "available": False,
            "processes": [],
            "error": str(exc),
        }

    try:
        stdout_bytes, stderr_bytes = await asyncio.wait_for(
            proc.communicate(),
            timeout=2.5,
        )
    except TimeoutError:
        try:
            proc.kill()
            await proc.communicate()
        except Exception:
            pass
        return {
            "available": False,
            "processes": [],
            "error": "pm2 jlist timed out",
        }

    if proc.returncode != 0:
        err_text = stderr_bytes.decode("utf-8", errors="replace").strip()
        return {
            "available": False,
            "processes": [],
            "error": err_text or f"pm2 exited with code {proc.returncode}",
        }

    try:
        raw_list = json.loads(stdout_bytes.decode("utf-8", errors="replace") or "[]")
    except json.JSONDecodeError:
        return {
            "available": False,
            "processes": [],
            "error": "Invalid JSON from pm2 jlist",
        }

    if not isinstance(raw_list, list):
        return {
            "available": True,
            "processes": [],
            "error": None,
        }

    now_ms = now_utc.timestamp() * 1000.0
    processes: list[dict[str, Any]] = []
    for item in raw_list:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "")
        if "garmin" not in name.lower():
            continue

        pm2_env = item.get("pm2_env") if isinstance(item.get("pm2_env"), dict) else {}
        monit = item.get("monit") if isinstance(item.get("monit"), dict) else {}
        status = str(pm2_env.get("status") or "unknown")

        uptime_seconds: int | None = None
        pm_uptime = pm2_env.get("pm_uptime")
        if status == "online" and isinstance(pm_uptime, (int, float)) and pm_uptime > 0:
            uptime_seconds = max(0, int((now_ms - float(pm_uptime)) / 1000.0))

        mem_raw = monit.get("memory")
        memory_mb = (
            round(float(mem_raw) / (1024.0 * 1024.0), 1)
            if isinstance(mem_raw, (int, float)) and mem_raw >= 0
            else None
        )

        cpu_raw = monit.get("cpu")
        cpu_percent = (
            round(float(cpu_raw), 1)
            if isinstance(cpu_raw, (int, float))
            else None
        )

        restarts_raw = pm2_env.get("restart_time")
        restarts = int(restarts_raw) if isinstance(restarts_raw, (int, float)) else 0

        pid_raw = item.get("pid")
        pid = int(pid_raw) if isinstance(pid_raw, int) and pid_raw > 0 else None

        processes.append(
            {
                "name": name,
                "pm_id": item.get("pm_id"),
                "status": status,
                "pid": pid,
                "uptime_seconds": uptime_seconds,
                "restarts": restarts,
                "memory_mb": memory_mb,
                "cpu_percent": cpu_percent,
                "cron_restart": pm2_env.get("cron_restart") or None,
            }
        )

    # Order web process first, then sync worker, then alphabetical
    def _sort_key(p: dict[str, Any]) -> tuple[int, str]:
        low = p["name"].lower()
        if "web" in low or low == "trackside":
            return (0, low)
        if "sync" in low:
            return (1, low)
        return (2, low)

    processes.sort(key=_sort_key)
    return {
        "available": True,
        "processes": processes,
        "error": None,
    }


def _inspect_garmin_tokens(
    tokens_dir: Path,
    now_utc: datetime,
    *,
    has_garmin_tokens: bool,
    mcp_connected: bool,
    mcp_tool_count: int,
    mcp_error: str | None,
) -> dict[str, Any]:
    """Inspect Garmin token directory & metadata safely without exposing any secrets."""
    dir_exists = False
    try:
        dir_exists = tokens_dir.exists() and tokens_dir.is_dir()
    except OSError:
        dir_exists = False

    token_files: list[dict[str, Any]] = []
    oauth1_present = False
    oauth2_present = False
    oauth2_expires_at: datetime | None = None
    refresh_expires_at: datetime | None = None
    latest_mtime: datetime | None = None

    if dir_exists:
        expected = ["oauth1_token.json", "oauth2_token.json"]
        found_names: list[str] = []
        try:
            json_files = sorted(
                p.name for p in tokens_dir.iterdir() if p.is_file() and p.suffix == ".json"
            )
            found_names = json_files
        except OSError:
            found_names = []

        ordered_names = list(dict.fromkeys(expected + found_names))
        for fname in ordered_names:
            fpath = tokens_dir / fname
            exists = False
            mtime_iso: str | None = None
            age_seconds: int | None = None
            try:
                if fpath.is_file():
                    exists = True
                    st = fpath.stat()
                    mtime_dt = datetime.fromtimestamp(st.st_mtime, tz=timezone.utc)
                    mtime_iso = mtime_dt.isoformat()
                    age_seconds = max(0, int((now_utc - mtime_dt).total_seconds()))
                    if latest_mtime is None or mtime_dt > latest_mtime:
                        latest_mtime = mtime_dt
            except OSError:
                exists = False

            if fname == "oauth1_token.json":
                oauth1_present = exists
            elif fname == "oauth2_token.json":
                oauth2_present = exists

            token_files.append(
                {
                    "name": fname,
                    "exists": exists,
                    "modified_at": mtime_iso,
                    "age_seconds": age_seconds,
                }
            )

            # Safely read ONLY non-secret expiry timestamps from oauth2_token.json
            if fname == "oauth2_token.json" and exists:
                try:
                    raw = json.loads(fpath.read_text(encoding="utf-8"))
                    if isinstance(raw, dict):
                        oauth2_expires_at = _parse_timestamp_to_utc(raw.get("expires_at"))
                        refresh_expires_at = _parse_timestamp_to_utc(
                            raw.get("refresh_token_expires_at")
                        )
                except (OSError, json.JSONDecodeError, UnicodeDecodeError):
                    pass

    oauth2_expires_in: int | None = None
    oauth2_expired: bool | None = None
    if oauth2_expires_at is not None:
        oauth2_expires_in = int((oauth2_expires_at - now_utc).total_seconds())
        oauth2_expired = oauth2_expires_in <= 0

    refresh_expires_in: int | None = None
    refresh_expired: bool | None = None
    if refresh_expires_at is not None:
        refresh_expires_in = int((refresh_expires_at - now_utc).total_seconds())
        refresh_expired = refresh_expires_in <= 0

    # Determine Garmin health status.
    # Note: oauth2 access tokens naturally expire every ~1h and auto-refresh using oauth1/refresh token.
    if not has_garmin_tokens or not dir_exists:
        health = "error"
        summary = "No Garmin tokens found"
    elif refresh_expired is True:
        health = "error"
        summary = "Garmin refresh token expired — re-login required"
    elif not mcp_connected and mcp_error:
        health = "error"
        summary = "MCP connection error"
    elif not mcp_connected:
        health = "degraded"
        summary = "Tokens present, MCP not connected"
    elif not oauth1_present and oauth2_expired is True:
        health = "degraded"
        summary = "OAuth2 token expired without OAuth1 fallback"
    elif refresh_expires_in is not None and refresh_expires_in < 7 * 86400:
        health = "degraded"
        summary = "Refresh token expiring soon"
    else:
        health = "healthy"
        summary = "Tokens valid & MCP connected"

    return {
        "health": health,
        "summary": summary,
        "tokens_dir": _display_path(tokens_dir),
        "dir_exists": dir_exists,
        "has_tokens": has_garmin_tokens,
        "oauth1_present": oauth1_present,
        "oauth2_present": oauth2_present,
        "files": token_files,
        "last_modified_at": latest_mtime.isoformat() if latest_mtime else None,
        "oauth2_expires_at": oauth2_expires_at.isoformat() if oauth2_expires_at else None,
        "oauth2_expires_in_seconds": oauth2_expires_in,
        "oauth2_expired": oauth2_expired,
        "refresh_expires_at": refresh_expires_at.isoformat() if refresh_expires_at else None,
        "refresh_expires_in_seconds": refresh_expires_in,
        "refresh_expired": refresh_expired,
        "mcp_connected": mcp_connected,
        "mcp_tool_count": mcp_tool_count,
        "mcp_error": mcp_error,
    }


def _summarize_scheduled_runs(
    cron_runs: list[dict[str, Any]],
    tz_name: str,
) -> dict[str, Any]:
    """Identify the most recent 8 AM, 2 PM, and 10 PM scheduled sync runs in local time."""
    try:
        tz: Any = ZoneInfo(tz_name)
    except (ZoneInfoNotFoundError, KeyError, ValueError):
        tz = timezone.utc

    last_8am: dict[str, Any] | None = None
    last_2pm: dict[str, Any] | None = None
    last_10pm: dict[str, Any] | None = None

    for run in cron_runs:
        dt = _parse_timestamp_to_utc(run.get("ran_at"))
        if dt is None:
            continue
        local_hour = dt.astimezone(tz).hour
        # 8 AM slot (08:00): allow 06:00..11:59 local
        if last_8am is None and 6 <= local_hour < 12:
            last_8am = run
        # 2 PM slot (14:00): allow 12:00..17:59 local
        elif last_2pm is None and 12 <= local_hour < 18:
            last_2pm = run
        # 10 PM slot (22:00): allow 18:00..23:59 or 00:00..05:59 local
        elif last_10pm is None and (local_hour >= 18 or local_hour < 6):
            last_10pm = run
        if last_8am is not None and last_2pm is not None and last_10pm is not None:
            break

    return {
        "last_scheduled": cron_runs[0] if cron_runs else None,
        "last_8am": last_8am,
        "last_2pm": last_2pm,
        "last_10pm": last_10pm,
    }


@router.get("/status")
async def get_system_status(request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    db = request.app.state.db
    mcp = request.app.state.mcp
    sync_service = request.app.state.sync_service
    started_at: datetime = getattr(
        request.app.state,
        "started_at",
        datetime.now(timezone.utc),
    )

    now_utc = datetime.now(timezone.utc)
    backend_uptime_seconds = max(0, int((now_utc - started_at).total_seconds()))

    pm2_info, recent_syncs, cron_syncs, spend_summary = await asyncio.gather(
        _collect_pm2_status(now_utc),
        db.list_sync_runs(limit=15),
        db.list_sync_runs_by_trigger("pm2_cron", limit=30),
        db.get_api_spend_summary(tz_name=settings.tz, months_limit=6),
    )

    garmin_info = _inspect_garmin_tokens(
        settings.garmin_tokens_dir,
        now_utc,
        has_garmin_tokens=settings.has_garmin_tokens,
        mcp_connected=mcp.connected,
        mcp_tool_count=len(mcp.tools),
        mcp_error=mcp.last_error,
    )

    scheduled_summary = _summarize_scheduled_runs(cron_syncs, settings.tz)
    latest_sync = recent_syncs[0] if recent_syncs else None

    pm2_web_unhealthy = any(
        ("web" in p["name"].lower() or p["name"].lower() == "trackside")
        and p["status"] not in ("online", "launching")
        for p in pm2_info["processes"]
    )
    pm2_any_errored = any(p["status"] == "errored" for p in pm2_info["processes"])

    if (
        garmin_info["health"] == "error"
        or pm2_web_unhealthy
        or pm2_any_errored
        or (latest_sync is not None and latest_sync.get("status") == "error")
    ):
        overall_status = "error"
    elif (
        garmin_info["health"] == "degraded"
        or not settings.has_anthropic_key
        or (latest_sync is not None and latest_sync.get("status") == "partial")
    ):
        overall_status = "warn"
    else:
        overall_status = "ok"

    return {
        "overall_status": overall_status,
        "checked_at": now_utc.isoformat(),
        "runtime": {
            "started_at": started_at.isoformat(),
            "uptime_seconds": backend_uptime_seconds,
            "pid": os.getpid(),
            "hostname": socket.gethostname(),
            "platform": f"{platform.system()} {platform.machine()}".strip(),
            "tz": settings.tz,
            "pm2_available": pm2_info["available"],
            "pm2_processes": pm2_info["processes"],
            "pm2_error": pm2_info["error"],
        },
        "garmin": garmin_info,
        "sync": {
            "running": sync_service.is_running,
            "schedule": "Daily at 8:00 AM, 2:00 PM & 10:00 PM",
            "tz": settings.tz,
            "last_run": latest_sync,
            "scheduled_summary": scheduled_summary,
            "recent_runs": recent_syncs,
        },
        "claude": {
            "has_anthropic_key": settings.has_anthropic_key,
            "models": {
                "fast": settings.claude_fast_model,
                "coach": settings.claude_coach_model,
            },
            "spend": spend_summary,
        },
    }
