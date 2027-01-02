from __future__ import annotations

import json
import sqlite3
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from backend.config import Settings
from backend.db import Database, extract_morning_readiness
from backend.routes.system import _summarize_scheduled_runs
from backend.sync import SyncService
from scripts.sync_scheduler import _next_run_time, _parse_sync_hours


class _FakeToolSpec:
    def __init__(self, props: dict[str, object]) -> None:
        self.input_schema = {"properties": props}


class _FakeMCP:
    def __init__(self, responses: dict[str, object]) -> None:
        self.responses = responses
        self.tools = {
            "get_training_readiness": _FakeToolSpec({"date": {"type": "string"}}),
            "get_stats": _FakeToolSpec({"date": {"type": "string"}}),
        }
        self.last_error = None

    async def ensure_connected(self) -> bool:
        return True

    async def call_tool(self, name: str, args: dict[str, object]) -> object:
        val = self.responses.get(name)
        if callable(val):
            return val(args)
        return val


def _make_settings(tmp_dir: Path) -> Settings:
    return Settings(
        anthropic_api_key="",
        claude_fast_model="claude-haiku-5-5",
        claude_coach_model="claude-sonnet-5-6",
        host="127.0.0.1",
        port=8081,
        db_path=tmp_dir / "activities.db",
        coach_memory_path=tmp_dir / "coach_memory.md",
        garmin_tokens_dir=tmp_dir / "tokens",
        garmin_mcp_cmd="",
        tz="America/New_York",
    )


class ExtractMorningReadinessTests(unittest.TestCase):
    def test_prefers_after_wakeup_reset_over_later_intraday_snapshots(self) -> None:
        payload = [
            {
                "date": "2026-12-29",
                "timestamp": "2026-12-29T19:36:18.0",
                "context": "UPDATE_REALTIME_VARIABLES",
                "score": 50,
            },
            {
                "date": "2026-12-29",
                "timestamp": "2026-12-29T16:17:14.0",
                "context": "AFTER_POST_EXERCISE_RESET",
                "score": 45,
            },
            {
                "date": "2026-12-29",
                "timestamp": "2026-12-29T11:27:46.0",
                "context": "AFTER_WAKEUP_RESET",
                "score": 80,
            },
        ]
        self.assertEqual(extract_morning_readiness(payload), (80, True))

    def test_supports_raw_garmin_field_names(self) -> None:
        payload = [
            {
                "timestampLocal": "2026-12-24T16:36:58.0",
                "inputContext": "AFTER_POST_EXERCISE_RESET",
                "trainingReadinessScore": 54,
            },
            {
                "timestampLocal": "2026-12-24T09:21:21.0",
                "inputContext": "AFTER_WAKEUP_RESET",
                "trainingReadinessScore": 90,
            },
            {
                "timestampLocal": "2026-12-24T00:36:18.0",
                "inputContext": "UPDATE_REALTIME_VARIABLES",
                "trainingReadinessScore": 79,
            },
        ]
        self.assertEqual(extract_morning_readiness(payload), (90, True))

    def test_single_morning_dict_is_locked(self) -> None:
        payload = {
            "date": "2026-12-23",
            "timestamp": "2026-12-23T09:20:48.0",
            "context": "AFTER_WAKEUP_RESET",
            "score": 68,
        }
        self.assertEqual(extract_morning_readiness(payload), (68, True))

    def test_falls_back_to_earliest_snapshot_when_no_wakeup_yet(self) -> None:
        payload = [
            {
                "timestamp": "2026-12-24T07:36:18.0",
                "context": "UPDATE_REALTIME_VARIABLES",
                "score": 81,
            },
            {
                "timestamp": "2026-12-24T00:36:18.0",
                "context": "UPDATE_REALTIME_VARIABLES",
                "score": 79,
            },
        ]
        self.assertEqual(extract_morning_readiness(payload), (79, False))

    def test_device_without_context_or_timestamp_picks_last_entry(self) -> None:
        payload = [{"score": 52}, {"score": 74}]
        self.assertEqual(extract_morning_readiness(payload), (74, False))

    def test_invalid_or_empty_payloads(self) -> None:
        self.assertEqual(extract_morning_readiness(None), (None, False))
        self.assertEqual(extract_morning_readiness([]), (None, False))
        self.assertEqual(extract_morning_readiness("Error: no data"), (None, False))


