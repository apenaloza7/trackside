from __future__ import annotations

import asyncio
import copy
import logging
from typing import Any

from backend.db import Database
from backend.mcp_client import GarminMCPClient

logger = logging.getLogger(__name__)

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
    "reschedule_",
)

WORKOUT_CREATION_TOOLS = frozenset(
    {
        "upload_workout",
        "create_run_workout",
        "create_run_interval_workout",
        "create_walk_run_workout",
        "create_z2_walk_workout",
        "create_strength_workout",
        "create_swim_workout",
    }
)


def is_write_tool(tool_name: str) -> bool:
    low = tool_name.lower()
    return low.startswith(WRITE_PREFIXES)


def _nested_workout_obj(payload: dict[str, Any]) -> dict[str, Any] | None:
    for key in ("workout_data", "workout", "workout_json"):
        val = payload.get(key)
        if isinstance(val, dict):
            return val
    return None


def _infer_workout_name(tool_name: str, payload: dict[str, Any]) -> str:
    nested = _nested_workout_obj(payload)
    for source in (payload, nested):
        if not isinstance(source, dict):
            continue
        for key in ("workoutName", "workout_name", "name", "title", "description"):
            val = source.get(key)
            if isinstance(val, str) and val.strip():
                return val.strip()[:100]
    return tool_name.replace("_", " ").title()


def _infer_scheduled_date(payload: dict[str, Any]) -> str | None:
    nested = _nested_workout_obj(payload)
    for source in (payload, nested):
        if not isinstance(source, dict):
            continue
        for key in ("scheduled_date", "calendar_date", "calendarDate", "date", "start_date"):
            val = source.get(key)
            if isinstance(val, str) and val.strip():
                return val.strip()[:20]
    return None


def _count_dto_steps(steps: list[Any]) -> int:
    total = 0
    for step in steps:
        if not isinstance(step, dict):
            continue
        if isinstance(step.get("workoutSteps"), list):
            total += _count_dto_steps(step["workoutSteps"])
        else:
            total += 1
    return total


def _infer_description(tool_name: str, payload: dict[str, Any]) -> str:
    nested = _nested_workout_obj(payload)
    for source in (payload, nested):
        if isinstance(source, dict):
            desc = source.get("description")
            if isinstance(desc, str) and desc.strip():
                return desc.strip()

    source = nested if nested is not None else payload
    sport_raw = source.get("sportType") or source.get("sport_type") or source.get("sport")
    sport = (
        sport_raw.get("sportTypeKey")
        if isinstance(sport_raw, dict)
        else (str(sport_raw) if sport_raw else None)
    )

    parts: list[str] = []
    if sport:
        parts.append(sport.replace("_", " ").title())

    segments = source.get("workoutSegments")
    steps = source.get("steps") or source.get("workout_steps")
    exercises = source.get("exercises")
    if isinstance(segments, list):
        step_count = sum(
            _count_dto_steps(seg.get("workoutSteps", []))
            for seg in segments
            if isinstance(seg, dict) and isinstance(seg.get("workoutSteps"), list)
        )
        if step_count:
            parts.append(f"{step_count} steps")
    elif isinstance(steps, list):
        parts.append(f"{len(steps)} steps")
    elif isinstance(exercises, list):
        parts.append(f"{len(exercises)} exercises")
    elif "repeats" in payload and "rep_seconds" in payload:
        parts.append(f"{payload['repeats']}x intervals")

    if not parts:
        parts.append(f"Tool: {tool_name}")
    return " · ".join(parts)


_SCHEDULED_DATE_KEYS = (
    "calendar_date",
    "calendarDate",
    "scheduled_date",
    "start_date",
    "date",
)


class WorkoutNotFoundError(ValueError):
    """Raised when a workout draft cannot be found."""


class WorkoutConflictError(Exception):
    """Raised when a workout is already approved/in-progress or pushed."""


class WorkoutInvalidStateError(Exception):
    """Raised when a workout status does not permit the requested transition."""


def sync_workout_metadata_to_payload(
    tool_name: str,
    payload: dict[str, Any],
    *,
    name: str | None = None,
    description: str | None = None,
    scheduled_date: str | None = None,
    clear_scheduled_date: bool = False,
) -> dict[str, Any]:
    """Keep payload fields aligned with edited card metadata without adding unsupported keys."""
    updated = copy.deepcopy(payload)
    nested = _nested_workout_obj(updated)

    if name is not None and name.strip():
        clean_name = name.strip()
        if "workoutName" in updated:
            updated["workoutName"] = clean_name
        elif "workout_name" in updated:
            updated["workout_name"] = clean_name
        elif "name" in updated:
            updated["name"] = clean_name
        if nested is not None:
            if "workoutName" in nested:
                nested["workoutName"] = clean_name
            elif "name" in nested:
                nested["name"] = clean_name

    if description is not None:
        if "description" in updated:
            updated["description"] = description
        if nested is not None and "description" in nested:
            nested["description"] = description

    if clear_scheduled_date:
        for key in _SCHEDULED_DATE_KEYS:
            updated.pop(key, None)
            if nested is not None:
                nested.pop(key, None)
    elif scheduled_date:
        clean_date = scheduled_date.strip()[:20]
        if "calendar_date" in updated:
            updated["calendar_date"] = clean_date
        elif "scheduled_date" in updated:
            updated["scheduled_date"] = clean_date
        elif "start_date" in updated:
            updated["start_date"] = clean_date
        elif "date" in updated:
            updated["date"] = clean_date
        elif tool_name in ("schedule_workout", "reschedule_workout"):
            updated["calendar_date"] = clean_date
        elif tool_name == "schedule_training_plan":
            updated["start_date"] = clean_date

    return updated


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
        for key in ("workoutId", "workout_id", "scheduled_workout_id", "id", "scheduleId"):
            if result.get(key) is not None:
                return str(result[key])
    return None


def _check_mcp_error_result(result: Any) -> str | None:
    if isinstance(result, dict):
        status = str(result.get("status", "")).lower()
        if status in ("failed", "error"):
            return str(result.get("message") or result.get("error") or "Garmin rejected the request.")
    elif isinstance(result, str) and result.strip().lower().startswith("error"):
        return result.strip()
    return None


def _raise_for_non_approvable_status(status: str) -> None:
    if status in ("approved", "pushed"):
        raise WorkoutConflictError(
            f"Workout cannot be approved because it is already {status}."
        )
    if status == "rejected":
        raise WorkoutInvalidStateError("Rejected workouts cannot be approved.")
    raise WorkoutInvalidStateError(
        f"Workout in status '{status}' cannot be approved."
    )


async def approve_and_push_workout(
    db: Database,
    mcp: GarminMCPClient,
    workout_id: str,
) -> dict[str, Any]:
    workout = await db.get_workout(workout_id)
    if not workout:
        raise WorkoutNotFoundError("Workout draft not found.")
    if workout["status"] not in ("draft", "failed"):
        _raise_for_non_approvable_status(workout["status"])

    tool_name = workout["tool_name"]
    push_payload = sync_workout_metadata_to_payload(
        tool_name,
        workout["payload"],
        name=workout.get("name"),
        description=workout.get("description"),
        scheduled_date=workout.get("scheduled_date"),
    )

    claimed = await db.claim_workout_for_push(workout_id, payload=push_payload)
    if not claimed:
        current = await db.get_workout(workout_id)
        if not current:
            raise WorkoutNotFoundError("Workout draft not found.")
        _raise_for_non_approvable_status(current["status"])

    try:
        result = await mcp.call_tool(tool_name, push_payload, retry=False)
        err_msg = _check_mcp_error_result(result)
        if err_msg:
            raise RuntimeError(err_msg)

        garmin_id = _extract_garmin_id(result)

        # If the user chose a scheduled calendar date for a newly uploaded workout,
        # schedule it on Garmin Connect immediately after creating the template.
        sched_date = (workout.get("scheduled_date") or "").strip()
        schedule_warning: str | None = None
        if (
            sched_date
            and garmin_id
            and garmin_id.isdigit()
            and tool_name in WORKOUT_CREATION_TOOLS
            and "schedule_workout" in mcp.tools
        ):
            try:
                sched_res = await mcp.call_tool(
                    "schedule_workout",
                    {"workout_id": int(garmin_id), "calendar_date": sched_date},
                    retry=False,
                )
                sched_err = _check_mcp_error_result(sched_res)
                if sched_err:
                    schedule_warning = f"Uploaded (ID {garmin_id}), but scheduling failed: {sched_err}"
            except Exception as sched_exc:
                logger.warning("Auto-schedule after workout upload failed: %s", sched_exc)
                schedule_warning = f"Uploaded (ID {garmin_id}), but scheduling failed: {sched_exc}"

        updated = await db.update_workout(
            workout_id,
            status="pushed",
            garmin_id=garmin_id,
            error_message=schedule_warning,
        )
        return updated or workout
    except asyncio.CancelledError:
        try:
            await db.update_workout(
                workout_id,
                status="failed",
                error_message=(
                    "Push was cancelled before completion. "
                    "Verify on Garmin Connect before retrying."
                ),
            )
        except Exception:
            logger.exception("Failed to mark cancelled workout %s as failed", workout_id)
        raise
    except Exception as exc:
        await db.update_workout(
            workout_id,
            status="failed",
            error_message=str(exc),
        )
        raise RuntimeError(str(exc)) from exc
