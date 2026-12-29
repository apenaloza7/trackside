from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import aiosqlite

SCHEMA_SQL = """
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS activities (
    activity_id TEXT PRIMARY KEY,
    date TEXT NOT NULL,
    name TEXT NOT NULL,
    sport_type TEXT NOT NULL,
    distance_m REAL DEFAULT 0,
    duration_s REAL DEFAULT 0,
    avg_hr INTEGER,
    max_hr INTEGER,
    calories INTEGER,
    elevation_m REAL,
    raw_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_activities_date ON activities(date DESC);

CREATE TABLE IF NOT EXISTS daily_health (
    date TEXT PRIMARY KEY,
    sleep_score INTEGER,
    sleep_seconds INTEGER,
    hrv REAL,
    hrv_status TEXT,
    body_battery INTEGER,
    readiness_score INTEGER,
    resting_hr INTEGER,
    steps INTEGER,
    raw_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_daily_health_date ON daily_health(date DESC);

CREATE TABLE IF NOT EXISTS workouts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    tool_name TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft',
    garmin_id TEXT,
    scheduled_date TEXT,
    error_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_workouts_created ON workouts(created_at DESC);

CREATE TABLE IF NOT EXISTS chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL DEFAULT 'default',
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    model_used TEXT,
    tool_calls_json TEXT DEFAULT '[]',
    workout_ids_json TEXT DEFAULT '[]',
    cost_usd REAL DEFAULT 0.0,
    usage_json TEXT DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_session ON chat_messages(session_id, id ASC);

CREATE TABLE IF NOT EXISTS sync_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trigger TEXT NOT NULL,
    status TEXT NOT NULL,
    items_added INTEGER NOT NULL DEFAULT 0,
    details TEXT DEFAULT '',
    ran_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sync_runs_ran ON sync_runs(id DESC);
"""


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class Database:
    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self._conn: aiosqlite.Connection | None = None

    async def init(self) -> None:
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = await aiosqlite.connect(str(self.db_path))
        self._conn.row_factory = aiosqlite.Row
        await self._conn.executescript(SCHEMA_SQL)
        # Lightweight additive migration for existing SQLite databases
        cur = await self._conn.execute("PRAGMA table_info(chat_messages)")
        cols = {row["name"] for row in await cur.fetchall()}
        if "cost_usd" not in cols:
            await self._conn.execute(
                "ALTER TABLE chat_messages ADD COLUMN cost_usd REAL DEFAULT 0.0"
            )
        if "usage_json" not in cols:
            await self._conn.execute(
                "ALTER TABLE chat_messages ADD COLUMN usage_json TEXT DEFAULT '{}'"
            )
        await self._conn.commit()

    async def close(self) -> None:
        if self._conn is not None:
            await self._conn.close()
            self._conn = None

    @property
    def conn(self) -> aiosqlite.Connection:
        if self._conn is None:
            raise RuntimeError("Database has not been initialized.")
        return self._conn

    # --- Activities ---

    async def upsert_activity(self, item: dict[str, Any]) -> bool:
        now = utc_now_iso()
        cur = await self.conn.execute(
            "SELECT 1 FROM activities WHERE activity_id = ?",
            (item["activity_id"],),
        )
        existed = (await cur.fetchone()) is not None

        await self.conn.execute(
            """
            INSERT INTO activities (
                activity_id, date, name, sport_type, distance_m, duration_s,
                avg_hr, max_hr, calories, elevation_m, raw_json, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(activity_id) DO UPDATE SET
                date = excluded.date,
                name = excluded.name,
                sport_type = excluded.sport_type,
                distance_m = excluded.distance_m,
                duration_s = excluded.duration_s,
                avg_hr = excluded.avg_hr,
                max_hr = excluded.max_hr,
                calories = excluded.calories,
                elevation_m = excluded.elevation_m,
                raw_json = excluded.raw_json,
                updated_at = excluded.updated_at
            """,
            (
                item["activity_id"],
                item["date"],
                item["name"],
                item["sport_type"],
                item.get("distance_m") or 0.0,
                item.get("duration_s") or 0.0,
                item.get("avg_hr"),
                item.get("max_hr"),
                item.get("calories"),
                item.get("elevation_m"),
                json.dumps(item.get("raw", {}), default=str),
                now,
            ),
        )
        await self.conn.commit()
        return not existed

    async def list_activities(self, limit: int = 20) -> list[dict[str, Any]]:
        cur = await self.conn.execute(
            """
            SELECT activity_id, date, name, sport_type, distance_m, duration_s,
                   avg_hr, max_hr, calories, elevation_m, updated_at
            FROM activities
            ORDER BY date DESC
            LIMIT ?
            """,
            (limit,),
        )
        rows = await cur.fetchall()
        return [dict(r) for r in rows]

    # --- Daily Health ---

    async def upsert_daily_health(self, item: dict[str, Any]) -> None:
        now = utc_now_iso()
        await self.conn.execute(
            """
            INSERT INTO daily_health (
                date, sleep_score, sleep_seconds, hrv, hrv_status,
                body_battery, readiness_score, resting_hr, steps, raw_json, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(date) DO UPDATE SET
                sleep_score = COALESCE(excluded.sleep_score, daily_health.sleep_score),
                sleep_seconds = COALESCE(excluded.sleep_seconds, daily_health.sleep_seconds),
                hrv = COALESCE(excluded.hrv, daily_health.hrv),
                hrv_status = COALESCE(excluded.hrv_status, daily_health.hrv_status),
                body_battery = COALESCE(excluded.body_battery, daily_health.body_battery),
                readiness_score = COALESCE(excluded.readiness_score, daily_health.readiness_score),
                resting_hr = COALESCE(excluded.resting_hr, daily_health.resting_hr),
                steps = COALESCE(excluded.steps, daily_health.steps),
                raw_json = excluded.raw_json,
                updated_at = excluded.updated_at
            """,
            (
                item["date"],
                item.get("sleep_score"),
                item.get("sleep_seconds"),
                item.get("hrv"),
                item.get("hrv_status"),
                item.get("body_battery"),
                item.get("readiness_score"),
                item.get("resting_hr"),
                item.get("steps"),
                json.dumps(item.get("raw", {}), default=str),
                now,
            ),
        )
        await self.conn.commit()

    async def list_daily_health(self, limit: int = 14) -> list[dict[str, Any]]:
        cur = await self.conn.execute(
            """
            SELECT date, sleep_score, sleep_seconds, hrv, hrv_status,
                   body_battery, readiness_score, resting_hr, steps, updated_at
            FROM daily_health
            ORDER BY date DESC
            LIMIT ?
            """,
            (limit,),
        )
        rows = await cur.fetchall()
        return [dict(r) for r in rows]

    # --- Sync Runs ---

    async def record_sync_run(
        self,
        trigger: str,
        status: str,
        items_added: int = 0,
        details: str = "",
    ) -> dict[str, Any]:
        ran_at = utc_now_iso()
        cur = await self.conn.execute(
            """
            INSERT INTO sync_runs (trigger, status, items_added, details, ran_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (trigger, status, items_added, details, ran_at),
        )
        await self.conn.commit()
        return {
            "id": cur.lastrowid,
            "trigger": trigger,
            "status": status,
            "items_added": items_added,
            "details": details,
            "ran_at": ran_at,
        }

    async def latest_sync_run(self) -> dict[str, Any] | None:
        cur = await self.conn.execute(
            "SELECT * FROM sync_runs ORDER BY id DESC LIMIT 1"
        )
        row = await cur.fetchone()
        return dict(row) if row else None

    async def list_sync_runs(self, limit: int = 10) -> list[dict[str, Any]]:
        cur = await self.conn.execute(
            "SELECT * FROM sync_runs ORDER BY id DESC LIMIT ?",
            (limit,),
        )
        return [dict(r) for r in await cur.fetchall()]

    # --- Workouts ---

    async def create_workout_draft(
        self,
        name: str,
        tool_name: str,
        payload: dict[str, Any],
        description: str = "",
        scheduled_date: str | None = None,
    ) -> dict[str, Any]:
        workout_id = f"wk_{uuid.uuid4().hex[:10]}"
        now = utc_now_iso()
        await self.conn.execute(
            """
            INSERT INTO workouts (
                id, name, description, tool_name, payload_json, status,
                garmin_id, scheduled_date, error_message, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, 'draft', NULL, ?, NULL, ?, ?)
            """,
            (
                workout_id,
                name,
                description,
                tool_name,
                json.dumps(payload, default=str),
                scheduled_date,
                now,
                now,
            ),
        )
        await self.conn.commit()
        return await self.get_workout(workout_id)  # type: ignore[return-value]

    async def get_workout(self, workout_id: str) -> dict[str, Any] | None:
        cur = await self.conn.execute(
            "SELECT * FROM workouts WHERE id = ?",
            (workout_id,),
        )
        row = await cur.fetchone()
        if not row:
            return None
        d = dict(row)
        d["payload"] = json.loads(d.pop("payload_json") or "{}")
        return d

    async def list_workouts(self, limit: int = 50) -> list[dict[str, Any]]:
        cur = await self.conn.execute(
            "SELECT * FROM workouts ORDER BY created_at DESC LIMIT ?",
            (limit,),
        )
        out: list[dict[str, Any]] = []
        for row in await cur.fetchall():
            d = dict(row)
            d["payload"] = json.loads(d.pop("payload_json") or "{}")
            out.append(d)
        return out

    async def update_workout(
        self,
        workout_id: str,
        *,
        name: str | None = None,
        description: str | None = None,
        payload: dict[str, Any] | None = None,
        status: str | None = None,
        garmin_id: str | None = None,
        scheduled_date: str | None = None,
        error_message: str | None = None,
    ) -> dict[str, Any] | None:
        existing = await self.get_workout(workout_id)
        if not existing:
            return None
        now = utc_now_iso()
        await self.conn.execute(
            """
            UPDATE workouts
            SET name = ?,
                description = ?,
                payload_json = ?,
                status = ?,
                garmin_id = ?,
                scheduled_date = ?,
                error_message = ?,
                updated_at = ?
            WHERE id = ?
            """,
            (
                name if name is not None else existing["name"],
                description if description is not None else existing["description"],
                json.dumps(payload if payload is not None else existing["payload"], default=str),
                status if status is not None else existing["status"],
                garmin_id if garmin_id is not None else existing["garmin_id"],
                scheduled_date if scheduled_date is not None else existing["scheduled_date"],
                error_message,
                now,
                workout_id,
            ),
        )
        await self.conn.commit()
        return await self.get_workout(workout_id)

    # --- Chat Messages ---

    async def add_chat_message(
        self,
        role: str,
        content: str,
        *,
        session_id: str = "default",
        model_used: str | None = None,
        tool_calls: list[dict[str, Any]] | None = None,
        workout_ids: list[str] | None = None,
        cost_usd: float = 0.0,
        usage: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        now = utc_now_iso()
        cur = await self.conn.execute(
            """
            INSERT INTO chat_messages (
                session_id, role, content, model_used, tool_calls_json,
                workout_ids_json, cost_usd, usage_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                session_id,
                role,
                content,
                model_used,
                json.dumps(tool_calls or [], default=str),
                json.dumps(workout_ids or [], default=str),
                round(float(cost_usd or 0.0), 6),
                json.dumps(usage or {}, default=str),
                now,
            ),
        )
        await self.conn.commit()
        return {
            "id": cur.lastrowid,
            "session_id": session_id,
            "role": role,
            "content": content,
            "model_used": model_used,
            "tool_calls": tool_calls or [],
            "workout_ids": workout_ids or [],
            "cost_usd": round(float(cost_usd or 0.0), 6),
            "usage": usage or {},
            "created_at": now,
        }

    async def list_chat_messages(
        self,
        session_id: str = "default",
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        cur = await self.conn.execute(
            """
            SELECT * FROM (
                SELECT * FROM chat_messages
                WHERE session_id = ?
                ORDER BY id DESC
                LIMIT ?
            ) sub
            ORDER BY id ASC
            """,
            (session_id, limit),
        )
        out: list[dict[str, Any]] = []
        for row in await cur.fetchall():
            d = dict(row)
            d["tool_calls"] = json.loads(d.pop("tool_calls_json") or "[]")
            d["workout_ids"] = json.loads(d.pop("workout_ids_json") or "[]")
            d["usage"] = json.loads(d.pop("usage_json") or "{}")
            d["cost_usd"] = round(float(d.get("cost_usd") or 0.0), 6)
            out.append(d)
        return out

    async def session_cost_usd(self, session_id: str = "default") -> float:
        cur = await self.conn.execute(
            "SELECT COALESCE(SUM(cost_usd), 0.0) FROM chat_messages WHERE session_id = ?",
            (session_id,),
        )
        row = await cur.fetchone()
        return round(float(row[0] if row else 0.0), 6)

    async def clear_chat_messages(self, session_id: str = "default") -> None:
        await self.conn.execute(
            "DELETE FROM chat_messages WHERE session_id = ?",
            (session_id,),
        )
        await self.conn.commit()
