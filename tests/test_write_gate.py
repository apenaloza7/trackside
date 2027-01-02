from __future__ import annotations

import asyncio
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.agent.write_gate import (
    WorkoutConflictError,
    WorkoutInvalidStateError,
    approve_and_push_workout,
    sync_workout_metadata_to_payload,
)
from backend.config import Settings
from backend.db import Database
from backend.mcp_client import GarminMCPClient
from backend.routes.workouts import router as workouts_router


class _RecordingMCP:
    def __init__(
        self,
        *,
        result: Any = None,
        delay: float = 0.0,
        gate: asyncio.Event | None = None,
        started: asyncio.Event | None = None,
        tools: dict[str, object] | None = None,
        error: Exception | None = None,
    ) -> None:
        self.result = result if result is not None else {"workoutId": 987654}
        self.delay = delay
        self.gate = gate
        self.started = started
        self.tools = tools if tools is not None else {"schedule_workout": object()}
        self.error = error
        self.calls: list[tuple[str, dict[str, Any], bool]] = []

    async def call_tool(
        self,
        name: str,
        arguments: dict[str, Any] | None = None,
        *,
        retry: bool = True,
    ) -> Any:
        self.calls.append((name, dict(arguments or {}), retry))
        if self.started is not None:
            self.started.set()
        if self.gate is not None:
            await self.gate.wait()
        if self.delay > 0:
            await asyncio.sleep(self.delay)
        if self.error is not None:
            raise self.error
        return self.result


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


def _make_app(db: Database, mcp: Any) -> FastAPI:
    app = FastAPI()
    app.include_router(workouts_router)
    app.state.db = db
    app.state.mcp = mcp
    return app


class SyncWorkoutMetadataTests(unittest.TestCase):
    def test_clear_scheduled_date_removes_all_date_keys_top_level_and_nested(self) -> None:
        payload = {
            "workoutName": "Tempo Run",
            "calendar_date": "2026-12-25",
            "calendarDate": "2026-12-25",
            "scheduled_date": "2026-12-25",
            "start_date": "2026-12-25",
            "date": "2026-12-25",
            "workout_data": {
                "workoutName": "Tempo Run",
                "calendar_date": "2026-12-25",
                "scheduled_date": "2026-12-25",
                "start_date": "2026-12-25",
                "date": "2026-12-25",
                "steps": [{"duration": 600}],
            },
        }
        cleaned = sync_workout_metadata_to_payload(
            "upload_workout",
            payload,
            clear_scheduled_date=True,
        )
        for key in ("calendar_date", "calendarDate", "scheduled_date", "start_date", "date"):
            self.assertNotIn(key, cleaned)
            self.assertNotIn(key, cleaned["workout_data"])
        self.assertEqual(cleaned["workoutName"], "Tempo Run")
        self.assertEqual(cleaned["workout_data"]["steps"], [{"duration": 600}])


class MCPClientRetryTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.settings = _make_settings(Path(self._tmp.name))

    async def asyncTearDown(self) -> None:
        self._tmp.cleanup()

    async def test_call_tool_with_retry_false_does_not_retry_on_timeout_or_error(self) -> None:
        for exc_cls in (TimeoutError, RuntimeError):
            with self.subTest(exc_cls=exc_cls.__name__):
                client = GarminMCPClient(self.settings)
                session_calls: list[tuple[str, dict[str, Any]]] = []
                connect_count = 0
                close_count = 0

                class _FailingSession:
                    async def call_tool(self, name: str, args: dict[str, Any]) -> Any:
                        session_calls.append((name, args))
                        raise exc_cls("simulated write timeout/error")

                async def _fake_connect() -> bool:
                    nonlocal connect_count
                    connect_count += 1
                    client._session = _FailingSession()  # type: ignore[assignment]
                    return True

                async def _fake_close() -> None:
                    nonlocal close_count
                    close_count += 1
                    client._session = None

                client._session = _FailingSession()  # type: ignore[assignment]
                client.connect = _fake_connect  # type: ignore[method-assign]
                client.close = _fake_close  # type: ignore[method-assign]

                with self.assertRaises(exc_cls):
                    await client.call_tool("upload_workout", {"workoutName": "Intervals"}, retry=False)

                self.assertEqual(len(session_calls), 1)
                self.assertEqual(connect_count, 0)
                self.assertEqual(close_count, 1)

    async def test_call_tool_default_retry_reconnects_once_for_reads(self) -> None:
        client = GarminMCPClient(self.settings)
        attempts = 0
        connect_count = 0

        class _FlakySession:
            async def call_tool(self, name: str, args: dict[str, Any]) -> Any:
                nonlocal attempts
                attempts += 1
                if attempts == 1:
                    raise TimeoutError("transient read timeout")
                return SimpleNamespace(
                    isError=False,
                    content=[SimpleNamespace(text='{"ok": true}')],
                )

        async def _fake_connect() -> bool:
            nonlocal connect_count
            connect_count += 1
            client._session = _FlakySession()  # type: ignore[assignment]
            return True

        async def _fake_close() -> None:
            client._session = None

        client._session = _FlakySession()  # type: ignore[assignment]
        client.connect = _fake_connect  # type: ignore[method-assign]
        client.close = _fake_close  # type: ignore[method-assign]

        result = await client.call_tool("get_activities", {"limit": 5})
        self.assertEqual(result, {"ok": True})
        self.assertEqual(attempts, 2)
        self.assertEqual(connect_count, 1)


class WriteGateAndWorkoutRouteTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self._tmp.name) / "test_workouts.db"
        self.db = Database(self.db_path)
        await self.db.init()

    async def asyncTearDown(self) -> None:
        await self.db.close()
        self._tmp.cleanup()

    async def test_concurrent_double_approve_invokes_mcp_only_once(self) -> None:
        draft = await self.db.create_workout_draft(
            name="Threshold 4x1mi",
            tool_name="upload_workout",
            payload={"workoutName": "Threshold 4x1mi"},
            description="4x1mi at threshold",
        )
        started = asyncio.Event()
        release = asyncio.Event()
        mcp = _RecordingMCP(started=started, gate=release)
        app = _make_app(self.db, mcp)

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            first_task = asyncio.create_task(client.post(f"/api/workouts/{draft['id']}/approve"))
            await asyncio.wait_for(started.wait(), timeout=2.0)

            second_resp = await client.post(f"/api/workouts/{draft['id']}/approve")
            self.assertEqual(second_resp.status_code, 409)

            release.set()
            first_resp = await first_task
            self.assertEqual(first_resp.status_code, 200)
            self.assertEqual(first_resp.json()["workout"]["status"], "pushed")

        self.assertEqual(len(mcp.calls), 1)
        tool_name, _, retry_flag = mcp.calls[0]
        self.assertEqual(tool_name, "upload_workout")
        self.assertFalse(retry_flag)

    async def test_concurrent_approve_gather_only_pushes_once(self) -> None:
        draft = await self.db.create_workout_draft(
            name="Long Run",
            tool_name="upload_workout",
            payload={"workoutName": "Long Run"},
        )
        mcp = _RecordingMCP(delay=0.05)

        results = await asyncio.gather(
            approve_and_push_workout(self.db, mcp, draft["id"]),
            approve_and_push_workout(self.db, mcp, draft["id"]),
            return_exceptions=True,
        )

        successes = [r for r in results if isinstance(r, dict)]
        conflicts = [r for r in results if isinstance(r, WorkoutConflictError)]
        self.assertEqual(len(successes), 1)
        self.assertEqual(len(conflicts), 1)
        self.assertEqual(successes[0]["status"], "pushed")
        self.assertEqual(len(mcp.calls), 1)

    async def test_approve_passes_retry_false_for_upload_and_auto_schedule(self) -> None:
        draft = await self.db.create_workout_draft(
            name="Track 8x400",
            tool_name="upload_workout",
            payload={"workoutName": "Track 8x400"},
            scheduled_date="2026-12-28",
        )
        mcp = _RecordingMCP(result={"workoutId": 424242})

        updated = await approve_and_push_workout(self.db, mcp, draft["id"])
        self.assertEqual(updated["status"], "pushed")
        self.assertEqual(len(mcp.calls), 2)
        self.assertEqual(mcp.calls[0][0], "upload_workout")
        self.assertFalse(mcp.calls[0][2])
        self.assertEqual(mcp.calls[1][0], "schedule_workout")
        self.assertEqual(mcp.calls[1][1], {"workout_id": 424242, "calendar_date": "2026-12-28"})
        self.assertFalse(mcp.calls[1][2])

    async def test_approve_status_transition_guards(self) -> None:
        mcp = _RecordingMCP()
        app = _make_app(self.db, mcp)

        rejected = await self.db.create_workout_draft(
            name="Rejected Run", tool_name="upload_workout", payload={"workoutName": "Rejected Run"}
        )
        await self.db.update_workout(rejected["id"], status="rejected")

        approved = await self.db.create_workout_draft(
            name="Approved Run", tool_name="upload_workout", payload={"workoutName": "Approved Run"}
        )
        await self.db.update_workout(approved["id"], status="approved")

        pushed = await self.db.create_workout_draft(
            name="Pushed Run", tool_name="upload_workout", payload={"workoutName": "Pushed Run"}
        )
        await self.db.update_workout(pushed["id"], status="pushed", garmin_id="111")

        failed = await self.db.create_workout_draft(
            name="Failed Run", tool_name="upload_workout", payload={"workoutName": "Failed Run"}
        )
        await self.db.update_workout(failed["id"], status="failed", error_message="boom")

        with TestClient(app) as client:
            self.assertEqual(client.post(f"/api/workouts/{rejected['id']}/approve").status_code, 400)
            self.assertEqual(client.post(f"/api/workouts/{approved['id']}/approve").status_code, 409)
            self.assertEqual(client.post(f"/api/workouts/{pushed['id']}/approve").status_code, 409)
            self.assertEqual(client.post("/api/workouts/wk_missing/approve").status_code, 404)
            self.assertEqual(len(mcp.calls), 0)

            # Failed workouts can be retried by explicit user approval
            retry_resp = client.post(f"/api/workouts/{failed['id']}/approve")
            self.assertEqual(retry_resp.status_code, 200)
            self.assertEqual(retry_resp.json()["workout"]["status"], "pushed")
            self.assertEqual(len(mcp.calls), 1)

        with self.assertRaises(WorkoutInvalidStateError):
            await approve_and_push_workout(self.db, mcp, rejected["id"])

    async def test_reject_status_transition_guards(self) -> None:
        mcp = _RecordingMCP()
        app = _make_app(self.db, mcp)

        draft = await self.db.create_workout_draft(
            name="Draft Run", tool_name="upload_workout", payload={"workoutName": "Draft Run"}
        )
        failed = await self.db.create_workout_draft(
            name="Failed Run", tool_name="upload_workout", payload={"workoutName": "Failed Run"}
        )
        await self.db.update_workout(failed["id"], status="failed")

        approved = await self.db.create_workout_draft(
            name="Approved Run", tool_name="upload_workout", payload={"workoutName": "Approved Run"}
        )
        await self.db.update_workout(approved["id"], status="approved")

        pushed = await self.db.create_workout_draft(
            name="Pushed Run", tool_name="upload_workout", payload={"workoutName": "Pushed Run"}
        )
        await self.db.update_workout(pushed["id"], status="pushed", garmin_id="222")

        with TestClient(app) as client:
            r_draft = client.post(f"/api/workouts/{draft['id']}/reject")
            self.assertEqual(r_draft.status_code, 200)
            self.assertEqual(r_draft.json()["workout"]["status"], "rejected")

            # Already rejected cannot be rejected again
            self.assertEqual(client.post(f"/api/workouts/{draft['id']}/reject").status_code, 400)

            r_failed = client.post(f"/api/workouts/{failed['id']}/reject")
            self.assertEqual(r_failed.status_code, 200)
            self.assertEqual(r_failed.json()["workout"]["status"], "rejected")

            # Approved and pushed workouts must NEVER be overwritten to rejected
            self.assertEqual(client.post(f"/api/workouts/{approved['id']}/reject").status_code, 409)
            self.assertEqual(client.post(f"/api/workouts/{pushed['id']}/reject").status_code, 409)
            self.assertEqual(client.post("/api/workouts/wk_missing/reject").status_code, 404)

        self.assertEqual((await self.db.get_workout(approved["id"]))["status"], "approved")
        self.assertEqual((await self.db.get_workout(pushed["id"]))["status"], "pushed")

    async def test_patch_status_transition_guards(self) -> None:
        mcp = _RecordingMCP()
        app = _make_app(self.db, mcp)

        draft = await self.db.create_workout_draft(
            name="Draft Run", tool_name="upload_workout", payload={"workoutName": "Draft Run"}
        )
        failed = await self.db.create_workout_draft(
            name="Failed Run", tool_name="upload_workout", payload={"workoutName": "Failed Run"}
        )
        await self.db.update_workout(failed["id"], status="failed")

        approved = await self.db.create_workout_draft(
            name="Approved Run", tool_name="upload_workout", payload={"workoutName": "Approved Run"}
        )
        await self.db.update_workout(approved["id"], status="approved")

        pushed = await self.db.create_workout_draft(
            name="Pushed Run", tool_name="upload_workout", payload={"workoutName": "Pushed Run"}
        )
        await self.db.update_workout(pushed["id"], status="pushed")

        rejected = await self.db.create_workout_draft(
            name="Rejected Run", tool_name="upload_workout", payload={"workoutName": "Rejected Run"}
        )
        await self.db.update_workout(rejected["id"], status="rejected")

        with TestClient(app) as client:
            r_draft = client.patch(f"/api/workouts/{draft['id']}", json={"name": "Draft Edited"})
            self.assertEqual(r_draft.status_code, 200)
            self.assertEqual(r_draft.json()["workout"]["name"], "Draft Edited")

            r_failed = client.patch(f"/api/workouts/{failed['id']}", json={"name": "Failed Edited"})
            self.assertEqual(r_failed.status_code, 200)
            self.assertEqual(r_failed.json()["workout"]["name"], "Failed Edited")

            self.assertEqual(
                client.patch(f"/api/workouts/{approved['id']}", json={"name": "Nope"}).status_code,
                400,
            )
            self.assertEqual(
                client.patch(f"/api/workouts/{pushed['id']}", json={"name": "Nope"}).status_code,
                400,
            )
            self.assertEqual(
                client.patch(f"/api/workouts/{rejected['id']}", json={"name": "Nope"}).status_code,
                400,
            )
            self.assertEqual(
                client.patch("/api/workouts/wk_missing", json={"name": "Nope"}).status_code,
                404,
            )

        self.assertEqual((await self.db.get_workout(approved["id"]))["name"], "Approved Run")
        self.assertEqual((await self.db.get_workout(pushed["id"]))["name"], "Pushed Run")
        self.assertEqual((await self.db.get_workout(rejected["id"]))["name"], "Rejected Run")

    async def test_clearing_scheduled_date_removes_payload_date_keys_and_db_column(self) -> None:
        mcp = _RecordingMCP()
        app = _make_app(self.db, mcp)

        draft = await self.db.create_workout_draft(
            name="Easy 5mi",
            tool_name="upload_workout",
            payload={
                "workoutName": "Easy 5mi",
                "calendar_date": "2026-12-25",
                "scheduled_date": "2026-12-25",
                "start_date": "2026-12-25",
                "date": "2026-12-25",
            },
            scheduled_date="2026-12-25",
        )

        with TestClient(app) as client:
            resp = client.patch(
                f"/api/workouts/{draft['id']}",
                json={"scheduled_date": ""},
            )
            self.assertEqual(resp.status_code, 200)
            wk = resp.json()["workout"]
            self.assertIsNone(wk["scheduled_date"])
            for key in ("calendar_date", "scheduled_date", "start_date", "date"):
                self.assertNotIn(key, wk["payload"])

            # Verify DB persistence and that approve pushes without stale date or auto-schedule
            approve_resp = client.post(f"/api/workouts/{draft['id']}/approve")
            self.assertEqual(approve_resp.status_code, 200)

        self.assertEqual(len(mcp.calls), 1)
        tool_name, pushed_payload, retry_flag = mcp.calls[0]
        self.assertEqual(tool_name, "upload_workout")
        self.assertFalse(retry_flag)
        for key in ("calendar_date", "scheduled_date", "start_date", "date"):
            self.assertNotIn(key, pushed_payload)

    async def test_clearing_scheduled_date_with_null_and_nested_payload(self) -> None:
        mcp = _RecordingMCP()
        app = _make_app(self.db, mcp)

        draft = await self.db.create_workout_draft(
            name="Tempo 6mi",
            tool_name="upload_workout",
            payload={
                "workoutName": "Tempo 6mi",
                "calendar_date": "2026-12-26",
                "workout_data": {
                    "workoutName": "Tempo 6mi",
                    "calendar_date": "2026-12-26",
                    "calendarDate": "2026-12-26",
                    "scheduled_date": "2026-12-26",
                    "start_date": "2026-12-26",
                    "date": "2026-12-26",
                    "steps": [{"duration": 1200}],
                },
            },
            scheduled_date="2026-12-26",
        )

        with TestClient(app) as client:
            # Editing name alone must preserve scheduled_date and payload date keys
            keep_resp = client.patch(
                f"/api/workouts/{draft['id']}",
                json={"name": "Tempo 6mi Updated"},
            )
            self.assertEqual(keep_resp.status_code, 200)
            self.assertEqual(keep_resp.json()["workout"]["scheduled_date"], "2026-12-26")
            self.assertEqual(keep_resp.json()["workout"]["payload"]["calendar_date"], "2026-12-26")

            # Explicitly sending scheduled_date: null clears DB column and nested/top-level keys
            clear_resp = client.patch(
                f"/api/workouts/{draft['id']}",
                json={"scheduled_date": None},
            )
            self.assertEqual(clear_resp.status_code, 200)
            wk = clear_resp.json()["workout"]
            self.assertIsNone(wk["scheduled_date"])
            for key in ("calendar_date", "calendarDate", "scheduled_date", "start_date", "date"):
                self.assertNotIn(key, wk["payload"])
                self.assertNotIn(key, wk["payload"]["workout_data"])
            self.assertEqual(wk["payload"]["workout_data"]["steps"], [{"duration": 1200}])

            approve_resp = client.post(f"/api/workouts/{draft['id']}/approve")
            self.assertEqual(approve_resp.status_code, 200)

        self.assertEqual(len(mcp.calls), 1)
        self.assertEqual(mcp.calls[0][0], "upload_workout")
        for key in ("calendar_date", "calendarDate", "scheduled_date", "start_date", "date"):
            self.assertNotIn(key, mcp.calls[0][1])
            self.assertNotIn(key, mcp.calls[0][1]["workout_data"])

    async def test_recover_stale_approved_workouts_startup_and_timeout(self) -> None:
        fresh_approved = await self.db.create_workout_draft(
            name="Fresh Approved", tool_name="upload_workout", payload={"workoutName": "Fresh"}
        )
        stale_approved = await self.db.create_workout_draft(
            name="Stale Approved", tool_name="upload_workout", payload={"workoutName": "Stale"}
        )
        pushed = await self.db.create_workout_draft(
            name="Already Pushed", tool_name="upload_workout", payload={"workoutName": "Pushed"}
        )
        await self.db.update_workout(fresh_approved["id"], status="approved")
        await self.db.update_workout(stale_approved["id"], status="approved")
        await self.db.update_workout(pushed["id"], status="pushed", garmin_id="555")

        old_ts = (datetime.now(timezone.utc) - timedelta(seconds=300)).isoformat()
        await self.db.conn.execute(
            "UPDATE workouts SET updated_at = ? WHERE id = ?",
            (old_ts, stale_approved["id"]),
        )
        await self.db.conn.commit()

        # Timeout-bounded recovery resets only the stale row and preserves the fresh in-flight one
        recovered_stale = await self.db.recover_stale_approved_workouts(stale_after_seconds=180)
        self.assertEqual(recovered_stale, 1)
        stale_row = await self.db.get_workout(stale_approved["id"])
        fresh_row = await self.db.get_workout(fresh_approved["id"])
        pushed_row = await self.db.get_workout(pushed["id"])
        self.assertEqual(stale_row["status"], "failed")
        self.assertIn("Verify on Garmin Connect", stale_row["error_message"])
        self.assertEqual(fresh_row["status"], "approved")
        self.assertEqual(pushed_row["status"], "pushed")

        # Startup recovery (stale_after_seconds=None) resets remaining orphaned 'approved' rows
        recovered_boot = await self.db.recover_stale_approved_workouts(
            reason="Push interrupted before completion (server restarted)."
        )
        self.assertEqual(recovered_boot, 1)
        fresh_after_boot = await self.db.get_workout(fresh_approved["id"])
        self.assertEqual(fresh_after_boot["status"], "failed")
        self.assertIn("server restarted", fresh_after_boot["error_message"])

        # Recovered workout can now be explicitly retried by the user
        mcp = _RecordingMCP()
        retried = await approve_and_push_workout(self.db, mcp, fresh_approved["id"])
        self.assertEqual(retried["status"], "pushed")
        self.assertEqual(len(mcp.calls), 1)

    async def test_cancelled_push_transitions_approved_row_to_failed(self) -> None:
        draft = await self.db.create_workout_draft(
            name="Cancelled Push",
            tool_name="upload_workout",
            payload={"workoutName": "Cancelled Push"},
        )
        started = asyncio.Event()
        gate = asyncio.Event()
        mcp = _RecordingMCP(started=started, gate=gate)

        task = asyncio.create_task(approve_and_push_workout(self.db, mcp, draft["id"]))
        await asyncio.wait_for(started.wait(), timeout=2.0)

        in_flight = await self.db.get_workout(draft["id"])
        self.assertEqual(in_flight["status"], "approved")

        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task

        after_cancel = await self.db.get_workout(draft["id"])
        self.assertEqual(after_cancel["status"], "failed")
        self.assertIn("cancelled", after_cancel["error_message"].lower())


if __name__ == "__main__":
    unittest.main()
