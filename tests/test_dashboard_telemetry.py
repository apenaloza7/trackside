from __future__ import annotations

import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from zoneinfo import ZoneInfo

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.agent.memory import (
    _format_race_predictions_line,
    _format_training_status_line,
)
from backend.config import Settings
from backend.db import Database
from backend.metrics import parse_race_predictions, parse_training_status
from backend.routes.dashboard import router as dashboard_router
from backend.sync import SyncService


class DashboardTelemetryTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self._tmp.name) / "test_dashboard.db"
        self.db = Database(self.db_path)
        await self.db.init()
        self.tz_name = "America/New_York"
        self.today = datetime.now(ZoneInfo(self.tz_name)).date()

        app = FastAPI()
        app.include_router(dashboard_router)
        app.state.settings = Settings(
            anthropic_api_key="",
            claude_fast_model="claude-haiku-5-5",
            claude_coach_model="claude-sonnet-5-6",
            host="127.0.0.1",
            port=8081,
            garmin_tokens_dir=Path(self._tmp.name) / "missing_tokens",
            db_path=self.db_path,
            coach_memory_path=Path(self._tmp.name) / "coach_memory.md",
            garmin_mcp_cmd="",
            tz=self.tz_name,
        )
        app.state.db = self.db
        app.state.mcp = SimpleNamespace(connected=True, tools={}, last_error=None)
        app.state.sync_service = SimpleNamespace(is_running=False)
        self.app = app

    async def asyncTearDown(self) -> None:
        await self.db.close()
        self._tmp.cleanup()

    async def test_fitness_parsers_support_curated_and_raw_dto_shapes(self) -> None:
        curated_ts = {
            "vo2_max_precise": 54.26,
            "training_status_feedback": "PRODUCTIVE_4",
            "training_balance_feedback": "LOW_AEROBIC_SHORTAGE",
            "acute_load": 412,
            "chronic_load": 385,
            "load_ratio": 1.07,
            "acwr_status": "OPTIMAL",
        }
        parsed_ts = parse_training_status(curated_ts)
        self.assertIsNotNone(parsed_ts)
        assert parsed_ts is not None
        self.assertEqual(parsed_ts["vo2_max"], 54.3)
        self.assertEqual(parsed_ts["status"], "PRODUCTIVE")
        self.assertEqual(parsed_ts["load_focus"], "LOW AEROBIC SHORTAGE")
        self.assertEqual(parsed_ts["acute_load"], 412)
        self.assertEqual(parsed_ts["chronic_load"], 385)
        self.assertEqual(parsed_ts["load_ratio"], 1.07)
        self.assertEqual(parsed_ts["acwr_status"], "OPTIMAL")

        raw_dto_ts = {
            "mostRecentVO2Max": {"generic": {"vo2MaxPreciseValue": 51.8}},
            "mostRecentTrainingStatus": {
                "latestTrainingStatusData": {
                    "dev1": {
                        "trainingStatusFeedbackPhrase": "MAINTAINING_2",
                        "acuteTrainingLoadDTO": {
                            "dailyTrainingLoadAcute": 300,
                            "dailyTrainingLoadChronic": 250,
                        },
                    }
                }
            },
            "mostRecentTrainingLoadBalance": {
                "metricsTrainingLoadBalanceDTOMap": {
                    "dev1": {"trainingBalanceFeedbackPhrase": "BALANCED"}
                }
            },
        }
        parsed_raw = parse_training_status(raw_dto_ts)
        self.assertIsNotNone(parsed_raw)
        assert parsed_raw is not None
        self.assertEqual(parsed_raw["vo2_max"], 51.8)
        self.assertEqual(parsed_raw["status"], "MAINTAINING")
        self.assertEqual(parsed_raw["load_focus"], "BALANCED")
        self.assertEqual(parsed_raw["load_ratio"], 1.2)

        rp_payload = {
            "racePredictions": {
                "time5K": 1185,
                "time10K": 2472,
                "timeHalfMarathon": 5465,
                "timeMarathon": 11560,
            }
        }
        parsed_rp = parse_race_predictions(rp_payload)
        self.assertEqual(
            parsed_rp,
            {"5K": "19:45", "10K": "41:12", "HM": "1:31:05", "M": "3:12:40"},
        )
        self.assertEqual(
            _format_race_predictions_line(rp_payload),
            "Race predictions: 5K 19:45, 10K 41:12, HM 1:31:05, M 3:12:40",
        )
        self.assertIn("VO2 max 54.3", _format_training_status_line(curated_ts) or "")

    async def test_dashboard_surfaces_fitness_rhr_baseline_and_upcoming_workouts(self) -> None:
        # 5 days of daily health including resting_hr
        rhr_values = [52, 51, 50, 51, 48]  # latest (today) = 48 vs prior avg 51.0 -> delta -3
        for idx, rhr in enumerate(rhr_values):
            d = (self.today - timedelta(days=4 - idx)).isoformat()
            await self.db.upsert_daily_health(
                {
                    "date": d,
                    "readiness_score": 70 + idx,
                    "sleep_seconds": 27000 + idx * 600,
                    "sleep_score": 80 + idx,
                    "hrv": 60 + idx,
                    "body_battery": 80 + idx,
                    "resting_hr": rhr,
                    "steps": 9000,
                }
            )

        await self.db.upsert_athlete_metric(
            "training_status",
            {
                "vo2_max": 55.1,
                "training_status_feedback": "PRODUCTIVE_1",
                "acute_load": 420,
                "chronic_load": 390,
                "load_ratio": 1.08,
                "acwr_status": "OPTIMAL",
            },
        )
        await self.db.upsert_athlete_metric(
            "race_predictions",
            {"5K": "19:30", "10K": "40:45", "HM": "1:30:10", "M": "3:10:00"},
        )

        # Create past pushed, today pushed, +3d pushed, +12d pushed, and a draft
        yesterday_iso = (self.today - timedelta(days=1)).isoformat()
        today_iso = self.today.isoformat()
        in_3d_iso = (self.today + timedelta(days=3)).isoformat()
        in_12d_iso = (self.today + timedelta(days=12)).isoformat()

        for name, status, sched in [
            ("Past Tempo", "pushed", yesterday_iso),
            ("Track 5x1k", "pushed", today_iso),
            ("Long Run", "pushed", in_3d_iso),
            ("Far Future", "pushed", in_12d_iso),
            ("Draft Easy", "draft", today_iso),
        ]:
            wk = await self.db.create_workout_draft(
                name=name,
                description=f"{name} description",
                tool_name="create_running_workout",
                payload={"workoutName": name},
                scheduled_date=sched,
            )
            if status == "pushed":
                await self.db.update_workout(wk["id"], status="pushed", garmin_id="999")

        with TestClient(self.app) as client:
            res = client.get("/api/dashboard")
            self.assertEqual(res.status_code, 200)
            body = res.json()

        # RHR baseline included
        rhr_base = body["health_baselines"]["resting_hr"]
        self.assertIsNotNone(rhr_base)
        self.assertEqual(rhr_base["avg"], 51.0)
        self.assertEqual(rhr_base["delta"], -3)
        self.assertEqual(body["latest_health"]["resting_hr"], 48)

        # Fitness payload included
        self.assertIsNotNone(body["fitness"])
        self.assertEqual(body["fitness"]["training_status"]["vo2_max"], 55.1)
        self.assertEqual(body["fitness"]["training_status"]["status"], "PRODUCTIVE")
        self.assertEqual(body["fitness"]["race_predictions"]["5K"], "19:30")
        self.assertEqual(body["fitness"]["race_predictions"]["M"], "3:10:00")

        # Upcoming workouts: only pushed workouts within today..today+7, ordered chronologically
        upcoming_names = [w["name"] for w in body["upcoming_workouts"]]
        self.assertEqual(upcoming_names, ["Track 5x1k", "Long Run"])
        self.assertEqual(body["pending_workout_count"], 1)

    async def test_activities_pagination_and_sport_toggle_keep_chart_runs_only(self) -> None:
        # Insert 18 runs and 4 non-runs across recent days
        for i in range(18):
            d = (self.today - timedelta(days=i)).isoformat()
            await self.db.upsert_activity(
                {
                    "activity_id": f"run_{i:02d}",
                    "date": f"{d} 07:00:00",
                    "name": f"Run {i}",
                    "sport_type": "running",
                    "distance_m": 8046.72,
                    "duration_s": 2400.0,
                    "raw": {},
                }
            )
        for i in range(4):
            d = (self.today - timedelta(days=i)).isoformat()
            await self.db.upsert_activity(
                {
                    "activity_id": f"walk_{i:02d}",
                    "date": f"{d} 12:00:00",
                    "name": f"Walk {i}",
                    "sport_type": "walking",
                    "distance_m": 4000.0,
                    "duration_s": 2700.0,
                    "raw": {},
                }
            )

        with TestClient(self.app) as client:
            dash = client.get("/api/dashboard").json()
            self.assertEqual(len(dash["activities"]), 15)
            self.assertEqual(dash["activities_total"], 18)
            self.assertTrue(dash["activities_has_more"])
            self.assertEqual(dash["all_activities_total"], 22)
            # Weekly summary still counts runs only (7 runs in last 7 calendar days)
            self.assertEqual(dash["weekly_summary"]["activity_count"], 7)

            # Page 2 of runs
            page2_runs = client.get("/api/activities?sport=runs&offset=15&limit=15").json()
            self.assertEqual(len(page2_runs["activities"]), 3)
            self.assertEqual(page2_runs["total"], 18)
            self.assertFalse(page2_runs["has_more"])

            # All sports toggle includes walks alongside runs
            page1_all = client.get("/api/activities?sport=all&offset=0&limit=15").json()
            self.assertEqual(len(page1_all["activities"]), 15)
            self.assertEqual(page1_all["total"], 22)
            self.assertTrue(page1_all["has_more"])
            sport_types = {a["sport_type"] for a in page1_all["activities"]}
            self.assertIn("walking", sport_types)
            self.assertIn("running", sport_types)

            page2_all = client.get("/api/activities?sport=all&offset=15&limit=15").json()
            self.assertEqual(len(page2_all["activities"]), 7)
            self.assertFalse(page2_all["has_more"])

    async def test_sync_training_status_falls_back_to_yesterday_and_does_not_clobber(self) -> None:
        today_iso = self.today.isoformat()
        yesterday_iso = (self.today - timedelta(days=1)).isoformat()

        class FakeMCP:
            def __init__(self, responses: dict[str, dict[str, object]]) -> None:
                self.connected = True
                self.last_error = None
                self.responses = responses
                self.tools = {
                    "get_training_status": SimpleNamespace(
                        input_schema={"properties": {"date": {"type": "string"}}}
                    ),
                }

            async def ensure_connected(self) -> bool:
                return True

            async def call_tool(self, name: str, args: dict[str, object]) -> object:
                if name == "get_training_status":
                    return self.responses.get(str(args.get("date")), {})
                return {}

        # Case 1: today is empty date shell (e.g. 2 AM), yesterday has valid VO2/status
        mcp_fallback = FakeMCP(
            {
                today_iso: {"date": today_iso},
                yesterday_iso: {
                    "date": yesterday_iso,
                    "vo2_max": 53.4,
                    "training_status_feedback": "PRODUCTIVE_2",
                    "acute_load": 380,
                    "chronic_load": 350,
                },
            }
        )
        sync_svc = SyncService(self.app.state.settings, self.db, mcp_fallback)  # type: ignore[arg-type]
        await sync_svc.run_sync(trigger="manual", activity_days=1, health_days=1)

        metrics = await self.db.list_athlete_metrics()
        self.assertIn("training_status", metrics)
        parsed = parse_training_status(metrics["training_status"]["payload"])
        self.assertIsNotNone(parsed)
        assert parsed is not None
        self.assertEqual(parsed["vo2_max"], 53.4)
        self.assertEqual(parsed["status"], "PRODUCTIVE")

        # Case 2: subsequent sync where both today & yesterday are empty shells does NOT clobber cache
        mcp_empty = FakeMCP({today_iso: {"date": today_iso}, yesterday_iso: {"date": yesterday_iso}})
        sync_svc2 = SyncService(self.app.state.settings, self.db, mcp_empty)  # type: ignore[arg-type]
        await sync_svc2.run_sync(trigger="manual", activity_days=1, health_days=1)

        metrics_after = await self.db.list_athlete_metrics()
        parsed_after = parse_training_status(metrics_after["training_status"]["payload"])
        self.assertIsNotNone(parsed_after)
        assert parsed_after is not None
        self.assertEqual(parsed_after["vo2_max"], 53.4)


if __name__ == "__main__":
    unittest.main()
