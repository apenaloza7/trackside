from __future__ import annotations

import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from zoneinfo import ZoneInfo

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.activities import is_running_sport
from backend.agent.memory import _short_sport_tag, build_training_digest
from backend.config import Settings
from backend.db import Database
from backend.routes.dashboard import router as dashboard_router


class RunningFilterTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self._tmp.name) / "test_activities.db"
        self.db = Database(self.db_path)
        await self.db.init()

    async def asyncTearDown(self) -> None:
        await self.db.close()
        self._tmp.cleanup()

    async def test_python_and_sql_classification_parity(self) -> None:
        cases: list[tuple[str, bool]] = [
            # Known & future Garmin running types
            ("running", True),
            ("treadmill_running", True),
            ("track_running", True),
            ("trail_running", True),
            ("street_running", True),
            ("indoor_running", True),
            ("virtual_run", True),
            ("obstacle_run", True),
            ("ultra_run", True),
            ("running_v2", True),
            ("run", True),
            ("Trail Running", True),
            ("indoor-run", True),
            ("sky_running", True),
            ("  running  ", True),
            # Non-running sports (including issue #4 walk/golf and substring traps)
            ("walking", False),
            ("casual_walking", False),
            ("speed_walking", False),
            ("hiking", False),
            ("golf", False),
            ("cycling", False),
            ("road_biking", False),
            ("track_cycling", False),
            ("virtual_ride", False),
            ("strength_training", False),
            ("swimming", False),
            ("lap_swimming", False),
            ("yoga", False),
            ("elliptical", False),
            ("multi_sport", False),
            ("triathlon", False),
            ("crunch", False),
            ("crunches", False),
            ("trunk_rotation", False),
            ("activity", False),
            ("", False),
        ]

        for idx, (sport_type, expected) in enumerate(cases):
            self.assertEqual(
                is_running_sport(sport_type),
                expected,
                f"is_running_sport({sport_type!r}) should be {expected}",
            )
            await self.db.upsert_activity(
                {
                    "activity_id": f"act_{idx}",
                    "date": f"2026-12-20 08:{idx:02d}:00",
                    "name": f"Activity {idx}",
                    "sport_type": sport_type,
                    "distance_m": 5000.0,
                    "duration_s": 1500.0,
                    "raw": {},
                }
            )

        sql_runs = await self.db.list_activities(limit=100, running_only=True)
        sql_run_ids = {r["activity_id"] for r in sql_runs}
        expected_ids = {f"act_{idx}" for idx, (_, expected) in enumerate(cases) if expected}
        self.assertEqual(sql_run_ids, expected_ids)

        sql_since_runs = await self.db.list_activities_since(
            "2026-12-20", limit=100, running_only=True
        )
        self.assertEqual({r["activity_id"] for r in sql_since_runs}, expected_ids)

        # Ensure SQL OR precedence does not leak runs older than start_date
        sql_future_runs = await self.db.list_activities_since(
            "2026-12-25", limit=100, running_only=True
        )
        self.assertEqual(sql_future_runs, [])

        # Verify None handling in Python helper
        self.assertFalse(is_running_sport(None))

        # Verify _short_sport_tag does not mislabel track_cycling as running track
        self.assertEqual(_short_sport_tag("track_running"), "track")
        self.assertEqual(_short_sport_tag("track_cycling"), "track cycling")

    async def test_non_runs_do_not_crowd_out_recent_runs(self) -> None:
        # 3 older runs followed by 25 newer walks/golf sessions
        for i in range(3):
            await self.db.upsert_activity(
                {
                    "activity_id": f"run_{i}",
                    "date": f"2026-12-0{i + 1} 07:00:00",
                    "name": f"Run {i}",
                    "sport_type": "running",
                    "distance_m": 8046.72,
                    "duration_s": 2400.0,
                    "raw": {},
                }
            )
        for i in range(25):
            await self.db.upsert_activity(
                {
                    "activity_id": f"walk_{i}",
                    "date": f"2026-12-{10 + (i // 2):02d} {10 + (i % 2):02d}:00:00",
                    "name": f"Walk {i}",
                    "sport_type": "walking",
                    "distance_m": 12874.75,
                    "duration_s": 7200.0,
                    "raw": {},
                }
            )

        recent_runs = await self.db.list_activities(limit=15, running_only=True)
        self.assertEqual([r["activity_id"] for r in recent_runs], ["run_2", "run_1", "run_0"])

        # All activities remain intact in SQLite for the AI Coach
        all_acts = await self.db.list_activities(limit=50)
        self.assertEqual(len(all_acts), 28)

    async def test_dashboard_excludes_golf_walk_while_coach_keeps_context(self) -> None:
        tz_name = "America/New_York"
        today = datetime.now(ZoneInfo(tz_name)).date()
        yesterday = (today - timedelta(days=1)).isoformat()
        two_days_ago = (today - timedelta(days=2)).isoformat()
        ten_days_ago = (today - timedelta(days=10)).isoformat()

        # Replicate Issue #4: 8-mile golf round tracked as a walk yesterday
        await self.db.upsert_activity(
            {
                "activity_id": "golf_walk",
                "date": f"{yesterday} 13:00:00",
                "name": "Golf Walk",
                "sport_type": "walking",
                "distance_m": 8.0 * 1609.344,
                "duration_s": 14400.0,
                "avg_hr": 102,
                "raw": {},
            }
        )
        # Real runs: 5 mi today, 4 mi two days ago, 6 mi ten days ago
        await self.db.upsert_activity(
            {
                "activity_id": "run_today",
                "date": f"{today.isoformat()} 07:30:00",
                "name": "Morning Easy",
                "sport_type": "running",
                "distance_m": 5.0 * 1609.344,
                "duration_s": 2400.0,
                "avg_hr": 145,
                "raw": {},
            }
        )
        await self.db.upsert_activity(
            {
                "activity_id": "run_treadmill",
                "date": f"{two_days_ago} 17:00:00",
                "name": "Treadmill Base",
                "sport_type": "treadmill_running",
                "distance_m": 4.0 * 1609.344,
                "duration_s": 1950.0,
                "avg_hr": 150,
                "raw": {},
            }
        )
        await self.db.upsert_activity(
            {
                "activity_id": "run_older",
                "date": f"{ten_days_ago} 08:00:00",
                "name": "Track Intervals",
                "sport_type": "track_running",
                "distance_m": 6.0 * 1609.344,
                "duration_s": 2700.0,
                "avg_hr": 162,
                "raw": {},
            }
        )

        settings = Settings(
            anthropic_api_key="",
            claude_fast_model="claude-haiku-5-5",
            claude_coach_model="claude-sonnet-5-6",
            host="127.0.0.1",
            port=8081,
            garmin_tokens_dir=Path(self._tmp.name) / "missing_tokens",
            db_path=self.db_path,
            coach_memory_path=Path(self._tmp.name) / "coach_memory.md",
            garmin_mcp_cmd="",
            tz=tz_name,
        )

        app = FastAPI()
        app.include_router(dashboard_router)
        app.state.settings = settings
        app.state.db = self.db
        app.state.mcp = SimpleNamespace(connected=False, tools={}, last_error=None)
        app.state.sync_service = SimpleNamespace(is_running=False)

        with TestClient(app) as client:
            resp = client.get("/api/dashboard")
            self.assertEqual(resp.status_code, 200)
            data = resp.json()

            # Weekly summary: ONLY the 5 mi + 4 mi runs (9.0 mi, 2 runs) — NOT the 8 mi golf walk
            self.assertEqual(data["weekly_summary"]["activity_count"], 2)
            self.assertAlmostEqual(
                data["weekly_summary"]["distance_m"],
                9.0 * 1609.344,
                places=1,
            )

            # Yesterday's daily bar has 0 miles and 0 runs
            by_date = {d["date"]: d for d in data["daily_volume"]}
            self.assertEqual(by_date[yesterday]["distance_m"], 0.0)
            self.assertEqual(by_date[yesterday]["activity_count"], 0)
            self.assertAlmostEqual(by_date[today.isoformat()]["distance_m"], 5.0 * 1609.344, places=1)
            self.assertAlmostEqual(by_date[two_days_ago]["distance_m"], 4.0 * 1609.344, places=1)

            # Recent runs list: ONLY the 3 runs, in reverse chronological order
            self.assertEqual(
                [a["activity_id"] for a in data["activities"]],
                ["run_today", "run_treadmill", "run_older"],
            )

            # Direct activity detail lookup for non-runs still works if requested
            detail_resp = client.get("/api/activities/golf_walk/details")
            self.assertEqual(detail_resp.status_code, 200)
            self.assertEqual(detail_resp.json()["summary"]["sport_type"], "walking")

        # Coach training digest STILL has cross-training context AND agrees on running volume
        digest = await build_training_digest(self.db, settings)
        self.assertEqual(digest["activity_count"], 4)
        self.assertEqual(digest["run_count"], 3)
        self.assertIn("Other Activities (14d)", digest["markdown"])
        self.assertIn("1 walking", digest["markdown"])
        self.assertIn("9.0 mi (2 runs)", digest["markdown"])


if __name__ == "__main__":
    unittest.main()
