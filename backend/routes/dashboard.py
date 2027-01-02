from __future__ import annotations

import logging
from datetime import datetime, timedelta
from typing import Any, Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException, Query, Request

from backend.metrics import parse_race_predictions, parse_training_status
from backend.sync import SyncInProgressError

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["dashboard"])

_METERS_PER_MILE = 1609.344
_HR_ZONE_LABELS = {
    1: "Warm Up",
    2: "Easy",
    3: "Aerobic",
    4: "Threshold",
    5: "Maximum",
}


def _compute_health_baselines(
    latest_health: dict[str, Any] | None,
    health_days: list[dict[str, Any]],
    min_samples: int = 3,
) -> dict[str, Any]:
    """Compute personal multi-day (up to 14d) baselines and deltas vs latest day."""
    if not latest_health or not health_days:
        return {
            "window_days": 0,
            "readiness": None,
            "sleep_seconds": None,
            "hrv": None,
            "body_battery": None,
            "resting_hr": None,
        }

    latest_date = latest_health.get("date")
    prior_days = [h for h in health_days if h.get("date") != latest_date]
    pool = prior_days if len(prior_days) >= min_samples else health_days

    def numeric_values(key: str) -> list[float]:
        vals: list[float] = []
        for row in pool:
            raw = row.get(key)
            if raw is None or isinstance(raw, bool):
                continue
            try:
                val = float(raw)
            except (TypeError, ValueError):
                continue
            if val > 0:
                vals.append(val)
        return vals

    def percentile(sorted_vals: list[float], p: float) -> float:
        if len(sorted_vals) == 1:
            return sorted_vals[0]
        idx = p * (len(sorted_vals) - 1)
        lo = int(idx)
        hi = min(lo + 1, len(sorted_vals) - 1)
        frac = idx - lo
        return sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * frac

    readiness_baseline: dict[str, Any] | None = None
    latest_rd = latest_health.get("readiness_score")
    rd_vals = numeric_values("readiness_score")
    if latest_rd is not None and len(rd_vals) >= min_samples:
        avg_rd = sum(rd_vals) / len(rd_vals)
        sorted_rd = sorted(rd_vals)
        low_rd = int(round(percentile(sorted_rd, 0.15) if len(sorted_rd) >= 5 else sorted_rd[0]))
        high_rd = int(round(percentile(sorted_rd, 0.85) if len(sorted_rd) >= 5 else sorted_rd[-1]))
        delta_rd = int(round(float(latest_rd) - avg_rd))
        delta_pct = int(round(((float(latest_rd) - avg_rd) / avg_rd) * 100)) if avg_rd > 0 else 0
        readiness_baseline = {
            "avg": round(avg_rd, 1),
            "range_low": max(0, min(100, low_rd)),
            "range_high": max(0, min(100, high_rd)),
            "delta": delta_rd,
            "delta_pct": delta_pct,
            "sample_days": len(rd_vals),
        }

    sleep_baseline: dict[str, Any] | None = None
    latest_sleep = latest_health.get("sleep_seconds")
    sleep_vals = numeric_values("sleep_seconds")
    if latest_sleep is not None and len(sleep_vals) >= min_samples:
        avg_sleep = sum(sleep_vals) / len(sleep_vals)
        sleep_baseline = {
            "avg": round(avg_sleep, 1),
            "delta_minutes": int(round((float(latest_sleep) - avg_sleep) / 60.0)),
            "sample_days": len(sleep_vals),
        }

    hrv_baseline: dict[str, Any] | None = None
    latest_hrv = latest_health.get("hrv")
    hrv_vals = numeric_values("hrv")
    if latest_hrv is not None and len(hrv_vals) >= min_samples:
        avg_hrv = sum(hrv_vals) / len(hrv_vals)
        hrv_baseline = {
            "avg": round(avg_hrv, 1),
            "delta": int(round(float(latest_hrv) - avg_hrv)),
            "sample_days": len(hrv_vals),
        }

    battery_baseline: dict[str, Any] | None = None
    latest_bat = latest_health.get("body_battery")
    bat_vals = numeric_values("body_battery")
    if latest_bat is not None and len(bat_vals) >= min_samples:
        avg_bat = sum(bat_vals) / len(bat_vals)
        battery_baseline = {
            "avg": round(avg_bat, 1),
            "delta": int(round(float(latest_bat) - avg_bat)),
            "sample_days": len(bat_vals),
        }

    rhr_baseline: dict[str, Any] | None = None
    latest_rhr = latest_health.get("resting_hr")
    rhr_vals = numeric_values("resting_hr")
    if latest_rhr is not None and len(rhr_vals) >= min_samples:
        avg_rhr = sum(rhr_vals) / len(rhr_vals)
        rhr_baseline = {
            "avg": round(avg_rhr, 1),
            "delta": int(round(float(latest_rhr) - avg_rhr)),
            "sample_days": len(rhr_vals),
        }

    return {
        "window_days": len(pool),
        "readiness": readiness_baseline,
        "sleep_seconds": sleep_baseline,
        "hrv": hrv_baseline,
        "body_battery": battery_baseline,
        "resting_hr": rhr_baseline,
    }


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
        "schedule": "Daily at 8:00 AM, 2:00 PM & 10:00 PM",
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

    tz = ZoneInfo(settings.tz)
    today = datetime.now(tz).date()
    today_iso = today.isoformat()
    upcoming_end_iso = (today + timedelta(days=7)).isoformat()
    day_keys = [(today - timedelta(days=offset)).isoformat() for offset in range(6, -1, -1)]

    initial_limit = 15
    recent_runs = await db.list_activities(limit=initial_limit, running_only=True)
    runs_total = await db.count_activities(running_only=True)
    all_activities_total = await db.count_activities(running_only=False)
    week_runs = await db.list_activities_since(day_keys[0], limit=200, running_only=True)
    health_days = await db.list_daily_health(limit=14)
    latest_sync = await db.latest_sync_run()
    workouts = await db.list_workouts(limit=20)
    pending_drafts = [w for w in workouts if w["status"] == "draft"]
    upcoming_workouts = await db.list_upcoming_workouts(
        today_iso,
        end_date=upcoming_end_iso,
        limit=5,
    )
    athlete_metrics = await db.list_athlete_metrics()

    ts_entry = athlete_metrics.get("training_status")
    rp_entry = athlete_metrics.get("race_predictions")
    parsed_ts = parse_training_status(ts_entry["payload"]) if ts_entry else None
    if parsed_ts is not None and ts_entry:
        parsed_ts["updated_at"] = ts_entry.get("updated_at")
    parsed_rp = parse_race_predictions(rp_entry["payload"]) if rp_entry else None
    fitness: dict[str, Any] | None = None
    if parsed_ts or parsed_rp:
        fitness = {
            "training_status": parsed_ts,
            "race_predictions": parsed_rp,
            "race_predictions_updated_at": rp_entry.get("updated_at") if rp_entry and parsed_rp else None,
        }

    # Compute exact 7-calendar-day daily running volume (today - 6 .. today)
    volume_by_day: dict[str, dict[str, Any]] = {
        d: {"date": d, "distance_m": 0.0, "duration_s": 0.0, "activity_count": 0}
        for d in day_keys
    }
    for act in week_runs:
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
            for k in (
                "readiness_score",
                "sleep_score",
                "sleep_seconds",
                "hrv",
                "body_battery",
                "resting_hr",
            )
        )
    ]
    trend_source = populated_days[:7] if populated_days else health_days[:7]

    health_baselines = _compute_health_baselines(latest_health, health_days)

    return {
        "latest_health": latest_health,
        "health_baselines": health_baselines,
        "health_trend": list(reversed(trend_source)),
        "daily_volume": daily_volume,
        "weekly_summary": {
            "activity_count": week_activity_count,
            "distance_m": round(week_distance_m, 1),
            "duration_s": round(week_duration_s, 1),
        },
        "activities": recent_runs,
        "activities_total": runs_total,
        "activities_has_more": len(recent_runs) < runs_total,
        "all_activities_total": all_activities_total,
        "upcoming_workouts": upcoming_workouts,
        "fitness": fitness,
        "pending_workout_count": len(pending_drafts),
        "last_sync": latest_sync,
        "sync_running": sync_service.is_running,
        "has_garmin_tokens": settings.has_garmin_tokens,
        "has_anthropic_key": settings.has_anthropic_key,
        "mcp_connected": mcp.connected,
        "mcp_tool_count": len(mcp.tools),
    }


