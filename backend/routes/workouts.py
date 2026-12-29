from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from backend.agent.write_gate import approve_and_push_workout

router = APIRouter(prefix="/api/workouts", tags=["workouts"])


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
    if existing["status"] == "pushed":
        raise HTTPException(status_code=400, detail="Pushed workouts cannot be edited.")

    updated = await db.update_workout(
        workout_id,
        name=body.name,
        description=body.description,
        scheduled_date=body.scheduled_date,
        payload=body.payload,
    )
    return {"workout": updated}


@router.post("/{workout_id}/approve")
async def approve_workout(workout_id: str, request: Request) -> dict[str, Any]:
    db = request.app.state.db
    mcp = request.app.state.mcp
    try:
        updated = await approve_and_push_workout(db, mcp, workout_id)
        return {"workout": updated}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/{workout_id}/reject")
async def reject_workout(workout_id: str, request: Request) -> dict[str, Any]:
    db = request.app.state.db
    updated = await db.update_workout(workout_id, status="rejected")
    if not updated:
        raise HTTPException(status_code=404, detail="Workout not found.")
    return {"workout": updated}
