from __future__ import annotations

import asyncio
import sqlite3
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from backend.db import Database
from backend.routes.chat import list_chat_threads
from backend.routes.workouts import WorkoutEditRequest, edit_workout


class DatabaseWriteSerializationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self._tmp.name) / "test_serialization.db"
        self.db = Database(self.db_path)
        await self.db.init()

    async def asyncTearDown(self) -> None:
        await self.db.close()
        self._tmp.cleanup()

    async def test_failed_multi_statement_transaction_not_committed_by_concurrent_writer(
        self,
    ) -> None:
        """A concurrent record_sync_run must wait for a failing transaction to roll back."""
        first_insert_done = asyncio.Event()
        allow_fail = asyncio.Event()

        async def failing_multi_statement_tx() -> None:
            async with self.db.transaction() as conn:
                await conn.execute(
                    """
                    INSERT INTO chat_threads (id, title, archived, created_at, updated_at)
                    VALUES ('th_leaked', 'Should Roll Back', 0, '2026-12-30T00:00:00+00:00', '2026-12-30T00:00:00+00:00')
                    """
                )
                first_insert_done.set()
                await allow_fail.wait()
                raise RuntimeError("simulated mid-transaction failure")

        async def concurrent_sync_run() -> dict[str, Any]:
            await first_insert_done.wait()
            return await self.db.record_sync_run(
                trigger="manual",
                status="ok",
                items_added=3,
                details="concurrent write",
            )

        tx_task = asyncio.create_task(failing_multi_statement_tx())
        sync_task = asyncio.create_task(concurrent_sync_run())

        await first_insert_done.wait()
        # Give sync_task a chance to block on _write_lock before tx_task raises.
        await asyncio.sleep(0.02)
        self.assertFalse(
            sync_task.done(),
            "Concurrent writer should wait for the active transaction lock",
        )

        allow_fail.set()

        with self.assertRaisesRegex(RuntimeError, "simulated mid-transaction failure"):
            await tx_task

        sync_result = await sync_task
        self.assertEqual(sync_result["trigger"], "manual")
        self.assertEqual(sync_result["items_added"], 3)

        # Verify zero leaked rows from the failed transaction, while sync_runs persisted.
        self.assertIsNone(await self.db.get_chat_thread("th_leaked"))
        runs = await self.db.list_sync_runs(limit=10)
        self.assertEqual(len(runs), 1)
        self.assertEqual(runs[0]["details"], "concurrent write")
        self.assertFalse(self.db.conn.in_transaction)

    async def test_failed_add_chat_message_rolls_back_all_tables_under_concurrent_write(
        self,
    ) -> None:
        """If add_chat_message fails mid-way, a concurrent writer cannot commit partial rows."""
        orig_execute = self.db.conn.execute
        inserted_message = asyncio.Event()
        release_failure = asyncio.Event()

        async def failing_execute(sql: str, parameters: Any = ()) -> Any:
            if "INSERT INTO api_spend_log" in sql:
                inserted_message.set()
                await release_failure.wait()
                raise RuntimeError("boom on api_spend_log")
            return await orig_execute(sql, parameters)

        self.db.conn.execute = failing_execute  # type: ignore[method-assign]
        try:
            msg_task = asyncio.create_task(
                self.db.add_chat_message(
                    "assistant",
                    "Partial message that must roll back",
                    session_id="th_atomic",
                    model_used="claude-sonnet",
                    cost_usd=0.05,
                    usage={"input_tokens": 100, "output_tokens": 50},
                )
            )
            await inserted_message.wait()

            sync_task = asyncio.create_task(
                self.db.record_sync_run("scheduled", "ok", items_added=1, details="after-rollback")
            )
            await asyncio.sleep(0.02)
            self.assertFalse(sync_task.done())

            release_failure.set()

            with self.assertRaisesRegex(RuntimeError, "boom on api_spend_log"):
                await msg_task

            await sync_task
        finally:
            self.db.conn.execute = orig_execute  # type: ignore[method-assign]

        # None of the earlier statements in add_chat_message should have leaked.
        self.assertIsNone(await self.db.get_chat_thread("th_atomic"))
        self.assertEqual(await self.db.list_chat_messages("th_atomic"), [])
        spend = await self.db.get_api_spend_summary()
        self.assertEqual(spend["all_time"]["request_count"], 0)
        # The concurrent sync run should still be committed cleanly.
        latest = await self.db.latest_sync_run()
        self.assertIsNotNone(latest)
        assert latest is not None
        self.assertEqual(latest["details"], "after-rollback")

    async def test_concurrent_update_workout_serializes_read_modify_write_without_lost_updates(
        self,
    ) -> None:
        """Concurrent update_workout calls on disjoint fields must not overwrite each other."""
        draft = await self.db.create_workout_draft(
            name="Initial Name",
            tool_name="create_running_workout",
            payload={"steps": [1]},
            description="Initial Desc",
            scheduled_date=None,
        )
        workout_id = draft["id"]

        results = await asyncio.gather(
            self.db.update_workout(workout_id, name="Tempo Run"),
            self.db.update_workout(workout_id, description="4x1km @ threshold"),
            self.db.update_workout(workout_id, status="approved"),
            self.db.update_workout(workout_id, garmin_id="garmin_999"),
            self.db.update_workout(workout_id, scheduled_date="2026-12-31"),
            self.db.update_workout(workout_id, payload={"steps": [1, 2, 3]}),
        )
        self.assertTrue(all(r is not None for r in results))

        final = await self.db.get_workout(workout_id)
        self.assertIsNotNone(final)
        assert final is not None
        self.assertEqual(final["name"], "Tempo Run")
        self.assertEqual(final["description"], "4x1km @ threshold")
        self.assertEqual(final["status"], "approved")
        self.assertEqual(final["garmin_id"], "garmin_999")
        self.assertEqual(final["scheduled_date"], "2026-12-31")
        self.assertEqual(final["payload"], {"steps": [1, 2, 3]})

    async def test_concurrent_upsert_activity_reports_exactly_one_insert(self) -> None:
        """Concurrent upsert_activity calls for the same ID serialize cleanly."""
        item = {
            "activity_id": "act_race_1",
            "date": "2026-12-30 07:30:00",
            "name": "Morning Run",
            "sport_type": "running",
            "distance_m": 10000.0,
            "duration_s": 3000.0,
            "raw": {"source": "test"},
        }
        inserted_flags = await asyncio.gather(
            *[self.db.upsert_activity(dict(item)) for _ in range(10)]
        )
        self.assertEqual(inserted_flags.count(True), 1)
        self.assertEqual(inserted_flags.count(False), 9)

    async def test_concurrent_ensure_active_chat_thread_no_deadlock_or_duplicate(
        self,
    ) -> None:
        """ensure_active_chat_thread must not deadlock on _write_lock or fail on races."""
        threads = await asyncio.wait_for(
            asyncio.gather(*[self.db.ensure_active_chat_thread() for _ in range(8)]),
            timeout=5.0,
        )
        ids = {t["id"] for t in threads}
        self.assertEqual(ids, {"default"})

    async def test_concurrent_mixed_writes_serialize_without_operational_error(self) -> None:
        """Heavy concurrent mix of write methods completes cleanly without transaction errors."""
        tasks = []
        for i in range(10):
            tasks.append(
                self.db.add_chat_message(
                    "user",
                    f"msg {i}",
                    session_id=f"th_{i % 3}",
                    cost_usd=0.01,
                    usage={"input_tokens": 10, "output_tokens": 5},
                )
            )
            tasks.append(
                self.db.add_coach_memory_revision(
                    f"revision content {i}",
                    source="test",
                    reason=f"rev {i}",
                    keep_limit=5,
                )
            )
            tasks.append(
                self.db.upsert_daily_health(
                    {
                        "date": f"2026-12-{10 + i:02d}",
                        "sleep_score": 80 + (i % 10),
                        "raw": {"day": i},
                    }
                )
            )
            tasks.append(
                self.db.record_sync_run("manual", "ok", items_added=i, details=f"run {i}")
            )

        await asyncio.gather(*tasks)

        self.assertEqual(len(await self.db.list_sync_runs(limit=50)), 10)
        self.assertEqual(len(await self.db.list_daily_health(limit=50)), 10)
        self.assertEqual(len(await self.db.list_coach_memory_revisions(limit=50)), 5)
        spend = await self.db.get_api_spend_summary()
        self.assertEqual(spend["all_time"]["request_count"], 10)

    async def test_cancelled_transaction_rolls_back_and_allows_subsequent_writes(
        self,
    ) -> None:
        """Cancelling a task inside transaction() rolls back and releases the lock cleanly."""
        started = asyncio.Event()

        async def slow_tx() -> None:
            async with self.db.transaction() as conn:
                await conn.execute(
                    """
                    INSERT INTO sync_runs (trigger, status, items_added, details, ran_at)
                    VALUES ('cancelled', 'pending', 99, 'must-rollback', '2026-12-30T00:00:00+00:00')
                    """
                )
                started.set()
                await asyncio.sleep(10)

        task = asyncio.create_task(slow_tx())
        await started.wait()
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task

        self.assertFalse(self.db.conn.in_transaction)
        res = await self.db.record_sync_run("manual", "ok", items_added=1, details="after-cancel")
        self.assertEqual(res["details"], "after-cancel")
        runs = await self.db.list_sync_runs(limit=10)
        self.assertEqual(len(runs), 1)
        self.assertEqual(runs[0]["details"], "after-cancel")

    async def test_cancel_while_begin_waits_does_not_orphan_transaction(self) -> None:
        """Cancelling a writer blocked in BEGIN leaves the connection usable."""
        other_process = sqlite3.connect(self.db_path, isolation_level=None)
        self.addCleanup(other_process.close)
        other_process.execute("BEGIN IMMEDIATE")

        task = asyncio.create_task(
            self.db.record_sync_run("manual", "ok", details="cancelled")
        )
        await asyncio.sleep(0.05)
        self.assertFalse(task.done())
        task.cancel()
        await asyncio.sleep(0.05)
        other_process.execute("ROLLBACK")
        with self.assertRaises(asyncio.CancelledError):
            await task

        await self.db.record_sync_run("manual", "ok", details="after-cancel")
        runs = await self.db.list_sync_runs(limit=10)
        self.assertEqual([run["details"] for run in runs], ["after-cancel"])
        other_process.execute("BEGIN IMMEDIATE")
        other_process.execute("ROLLBACK")

    async def test_failed_commit_rolls_back_and_allows_subsequent_writes(self) -> None:
        """A COMMIT rejected by a deferred constraint leaves no open transaction."""
        await self.db.conn.executescript(
            """
            CREATE TABLE parent (id INTEGER PRIMARY KEY);
            CREATE TABLE child (
                parent_id INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED
            );
            """
        )
        with self.assertRaises(sqlite3.IntegrityError):
            async with self.db.transaction() as conn:
                await conn.execute("INSERT INTO child (parent_id) VALUES (1)")

        await self.db.record_sync_run("manual", "ok", details="after-failed-commit")
        runs = await self.db.list_sync_runs(limit=10)
        self.assertEqual([run["details"] for run in runs], ["after-failed-commit"])
        cur = await self.db.conn.execute("SELECT COUNT(*) FROM child")
        self.assertEqual((await cur.fetchone())[0], 0)

    async def test_workout_writes_do_not_commit_another_transaction(self) -> None:
        """Date clears, push claims, and stale recovery wait for an open transaction."""
        edited, claimed, stale = [
            await self.db.create_workout_draft(
                name, "upload_workout", {}, scheduled_date="2026-12-31"
            )
            for name in ("Edited", "Claimed", "Stale")
        ]
        await self.db.update_workout(stale["id"], status="approved")
        request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(db=self.db)))
        writes = {
            "edit": lambda: edit_workout(
                edited["id"], WorkoutEditRequest(scheduled_date=""), request
            ),
            "recover all": lambda: self.db.recover_stale_approved_workouts(),
            "recover by age": lambda: self.db.recover_stale_approved_workouts(
                stale_after_seconds=0
            ),
            "claim": lambda: self.db.claim_workout_for_push(claimed["id"], payload={}),
        }
        results: dict[str, Any] = {}
        for name, write in writes.items():
            with self.subTest(write=name):
                if name == "recover by age":
                    await self.db.update_workout(stale["id"], status="approved")
                with self.assertRaisesRegex(RuntimeError, "simulated failure"):
                    async with self.db.transaction() as conn:
                        await conn.execute(
                            """
                            INSERT INTO sync_runs (trigger, status, items_added, details, ran_at)
                            VALUES ('manual', 'ok', 0, 'must-rollback', '2026-12-30T00:00:00+00:00')
                            """
                        )
                        task = asyncio.create_task(write())
                        await asyncio.sleep(0.05)
                        finished_early = task.done()
                        raise RuntimeError("simulated failure")
                results[name] = await asyncio.wait_for(task, timeout=5.0)
                self.assertFalse(finished_early)
                self.assertEqual(await self.db.list_sync_runs(limit=10), [])

        self.assertIsNone(results["edit"]["workout"]["scheduled_date"])
        self.assertIsNone((await self.db.get_workout(edited["id"]))["scheduled_date"])
        self.assertEqual(results["recover all"], 1)
        self.assertEqual(results["recover by age"], 1)
        self.assertEqual((await self.db.get_workout(stale["id"]))["status"], "failed")
        self.assertIs(results["claim"], True)
        self.assertEqual((await self.db.get_workout(claimed["id"]))["status"], "approved")

    async def test_list_chat_threads_does_not_need_write_lock_when_active_thread_exists(
        self,
    ) -> None:
        """The thread list is a read; another process's write lock must not block it."""
        thread = await self.db.create_chat_thread("Existing")
        request = SimpleNamespace(
            app=SimpleNamespace(state=SimpleNamespace(db=self.db))
        )
        other = sqlite3.connect(self.db_path, isolation_level=None)
        try:
            other.execute("BEGIN IMMEDIATE")
            result = await asyncio.wait_for(list_chat_threads(request), timeout=2.0)
        finally:
            other.close()

        self.assertIn(thread["id"], [t["id"] for t in result["threads"]])


if __name__ == "__main__":
    unittest.main()
