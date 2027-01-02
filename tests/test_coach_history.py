from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import patch

from backend.agent.coach import _normalize_message_history, stream_coach_reply
from backend.config import Settings
from backend.db import Database


class _FakeMCP:
    def __init__(self) -> None:
        self.tools: dict[str, Any] = {}

    async def ensure_connected(self) -> bool:
        return True


class _FakeStream:
    def __init__(self, reply_text: str) -> None:
        self._reply_text = reply_text

    async def __aenter__(self) -> _FakeStream:
        return self

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> bool:
        return False

    def __aiter__(self) -> _FakeStream:
        self._emitted = False
        return self

    async def __anext__(self) -> Any:
        if self._emitted:
            raise StopAsyncIteration
        self._emitted = True
        return SimpleNamespace(type="text", text=self._reply_text)

    async def get_final_message(self) -> Any:
        return SimpleNamespace(
            content=[SimpleNamespace(type="text", text=self._reply_text)],
            stop_reason="end_turn",
            usage=SimpleNamespace(
                input_tokens=10,
                output_tokens=5,
                cache_creation_input_tokens=0,
                cache_read_input_tokens=0,
                server_tool_use=None,
            ),
        )


class _RecordingAnthropicClient:
    def __init__(
        self,
        captured_messages: list[list[dict[str, Any]]],
        *,
        fail_on_call: int | None = None,
    ) -> None:
        self._captured_messages = captured_messages
        self._fail_on_call = fail_on_call
        self._call_count = 0
        self.messages = self

    def stream(self, **kwargs: Any) -> _FakeStream:
        self._call_count += 1
        sent_messages = kwargs["messages"]
        self._captured_messages.append(sent_messages)

        # Enforce Anthropic's Messages API contract in the test double.
        if not sent_messages or sent_messages[0]["role"] != "user":
            raise ValueError('first message must use the "user" role')
        for prev, curr in zip(sent_messages, sent_messages[1:]):
            if prev["role"] == curr["role"]:
                raise ValueError("messages must strictly alternate roles")

        if self._fail_on_call == self._call_count:
            raise RuntimeError("simulated upstream failure")

        return _FakeStream(f"A{self._call_count}")


