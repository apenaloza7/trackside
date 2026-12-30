from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from backend.agent.memory import (
    MAX_MEMORY_CHARS,
    MEMORY_SECTIONS,
    build_training_digest,
    has_meaningful_memory,
)

router = APIRouter(prefix="/api/memory", tags=["memory"])


class UpdateMemoryRequest(BaseModel):
    content: str = Field(max_length=MAX_MEMORY_CHARS + 500)
    reason: str | None = Field(default=None, max_length=200)


async def _serialize_memory_state(request: Request, *, include_digest: bool = True) -> dict[str, Any]:
    settings = request.app.state.settings
    db = request.app.state.db
    memory_store = request.app.state.memory_store

    content = memory_store.read_text()
    revisions = await db.list_coach_memory_revisions(limit=15)
    payload: dict[str, Any] = {
        "content": content,
        "has_content": has_meaningful_memory(content),
        "char_count": len(content),
        "max_chars": MAX_MEMORY_CHARS,
        "estimated_tokens": max(1, round(len(content) / 4)) if content else 0,
        "updated_at": memory_store.updated_at_iso(),
        "sections": [{"key": k, "title": t} for k, t in MEMORY_SECTIONS],
        "revisions": revisions,
    }
    if include_digest:
        payload["digest"] = await build_training_digest(db, settings)
    return payload


@router.get("")
async def get_coach_memory(request: Request) -> dict[str, Any]:
    return await _serialize_memory_state(request, include_digest=True)


@router.put("")
async def put_coach_memory(body: UpdateMemoryRequest, request: Request) -> dict[str, Any]:
    memory_store = request.app.state.memory_store
    try:
        result = await memory_store.save_full(
            body.content,
            source="user",
            reason=(body.reason or "Manual edit").strip(),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    state = await _serialize_memory_state(request, include_digest=False)
    state["changed"] = result["changed"]
    return state


@router.post("/revert/{revision_id}")
async def revert_coach_memory(revision_id: int, request: Request) -> dict[str, Any]:
    memory_store = request.app.state.memory_store
    try:
        result = await memory_store.revert_to_revision(revision_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    state = await _serialize_memory_state(request, include_digest=False)
    state["changed"] = result["changed"]
    state["reverted_to"] = revision_id
    return state
