from __future__ import annotations

from typing import Any

from backend.mcp_client import MCPToolSpec

# Curated core tool patterns covering ~95% of daily coaching + workout actions
# without sending all 150+ schemas on every Claude turn.
CORE_TOOL_PATTERNS = (
    "get_activities_by_date",
    "get_activity",
    "get_activity_splits",
    "get_sleep_data",
    "get_hrv_data",
    "get_training_readiness",
    "get_training_status",
    "get_body_battery",
    "get_stats",
    "get_user_summary",
    "get_rhr_day",
    "get_race_predictions",
    "get_workouts",
    "get_workout_by_id",
    "upload_workout",
    "create_run_workout",
    "create_run_interval_workout",
    "create_strength_workout",
    "schedule_workout",
    "delete_workout",
)

SEARCH_TOOL_NAME = "search_garmin_tools"
UPDATE_MEMORY_TOOL_NAME = "update_coach_memory"
WEB_SEARCH_TOOL_NAME = "web_search"
WEB_SEARCH_TOOL_TYPE = "web_search_20250305"
DEFAULT_MAX_WEB_SEARCHES = 3

UPDATE_MEMORY_TOOL_SPEC: dict[str, Any] = {
    "name": UPDATE_MEMORY_TOOL_NAME,
    "description": (
        "Update a single named section of the user's persistent Coach Memory file "
        "(data/coach_memory.md) so important running context persists across chat threads. "
        "Use when the user shares durable info: race goals/dates, agreed pace zones, "
        "schedule/unit preferences, recurring niggles/injuries, shoe notes, or active block notes. "
        "Overwrite stale bullets in that section rather than appending endlessly, and never "
        "duplicate raw daily stats or mileage already computed in the Running Digest."
    ),
    "input_schema": {
        "type": "object",
        "properties": {
            "section": {
                "type": "string",
                "enum": ["goals", "paces", "schedule", "body", "notes"],
                "description": (
                    "Target section key: 'goals' (Goals & Race Calendar), "
                    "'paces' (Training Paces & Zones), 'schedule' (Schedule & Preferences), "
                    "'body' (Body, Niggles & Gear), or 'notes' (Coaching Notes & Active Block)."
                ),
            },
            "content": {
                "type": "string",
                "description": (
                    "Complete updated markdown body for this section ONLY (concise bullet points, "
                    "no '## Heading' line). Replaces the existing body of this section."
                ),
            },
            "reason": {
                "type": "string",
                "description": "Short 3-8 word summary of what was saved (shown in edit history).",
            },
        },
        "required": ["section", "content", "reason"],
    },
}

SEARCH_TOOL_SPEC: dict[str, Any] = {
    "name": SEARCH_TOOL_NAME,
    "description": (
        "Search the full 150+ taxuspt/garmin_mcp tool catalog by keyword "
        "(for example: gear, shoes, hydration, weight, badges, blood pressure, "
        "vo2, race, cycling, swimming, strength, stress, respiration) and unlock "
        "matching tools for immediate use in this conversation."
    ),
    "input_schema": {
        "type": "object",
        "properties": {
            "query": {
                "type": "string",
                "description": "Short keyword or topic to search Garmin MCP tools.",
            },
            "limit": {
                "type": "integer",
                "description": "Maximum tools to unlock (default 8, max 12).",
                "default": 8,
            },
        },
        "required": ["query"],
    },
}


class ToolRegistry:
    """Manages ~20 always-loaded core tools + on-demand unlocking across all 150+ MCP tools."""

    def __init__(self, all_tools: dict[str, MCPToolSpec]) -> None:
        self.all_tools = all_tools
        self.core_names: list[str] = self._select_core_names()

    def _select_core_names(self) -> list[str]:
        selected: list[str] = []
        seen: set[str] = set()

        for pattern in CORE_TOOL_PATTERNS:
            if pattern in self.all_tools and pattern not in seen:
                selected.append(pattern)
                seen.add(pattern)
                continue
            for name in self.all_tools:
                if name not in seen and pattern in name:
                    selected.append(name)
                    seen.add(name)
                    break
            if len(selected) >= 22:
                break

        # Fallback if a fork uses unexpected names
        if not selected and self.all_tools:
            selected = list(self.all_tools.keys())[:20]
        return selected

    def search(self, query: str, limit: int = 8) -> list[MCPToolSpec]:
        q = query.strip().lower()
        if not q:
            return []
        terms = [t for t in q.replace("_", " ").split() if t]
        scored: list[tuple[int, MCPToolSpec]] = []

        for spec in self.all_tools.values():
            hay_name = spec.name.lower()
            hay_desc = spec.description.lower()
            score = 0
            for term in terms:
                if term in hay_name:
                    score += 3
                if term in hay_desc:
                    score += 1
            if score > 0:
                scored.append((score, spec))

        scored.sort(key=lambda pair: (-pair[0], pair[1].name))
        clamped = max(1, min(limit, 12))
        return [spec for _, spec in scored[:clamped]]

    def build_anthropic_tools(
        self,
        unlocked_names: set[str],
        *,
        web_search: bool = False,
        timezone: str | None = None,
        max_web_searches: int = DEFAULT_MAX_WEB_SEARCHES,
    ) -> list[dict[str, Any]]:
        ordered_names: list[str] = []
        seen: set[str] = set()
        for name in [*self.core_names, *sorted(unlocked_names)]:
            if name in self.all_tools and name not in seen:
                ordered_names.append(name)
                seen.add(name)

        tools: list[dict[str, Any]] = []
        for name in ordered_names:
            spec = self.all_tools[name]
            tools.append(
                {
                    "name": spec.name,
                    "description": spec.description or f"Garmin MCP tool: {spec.name}",
                    "input_schema": spec.input_schema,
                }
            )

        if self.all_tools:
            tools.append(dict(SEARCH_TOOL_SPEC))

        tools.append(dict(UPDATE_MEMORY_TOOL_SPEC))

        if web_search:
            web_tool: dict[str, Any] = {
                "type": WEB_SEARCH_TOOL_TYPE,
                "name": WEB_SEARCH_TOOL_NAME,
                "max_uses": max(1, min(int(max_web_searches), 5)),
            }
            if timezone and timezone.strip():
                web_tool["user_location"] = {
                    "type": "approximate",
                    "timezone": timezone.strip(),
                }
            tools.append(web_tool)

        # Apply Anthropic prompt caching breakpoint on the final tool definition
        if tools:
            tools[-1] = {**tools[-1], "cache_control": {"type": "ephemeral"}}
        return tools
