from __future__ import annotations

import asyncio
import fcntl
import logging
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from backend.config import Settings
from backend.db import Database, extract_morning_readiness
from backend.mcp_client import GarminMCPClient
from backend.metrics import parse_race_predictions, parse_training_status

logger = logging.getLogger(__name__)


class SyncInProgressError(RuntimeError):
    """Raised when a sync is already running."""


def _find_tool(tools: dict[str, Any], candidates: list[str]) -> str | None:
    for name in candidates:
        if name in tools:
            return name
    for cand in candidates:
        for name in tools:
            if cand in name:
                return name
    return None


def _build_optional_date_args(schema: dict[str, Any], target_date: str) -> dict[str, Any]:
    props = schema.get("properties") or {}
    if not props:
        return {}
    for key in ("date", "cdate", "date_str", "day", "for_date"):
        if key in props:
            return {key: target_date}
    required = schema.get("required") or []
    if required:
        return {required[0]: target_date}
    return {}


def _is_valid_metric_payload(res: Any) -> bool:
    if res is None:
        return False
    if isinstance(res, str):
        low = res.strip().lower()
        return bool(low) and not low.startswith("error")
    if isinstance(res, dict):
        if str(res.get("status", "")).lower() in ("error", "failed"):
            return False
        return bool(res)
    if isinstance(res, list):
        return len(res) > 0
    return False


def _build_date_args(schema: dict[str, Any], target_date: str) -> dict[str, Any]:
    props = schema.get("properties") or {}
    for key in ("date", "cdate", "date_str", "day", "for_date"):
        if key in props:
            return {key: target_date}
    required = schema.get("required") or []
    if required:
        return {required[0]: target_date}
    return {"date": target_date}


def _build_range_args(schema: dict[str, Any], start: str, end: str) -> dict[str, Any]:
    props = schema.get("properties") or {}
    args: dict[str, Any] = {}
    for key in ("start_date", "startdate", "start", "from_date"):
        if key in props:
            args[key] = start
            break
    for key in ("end_date", "enddate", "end", "to_date"):
        if key in props:
            args[key] = end
            break
    if not args:
        args = {"start_date": start, "end_date": end}
    return args


def _as_int(val: Any) -> int | None:
    if val is None or val == "":
        return None
    try:
        return int(round(float(val)))
    except (TypeError, ValueError):
        return None


def _as_float(val: Any) -> float | None:
    if val is None or val == "":
        return None
    try:
        return float(val)
    except (TypeError, ValueError):
        return None


def _normalize_activity(raw: dict[str, Any]) -> dict[str, Any] | None:
    activity_id = raw.get("activityId") or raw.get("activity_id") or raw.get("id")
    if activity_id is None:
        return None

    start_raw = (
        raw.get("start_time")
        or raw.get("startTimeLocal")
        or raw.get("startTimeGMT")
        or raw.get("date")
        or raw.get("beginTimestamp")
        or ""
    )
    if isinstance(start_raw, (int, float)):
        ts = start_raw / 1000.0 if start_raw > 1e11 else start_raw
        date_str = datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M:%S")
    else:
        date_str = str(start_raw).replace("T", " ")[:19]

    sport = raw.get("activityType") or raw.get("type")
    if isinstance(sport, dict):
        sport_type = str(sport.get("typeKey") or sport.get("typeName") or "activity")
    else:
        sport_type = str(sport or raw.get("sport_type") or "activity")

    return {
        "activity_id": str(activity_id),
        "date": date_str or date.today().isoformat(),
        "name": str(raw.get("activityName") or raw.get("name") or sport_type.replace("_", " ").title()),
        "sport_type": sport_type.lower(),
        "distance_m": _as_float(
            raw.get("distance_meters") or raw.get("distance") or raw.get("distance_m")
        ) or 0.0,
        "duration_s": _as_float(
            raw.get("duration_seconds")
            or raw.get("duration")
            or raw.get("movingDuration")
            or raw.get("duration_s")
        ) or 0.0,
        "avg_hr": _as_int(raw.get("avg_hr_bpm") or raw.get("averageHR") or raw.get("avg_hr")),
        "max_hr": _as_int(raw.get("max_hr_bpm") or raw.get("maxHR") or raw.get("max_hr")),
        "calories": _as_int(raw.get("calories")),
        "elevation_m": _as_float(
            raw.get("elevation_gain_meters") or raw.get("elevationGain") or raw.get("elevation_m")
        ),
        "raw": raw,
    }


