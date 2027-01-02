from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import aiosqlite

from backend.activities import RUNNING_SPORT_SQL_CLAUSE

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

CREATE TABLE IF NOT EXISTS activity_details (
    activity_id TEXT PRIMARY KEY,
    summary_json TEXT NOT NULL DEFAULT '{}',
    splits_json TEXT NOT NULL DEFAULT '[]',
    hr_zones_json TEXT NOT NULL DEFAULT '[]',
    raw_json TEXT NOT NULL DEFAULT '{}',
    source TEXT NOT NULL DEFAULT 'garmin_mcp',
    fetched_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_health (
    date TEXT PRIMARY KEY,
    sleep_score INTEGER,
    sleep_seconds INTEGER,
    hrv REAL,
    hrv_status TEXT,
    body_battery INTEGER,
    readiness_score INTEGER,
    readiness_locked INTEGER NOT NULL DEFAULT 0,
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

CREATE TABLE IF NOT EXISTS chat_threads (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_threads_updated ON chat_threads(archived ASC, updated_at DESC);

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

CREATE TABLE IF NOT EXISTS api_spend_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL DEFAULT 'default',
    model_used TEXT,
    cost_usd REAL NOT NULL DEFAULT 0.0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens INTEGER NOT NULL DEFAULT 0,
    cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_api_spend_created ON api_spend_log(created_at DESC);

CREATE TABLE IF NOT EXISTS coach_memory_revisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL,
    section TEXT,
    reason TEXT DEFAULT '',
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_coach_memory_revisions_id ON coach_memory_revisions(id DESC);

CREATE TABLE IF NOT EXISTS athlete_metrics (
    metric_key TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
"""


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _parse_readiness_score(entry: dict[str, Any]) -> int | None:
    raw = entry.get("score")
    if raw is None:
        raw = entry.get("trainingReadinessScore")
    if raw is None or raw == "" or isinstance(raw, bool):
        return None
    try:
        return int(round(float(raw)))
    except (TypeError, ValueError):
        return None


def _readiness_entry_context(entry: dict[str, Any]) -> str:
    raw = entry.get("context")
    if raw is None:
        raw = entry.get("inputContext")
    return str(raw or "").strip().upper()


def _readiness_entry_timestamp(entry: dict[str, Any]) -> str:
    raw = entry.get("timestamp")
    if raw is None:
        raw = entry.get("timestampLocal")
    return str(raw or "").strip()


def extract_morning_readiness(payload: Any) -> tuple[int | None, bool]:
    """Extract the morning readiness score from a Garmin readiness payload.

    Returns ``(score, is_morning_wakeup)`` where ``is_morning_wakeup`` is True
    when the score comes from an explicit ``AFTER_WAKEUP_RESET`` snapshot
    (Garmin's Morning Report reading). When no ``AFTER_WAKEUP_RESET`` entry is
    present yet, falls back to the earliest snapshot of the day (since Garmin
    returns snapshots in reverse chronological order) with
    ``is_morning_wakeup=False`` so a later wake-up snapshot can still upgrade
    and lock the day's score.
    """
    if isinstance(payload, dict):
        candidates = [payload]
    elif isinstance(payload, list):
        candidates = [item for item in payload if isinstance(item, dict)]
    else:
        return None, False

    scored: list[tuple[int, dict[str, Any], int]] = []
    for idx, entry in enumerate(candidates):
        score = _parse_readiness_score(entry)
        if score is not None:
            scored.append((idx, entry, score))

    if not scored:
        return None, False

    def _pick_earliest(items: list[tuple[int, dict[str, Any], int]]) -> int:
        with_ts = [
            (_readiness_entry_timestamp(entry), -idx, score)
            for idx, entry, score in items
            if _readiness_entry_timestamp(entry)
        ]
        if with_ts:
            with_ts.sort(key=lambda t: (t[0], t[1]))
            return with_ts[0][2]
        # Garmin returns newest-first, so the last entry is the earliest.
        return items[-1][2]

    wakeup_entries = [
        item for item in scored if _readiness_entry_context(item[1]) == "AFTER_WAKEUP_RESET"
    ]
    if wakeup_entries:
        return _pick_earliest(wakeup_entries), True

    return _pick_earliest(scored), False


class Database:
    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self._conn: aiosqlite.Connection | None = None
        self._write_lock = asyncio.Lock()

    async def init(self) -> None:
        async with self._write_lock:
            self.db_path.parent.mkdir(parents=True, exist_ok=True)
            self._conn = await aiosqlite.connect(
                str(self.db_path),
                isolation_level=None,
            )
            self._conn.row_factory = aiosqlite.Row
            await self._conn.executescript(SCHEMA_SQL)
            try:
                await self._conn.execute("BEGIN IMMEDIATE")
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

                cur = await self._conn.execute("PRAGMA table_info(daily_health)")
                health_cols = {row["name"] for row in await cur.fetchall()}
                if "readiness_locked" not in health_cols:
                    await self._conn.execute(
                        "ALTER TABLE daily_health ADD COLUMN readiness_locked INTEGER NOT NULL DEFAULT 0"
                    )

                # Idempotent backfill: lock existing daily_health rows to their AFTER_WAKEUP_RESET
                # morning readiness score when present in raw_json.
                cur = await self._conn.execute(
                    """
                    SELECT date, readiness_score, raw_json
                    FROM daily_health
                    WHERE readiness_locked = 0
                    """
                )
                for row in await cur.fetchall():
                    try:
                        raw = json.loads(row["raw_json"] or "{}")
                    except json.JSONDecodeError:
                        continue
                    if not isinstance(raw, dict):
                        continue
                    score, is_morning = extract_morning_readiness(raw.get("readiness"))
                    if is_morning and score is not None:
                        await self._conn.execute(
                            """
                            UPDATE daily_health
                            SET readiness_score = ?, readiness_locked = 1
                            WHERE date = ?
                            """,
                            (score, row["date"]),
                        )

                # Backfill chat_threads for any existing chat_messages session IDs
                cur = await self._conn.execute(
                    """
                    SELECT session_id, MIN(created_at) AS first_at, MAX(created_at) AS last_at
                    FROM chat_messages
                    WHERE session_id NOT IN (SELECT id FROM chat_threads)
                    GROUP BY session_id
                    """
                )
                orphan_sessions = await cur.fetchall()
                now = utc_now_iso()
                for row in orphan_sessions:
                    sid = row["session_id"]
                    title = "Daily Check-ins" if sid == "default" else f"Thread {sid[:8]}"
                    created_at = row["first_at"] or now
                    updated_at = row["last_at"] or created_at
                    await self._conn.execute(
                        """
                        INSERT OR IGNORE INTO chat_threads (id, title, archived, created_at, updated_at)
                        VALUES (?, ?, 0, ?, ?)
                        """,
                        (sid, title, created_at, updated_at),
                    )

                # One-time idempotent backfill of append-only API spend log from existing chats
                cur = await self._conn.execute("SELECT COUNT(*) FROM api_spend_log")
                spend_row = await cur.fetchone()
                spend_count = int(spend_row[0]) if spend_row else 0
                if spend_count == 0:
                    cur = await self._conn.execute(
                        """
                        SELECT session_id, model_used, cost_usd, usage_json, created_at
                        FROM chat_messages
                        WHERE cost_usd > 0
                        ORDER BY id ASC
                        """
                    )
                    prior_rows = await cur.fetchall()
                    for row in prior_rows:
                        try:
                            usage = json.loads(row["usage_json"] or "{}")
                            if not isinstance(usage, dict):
                                usage = {}
                        except json.JSONDecodeError:
                            usage = {}
                        await self._conn.execute(
                            """
                            INSERT INTO api_spend_log (
                                session_id, model_used, cost_usd,
                                input_tokens, output_tokens,
                                cache_read_tokens, cache_creation_tokens,
                                created_at
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                row["session_id"] or "default",
                                row["model_used"],
                                round(float(row["cost_usd"] or 0.0), 6),
                                int(usage.get("input_tokens") or 0),
                                int(usage.get("output_tokens") or 0),
                                int(
                                    usage.get("cache_read_input_tokens")
                                    or usage.get("cache_read_tokens")
                                    or 0
                                ),
                                int(
                                    usage.get("cache_creation_input_tokens")
                                    or usage.get("cache_creation_tokens")
                                    or 0
                                ),
                                row["created_at"],
                            ),
                        )
                await self._conn.commit()
            except BaseException:
                await self._conn.rollback()
                raise

    async def close(self) -> None:
        async with self._write_lock:
            if self._conn is not None:
                await self._conn.close()
                self._conn = None

    @property
    def conn(self) -> aiosqlite.Connection:
        if self._conn is None:
            raise RuntimeError("Database has not been initialized.")
        return self._conn

    @asynccontextmanager
    async def transaction(self) -> AsyncIterator[aiosqlite.Connection]:
        """Serialize write transactions on the shared SQLite connection.

        All writes after init() must go through this method. The body must not call commit() or
        rollback(), or open another transaction(): the lock is not reentrant.
        """
        async with self._write_lock:
            conn = self.conn
            try:
                # Keep BEGIN inside the try: aiosqlite still runs a queued BEGIN after its
                # caller is cancelled, and the rollback queued behind it must close it.
                await conn.execute("BEGIN IMMEDIATE")
                yield conn
                await conn.commit()
            except BaseException:
                await conn.rollback()
                raise

    # --- Activities ---

    async def upsert_activity(self, item: dict[str, Any]) -> bool:
        now = utc_now_iso()
        async with self.transaction() as conn:
            cur = await conn.execute(
                "SELECT 1 FROM activities WHERE activity_id = ?",
                (item["activity_id"],),
            )
            existed = (await cur.fetchone()) is not None

            await conn.execute(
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
        return not existed

    async def list_activities(
        self,
        limit: int = 20,
        *,
        running_only: bool = False,
        offset: int = 0,
    ) -> list[dict[str, Any]]:
        where_clause = f"WHERE {RUNNING_SPORT_SQL_CLAUSE}" if running_only else ""
        cur = await self.conn.execute(
            f"""
            SELECT activity_id, date, name, sport_type, distance_m, duration_s,
                   avg_hr, max_hr, calories, elevation_m, updated_at
            FROM activities
            {where_clause}
            ORDER BY date DESC
            LIMIT ? OFFSET ?
            """,
            (limit, max(0, offset)),
        )
        rows = await cur.fetchall()
        return [dict(r) for r in rows]

    async def count_activities(self, *, running_only: bool = False) -> int:
        where_clause = f"WHERE {RUNNING_SPORT_SQL_CLAUSE}" if running_only else ""
        cur = await self.conn.execute(
            f"SELECT COUNT(*) FROM activities {where_clause}"
        )
        row = await cur.fetchone()
        return int(row[0]) if row else 0

    async def list_activities_since(
        self,
        start_date: str,
        limit: int = 300,
        *,
        running_only: bool = False,
    ) -> list[dict[str, Any]]:
        extra_where = f"AND {RUNNING_SPORT_SQL_CLAUSE}" if running_only else ""
        cur = await self.conn.execute(
            f"""
            SELECT activity_id, date, name, sport_type, distance_m, duration_s,
                   avg_hr, max_hr, calories, elevation_m, updated_at
            FROM activities
            WHERE substr(date, 1, 10) >= ?
            {extra_where}
            ORDER BY date DESC
            LIMIT ?
            """,
            (start_date[:10], limit),
        )
        rows = await cur.fetchall()
        return [dict(r) for r in rows]

    async def get_activity(self, activity_id: str) -> dict[str, Any] | None:
        cur = await self.conn.execute(
            """
            SELECT activity_id, date, name, sport_type, distance_m, duration_s,
                   avg_hr, max_hr, calories, elevation_m, raw_json, updated_at
            FROM activities
            WHERE activity_id = ?
            """,
            (activity_id,),
        )
        row = await cur.fetchone()
        if not row:
            return None
        d = dict(row)
        try:
            d["raw"] = json.loads(d.pop("raw_json") or "{}")
        except json.JSONDecodeError:
            d["raw"] = {}
        return d

    async def get_activity_details(self, activity_id: str) -> dict[str, Any] | None:
        cur = await self.conn.execute(
            """
            SELECT activity_id, summary_json, splits_json, hr_zones_json,
                   raw_json, source, fetched_at
            FROM activity_details
            WHERE activity_id = ?
            """,
            (activity_id,),
        )
        row = await cur.fetchone()
        if not row:
            return None
        d = dict(row)
        return {
            "activity_id": d["activity_id"],
            "summary": json.loads(d["summary_json"] or "{}"),
            "splits": json.loads(d["splits_json"] or "[]"),
            "hr_zones": json.loads(d["hr_zones_json"] or "[]"),
            "raw": json.loads(d["raw_json"] or "{}"),
            "source": d["source"],
            "fetched_at": d["fetched_at"],
        }

    async def upsert_activity_details(
        self,
        activity_id: str,
        *,
        summary: dict[str, Any],
        splits: list[dict[str, Any]],
        hr_zones: list[dict[str, Any]],
        raw: dict[str, Any],
        source: str = "garmin_mcp",
    ) -> dict[str, Any]:
        now = utc_now_iso()
        async with self.transaction() as conn:
            await conn.execute(
                """
                INSERT INTO activity_details (
                    activity_id, summary_json, splits_json, hr_zones_json,
                    raw_json, source, fetched_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(activity_id) DO UPDATE SET
                    summary_json = excluded.summary_json,
                    splits_json = excluded.splits_json,
                    hr_zones_json = excluded.hr_zones_json,
                    raw_json = excluded.raw_json,
                    source = excluded.source,
                    fetched_at = excluded.fetched_at
                """,
                (
                    activity_id,
                    json.dumps(summary, default=str),
                    json.dumps(splits, default=str),
                    json.dumps(hr_zones, default=str),
                    json.dumps(raw, default=str),
                    source,
                    now,
                ),
            )
        return {
            "activity_id": activity_id,
            "summary": summary,
            "splits": splits,
            "hr_zones": hr_zones,
            "raw": raw,
            "source": source,
            "fetched_at": now,
        }

    # --- Daily Health ---

    async def upsert_daily_health(self, item: dict[str, Any]) -> None:
        now = utc_now_iso()
        readiness_score = item.get("readiness_score")
        readiness_locked = 1 if (item.get("readiness_locked") and readiness_score is not None) else 0
        async with self.transaction() as conn:
            await conn.execute(
                """
                INSERT INTO daily_health (
                    date, sleep_score, sleep_seconds, hrv, hrv_status,
                    body_battery, readiness_score, readiness_locked,
                    resting_hr, steps, raw_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(date) DO UPDATE SET
                    sleep_score = COALESCE(excluded.sleep_score, daily_health.sleep_score),
                    sleep_seconds = COALESCE(excluded.sleep_seconds, daily_health.sleep_seconds),
                    hrv = COALESCE(excluded.hrv, daily_health.hrv),
                    hrv_status = COALESCE(excluded.hrv_status, daily_health.hrv_status),
                    body_battery = COALESCE(excluded.body_battery, daily_health.body_battery),
                    readiness_score = CASE
                        WHEN daily_health.readiness_locked = 1 AND daily_health.readiness_score IS NOT NULL
                            THEN daily_health.readiness_score
                        WHEN excluded.readiness_locked = 1 AND excluded.readiness_score IS NOT NULL
                            THEN excluded.readiness_score
                        ELSE COALESCE(daily_health.readiness_score, excluded.readiness_score)
                    END,
                    readiness_locked = CASE
                        WHEN (daily_health.readiness_locked = 1 AND daily_health.readiness_score IS NOT NULL)
                             OR (excluded.readiness_locked = 1 AND excluded.readiness_score IS NOT NULL)
                            THEN 1
                        ELSE 0
                    END,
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
                    readiness_score,
                    readiness_locked,
                    item.get("resting_hr"),
                    item.get("steps"),
                    json.dumps(item.get("raw", {}), default=str),
                    now,
                ),
            )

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

    async def list_daily_health_since(
        self,
        start_date: str,
        limit: int = 90,
    ) -> list[dict[str, Any]]:
        cur = await self.conn.execute(
            """
            SELECT date, sleep_score, sleep_seconds, hrv, hrv_status,
                   body_battery, readiness_score, resting_hr, steps, updated_at
            FROM daily_health
            WHERE date >= ?
            ORDER BY date DESC
            LIMIT ?
            """,
            (start_date[:10], limit),
        )
        rows = await cur.fetchall()
        return [dict(r) for r in rows]

    # --- Athlete Metrics (cached per sync) ---

    async def upsert_athlete_metric(self, metric_key: str, payload: Any) -> None:
        now = utc_now_iso()
        async with self.transaction() as conn:
            await conn.execute(
                """
                INSERT INTO athlete_metrics (metric_key, payload_json, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(metric_key) DO UPDATE SET
                    payload_json = excluded.payload_json,
                    updated_at = excluded.updated_at
                """,
                (metric_key, json.dumps(payload, default=str), now),
            )

    async def list_athlete_metrics(self) -> dict[str, dict[str, Any]]:
        cur = await self.conn.execute(
            "SELECT metric_key, payload_json, updated_at FROM athlete_metrics"
        )
        out: dict[str, dict[str, Any]] = {}
        for row in await cur.fetchall():
            try:
                payload = json.loads(row["payload_json"] or "{}")
            except json.JSONDecodeError:
                payload = {}
            out[row["metric_key"]] = {
                "payload": payload,
                "updated_at": row["updated_at"],
            }
        return out

    # --- Coach Memory Revisions ---

    async def add_coach_memory_revision(
        self,
        content: str,
        *,
        source: str,
        section: str | None = None,
        reason: str = "",
        keep_limit: int = 25,
    ) -> dict[str, Any]:
        now = utc_now_iso()
        clean_reason = reason.strip()[:200]
        async with self.transaction() as conn:
            cur = await conn.execute(
                """
                INSERT INTO coach_memory_revisions (source, section, reason, content, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (source, section, clean_reason, content, now),
            )
            rev_id = cur.lastrowid
            await conn.execute(
                """
                DELETE FROM coach_memory_revisions
                WHERE id NOT IN (
                    SELECT id FROM coach_memory_revisions
                    ORDER BY id DESC
                    LIMIT ?
                )
                """,
                (max(5, keep_limit),),
            )
        return {
            "id": rev_id,
            "source": source,
            "section": section,
            "reason": clean_reason,
            "content": content,
            "created_at": now,
        }

    async def list_coach_memory_revisions(self, limit: int = 15) -> list[dict[str, Any]]:
        cur = await self.conn.execute(
            """
            SELECT id, source, section, reason, LENGTH(content) AS char_count, created_at
            FROM coach_memory_revisions
            ORDER BY id DESC
            LIMIT ?
            """,
            (limit,),
        )
        return [dict(r) for r in await cur.fetchall()]

    async def get_coach_memory_revision(self, revision_id: int) -> dict[str, Any] | None:
        cur = await self.conn.execute(
            """
            SELECT id, source, section, reason, content, created_at
            FROM coach_memory_revisions
            WHERE id = ?
            """,
            (revision_id,),
        )
        row = await cur.fetchone()
        return dict(row) if row else None

    # --- Sync Runs ---

    async def record_sync_run(
        self,
        trigger: str,
        status: str,
        items_added: int = 0,
        details: str = "",
    ) -> dict[str, Any]:
        ran_at = utc_now_iso()
        async with self.transaction() as conn:
            cur = await conn.execute(
                """
                INSERT INTO sync_runs (trigger, status, items_added, details, ran_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (trigger, status, items_added, details, ran_at),
            )
            run_id = cur.lastrowid
        return {
            "id": run_id,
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

    async def list_sync_runs_by_trigger(
        self,
        trigger: str,
        limit: int = 20,
    ) -> list[dict[str, Any]]:
        cur = await self.conn.execute(
            "SELECT * FROM sync_runs WHERE trigger = ? ORDER BY id DESC LIMIT ?",
            (trigger, limit),
        )
        return [dict(r) for r in await cur.fetchall()]

    # --- Workouts ---

    async def _get_workout_unlocked(
        self,
        conn: aiosqlite.Connection,
        workout_id: str,
    ) -> dict[str, Any] | None:
        cur = await conn.execute(
            "SELECT * FROM workouts WHERE id = ?",
            (workout_id,),
        )
        row = await cur.fetchone()
        if not row:
            return None
        d = dict(row)
        d["payload"] = json.loads(d.pop("payload_json") or "{}")
        return d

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
        async with self.transaction() as conn:
            await conn.execute(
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
            return await self._get_workout_unlocked(conn, workout_id)  # type: ignore[return-value]

    async def get_workout(self, workout_id: str) -> dict[str, Any] | None:
        return await self._get_workout_unlocked(self.conn, workout_id)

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

    async def list_upcoming_workouts(
        self,
        start_date: str,
        *,
        end_date: str | None = None,
        limit: int = 10,
    ) -> list[dict[str, Any]]:
        if end_date:
            cur = await self.conn.execute(
                """
                SELECT * FROM workouts
                WHERE status = 'pushed'
                  AND scheduled_date IS NOT NULL
                  AND substr(scheduled_date, 1, 10) >= ?
                  AND substr(scheduled_date, 1, 10) <= ?
                ORDER BY substr(scheduled_date, 1, 10) ASC, updated_at DESC
                LIMIT ?
                """,
                (start_date[:10], end_date[:10], limit),
            )
        else:
            cur = await self.conn.execute(
                """
                SELECT * FROM workouts
                WHERE status = 'pushed'
                  AND scheduled_date IS NOT NULL
                  AND substr(scheduled_date, 1, 10) >= ?
                ORDER BY substr(scheduled_date, 1, 10) ASC, updated_at DESC
                LIMIT ?
                """,
                (start_date[:10], limit),
            )
        out: list[dict[str, Any]] = []
        for row in await cur.fetchall():
            d = dict(row)
            d["payload"] = json.loads(d.pop("payload_json") or "{}")
            out.append(d)
        return out

    async def claim_workout_for_push(
        self,
        workout_id: str,
        *,
        payload: dict[str, Any],
    ) -> bool:
        """Atomically transition a draft/failed workout to approved before calling MCP."""
        now = utc_now_iso()
        async with self.transaction() as conn:
            cur = await conn.execute(
                """
                UPDATE workouts
                SET status = 'approved',
                    payload_json = ?,
                    error_message = NULL,
                    updated_at = ?
                WHERE id = ?
                  AND status IN ('draft', 'failed')
                """,
                (json.dumps(payload, default=str), now, workout_id),
            )
        return cur.rowcount == 1

    async def recover_stale_approved_workouts(
        self,
        *,
        stale_after_seconds: int | None = None,
        reason: str = (
            "Push interrupted before completion. "
            "Verify on Garmin Connect before retrying."
        ),
    ) -> int:
        """Reset orphaned 'approved' workouts back to 'failed' so they are not stuck at 409."""
        now_dt = datetime.now(timezone.utc)
        now = now_dt.isoformat()
        if stale_after_seconds is None:
            async with self.transaction() as conn:
                cur = await conn.execute(
                    """
                    UPDATE workouts
                    SET status = 'failed',
                        error_message = ?,
                        updated_at = ?
                    WHERE status = 'approved'
                    """,
                    (reason, now),
                )
            return cur.rowcount

        cutoff = now_dt - timedelta(seconds=max(0, stale_after_seconds))
        async with self.transaction() as conn:
            cur = await conn.execute(
                "SELECT id, updated_at FROM workouts WHERE status = 'approved'"
            )
            rows = await cur.fetchall()
            recovered = 0
            for row in rows:
                try:
                    updated_dt = datetime.fromisoformat(str(row["updated_at"]))
                    if updated_dt.tzinfo is None:
                        updated_dt = updated_dt.replace(tzinfo=timezone.utc)
                except ValueError:
                    updated_dt = datetime.min.replace(tzinfo=timezone.utc)
                if updated_dt <= cutoff:
                    upd = await conn.execute(
                        """
                        UPDATE workouts
                        SET status = 'failed',
                            error_message = ?,
                            updated_at = ?
                        WHERE id = ?
                          AND status = 'approved'
                          AND updated_at = ?
                        """,
                        (reason, now, row["id"], row["updated_at"]),
                    )
                    recovered += upd.rowcount
        return recovered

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
        clear_scheduled_date: bool = False,
        error_message: str | None = None,
        expected_statuses: tuple[str, ...] | None = None,
    ) -> dict[str, Any] | None:
        async with self.transaction() as conn:
            existing = await self._get_workout_unlocked(conn, workout_id)
            if not existing:
                return None
            if expected_statuses is not None and existing["status"] not in expected_statuses:
                return None
            now = utc_now_iso()
            new_scheduled_date = (
                None
                if clear_scheduled_date
                else (scheduled_date if scheduled_date is not None else existing["scheduled_date"])
            )
            params: list[Any] = [
                name if name is not None else existing["name"],
                description if description is not None else existing["description"],
                json.dumps(payload if payload is not None else existing["payload"], default=str),
                status if status is not None else existing["status"],
                garmin_id if garmin_id is not None else existing["garmin_id"],
                new_scheduled_date,
                error_message,
                now,
                workout_id,
            ]
            where_clause = "WHERE id = ?"
            if expected_statuses is not None:
                placeholders = ", ".join("?" for _ in expected_statuses)
                where_clause += f" AND status IN ({placeholders})"
                params.extend(expected_statuses)
            cur = await conn.execute(
                f"""
                UPDATE workouts
                SET name = ?,
                    description = ?,
                    payload_json = ?,
                    status = ?,
                    garmin_id = ?,
                    scheduled_date = ?,
                    error_message = ?,
                    updated_at = ?
                {where_clause}
                """,
                params,
            )
            if cur.rowcount != 1:
                return None
            return await self._get_workout_unlocked(conn, workout_id)

    # --- Chat Threads ---

    @staticmethod
    def _format_thread_row(row: Any) -> dict[str, Any]:
        d = dict(row)
        d["archived"] = bool(d.get("archived", 0))
        d["message_count"] = int(d.get("message_count") or 0)
        d["cost_usd"] = round(float(d.get("cost_usd") or 0.0), 6)
        raw_preview = d.pop("last_message_content", None)
        if raw_preview:
            collapsed = " ".join(str(raw_preview).split())
            d["last_message_preview"] = (
                collapsed[:87] + "..." if len(collapsed) > 90 else collapsed
            )
        else:
            d["last_message_preview"] = None
        return d

    async def _get_chat_thread_unlocked(
        self,
        conn: aiosqlite.Connection,
        thread_id: str,
    ) -> dict[str, Any] | None:
        cur = await conn.execute(
            """
            SELECT
                t.id,
                t.title,
                t.archived,
                t.created_at,
                t.updated_at,
                COUNT(m.id) AS message_count,
                COALESCE(SUM(m.cost_usd), 0.0) AS cost_usd,
                MAX(m.created_at) AS last_message_at,
                (
                    SELECT cm.content
                    FROM chat_messages cm
                    WHERE cm.session_id = t.id
                    ORDER BY cm.id DESC
                    LIMIT 1
                ) AS last_message_content
            FROM chat_threads t
            LEFT JOIN chat_messages m ON m.session_id = t.id
            WHERE t.id = ?
            GROUP BY t.id
            """,
            (thread_id,),
        )
        row = await cur.fetchone()
        return self._format_thread_row(row) if row else None

    async def _create_chat_thread_unlocked(
        self,
        conn: aiosqlite.Connection,
        title: str,
        *,
        thread_id: str | None = None,
    ) -> dict[str, Any]:
        clean_title = title.strip() or "New Thread"
        tid = thread_id or f"th_{uuid.uuid4().hex[:10]}"
        now = utc_now_iso()
        await conn.execute(
            """
            INSERT INTO chat_threads (id, title, archived, created_at, updated_at)
            VALUES (?, ?, 0, ?, ?)
            """,
            (tid, clean_title, now, now),
        )
        return await self._get_chat_thread_unlocked(conn, tid)  # type: ignore[return-value]

    async def get_chat_thread(self, thread_id: str) -> dict[str, Any] | None:
        return await self._get_chat_thread_unlocked(self.conn, thread_id)

    async def ensure_chat_thread(
        self,
        thread_id: str = "default",
        title: str | None = None,
    ) -> dict[str, Any]:
        async with self.transaction() as conn:
            existing = await self._get_chat_thread_unlocked(conn, thread_id)
            if existing is not None:
                return existing
            now = utc_now_iso()
            resolved_title = (
                title.strip()
                if title and title.strip()
                else ("Daily Check-ins" if thread_id == "default" else f"Thread {thread_id[:8]}")
            )
            await conn.execute(
                """
                INSERT OR IGNORE INTO chat_threads (id, title, archived, created_at, updated_at)
                VALUES (?, ?, 0, ?, ?)
                """,
                (thread_id, resolved_title, now, now),
            )
            return await self._get_chat_thread_unlocked(conn, thread_id)  # type: ignore[return-value]

    async def _get_active_chat_thread_unlocked(
        self,
        conn: aiosqlite.Connection,
    ) -> dict[str, Any] | None:
        cur = await conn.execute(
            "SELECT id FROM chat_threads WHERE archived = 0 ORDER BY updated_at DESC LIMIT 1"
        )
        row = await cur.fetchone()
        return await self._get_chat_thread_unlocked(conn, row["id"]) if row else None

    async def ensure_active_chat_thread(self) -> dict[str, Any]:
        # Listing threads calls this, so only take the write lock when a thread is missing.
        active = await self._get_active_chat_thread_unlocked(self.conn)
        if active is not None:
            return active

        async with self.transaction() as conn:
            active = await self._get_active_chat_thread_unlocked(conn)
            if active is not None:
                return active

            cur_def = await conn.execute(
                "SELECT 1 FROM chat_threads WHERE id = 'default'"
            )
            has_default = (await cur_def.fetchone()) is not None
            new_id = f"th_{uuid.uuid4().hex[:10]}" if has_default else "default"
            return await self._create_chat_thread_unlocked(
                conn, "Daily Check-ins", thread_id=new_id
            )

    async def list_chat_threads(self, *, include_archived: bool = False) -> list[dict[str, Any]]:
        await self.ensure_active_chat_thread()
        where_clause = "" if include_archived else "WHERE t.archived = 0"
        cur = await self.conn.execute(
            f"""
            SELECT
                t.id,
                t.title,
                t.archived,
                t.created_at,
                t.updated_at,
                COUNT(m.id) AS message_count,
                COALESCE(SUM(m.cost_usd), 0.0) AS cost_usd,
                MAX(m.created_at) AS last_message_at,
                (
                    SELECT cm.content
                    FROM chat_messages cm
                    WHERE cm.session_id = t.id
                    ORDER BY cm.id DESC
                    LIMIT 1
                ) AS last_message_content
            FROM chat_threads t
            LEFT JOIN chat_messages m ON m.session_id = t.id
            {where_clause}
            GROUP BY t.id
            ORDER BY t.archived ASC, t.updated_at DESC
            """
        )
        return [self._format_thread_row(r) for r in await cur.fetchall()]

    async def create_chat_thread(
        self,
        title: str,
        *,
        thread_id: str | None = None,
    ) -> dict[str, Any]:
        async with self.transaction() as conn:
            return await self._create_chat_thread_unlocked(
                conn, title, thread_id=thread_id
            )

    async def update_chat_thread(
        self,
        thread_id: str,
        *,
        title: str | None = None,
        archived: bool | None = None,
    ) -> dict[str, Any] | None:
        async with self.transaction() as conn:
            existing = await self._get_chat_thread_unlocked(conn, thread_id)
            if existing is None:
                return None
            new_title = title.strip() if title is not None else existing["title"]
            new_archived = int(bool(archived)) if archived is not None else int(existing["archived"])
            now = utc_now_iso()
            await conn.execute(
                """
                UPDATE chat_threads
                SET title = ?, archived = ?, updated_at = ?
                WHERE id = ?
                """,
                (new_title, new_archived, now, thread_id),
            )
            return await self._get_chat_thread_unlocked(conn, thread_id)

    async def delete_chat_thread(self, thread_id: str) -> bool:
        async with self.transaction() as conn:
            cur = await conn.execute(
                "SELECT 1 FROM chat_threads WHERE id = ?",
                (thread_id,),
            )
            if (await cur.fetchone()) is None:
                return False
            await conn.execute(
                "DELETE FROM chat_messages WHERE session_id = ?",
                (thread_id,),
            )
            await conn.execute(
                "DELETE FROM chat_threads WHERE id = ?",
                (thread_id,),
            )
        return True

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
        rounded_cost = round(float(cost_usd or 0.0), 6)
        usage_dict = usage or {}
        fallback_title = "Daily Check-ins" if session_id == "default" else f"Thread {session_id[:8]}"
        inp_tok = int(usage_dict.get("input_tokens") or 0)
        out_tok = int(usage_dict.get("output_tokens") or 0)
        cache_r_tok = int(
            usage_dict.get("cache_read_input_tokens")
            or usage_dict.get("cache_read_tokens")
            or 0
        )
        cache_c_tok = int(
            usage_dict.get("cache_creation_input_tokens")
            or usage_dict.get("cache_creation_tokens")
            or 0
        )
        async with self.transaction() as conn:
            await conn.execute(
                """
                INSERT OR IGNORE INTO chat_threads (id, title, archived, created_at, updated_at)
                VALUES (?, ?, 0, ?, ?)
                """,
                (session_id, fallback_title, now, now),
            )
            cur = await conn.execute(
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
                    rounded_cost,
                    json.dumps(usage_dict, default=str),
                    now,
                ),
            )
            msg_id = cur.lastrowid
            await conn.execute(
                "UPDATE chat_threads SET updated_at = ? WHERE id = ?",
                (now, session_id),
            )

            # Persist spend/token usage to append-only ledger so clearing or deleting threads never erases totals
            if rounded_cost > 0 or (inp_tok + out_tok + cache_r_tok + cache_c_tok) > 0:
                await conn.execute(
                    """
                    INSERT INTO api_spend_log (
                        session_id, model_used, cost_usd,
                        input_tokens, output_tokens,
                        cache_read_tokens, cache_creation_tokens,
                        created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        session_id,
                        model_used,
                        rounded_cost,
                        inp_tok,
                        out_tok,
                        cache_r_tok,
                        cache_c_tok,
                        now,
                    ),
                )

        return {
            "id": msg_id,
            "session_id": session_id,
            "role": role,
            "content": content,
            "model_used": model_used,
            "tool_calls": tool_calls or [],
            "workout_ids": workout_ids or [],
            "cost_usd": rounded_cost,
            "usage": usage_dict,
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
        now = utc_now_iso()
        async with self.transaction() as conn:
            await conn.execute(
                "DELETE FROM chat_messages WHERE session_id = ?",
                (session_id,),
            )
            await conn.execute(
                "UPDATE chat_threads SET updated_at = ? WHERE id = ?",
                (now, session_id),
            )

    # --- Append-only Claude API Spend Ledger ---

    async def get_api_spend_summary(
        self,
        tz_name: str = "UTC",
        months_limit: int = 6,
    ) -> dict[str, Any]:
        try:
            tz: Any = ZoneInfo(tz_name)
        except (ZoneInfoNotFoundError, KeyError, ValueError):
            tz = timezone.utc

        now_utc = datetime.now(timezone.utc)
        now_local = now_utc.astimezone(tz)
        current_month_key = now_local.strftime("%Y-%m")
        current_month_label = now_local.strftime("%B %Y")

        cutoff_utc = (now_utc - timedelta(days=max(1, months_limit) * 32)).isoformat()
        cur = await self.conn.execute(
            """
            SELECT model_used, cost_usd, input_tokens, output_tokens,
                   cache_read_tokens, cache_creation_tokens, created_at
            FROM api_spend_log
            WHERE created_at >= ?
            ORDER BY created_at DESC
            """,
            (cutoff_utc,),
        )
        rows = await cur.fetchall()

        cur_all = await self.conn.execute(
            """
            SELECT COUNT(*) AS request_count,
                   COALESCE(SUM(cost_usd), 0.0) AS cost_usd,
                   COALESCE(SUM(input_tokens + output_tokens + cache_read_tokens + cache_creation_tokens), 0) AS total_tokens
            FROM api_spend_log
            """
        )
        all_row = await cur_all.fetchone()

        buckets: dict[str, dict[str, Any]] = {}
        current_models: dict[str, dict[str, Any]] = {}

        for row in rows:
            raw_ts = str(row["created_at"] or "")
            try:
                parsed = datetime.fromisoformat(raw_ts.replace("Z", "+00:00"))
                if parsed.tzinfo is None:
                    parsed = parsed.replace(tzinfo=timezone.utc)
                local_dt = parsed.astimezone(tz)
            except ValueError:
                local_dt = now_local

            m_key = local_dt.strftime("%Y-%m")
            m_label = local_dt.strftime("%b %Y")
            bucket = buckets.get(m_key)
            if bucket is None:
                bucket = {
                    "month": m_key,
                    "label": m_label,
                    "cost_usd": 0.0,
                    "request_count": 0,
                    "input_tokens": 0,
                    "output_tokens": 0,
                    "cache_read_tokens": 0,
                    "cache_creation_tokens": 0,
                }
                buckets[m_key] = bucket

            c_usd = float(row["cost_usd"] or 0.0)
            inp = int(row["input_tokens"] or 0)
            out = int(row["output_tokens"] or 0)
            cr = int(row["cache_read_tokens"] or 0)
            cc = int(row["cache_creation_tokens"] or 0)

            bucket["cost_usd"] += c_usd
            bucket["request_count"] += 1
            bucket["input_tokens"] += inp
            bucket["output_tokens"] += out
            bucket["cache_read_tokens"] += cr
            bucket["cache_creation_tokens"] += cc

            if m_key == current_month_key:
                model_name = str(row["model_used"] or "unknown")
                mb = current_models.get(model_name)
                if mb is None:
                    mb = {
                        "model": model_name,
                        "cost_usd": 0.0,
                        "request_count": 0,
                        "input_tokens": 0,
                        "output_tokens": 0,
                        "cache_read_tokens": 0,
                        "cache_creation_tokens": 0,
                    }
                    current_models[model_name] = mb
                mb["cost_usd"] += c_usd
                mb["request_count"] += 1
                mb["input_tokens"] += inp
                mb["output_tokens"] += out
                mb["cache_read_tokens"] += cr
                mb["cache_creation_tokens"] += cc

        cur_bucket = buckets.get(
            current_month_key,
            {
                "month": current_month_key,
                "label": current_month_label,
                "cost_usd": 0.0,
                "request_count": 0,
                "input_tokens": 0,
                "output_tokens": 0,
                "cache_read_tokens": 0,
                "cache_creation_tokens": 0,
            },
        )
        cur_total_tokens = (
            cur_bucket["input_tokens"]
            + cur_bucket["output_tokens"]
            + cur_bucket["cache_read_tokens"]
            + cur_bucket["cache_creation_tokens"]
        )

        by_model = sorted(
            [
                {
                    **m,
                    "cost_usd": round(m["cost_usd"], 6),
                    "total_tokens": (
                        m["input_tokens"]
                        + m["output_tokens"]
                        + m["cache_read_tokens"]
                        + m["cache_creation_tokens"]
                    ),
                }
                for m in current_models.values()
            ],
            key=lambda x: (-x["cost_usd"], -x["request_count"]),
        )

        previous_months = [
            {
                "month": b["month"],
                "label": b["label"],
                "cost_usd": round(b["cost_usd"], 6),
                "request_count": b["request_count"],
                "total_tokens": (
                    b["input_tokens"]
                    + b["output_tokens"]
                    + b["cache_read_tokens"]
                    + b["cache_creation_tokens"]
                ),
            }
            for k, b in sorted(buckets.items(), key=lambda kv: kv[0], reverse=True)
            if k < current_month_key
        ][: max(0, months_limit - 1)]

        return {
            "current_month": {
                "month": current_month_key,
                "label": current_month_label,
                "cost_usd": round(cur_bucket["cost_usd"], 6),
                "request_count": cur_bucket["request_count"],
                "input_tokens": cur_bucket["input_tokens"],
                "output_tokens": cur_bucket["output_tokens"],
                "cache_read_tokens": cur_bucket["cache_read_tokens"],
                "cache_creation_tokens": cur_bucket["cache_creation_tokens"],
                "total_tokens": cur_total_tokens,
                "by_model": by_model,
            },
            "previous_months": previous_months,
            "all_time": {
                "cost_usd": round(float(all_row["cost_usd"] if all_row else 0.0), 6),
                "request_count": int(all_row["request_count"] if all_row else 0),
                "total_tokens": int(all_row["total_tokens"] if all_row else 0),
            },
        }
