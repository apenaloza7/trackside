from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException, Query, Request

from backend.sync import SyncInProgressError

router = APIRouter(prefix="/api", tags=["dashboard"])


@router.get("/status")
async def get_status(request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    db = request.app.state.db
    mcp = request.app.state.mcp
    sync_service = request.app.state.sync_service

    latest_sync = await db.latest_sync_run()
    return {
        "ok": True,
        "has_anthropic_key": settings.has_anthropic_key,
        "has_garmin_tokens": settings.has_garmin_tokens,
        "mcp_connected": mcp.connected,
        "mcp_tool_count": len(mcp.tools),
        "mcp_error": mcp.last_error,
        "sync_running": sync_service.is_running,
        "last_sync": latest_sync,
        "schedule": "Daily at 2:00 PM & 10:00 PM",
        "models": {
            "fast": settings.claude_fast_model,
            "coach": settings.claude_coach_model,
        },
    }


@router.get("/dashboard")
async def get_dashboard(request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    db = request.app.state.db
    mcp = request.app.state.mcp
    sync_service = request.app.state.sync_service

    activities = await db.list_activities(limit=25)
    health_days = await db.list_daily_health(limit=14)
    latest_sync = await db.latest_sync_run()
    workouts = await db.list_workouts(limit=20)
    pending_drafts = [w for w in workouts if w["status"] == "draft"]

    # Compute exact 7-calendar-day daily activity volume (today - 6 .. today)
    tz = ZoneInfo(settings.tz)
    today = datetime.now(tz).date()
    day_keys = [(today - timedelta(days=offset)).isoformat() for offset in range(6, -1, -1)]
    volume_by_day: dict[str, dict[str, Any]] = {
        d: {"date": d, "distance_m": 0.0, "duration_s": 0.0, "activity_count": 0}
        for d in day_keys
    }
    for act in activities:
        day_str = str(act["date"])[:10]
        if day_str in volume_by_day:
            volume_by_day[day_str]["distance_m"] += float(act.get("distance_m") or 0)
            volume_by_day[day_str]["duration_s"] += float(act.get("duration_s") or 0)
            volume_by_day[day_str]["activity_count"] += 1

    health_by_day = {h["date"]: h for h in health_days}
    daily_volume = [
        {
            "date": v["date"],
            "distance_m": round(v["distance_m"], 1),
            "duration_s": round(v["duration_s"], 1),
            "activity_count": v["activity_count"],
            "readiness_score": health_by_day.get(v["date"], {}).get("readiness_score"),
            "sleep_score": health_by_day.get(v["date"], {}).get("sleep_score"),
        }
        for v in (volume_by_day[d] for d in day_keys)
    ]
    week_activity_count = sum(v["activity_count"] for v in daily_volume)
    week_distance_m = sum(v["distance_m"] for v in daily_volume)
    week_duration_s = sum(v["duration_s"] for v in daily_volume)

    latest_health = next(
        (
            h
            for h in health_days
            if any(
                h.get(k) is not None
                for k in ("readiness_score", "sleep_seconds", "hrv", "body_battery")
            )
        ),
        health_days[0] if health_days else None,
    )

    # Show 7 most recent days that have data (or fall back to the 7 most recent rows)
    populated_days = [
        h
        for h in health_days
        if any(
            h.get(k) is not None
            for k in ("readiness_score", "sleep_score", "hrv", "body_battery")
        )
    ]
    trend_source = populated_days[:7] if populated_days else health_days[:7]

    return {
        "latest_health": latest_health,
        "health_trend": list(reversed(trend_source)),
        "daily_volume": daily_volume,
        "weekly_summary": {
            "activity_count": week_activity_count,
            "distance_m": round(week_distance_m, 1),
            "duration_s": round(week_duration_s, 1),
        },
        "activities": activities[:15],
        "pending_workout_count": len(pending_drafts),
        "last_sync": latest_sync,
        "sync_running": sync_service.is_running,
        "has_garmin_tokens": settings.has_garmin_tokens,
        "has_anthropic_key": settings.has_anthropic_key,
        "mcp_connected": mcp.connected,
        "mcp_tool_count": len(mcp.tools),
    }


@router.post("/sync")
async def trigger_sync(
    request: Request,
    trigger: str = Query(default="manual", pattern="^(manual|pm2_cron)$"),
) -> dict[str, Any]:
    sync_service = request.app.state.sync_service
    try:
        return await sync_service.run_sync(trigger=trigger)
    except SyncInProgressError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
