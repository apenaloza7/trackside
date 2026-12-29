from __future__ import annotations

from typing import Any

from backend.db import Database
from backend.mcp_client import GarminMCPClient

WRITE_PREFIXES = (
    "create_",
    "schedule_",
    "delete_",
    "update_",
    "upload_",
    "add_",
    "set_",
    "remove_",
    "unschedule_",
    "log_",
    "edit_",
    "rename_",
)


def is_write_tool(tool_name: str) -> bool:
    low = tool_name.lower()
    return low.startswith(WRITE_PREFIXES)


def _infer_workout_name(tool_name: str, payload: dict[str, Any]) -> str:
    for key in ("workout_name", "name", "title", "description"):
        val = payload.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()[:100]
    return tool_name.replace("_", " ").title()


def _infer_scheduled_date(payload: dict[str, Any]) -> str | None:
    for key in ("scheduled_date", "date", "calendar_date", "start_date"):
        val = payload.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()[:20]
    return None


def _infer_description(tool_name: str, payload: dict[str, Any]) -> str:
    desc = payload.get("description")
    if isinstance(desc, str) and desc.strip():
        return desc.strip()
    sport = payload.get("sport_type") or payload.get("sport")
    steps = payload.get("steps") or payload.get("workout_steps")
    parts: list[str] = [f"Tool: {tool_name}"]
    if sport:
        parts.append(f"Sport: {sport}")
    if isinstance(steps, list):
        parts.append(f"{len(steps)} steps")
    return " · ".join(parts)


async def intercept_write_tool(
    db: Database,
    tool_name: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """Save a mutating Garmin MCP call as a draft awaiting explicit user approval."""
    name = _infer_workout_name(tool_name, payload)
    description = _infer_description(tool_name, payload)
    scheduled_date = _infer_scheduled_date(payload)
    return await db.create_workout_draft(
        name=name,
        tool_name=tool_name,
        payload=payload,
        description=description,
        scheduled_date=scheduled_date,
    )


def _extract_garmin_id(result: Any) -> str | None:
    if isinstance(result, dict):
        for key in ("workoutId", "workout_id", "id", "scheduleId"):
            if result.get(key) is not None:
                return str(result[key])
    return None


async def approve_and_push_workout(
    db: Database,
    mcp: GarminMCPClient,
    workout_id: str,
) -> dict[str, Any]:
    workout = await db.get_workout(workout_id)
    if not workout:
        raise ValueError("Workout draft not found.")
    if workout["status"] == "pushed":
        return workout

    await db.update_workout(workout_id, status="approved", error_message=None)
    try:
        result = await mcp.call_tool(workout["tool_name"], workout["payload"])
        garmin_id = _extract_garmin_id(result)
        updated = await db.update_workout(
            workout_id,
            status="pushed",
            garmin_id=garmin_id,
            error_message=None,
        )
        return updated or workout
    except Exception as exc:
        updated = await db.update_workout(
            workout_id,
            status="failed",
            error_message=str(exc),
        )
        raise RuntimeError(str(exc)) from exc