def _extract_activity_list(payload: Any) -> list[dict[str, Any]]:
    if isinstance(payload, list):
        return [x for x in payload if isinstance(x, dict)]
    if isinstance(payload, dict):
        for key in ("activities", "data", "items", "activityList"):
            val = payload.get(key)
            if isinstance(val, list):
                return [x for x in val if isinstance(x, dict)]
    return []


def _extract_sleep_fields(payload: Any) -> dict[str, Any]:
    if not isinstance(payload, dict):
        return {}
    dto = payload.get("dailySleepDTO") if isinstance(payload.get("dailySleepDTO"), dict) else payload
    scores = dto.get("sleepScores") if isinstance(dto.get("sleepScores"), dict) else {}
    overall = scores.get("overall") if isinstance(scores.get("overall"), dict) else {}
    score = overall.get("value") if isinstance(overall, dict) else dto.get("sleepScore")
    return {
        "sleep_score": _as_int(score),
        "sleep_seconds": _as_int(dto.get("sleepTimeSeconds") or dto.get("durationInSeconds")),
    }


def _extract_hrv_fields(payload: Any) -> dict[str, Any]:
    if not isinstance(payload, dict):
        return {}
    summary = payload.get("hrvSummary") if isinstance(payload.get("hrvSummary"), dict) else payload
    val = (
        summary.get("last_night_avg_hrv_ms")
        or summary.get("weekly_avg_hrv_ms")
        or summary.get("lastNightAvg")
        or summary.get("weeklyAvg")
        or summary.get("hrv")
    )
    status = summary.get("status")
    return {
        "hrv": _as_float(val),
        "hrv_status": str(status) if status else None,
    }


def _extract_readiness_fields(payload: Any) -> dict[str, Any]:
    score, is_morning = extract_morning_readiness(payload)
    if score is None:
        return {}
    return {
        "readiness_score": score,
        "readiness_locked": is_morning,
    }


def _extract_stats_fields(payload: Any) -> dict[str, Any]:
    if not isinstance(payload, dict):
        return {}
    return {
        "body_battery": _as_int(
            payload.get("body_battery_current")
            or payload.get("body_battery_highest")
            or payload.get("bodyBatteryMostRecentValue")
            or payload.get("bodyBatteryHighestValue")
            or payload.get("body_battery")
        ),
        "resting_hr": _as_int(
            payload.get("resting_heart_rate_bpm")
            or payload.get("restingHeartRate")
            or payload.get("resting_hr")
        ),
        "steps": _as_int(
            payload.get("total_steps")
            or payload.get("totalSteps")
            or payload.get("steps")
        ),
    }


