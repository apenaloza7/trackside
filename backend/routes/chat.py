from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from backend.agent.coach import stream_coach_reply
from backend.agent.router import ModelMode

router = APIRouter(prefix="/api/chat", tags=["chat"])


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=4000)
    mode: ModelMode = "auto"
    session_id: str = "default"


@router.get("/history")
async def get_chat_history(request: Request, session_id: str = "default") -> dict[str, Any]:
    db = request.app.state.db
    settings = request.app.state.settings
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

    async def event_stream():
        async for event in stream_coach_reply(
            message=body.message,
            mode=body.mode,
            session_id=body.session_id,
            settings=settings,
            db=db,
            mcp=mcp,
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
