from __future__ import annotations

import re
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from backend.agent.write_gate import (
    WorkoutConflictError,
    WorkoutInvalidStateError,
    WorkoutNotFoundError,
    approve_and_push_workout,
    sync_workout_metadata_to_payload,
)

router = APIRouter(prefix="/api/workouts", tags=["workouts"])

_ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_EDITABLE_STATUSES = ("draft", "failed")


class WorkoutEditRequest(BaseModel):
    name: str | None = None
    description: str | None = None
    scheduled_date: str | None = None
    payload: dict[str, Any] | None = None


@router.get("")
async def list_workouts(request: Request) -> dict[str, Any]:
    db = request.app.state.db
    items = await db.list_workouts(limit=50)
    return {"workouts": items}


@router.patch("/{workout_id}")
@router.put("/{workout_id}")
async def edit_workout(
    workout_id: str,
    body: WorkoutEditRequest,
    request: Request,
) -> dict[str, Any]:
    db = request.app.state.db
    existing = await db.get_workout(workout_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Workout not found.")
    if existing["status"] not in _EDITABLE_STATUSES:
        raise HTTPException(
            status_code=400,
            detail=f"Workouts in status '{existing['status']}' cannot be edited.",
        )

    fields_set = body.model_fields_set
    clean_name = body.name.strip() if isinstance(body.name, str) and body.name.strip() else None
    clean_desc = body.description.strip() if isinstance(body.description, str) else None

    clear_date = False
    clean_date: str | None = None
    if "scheduled_date" in fields_set:
        raw_date = (body.scheduled_date or "").strip()
        if not raw_date:
            clear_date = True
        else:
            if not _ISO_DATE_RE.match(raw_date):
                raise HTTPException(
                    status_code=422,
                    detail="scheduled_date must be YYYY-MM-DD.",
                )
            clean_date = raw_date

    base_payload = body.payload if body.payload is not None else existing["payload"]
    synced_payload = sync_workout_metadata_to_payload(
        existing["tool_name"],
        base_payload,
        name=clean_name,
        description=clean_desc,
        scheduled_date=clean_date,
        clear_scheduled_date=clear_date,
    )

    updated = await db.update_workout(
        workout_id,
        name=clean_name,
        description=clean_desc,
        scheduled_date=clean_date,
        clear_scheduled_date=clear_date,
        payload=synced_payload,
        error_message=existing.get("error_message"),
        expected_statuses=_EDITABLE_STATUSES,
    )
    if not updated:
        current = await db.get_workout(workout_id)
        if not current:
            raise HTTPException(status_code=404, detail="Workout not found.")
        raise HTTPException(
            status_code=409 if current["status"] in ("approved", "pushed") else 400,
            detail=f"Workouts in status '{current['status']}' cannot be edited.",
        )

    return {"workout": updated}


@router.post("/{workout_id}/approve")
async def approve_workout(workout_id: str, request: Request) -> dict[str, Any]:
    db = request.app.state.db
    mcp = request.app.state.mcp
    try:
        updated = await approve_and_push_workout(db, mcp, workout_id)
        return {"workout": updated}
    except WorkoutNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except WorkoutConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except WorkoutInvalidStateError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/{workout_id}/reject")
async def reject_workout(workout_id: str, request: Request) -> dict[str, Any]:
    db = request.app.state.db
    existing = await db.get_workout(workout_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Workout not found.")
    if existing["status"] not in _EDITABLE_STATUSES:
        raise HTTPException(
            status_code=409 if existing["status"] in ("approved", "pushed") else 400,
            detail=f"Workouts in status '{existing['status']}' cannot be rejected.",
        )
    updated = await db.update_workout(
        workout_id,
        status="rejected",
        expected_statuses=_EDITABLE_STATUSES,
    )
    if not updated:
        current = await db.get_workout(workout_id)
        if not current:
            raise HTTPException(status_code=404, detail="Workout not found.")
        raise HTTPException(
            status_code=409 if current["status"] in ("approved", "pushed") else 400,
            detail=f"Workouts in status '{current['status']}' cannot be rejected.",
        )
    return {"workout": updated}