class SyncService:
    """Coordinates Garmin activity & health sync with cross-process locking."""

    def __init__(self, settings: Settings, db: Database, mcp: GarminMCPClient) -> None:
        self.settings = settings
        self.db = db
        self.mcp = mcp
        self._mem_lock = asyncio.Lock()
        self._lock_file_path: Path = settings.db_path.parent / "sync.lock"

    @property
    def is_running(self) -> bool:
        return self._mem_lock.locked()

    async def run_sync(
        self,
        *,
        trigger: str = "manual",
        activity_days: int = 14,
        health_days: int = 7,
    ) -> dict[str, Any]:
        if self._mem_lock.locked():
            raise SyncInProgressError("A Garmin sync is already running.")

        async with self._mem_lock:
            self._lock_file_path.parent.mkdir(parents=True, exist_ok=True)
            lock_fp = open(self._lock_file_path, "w")
            try:
                try:
                    fcntl.flock(lock_fp.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError as exc:
                    raise SyncInProgressError("A Garmin sync is already running in another process.") from exc

                return await self._execute_sync(
                    trigger=trigger,
                    activity_days=activity_days,
                    health_days=health_days,
                )
            finally:
                try:
                    fcntl.flock(lock_fp.fileno(), fcntl.LOCK_UN)
                except Exception:
                    pass
                lock_fp.close()

    async def _execute_sync(
        self,
        *,
        trigger: str,
        activity_days: int,
        health_days: int,
    ) -> dict[str, Any]:
        ok = await self.mcp.ensure_connected()
        if not ok:
            msg = f"Garmin MCP unavailable: {self.mcp.last_error or 'check ~/.garminconnect tokens'}"
            return await self.db.record_sync_run(trigger, "error", 0, msg)

        tz = ZoneInfo(self.settings.tz)
        today = datetime.now(tz).date()
        start_act = (today - timedelta(days=activity_days)).isoformat()
        end_act = today.isoformat()

        tools = self.mcp.tools
        items_added = 0
        notes: list[str] = []

        # 1. Sync activities
        act_tool = _find_tool(
            tools,
            ["get_activities_by_date", "get_activities", "list_activities"],
        )
        if act_tool:
            try:
                spec = tools[act_tool]
                args = _build_range_args(spec.input_schema, start_act, end_act) if "date" in act_tool else {"limit": 25}
                payload = await self.mcp.call_tool(act_tool, args)
                raw_items = _extract_activity_list(payload)
                for raw in raw_items:
                    norm = _normalize_activity(raw)
                    if norm:
                        is_new = await self.db.upsert_activity(norm)
                        if is_new:
                            items_added += 1
                notes.append(f"Synced {len(raw_items)} activities ({items_added} new)")
            except Exception as exc:
                logger.warning("Activity sync failed via %s: %s", act_tool, exc)
                notes.append(f"Activities error: {exc}")
        else:
            notes.append("No activity tool found in Garmin MCP")

        # 2. Sync recent daily health metrics
        sleep_tool = _find_tool(tools, ["get_sleep_data", "get_sleep"])
        hrv_tool = _find_tool(tools, ["get_hrv_data", "get_hrv"])
        readiness_tool = _find_tool(
            tools,
            ["get_training_readiness", "get_morning_training_readiness"],
        )
        stats_tool = _find_tool(tools, ["get_stats", "get_user_summary", "get_daily_summary"])

        health_synced = 0
        for offset in range(health_days):
            day_str = (today - timedelta(days=offset)).isoformat()
            merged: dict[str, Any] = {"date": day_str, "raw": {}}

            for label, tname, extractor in (
                ("sleep", sleep_tool, _extract_sleep_fields),
                ("hrv", hrv_tool, _extract_hrv_fields),
                ("readiness", readiness_tool, _extract_readiness_fields),
                ("stats", stats_tool, _extract_stats_fields),
            ):
                if not tname:
                    continue
                try:
                    args = _build_date_args(tools[tname].input_schema, day_str)
                    res = await self.mcp.call_tool(tname, args)
                    if res is not None:
                        merged["raw"][label] = res
                        for k, v in extractor(res).items():
                            if v is not None:
                                merged[k] = v
                except Exception as exc:
                    logger.debug("Health tool %s failed for %s: %s", tname, day_str, exc)

            if merged["raw"]:
                await self.db.upsert_daily_health(merged)
                health_synced += 1

        notes.append(f"Updated {health_synced} daily health days")

        # 3. Sync athlete performance metrics (race predictions & training status / VO2 max)
        metrics_updated: list[str] = []
        race_pred_tool = _find_tool(tools, ["get_race_predictions", "race_predictions"])
        training_status_tool = _find_tool(tools, ["get_training_status", "training_status"])

        for metric_key, tname, pass_date, validator in (
            ("race_predictions", race_pred_tool, False, parse_race_predictions),
            ("training_status", training_status_tool, True, parse_training_status),
        ):
            if not tname:
                continue
            try:
                schema = tools[tname].input_schema
                candidate_dates = (
                    [today.isoformat(), (today - timedelta(days=1)).isoformat()]
                    if pass_date
                    else [today.isoformat()]
                )
                saved = False
                for idx, target_date in enumerate(candidate_dates):
                    if pass_date:
                        args = _build_optional_date_args(schema, target_date)
                    elif idx == 0:
                        args = (
                            _build_optional_date_args(schema, target_date)
                            if (schema.get("required") or [])
                            else {}
                        )
                    else:
                        break
                    res = await self.mcp.call_tool(tname, args)
                    if _is_valid_metric_payload(res) and validator(res) is not None:
                        await self.db.upsert_athlete_metric(metric_key, res)
                        metrics_updated.append(metric_key)
                        saved = True
                        break
                if not saved:
                    logger.debug(
                        "Athlete metric %s returned no parsed fields; keeping prior cache",
                        metric_key,
                    )
            except Exception as exc:
                logger.debug("Athlete metric %s fetch failed via %s: %s", metric_key, tname, exc)

        if metrics_updated:
            notes.append(f"Cached {', '.join(metrics_updated)}")

        status = "ok" if not any("error:" in n.lower() for n in notes) else "partial"
        return await self.db.record_sync_run(trigger, status, items_added, "; ".join(notes))
