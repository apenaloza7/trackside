from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from backend.agent.coach import stream_coach_reply
from backend.agent.router import ModelMode

router = APIRouter(prefix="/api/chat", tags=["chat"])


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=4000)
    mode: ModelMode = "auto"
    session_id: str = "default"
    web_search: bool = False


class CreateThreadRequest(BaseModel):
    title: str = Field(min_length=1, max_length=80)


class UpdateThreadRequest(BaseModel):
    title: str | None = Field(default=None, max_length=80)
    archived: bool | None = None


@router.get("/threads")
async def list_chat_threads(
    request: Request,
    include_archived: bool = False,
) -> dict[str, Any]:
    db = request.app.state.db
    threads = await db.list_chat_threads(include_archived=include_archived)
    return {"threads": threads}


@router.post("/threads")
async def create_chat_thread(
    body: CreateThreadRequest,
    request: Request,
) -> dict[str, Any]:
    title = body.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="Thread title cannot be empty.")
    db = request.app.state.db
    thread = await db.create_chat_thread(title)
    return {"thread": thread}


@router.patch("/threads/{thread_id}")
async def update_chat_thread(
    thread_id: str,
    body: UpdateThreadRequest,
    request: Request,
) -> dict[str, Any]:
    clean_title: str | None = None
    if body.title is not None:
        clean_title = body.title.strip()
        if not clean_title:
            raise HTTPException(status_code=400, detail="Thread title cannot be empty.")
    if clean_title is None and body.archived is None:
        raise HTTPException(status_code=400, detail="Provide title and/or archived.")

    db = request.app.state.db
    updated = await db.update_chat_thread(
        thread_id,
        title=clean_title,
        archived=body.archived,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="Thread not found.")
    return {"thread": updated}


@router.delete("/threads/{thread_id}")
async def delete_chat_thread(
    thread_id: str,
    request: Request,
) -> dict[str, Any]:
    db = request.app.state.db
    deleted = await db.delete_chat_thread(thread_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Thread not found.")
    return {"ok": True, "deleted_id": thread_id}


@router.get("/history")
async def get_chat_history(request: Request, session_id: str = "default") -> dict[str, Any]:
    db = request.app.state.db
    settings = request.app.state.settings
    thread = await db.get_chat_thread(session_id)
    if thread is None and session_id == "default":
        thread = await db.ensure_chat_thread("default")

    messages = await db.list_chat_messages(session_id=session_id, limit=50)

    # Hydrate any referenced workout drafts so inline approval cards persist across reloads
    workout_map: dict[str, Any] = {}
    for msg in messages:
        for wid in msg.get("workout_ids") or []:
            if wid not in workout_map:
                w = await db.get_workout(wid)
                if w:
                    workout_map[wid] = w

    session_cost = await db.session_cost_usd(session_id=session_id)

    return {
        "session_id": session_id,
        "thread": thread,
        "has_anthropic_key": settings.has_anthropic_key,
        "session_cost_usd": session_cost,
        "messages": messages,
        "workouts": workout_map,
    }


@router.delete("/history")
async def clear_chat_history(request: Request, session_id: str = "default") -> dict[str, Any]:
    db = request.app.state.db
    await db.clear_chat_messages(session_id=session_id)
    return {"ok": True, "session_id": session_id}


@router.post("")
async def post_chat(body: ChatRequest, request: Request) -> StreamingResponse:
    settings = request.app.state.settings
    db = request.app.state.db
    mcp = request.app.state.mcp
    memory_store = request.app.state.memory_store

    async def event_stream():
        async for event in stream_coach_reply(
            message=body.message,
            mode=body.mode,
            session_id=body.session_id,
            web_search=body.web_search,
            settings=settings,
            db=db,
            mcp=mcp,
            memory_store=memory_store,
        ):
            yield f"data: {json.dumps(event, default=str)}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )
