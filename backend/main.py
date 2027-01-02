from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from backend.agent.memory import CoachMemoryStore
from backend.config import settings
from backend.db import Database
from backend.mcp_client import GarminMCPClient
from backend.routes import chat, dashboard, memory, system, workouts
from backend.sync import SyncService

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)

STATIC_DIR = Path(__file__).resolve().parent / "static"


@asynccontextmanager
async def lifespan(app: FastAPI):
    db = Database(settings.db_path)
    await db.init()
    recovered = await db.recover_stale_approved_workouts(
        reason=(
            "Push interrupted before completion (server restarted). "
            "Verify on Garmin Connect before retrying."
        )
    )
    if recovered:
        logger.warning("Recovered %d orphaned approved workout(s) to failed state", recovered)

    mcp = GarminMCPClient(settings)
    sync_service = SyncService(settings, db, mcp)
    memory_store = CoachMemoryStore(settings.coach_memory_path, db)
    memory_store.ensure_initialized()

    app.state.settings = settings
    app.state.db = db
    app.state.mcp = mcp
    app.state.sync_service = sync_service
    app.state.memory_store = memory_store
    app.state.started_at = datetime.now(timezone.utc)

    # Connect to Garmin MCP in the background so FastAPI boots instantly on Pi
    connect_task: asyncio.Task[bool] | None = None
    if settings.has_garmin_tokens:
        connect_task = asyncio.create_task(mcp.connect())
    try:
        yield
    finally:
        if connect_task is not None and not connect_task.done():
            connect_task.cancel()
        await mcp.close()
        await db.close()


app = FastAPI(title="Trackside", lifespan=lifespan)

app.include_router(dashboard.router)
app.include_router(chat.router)
app.include_router(memory.router)
app.include_router(workouts.router)
app.include_router(system.router)

if (STATIC_DIR / "assets").exists():
    app.mount("/assets", StaticFiles(directory=STATIC_DIR / "assets"), name="assets")


@app.get("/{full_path:path}")
async def serve_spa(full_path: str):
    if full_path.startswith("api/"):
        raise HTTPException(status_code=404, detail="Not found")

    if full_path:
        candidate = (STATIC_DIR / full_path).resolve()
        if candidate.is_file() and STATIC_DIR in candidate.parents:
            return FileResponse(candidate)

    index_file = STATIC_DIR / "index.html"
    if index_file.exists():
        return FileResponse(index_file)

    return {
        "app": "Trackside",
        "message": "Frontend static bundle not built yet. Run `cd frontend && npm run build`.",
    }
