from __future__ import annotations

import asyncio
import json
import logging
import os
import shlex
import shutil
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

from backend.config import Settings

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class MCPToolSpec:
    name: str
    description: str
    input_schema: dict[str, Any]


class GarminMCPClient:
    """Persistent stdio client for taxuspt/garmin_mcp running inside the local venv.

    The stdio_client / ClientSession context is entered and exited inside a single
    dedicated owner task so anyio cancel scopes always close in the same task.
    """

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self._owner_task: asyncio.Task[None] | None = None
        self._stop_event: asyncio.Event | None = None
        self._ready_event: asyncio.Event | None = None
        self._session: ClientSession | None = None
        self._call_lock = asyncio.Lock()
        self._lifecycle_lock = asyncio.Lock()
        self._tools: dict[str, MCPToolSpec] = {}
        self._last_error: str | None = None

    @property
    def connected(self) -> bool:
        return self._session is not None

    @property
    def last_error(self) -> str | None:
        return self._last_error

    @property
    def tools(self) -> dict[str, MCPToolSpec]:
        return self._tools

    def _resolve_server_command(self) -> tuple[str, list[str]]:
        if self.settings.garmin_mcp_cmd:
            parts = shlex.split(self.settings.garmin_mcp_cmd)
            return parts[0], parts[1:]

        venv_bin = Path(sys.executable).parent / "garmin-mcp"
        if venv_bin.exists():
            return str(venv_bin), []

        which_bin = shutil.which("garmin-mcp")
        if which_bin:
            return which_bin, []

        return sys.executable, ["-m", "garmin_mcp"]

    async def _run_owner(
        self,
        ready_event: asyncio.Event,
        stop_event: asyncio.Event,
    ) -> None:
        cmd, args = self._resolve_server_command()
        env = os.environ.copy()
        env.pop("ANTHROPIC_API_KEY", None)
        env["GARMINTOKENS"] = str(self.settings.garmin_tokens_dir)
        env["TZ"] = self.settings.tz

        params = StdioServerParameters(command=cmd, args=args, env=env)
        try:
            async with stdio_client(params) as (read_stream, write_stream):
                async with ClientSession(read_stream, write_stream) as session:
                    await asyncio.wait_for(session.initialize(), timeout=20.0)
                    tools_result = await asyncio.wait_for(session.list_tools(), timeout=20.0)

                    discovered: dict[str, MCPToolSpec] = {}
                    for tool in tools_result.tools:
                        schema = (
                            tool.inputSchema
                            if isinstance(tool.inputSchema, dict)
                            else {"type": "object", "properties": {}}
                        )
                        discovered[tool.name] = MCPToolSpec(
                            name=tool.name,
                            description=(tool.description or "").strip(),
                            input_schema=schema,
                        )

                    self._session = session
                    self._tools = discovered
                    self._last_error = None
                    logger.info("Connected to Garmin MCP (%s) with %d tools", cmd, len(discovered))
                    ready_event.set()
                    await stop_event.wait()
        except asyncio.CancelledError:
            pass
        except Exception as exc:
            self._last_error = f"{type(exc).__name__}: {exc}"
            logger.warning("Garmin MCP connection failed: %s", self._last_error)
        finally:
            self._session = None
            ready_event.set()

    async def connect(self) -> bool:
        async with self._lifecycle_lock:
            if self._session is not None:
                return True

            await self._close_unlocked()
            ready_event = asyncio.Event()
            stop_event = asyncio.Event()
            self._ready_event = ready_event
            self._stop_event = stop_event
            self._owner_task = asyncio.create_task(self._run_owner(ready_event, stop_event))

            try:
                await asyncio.wait_for(ready_event.wait(), timeout=25.0)
            except TimeoutError:
                self._last_error = "Timed out connecting to Garmin MCP."
                await self._close_unlocked()
                return False

            return self._session is not None

    async def close(self) -> None:
        async with self._lifecycle_lock:
            await self._close_unlocked()

    async def _close_unlocked(self) -> None:
        if self._stop_event is not None:
            self._stop_event.set()
        if self._owner_task is not None:
            try:
                await asyncio.wait_for(self._owner_task, timeout=5.0)
            except (TimeoutError, asyncio.CancelledError):
                self._owner_task.cancel()
            except Exception:
                pass
        self._owner_task = None
        self._stop_event = None
        self._ready_event = None
        self._session = None

    async def ensure_connected(self) -> bool:
        if self._session is not None:
            return True
        return await self.connect()

    async def call_tool(
        self,
        name: str,
        arguments: dict[str, Any] | None = None,
        *,
        retry: bool = True,
    ) -> Any:
        args = arguments or {}
        async with self._call_lock:
            if self._session is None:
                ok = await self.connect()
                if not ok or self._session is None:
                    raise RuntimeError(
                        f"Garmin MCP is not connected ({self._last_error or 'unknown error'})."
                    )

            try:
                result = await asyncio.wait_for(
                    self._session.call_tool(name, args),
                    timeout=45.0,
                )
            except Exception as first_err:
                if not retry:
                    logger.warning(
                        "MCP call %s failed (%s); retry disabled, closing session",
                        name,
                        first_err,
                    )
                    await self.close()
                    raise
                logger.warning("MCP call %s failed (%s); reconnecting once...", name, first_err)
                await self.close()
                ok = await self.connect()
                if not ok or self._session is None:
                    raise RuntimeError(f"Garmin MCP reconnect failed: {self._last_error}") from first_err
                result = await asyncio.wait_for(
                    self._session.call_tool(name, args),
                    timeout=45.0,
                )

            return self._extract_result(result)

    @staticmethod
    def _extract_result(result: Any) -> Any:
        if getattr(result, "isError", False):
            texts = [getattr(c, "text", str(c)) for c in getattr(result, "content", [])]
            raise RuntimeError("; ".join(texts) or "Garmin MCP returned an error.")

        content = getattr(result, "content", []) or []
        if not content:
            return None

        text_parts: list[str] = []
        for item in content:
            text = getattr(item, "text", None)
            if text is not None:
                text_parts.append(text)
            else:
                text_parts.append(str(item))

        joined = "\n".join(text_parts).strip()
        if not joined:
            return None
        try:
            return json.loads(joined)
        except json.JSONDecodeError:
            return joined