@router.get("/activities")
async def list_activities_endpoint(
    request: Request,
    sport: Literal["runs", "all"] = Query(default="runs"),
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=15, ge=1, le=50),
) -> dict[str, Any]:
    db = request.app.state.db
    running_only = sport == "runs"
    items = await db.list_activities(limit=limit, running_only=running_only, offset=offset)
    total = await db.count_activities(running_only=running_only)
    return {
        "activities": items,
        "total": total,
        "offset": offset,
        "limit": limit,
        "has_more": (offset + len(items)) < total,
        "sport": sport,
    }


@router.post("/sync")
async def trigger_sync(
    request: Request,
    trigger: str = Query(default="manual", pattern="^(manual|pm2_cron)$"),
    activity_days: int = Query(default=14, ge=1, le=120),
    health_days: int = Query(default=7, ge=1, le=60),
) -> dict[str, Any]:
    sync_service = request.app.state.sync_service
    try:
        return await sync_service.run_sync(
            trigger=trigger,
            activity_days=activity_days,
            health_days=health_days,
        )
    except SyncInProgressError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


# --- Activity Detail Helpers & Endpoint ---


def _as_int(val: Any) -> int | None:
    if val is None or val == "" or isinstance(val, bool):
        return None
    try:
        return int(round(float(val)))
    except (TypeError, ValueError):
        return None


def _as_float(val: Any) -> float | None:
    if val is None or val == "" or isinstance(val, bool):
        return None
    try:
        return float(val)
    except (TypeError, ValueError):
        return None


def _first_present(mapping: dict[str, Any], *keys: str) -> Any:
    for key in keys:
        if key in mapping and mapping[key] is not None and mapping[key] != "":
            return mapping[key]
    return None


def _find_activity_tool(
    tools: dict[str, Any],
    exact_candidates: list[str],
    contains_candidates: list[str] | None = None,
) -> str | None:
    for name in exact_candidates:
        if name in tools:
            return name
    for cand in contains_candidates or []:
        for name in tools:
            if cand in name:
                return name
    return None


def _build_activity_id_args(schema: dict[str, Any], activity_id: str) -> dict[str, Any]:
    props = schema.get("properties") or {}
    key = None
    for candidate in ("activity_id", "activityId", "id"):
        if candidate in props:
            key = candidate
            break
    if key is None:
        required = schema.get("required") or []
        key = required[0] if required else "activity_id"

    prop_schema = props.get(key) if isinstance(props.get(key), dict) else {}
    prop_type = prop_schema.get("type")
    val: Any = activity_id
    if prop_type != "string" and activity_id.isdigit():
        val = int(activity_id)
    return {key: val}


def _compute_pace_s_per_mi(
    distance_m: float | None,
    duration_s: float | None,
    avg_speed_mps: float | None = None,
) -> float | None:
    sec_per_mile: float | None = None
    if distance_m and distance_m >= 50 and duration_s and duration_s > 0:
        miles = distance_m / _METERS_PER_MILE
        sec_per_mile = duration_s / miles
    elif avg_speed_mps and avg_speed_mps > 0:
        sec_per_mile = _METERS_PER_MILE / avg_speed_mps

    if sec_per_mile is None or sec_per_mile < 120 or sec_per_mile > 2400:
        return None
    return round(sec_per_mile, 1)