def _make_settings(tmp_dir: Path) -> Settings:
    return Settings(
        anthropic_api_key="test-key",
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


def _message_text(msg: dict[str, Any]) -> str:
    content = msg["content"]
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(
            blk.get("text", "") for blk in content if isinstance(blk, dict)
        )
    return str(content)


class NormalizeMessageHistoryUnitTests(unittest.TestCase):
    def _assert_valid_anthropic_history(self, messages: list[dict[str, Any]]) -> None:
        self.assertTrue(messages, "Expected non-empty normalized history")
        self.assertEqual(messages[0]["role"], "user")
        self.assertEqual(messages[-1]["role"], "user")
        for idx, msg in enumerate(messages):
            expected_role = "user" if idx % 2 == 0 else "assistant"
            self.assertEqual(msg["role"], expected_role)

    def test_drops_leading_assistant_messages(self) -> None:
        history = [
            {"role": "assistant", "content": "A1"},
            {"role": "user", "content": "U2"},
            {"role": "assistant", "content": "A2"},
            {"role": "user", "content": "U3"},
        ]
        normalized = _normalize_message_history(history)
        self._assert_valid_anthropic_history(normalized)
        self.assertEqual(
            normalized,
            [
                {"role": "user", "content": "U2"},
                {"role": "assistant", "content": "A2"},
                {"role": "user", "content": "U3"},
            ],
        )

    def test_drops_multiple_leading_assistant_messages_and_handles_all_assistant(self) -> None:
        history = [
            {"role": "assistant", "content": "A1"},
            {"role": "assistant", "content": "A2"},
            {"role": "user", "content": "U1"},
        ]
        normalized = _normalize_message_history(history)
        self._assert_valid_anthropic_history(normalized)
        self.assertEqual(normalized, [{"role": "user", "content": "U1"}])

        self.assertEqual(
            _normalize_message_history(
                [
                    {"role": "assistant", "content": "A1"},
                    {"role": "assistant", "content": "A2"},
                ]
            ),
            [],
        )

    def test_coalesces_consecutive_same_role_messages(self) -> None:
        history = [
            {"role": "user", "content": "U1"},
            {"role": "user", "content": "U2"},
            {"role": "assistant", "content": "A2"},
            {"role": "assistant", "content": "A2b"},
            {"role": "user", "content": "U3"},
            {"role": "user", "content": "U4"},
        ]
        normalized = _normalize_message_history(history)
        self._assert_valid_anthropic_history(normalized)
        self.assertEqual(
            normalized,
            [
                {"role": "user", "content": "U1\n\nU2"},
                {"role": "assistant", "content": "A2\n\nA2b"},
                {"role": "user", "content": "U3\n\nU4"},
            ],
        )

    def test_filters_invalid_roles_and_empty_content(self) -> None:
        history = [
            {"role": "system", "content": "ignored"},
            {"role": "assistant", "content": "A0"},
            {"role": "user", "content": ""},
            {"role": "user", "content": "U1"},
            {"role": "assistant", "content": ""},
            {"role": "user", "content": "U2"},
        ]
        normalized = _normalize_message_history(history)
        self._assert_valid_anthropic_history(normalized)
        self.assertEqual(
            normalized,
            [{"role": "user", "content": "U1\n\nU2"}],
        )


class StreamCoachHistoryIntegrationTests(unittest.IsolatedAsyncioTestCase):
    async def test_turns_9_10_11_produce_user_first_alternating_history(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            settings = _make_settings(Path(tmp))
            db = Database(settings.db_path)
            await db.init()
            try:
                mcp = _FakeMCP()
                captured_messages: list[list[dict[str, Any]]] = []
                fake_client = _RecordingAnthropicClient(captured_messages)

                with patch("backend.agent.coach.anthropic.AsyncAnthropic", return_value=fake_client):
                    for turn in range(1, 12):
                        events = [
                            ev
                            async for ev in stream_coach_reply(
                                message=f"U{turn}",
                                mode="fast",
                                session_id="turn9-thread",
                                settings=settings,
                                db=db,
                                mcp=mcp,
                            )
                        ]
                        error_events = [ev for ev in events if ev.get("type") == "error"]
                        self.assertEqual(
                            error_events,
                            [],
                            f"Unexpected error on turn {turn}: {error_events}",
                        )
                        done_events = [ev for ev in events if ev.get("type") == "done"]
                        self.assertEqual(len(done_events), 1, f"Expected done event on turn {turn}")

                self.assertEqual(len(captured_messages), 11)

                for turn_idx, sent in enumerate(captured_messages, start=1):
                    self.assertEqual(sent[0]["role"], "user", f"Turn {turn_idx} must start with user")
                    self.assertEqual(sent[-1]["role"], "user", f"Turn {turn_idx} must end with user")
                    self.assertEqual(_message_text(sent[-1]), f"U{turn_idx}")
                    for i, msg in enumerate(sent):
                        self.assertEqual(
                            msg["role"],
                            "user" if i % 2 == 0 else "assistant",
                            f"Turn {turn_idx} broke role alternation at index {i}",
                        )

                # Turn 9 (index 8): 17 rows in DB -> limit=16 starts at A1, dropped -> starts at U2
                self.assertEqual(len(captured_messages[8]), 15)
                self.assertEqual(_message_text(captured_messages[8][0]), "U2")
                self.assertEqual(_message_text(captured_messages[8][-1]), "U9")

                # Turn 10 (index 9): 19 rows in DB -> limit=16 starts at A2, dropped -> starts at U3
                self.assertEqual(len(captured_messages[9]), 15)
                self.assertEqual(_message_text(captured_messages[9][0]), "U3")
                self.assertEqual(_message_text(captured_messages[9][-1]), "U10")

                # Turn 11 (index 10): 21 rows in DB -> limit=16 starts at A3, dropped -> starts at U4
                self.assertEqual(len(captured_messages[10]), 15)
                self.assertEqual(_message_text(captured_messages[10][0]), "U4")
                self.assertEqual(_message_text(captured_messages[10][-1]), "U11")
            finally:
                await db.close()

    async def test_consecutive_user_messages_after_failed_turn_coalesce_cleanly(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            settings = _make_settings(Path(tmp))
            db = Database(settings.db_path)
            await db.init()
            try:
                mcp = _FakeMCP()
                # Seed 8 completed turns (16 rows) plus an interrupted turn 9 user message
                # that never received an assistant reply.
                for turn in range(1, 9):
                    await db.add_chat_message("user", f"U{turn}", session_id="retry-thread")
                    await db.add_chat_message("assistant", f"A{turn}", session_id="retry-thread")
                await db.add_chat_message("user", "U9-aborted", session_id="retry-thread")

                captured_messages: list[list[dict[str, Any]]] = []
                fake_client = _RecordingAnthropicClient(captured_messages)

                with patch("backend.agent.coach.anthropic.AsyncAnthropic", return_value=fake_client):
                    events = [
                        ev
                        async for ev in stream_coach_reply(
                            message="U10-retry",
                            mode="fast",
                            session_id="retry-thread",
                            settings=settings,
                            db=db,
                            mcp=mcp,
                        )
                    ]

                error_events = [ev for ev in events if ev.get("type") == "error"]
                self.assertEqual(error_events, [])
                self.assertEqual(len(captured_messages), 1)

                sent = captured_messages[0]
                self.assertEqual(sent[0]["role"], "user")
                self.assertEqual(sent[-1]["role"], "user")
                for i, msg in enumerate(sent):
                    self.assertEqual(msg["role"], "user" if i % 2 == 0 else "assistant")
                self.assertEqual(_message_text(sent[-1]), "U9-aborted\n\nU10-retry")
            finally:
                await db.close()

    async def test_failed_stream_turn_recovers_on_next_user_message(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            settings = _make_settings(Path(tmp))
            db = Database(settings.db_path)
            await db.init()
            try:
                mcp = _FakeMCP()
                captured_messages: list[list[dict[str, Any]]] = []
                fake_client = _RecordingAnthropicClient(captured_messages, fail_on_call=2)

                with patch("backend.agent.coach.anthropic.AsyncAnthropic", return_value=fake_client):
                    # Turn 1 succeeds.
                    t1_events = [
                        ev
                        async for ev in stream_coach_reply(
                            message="U1",
                            mode="fast",
                            session_id="recover-thread",
                            settings=settings,
                            db=db,
                            mcp=mcp,
                        )
                    ]
                    self.assertTrue(any(ev.get("type") == "done" for ev in t1_events))

                    # Turn 2 persists U2 then fails before persisting an assistant reply.
                    t2_events = [
                        ev
                        async for ev in stream_coach_reply(
                            message="U2-failed",
                            mode="fast",
                            session_id="recover-thread",
                            settings=settings,
                            db=db,
                            mcp=mcp,
                        )
                    ]
                    self.assertTrue(any(ev.get("type") == "error" for ev in t2_events))

                    # Turn 3 coalesces U2-failed and U3-retry and succeeds.
                    t3_events = [
                        ev
                        async for ev in stream_coach_reply(
                            message="U3-retry",
                            mode="fast",
                            session_id="recover-thread",
                            settings=settings,
                            db=db,
                            mcp=mcp,
                        )
                    ]
                    self.assertEqual([ev for ev in t3_events if ev.get("type") == "error"], [])
                    self.assertTrue(any(ev.get("type") == "done" for ev in t3_events))

                self.assertEqual(len(captured_messages), 3)
                sent_turn3 = captured_messages[2]
                self.assertEqual([m["role"] for m in sent_turn3], ["user", "assistant", "user"])
                self.assertEqual(_message_text(sent_turn3[0]), "U1")
                self.assertEqual(_message_text(sent_turn3[1]), "A1")
                self.assertEqual(_message_text(sent_turn3[2]), "U2-failed\n\nU3-retry")
            finally:
                await db.close()


if __name__ == "__main__":
    unittest.main()