class ReadinessLockingLifecycleTests(unittest.IsolatedAsyncioTestCase):
    async def test_intraday_sync_lifecycle_locks_after_wakeup_and_ignores_later_changes(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp_dir = Path(td)
            settings = _make_settings(tmp_dir)
            db = Database(settings.db_path)
            await db.init()
            try:
                mcp = _FakeMCP({})
                sync = SyncService(settings, db, mcp)

                # 1. Pre-wakeup sync (e.g., 6 AM): provisional midnight score
                mcp.responses = {
                    "get_training_readiness": [
                        {
                            "timestamp": "2026-12-24T00:36:18.0",
                            "context": "UPDATE_REALTIME_VARIABLES",
                            "score": 79,
                        }
                    ],
                    "get_stats": {"total_steps": 120, "body_battery_current": 85},
                }
                await sync.run_sync(trigger="manual", activity_days=1, health_days=1)
                row = (await db.list_daily_health(limit=1))[0]
                self.assertEqual(row["readiness_score"], 79)
                self.assertEqual(row["steps"], 120)

                # 2. Still pre-wakeup (8 AM): higher realtime reading does not bounce provisional score
                mcp.responses = {
                    "get_training_readiness": [
                        {
                            "timestamp": "2026-12-24T07:36:18.0",
                            "context": "UPDATE_REALTIME_VARIABLES",
                            "score": 83,
                        }
                    ],
                    "get_stats": {"total_steps": 450, "body_battery_current": 90},
                }
                await sync.run_sync(trigger="pm2_cron", activity_days=1, health_days=1)
                row = (await db.list_daily_health(limit=1))[0]
                self.assertEqual(row["readiness_score"], 79)
                self.assertEqual(row["steps"], 450)

                # 3. Morning wakeup arrives: upgrades provisional score to AFTER_WAKEUP_RESET and locks
                mcp.responses = {
                    "get_training_readiness": [
                        {
                            "timestamp": "2026-12-24T09:21:21.0",
                            "context": "AFTER_WAKEUP_RESET",
                            "score": 90,
                        },
                        {
                            "timestamp": "2026-12-24T00:36:18.0",
                            "context": "UPDATE_REALTIME_VARIABLES",
                            "score": 79,
                        },
                    ],
                    "get_stats": {"total_steps": 1200, "body_battery_current": 92},
                }
                await sync.run_sync(trigger="manual", activity_days=1, health_days=1)
                row = (await db.list_daily_health(limit=1))[0]
                self.assertEqual(row["readiness_score"], 90)
                self.assertEqual(row["steps"], 1200)

                # 4. Afternoon post-run sync: readiness stays locked at 90 while steps/battery update
                mcp.responses = {
                    "get_training_readiness": [
                        {
                            "timestamp": "2026-12-24T13:30:00.0",
                            "context": "AFTER_POST_EXERCISE_RESET",
                            "score": 45,
                        },
                        {
                            "timestamp": "2026-12-24T09:21:21.0",
                            "context": "AFTER_WAKEUP_RESET",
                            "score": 90,
                        },
                    ],
                    "get_stats": {"total_steps": 11500, "body_battery_current": 48},
                }
                await sync.run_sync(trigger="pm2_cron", activity_days=1, health_days=1)
                row = (await db.list_daily_health(limit=1))[0]
                self.assertEqual(row["readiness_score"], 90)
                self.assertEqual(row["steps"], 11500)
                self.assertEqual(row["body_battery"], 48)

                # 5. Evening sync even if wakeup entry is missing from payload: stays locked at 90
                mcp.responses = {
                    "get_training_readiness": [
                        {
                            "timestamp": "2026-12-24T21:45:00.0",
                            "context": "UPDATE_REALTIME_VARIABLES",
                            "score": 52,
                        }
                    ],
                    "get_stats": {"total_steps": 13000, "body_battery_current": 31},
                }
                await sync.run_sync(trigger="pm2_cron", activity_days=1, health_days=1)
                row = (await db.list_daily_health(limit=1))[0]
                self.assertEqual(row["readiness_score"], 90)
                self.assertEqual(row["steps"], 13000)

                # Verify DB flag directly
                cur = await db.conn.execute(
                    "SELECT readiness_score, readiness_locked FROM daily_health WHERE date = ?",
                    (row["date"],),
                )
                db_row = await cur.fetchone()
                self.assertEqual(db_row["readiness_score"], 90)
                self.assertEqual(db_row["readiness_locked"], 1)
            finally:
                await db.close()

    async def test_migration_backfills_legacy_daily_health_from_raw_json(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            db_path = Path(td) / "legacy.db"
            # Build a legacy daily_health table without readiness_locked
            conn = sqlite3.connect(db_path)
            conn.executescript(
                """
                CREATE TABLE daily_health (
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
                """
            )
            legacy_raw = {
                "readiness": [
                    {
                        "timestamp": "2026-12-29T19:36:18.0",
                        "context": "UPDATE_REALTIME_VARIABLES",
                        "score": 50,
                    },
                    {
                        "timestamp": "2026-12-29T16:17:14.0",
                        "context": "AFTER_POST_EXERCISE_RESET",
                        "score": 45,
                    },
                    {
                        "timestamp": "2026-12-29T11:27:46.0",
                        "context": "AFTER_WAKEUP_RESET",
                        "score": 80,
                    },
                ]
            }
            conn.execute(
                """
                INSERT INTO daily_health (
                    date, readiness_score, raw_json, updated_at
                ) VALUES (?, ?, ?, ?)
                """,
                ("2026-12-29", 50, json.dumps(legacy_raw), "2026-12-30T02:46:38+00:00"),
            )
            conn.commit()
            conn.close()

            db = Database(db_path)
            await db.init()
            try:
                cur = await db.conn.execute(
                    "SELECT readiness_score, readiness_locked FROM daily_health WHERE date = '2026-12-29'"
                )
                row = await cur.fetchone()
                self.assertEqual(row["readiness_score"], 80)
                self.assertEqual(row["readiness_locked"], 1)
            finally:
                await db.close()


class SyncScheduleTests(unittest.TestCase):
    def test_default_sync_hours_include_8am_2pm_10pm(self) -> None:
        self.assertEqual(_parse_sync_hours(""), [8, 14, 22])
        self.assertEqual(_parse_sync_hours("8,14,22"), [8, 14, 22])

    def test_next_run_time_cycles_8am_2pm_10pm(self) -> None:
        tz = ZoneInfo("America/New_York")
        hours = [8, 14, 22]

        self.assertEqual(
            _next_run_time(datetime(2026, 12, 30, 7, 30, tzinfo=tz), hours),
            datetime(2026, 12, 30, 8, 0, tzinfo=tz),
        )
        self.assertEqual(
            _next_run_time(datetime(2026, 12, 30, 8, 5, tzinfo=tz), hours),
            datetime(2026, 12, 30, 14, 0, tzinfo=tz),
        )
        self.assertEqual(
            _next_run_time(datetime(2026, 12, 30, 15, 0, tzinfo=tz), hours),
            datetime(2026, 12, 30, 22, 0, tzinfo=tz),
        )
        self.assertEqual(
            _next_run_time(datetime(2026, 12, 30, 22, 1, tzinfo=tz), hours),
            datetime(2026, 12, 31, 8, 0, tzinfo=tz),
        )

    def test_summarize_scheduled_runs_classifies_all_three_slots(self) -> None:
        # America/New_York in winter is UTC-5:
        # 22:00 EST -> 03:00 UTC next day
        # 14:00 EST -> 19:00 UTC
        # 08:00 EST -> 13:00 UTC
        runs = [
            {"id": 3, "ran_at": "2026-12-31T03:00:05+00:00", "status": "ok"},
            {"id": 2, "ran_at": "2026-12-30T19:00:02+00:00", "status": "ok"},
            {"id": 1, "ran_at": "2026-12-30T13:00:01+00:00", "status": "ok"},
        ]
        summary = _summarize_scheduled_runs(runs, "America/New_York")
        self.assertEqual(summary["last_scheduled"]["id"], 3)
        self.assertEqual(summary["last_8am"]["id"], 1)
        self.assertEqual(summary["last_2pm"]["id"], 2)
        self.assertEqual(summary["last_10pm"]["id"], 3)


if __name__ == "__main__":
    unittest.main()