def _normalize_activity_summary(
    activity_row: dict[str, Any] | None,
    detail_raw: Any,
    activity_id: str,
) -> dict[str, Any]:
    base = activity_row or {}
    row_raw = base.get("raw") if isinstance(base.get("raw"), dict) else {}
    detail = detail_raw if isinstance(detail_raw, dict) else {}
    if isinstance(detail.get("summaryDTO"), dict):
        # Support raw Garmin ActivityDTO shape in addition to garmin_mcp curated dict
        summary_dto = detail["summaryDTO"]
        merged_detail = {**summary_dto, **detail}
    else:
        merged_detail = detail

    def pick_float(*keys: str, fallback: Any = None) -> float | None:
        val = _first_present(merged_detail, *keys)
        if val is None:
            val = _first_present(row_raw, *keys)
        if val is None:
            val = fallback
        return _as_float(val)

    def pick_int(*keys: str, fallback: Any = None) -> int | None:
        val = _first_present(merged_detail, *keys)
        if val is None:
            val = _first_present(row_raw, *keys)
        if val is None:
            val = fallback
        return _as_int(val)

    distance_m = pick_float("distance_meters", "distance", "distance_m", fallback=base.get("distance_m")) or 0.0
    duration_s = pick_float("duration_seconds", "duration", "duration_s", fallback=base.get("duration_s")) or 0.0
    moving_duration_s = pick_float("moving_duration_seconds", "movingDuration", "moving_duration_s")
    avg_speed_mps = pick_float("avg_speed_mps", "averageSpeed")

    sport_raw = _first_present(merged_detail, "type", "sport_type")
    if isinstance(sport_raw, dict):
        sport_type = str(sport_raw.get("typeKey") or sport_raw.get("typeName") or base.get("sport_type") or "activity")
    else:
        sport_type = str(sport_raw or base.get("sport_type") or "activity")

    date_val = _first_present(
        merged_detail,
        "start_time_local",
        "startTimeLocal",
        "start_time",
        "date",
    ) or base.get("date") or ""

    name_val = _first_present(merged_detail, "name", "activityName") or base.get("name") or "Activity"
    description = _first_present(merged_detail, "description") or _first_present(row_raw, "description")

    return {
        "activity_id": str(base.get("activity_id") or activity_id),
        "date": str(date_val).replace("T", " ")[:19],
        "name": str(name_val),
        "sport_type": sport_type.lower(),
        "distance_m": round(distance_m, 1),
        "duration_s": round(duration_s, 1),
        "moving_duration_s": round(moving_duration_s, 1) if moving_duration_s is not None else None,
        "pace_s_per_mi": _compute_pace_s_per_mi(distance_m, duration_s, avg_speed_mps),
        "avg_hr": pick_int("avg_hr_bpm", "averageHR", "avg_hr", fallback=base.get("avg_hr")),
        "max_hr": pick_int("max_hr_bpm", "maxHR", "max_hr", fallback=base.get("max_hr")),
        "min_hr": pick_int("min_hr_bpm", "minHR", "min_hr"),
        "calories": pick_int("calories", fallback=base.get("calories")),
        "elevation_gain_m": pick_float(
            "elevation_gain_meters",
            "elevationGain",
            "elevation_m",
            fallback=base.get("elevation_m"),
        ),
        "elevation_loss_m": pick_float("elevation_loss_meters", "elevationLoss"),
        "avg_cadence": pick_int("avg_cadence", "averageRunCadence", "averageRunningCadenceInStepsPerMinute"),
        "training_effect": pick_float("training_effect", "trainingEffect"),
        "anaerobic_training_effect": pick_float("anaerobic_training_effect", "anaerobicTrainingEffect"),
        "training_load": pick_float("training_load", "activityTrainingLoad"),
        "description": str(description).strip() if description else None,
    }


def _normalize_splits(payload: Any) -> list[dict[str, Any]]:
    raw_laps: list[dict[str, Any]] = []
    if isinstance(payload, list):
        raw_laps = [item for item in payload if isinstance(item, dict)]
    elif isinstance(payload, dict):
        for key in ("laps", "lapDTOs", "splits", "data", "items"):
            candidate = payload.get(key)
            if isinstance(candidate, list):
                raw_laps = [item for item in candidate if isinstance(item, dict)]
                break

    splits: list[dict[str, Any]] = []
    for idx, lap in enumerate(raw_laps, start=1):
        distance_invalid = bool(lap.get("distance_invalid"))
        dist_m = None if distance_invalid else _as_float(
            _first_present(lap, "distance_meters", "distance", "distance_m")
        )
        # Guard against Garmin uint32 wrapped negative distances (> 1,000 km in a single split)
        if dist_m is not None and (dist_m < 0 or dist_m > 1_000_000):
            dist_m = None

        duration_s = _as_float(
            _first_present(lap, "duration_seconds", "duration", "elapsed_duration_seconds", "duration_s")
        )
        moving_s = _as_float(_first_present(lap, "moving_duration_seconds", "movingDuration"))
        avg_speed = _as_float(_first_present(lap, "avg_speed_mps", "averageSpeed", "avg_moving_speed_mps"))

        # Skip empty boundary laps with zero duration and zero distance
        if (duration_s is None or duration_s <= 0) and (dist_m is None or dist_m <= 0):
            continue

        split_num = _as_int(_first_present(lap, "lap_number", "lapIndex", "split_number")) or idx
        distance_mi = round(dist_m / _METERS_PER_MILE, 2) if dist_m is not None else None
        pace_s_per_mi = _compute_pace_s_per_mi(dist_m, duration_s, avg_speed)
        elev_gain_m = _as_float(_first_present(lap, "elevation_gain_meters", "elevationGain", "elevation_gain"))
        elev_loss_m = _as_float(_first_present(lap, "elevation_loss_meters", "elevationLoss", "elevation_loss"))
        intensity = _first_present(lap, "intensity_type", "intensityType")

        splits.append(
            {
                "split_number": split_num,
                "distance_m": round(dist_m, 1) if dist_m is not None else None,
                "distance_mi": distance_mi,
                "duration_s": round(duration_s, 1) if duration_s is not None else None,
                "moving_duration_s": round(moving_s, 1) if moving_s is not None else None,
                "pace_s_per_mi": pace_s_per_mi,
                "avg_hr": _as_int(_first_present(lap, "avg_hr_bpm", "averageHR", "avg_hr")),
                "max_hr": _as_int(_first_present(lap, "max_hr_bpm", "maxHR", "max_hr")),
                "elevation_gain_m": round(elev_gain_m, 1) if elev_gain_m is not None else None,
                "elevation_loss_m": round(elev_loss_m, 1) if elev_loss_m is not None else None,
                "avg_cadence": _as_int(_first_present(lap, "avg_cadence", "averageRunCadence")),
                "intensity_type": str(intensity) if intensity else None,
            }
        )

    return splits


def _normalize_hr_zones(payload: Any) -> list[dict[str, Any]]:
    raw_zones: list[dict[str, Any]] = []
    if isinstance(payload, list):
        raw_zones = [item for item in payload if isinstance(item, dict)]
    elif isinstance(payload, dict):
        for key in ("zones", "hrTimeInZones", "hr_zones", "timeInZones", "data", "items"):
            candidate = payload.get(key)
            if isinstance(candidate, list):
                raw_zones = [item for item in candidate if isinstance(item, dict)]
                break

    parsed: dict[int, dict[str, Any]] = {}
    for idx, item in enumerate(raw_zones, start=1):
        zone_num = _as_int(_first_present(item, "zoneNumber", "zone_number", "zone")) or idx
        if zone_num < 1 or zone_num > 5:
            continue
        secs = _as_float(
            _first_present(
                item,
                "secsInZone",
                "secs_in_zone",
                "seconds",
                "timeInZone",
                "time_in_zone_seconds",
                "duration",
            )
        )
        low_bpm = _as_int(_first_present(item, "zoneLowBoundary", "low_bpm", "min_hr", "low"))
        high_bpm = _as_int(_first_present(item, "zoneHighBoundary", "high_bpm", "max_hr", "high"))
        parsed[zone_num] = {
            "zone": zone_num,
            "label": _HR_ZONE_LABELS.get(zone_num, f"Zone {zone_num}"),
            "seconds": round(max(0.0, secs or 0.0), 1),
            "low_bpm": low_bpm,
            "high_bpm": high_bpm,
        }

    if not parsed:
        return []

    # Ensure zones 1-5 are represented in order when Garmin returns a subset
    ordered: list[dict[str, Any]] = []
    for z in range(1, 6):
        if z in parsed:
            ordered.append(parsed[z])
        else:
            ordered.append(
                {
                    "zone": z,
                    "label": _HR_ZONE_LABELS[z],
                    "seconds": 0.0,
                    "low_bpm": None,
                    "high_bpm": None,
                }
            )

    # Infer upper HR bound for zones 1-4 from the next zone's low boundary when absent
    for idx in range(len(ordered) - 1):
        if ordered[idx]["high_bpm"] is None and ordered[idx + 1]["low_bpm"] is not None:
            ordered[idx]["high_bpm"] = max(0, ordered[idx + 1]["low_bpm"] - 1)

    total_seconds = sum(z["seconds"] for z in ordered)
    for z in ordered:
        z["percentage"] = round((z["seconds"] / total_seconds) * 100.0, 1) if total_seconds > 0 else 0.0

    return ordered


def _is_structured_payload(value: Any) -> bool:
    return isinstance(value, (dict, list))


@router.get("/activities/{activity_id}/details")
async def get_activity_details(
    activity_id: str,
    request: Request,
    refresh: bool = Query(default=False),
) -> dict[str, Any]:
    settings = request.app.state.settings
    db = request.app.state.db
    mcp = request.app.state.mcp

    activity_row = await db.get_activity(activity_id)
    cached_row = await db.get_activity_details(activity_id)

    if activity_row is None and cached_row is None:
        raise HTTPException(status_code=404, detail=f"Activity {activity_id} not found.")

    if cached_row is not None and not refresh:
        return {
            "activity_id": activity_id,
            "summary": cached_row["summary"],
            "splits": cached_row["splits"],
            "hr_zones": cached_row["hr_zones"],
            "cached": True,
            "source": cached_row["source"],
            "fetched_at": cached_row["fetched_at"],
            "message": None,
        }

    # Attempt on-demand fetch via Garmin MCP if connected or tokens exist
    mcp_ready = mcp.connected
    if not mcp_ready and settings.has_garmin_tokens:
        mcp_ready = await mcp.ensure_connected()

    detail_raw: Any = None
    splits_raw: Any = None
    hr_zones_raw: Any = None
    errors: list[str] = []
    tools_called = 0

    if mcp_ready:
        tools = mcp.tools
        detail_tool = _find_activity_tool(
            tools,
            ["get_activity", "get_activity_details", "get_activity_summary"],
            ["activity_detail", "activity_summary"],
        )
        splits_tool = _find_activity_tool(
            tools,
            ["get_activity_splits", "get_splits"],
            ["activity_splits"],
        )
        hr_zones_tool = _find_activity_tool(
            tools,
            ["get_activity_hr_in_timezones", "get_activity_hr_zones"],
            ["hr_in_timezones", "hr_zones"],
        )

        for label, tool_name in (
            ("detail", detail_tool),
            ("splits", splits_tool),
            ("hr_zones", hr_zones_tool),
        ):
            if not tool_name:
                continue
            tools_called += 1
            try:
                args = _build_activity_id_args(tools[tool_name].input_schema, activity_id)
                result = await mcp.call_tool(tool_name, args)
                if isinstance(result, str) and result.lower().startswith("error"):
                    errors.append(f"{label}: {result}")
                    continue
                if label == "detail" and _is_structured_payload(result):
                    detail_raw = result
                elif label == "splits" and _is_structured_payload(result):
                    splits_raw = result
                elif label == "hr_zones" and _is_structured_payload(result):
                    hr_zones_raw = result
            except Exception as exc:
                logger.warning("Activity %s %s fetch failed via %s: %s", activity_id, label, tool_name, exc)
                errors.append(f"{label}: {exc}")

    has_mcp_data = any(x is not None for x in (detail_raw, splits_raw, hr_zones_raw))

    if has_mcp_data:
        summary = _normalize_activity_summary(activity_row, detail_raw, activity_id)
        splits = _normalize_splits(splits_raw)
        hr_zones = _normalize_hr_zones(hr_zones_raw)
        raw_bundle = {
            "detail": detail_raw,
            "splits": splits_raw,
            "hr_zones": hr_zones_raw,
        }
        source = "garmin_mcp_partial" if errors else "garmin_mcp"
        stored = await db.upsert_activity_details(
            activity_id,
            summary=summary,
            splits=splits,
            hr_zones=hr_zones,
            raw=raw_bundle,
            source=source,
        )
        msg = "Some detail streams could not be fetched from Garmin." if errors else None
        return {
            "activity_id": activity_id,
            "summary": stored["summary"],
            "splits": stored["splits"],
            "hr_zones": stored["hr_zones"],
            "cached": False,
            "source": stored["source"],
            "fetched_at": stored["fetched_at"],
            "message": msg,
        }

    # If refresh failed while offline, preserve previously cached MCP details
    if cached_row is not None:
        return {
            "activity_id": activity_id,
            "summary": cached_row["summary"],
            "splits": cached_row["splits"],
            "hr_zones": cached_row["hr_zones"],
            "cached": True,
            "source": cached_row["source"],
            "fetched_at": cached_row["fetched_at"],
            "message": "Garmin MCP unavailable — showing previously cached details.",
        }

    # Graceful local fallback from synced activities table + raw_json
    row_raw = activity_row.get("raw") if isinstance(activity_row, dict) else {}
    summary = _normalize_activity_summary(activity_row, None, activity_id)
    fallback_splits = _normalize_splits(row_raw)
    fallback_hr_zones = _normalize_hr_zones(row_raw)

    if not mcp_ready:
        fallback_msg = "Garmin MCP is disconnected — showing synced summary metrics only."
    elif tools_called == 0:
        fallback_msg = "Garmin MCP does not expose split or HR zone tools — showing synced summary metrics."
    else:
        fallback_msg = "Detailed splits and HR zones were unavailable from Garmin — showing synced summary metrics."

    return {
        "activity_id": activity_id,
        "summary": summary,
        "splits": fallback_splits,
        "hr_zones": fallback_hr_zones,
        "cached": False,
        "source": "local_fallback",
        "fetched_at": activity_row.get("updated_at") if isinstance(activity_row, dict) else None,
        "message": fallback_msg,
    }
