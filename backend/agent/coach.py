from __future__ import annotations

import json
import logging
from datetime import datetime
from typing import Any, AsyncGenerator
from zoneinfo import ZoneInfo

import anthropic

from backend.agent.memory import (
    CoachMemoryStore,
    MAX_MEMORY_CHARS,
    build_training_digest,
    has_meaningful_memory,
)
from backend.agent.router import ModelMode, choose_model
from backend.agent.tool_registry import (
    SEARCH_TOOL_NAME,
    UPDATE_MEMORY_TOOL_NAME,
    WEB_SEARCH_TOOL_NAME,
    ToolRegistry,
)
from backend.agent.write_gate import intercept_write_tool, is_write_tool
from backend.config import Settings
from backend.db import Database
from backend.mcp_client import GarminMCPClient

logger = logging.getLogger(__name__)

MAX_TOOL_ROUNDS = 6

# Static coaching instructions stay 100% invariant across turns so Anthropic
# Prompt Caching hits on turns 2+ (90% off cached input tokens).
STATIC_SYSTEM_PROMPT = (
    "You are Trackside Coach inside Trackside, a personal Garmin training assistant running on the user's self-hosted server.\n\n"
    "Operating rules:\n"
    "- Be direct, concise, and practical. Use real numbers (pace, distance, HR, sleep, HRV, readiness) from Garmin data.\n"
    "- Use the cached Coach Memory and Running Digest below first for recent runs, weekly mileage trends, health baselines, goals, paces, and upcoming drafts — only call Garmin MCP read tools when you need deeper lap splits, older history beyond the local window, or live intraday metrics.\n"
    "- Persistent Coach Memory: when the user shares durable coaching context (race goals/dates, target training paces, schedule or unit preferences, recurring niggles/injuries, shoe notes, or training block decisions), call `update_coach_memory` to save it cleanly into the matching section. Keep sections tight by replacing stale bullets rather than appending forever, and never copy raw daily stats or mileage already computed in the Running Digest.\n"
    "- If you need a specialized Garmin tool not currently listed (gear, shoes, hydration, badges, weight, race predictions, strength, etc.), call `search_garmin_tools` first to unlock it from the 150+ tool catalog.\n"
    "- When designing a workout to send to the watch, call the appropriate Garmin workout creation/scheduling tool. The system automatically saves it as a draft for the user's one-tap approval before pushing to Garmin Connect — never claim it is already on the watch until the user approves it.\n"
    "- Workout effort targets: default running (and other pace-based) workout efforts to **pace** instead of heart rate, unless the user explicitly asks for HR targets or HR is genuinely necessary (e.g. heat/humidity or hilly terrain where pace is misleading, aerobic base/cardiac-drift control, fatigue/illness/return-to-run recovery caps where holding a pace risks overreaching, or walking/cross-training). Whenever you choose HR targets because you deem them necessary rather than explicitly requested, briefly tell the user why HR is the better choice for that workout.\n"
    "- Building pace-targeted workouts: `create_run_workout` and `create_run_interval_workout` only support HR targets — reserve them for HR-targeted runs. For pace-targeted running workouts, call `upload_workout` with Garmin's `workout_data` DTO JSON using `\"targetType\": {\"workoutTargetTypeId\": 6, \"workoutTargetTypeKey\": \"pace.zone\"}` and step-level speeds in m/s (`targetValueOne` = slower speed m/s, `targetValueTwo` = faster speed m/s; `m/s = 1609.344 / sec_per_mile` or `1000 / sec_per_km`). Number `stepOrder` depth-first from 1 across the whole workout; for `RepeatGroupDTO`, include `stepType` id 6 (`\"repeat\"`), `numberOfIterations`, `endCondition` id 7 (`\"iterations\"`), and matching `endConditionValue`. Base pace targets on recent Garmin runs or race predictions when available, and keep warmup/cooldown/recovery steps open (`no.target`) or at an easy pace range.\n"
    "- Web search: when the `web_search` tool is enabled for a turn, use it for up-to-date external information (race dates/courses, weather, running shoes/gear, nutrition, or training research) rather than guessing; still prefer Garmin data and Coach Memory for the athlete's own metrics.\n"
    "- Format paces clearly (min/mi or min/km matching the user's phrasing) and use clean Markdown (bold, short lists, compact tables when comparing splits) tailored for an iPhone screen."
)

# Anthropic server-side web search pricing: $10.00 per 1,000 successful searches.
WEB_SEARCH_COST_PER_REQUEST_USD = 0.01

# Per-million-token USD pricing: (input, cache_write_5m, cache_read, output).
# Supports current 5.5/5.6 pricing as well as legacy 4.5/4.6 model IDs.
def _resolve_pricing(model: str) -> tuple[float, float, float, float]:
    low = model.lower()
    is_gen5 = any(tag in low for tag in ("-5-", "5.5", "5.6", "5.2"))
    if "fable" in low:
        return (8.00, 10.00, 0.80, 40.00)
    if "haiku" in low:
        return (0.10, 0.125, 0.01, 0.50) if is_gen5 else (1.00, 1.25, 0.10, 5.00)
    if "opus" in low:
        return (4.00, 5.00, 0.40, 20.00) if is_gen5 else (5.00, 6.25, 0.50, 25.00)
    # Default: Sonnet family
    return (2.00, 2.50, 0.20, 10.00) if is_gen5 else (3.00, 3.75, 0.30, 15.00)


def estimate_usage_cost_usd(model: str, usage: dict[str, int]) -> float:
    inp_rate, cache_w_rate, cache_r_rate, out_rate = _resolve_pricing(model)
    token_cost = (
        usage.get("input_tokens", 0) * inp_rate
        + usage.get("cache_creation_input_tokens", 0) * cache_w_rate
        + usage.get("cache_read_input_tokens", 0) * cache_r_rate
        + usage.get("output_tokens", 0) * out_rate
    ) / 1_000_000.0
    web_search_cost = (
        usage.get("web_search_requests", 0) * WEB_SEARCH_COST_PER_REQUEST_USD
    )
    return round(token_cost + web_search_cost, 6)


def _build_cached_context_block(memory_text: str, digest_markdown: str) -> str:
    if has_meaningful_memory(memory_text):
        mem_section = memory_text.strip()
    else:
        mem_section = (
            "# Athlete & Coach Memory\n"
            "(Empty — no saved goals, paces, or notes yet. Call `update_coach_memory` "
            "when the user shares durable training context.)"
        )
    return f"{mem_section}\n\n---\n\n{digest_markdown}"


def _build_live_context_tail(settings: Settings, last_sync: str | None) -> str:
    now_local = datetime.now(ZoneInfo(settings.tz)).strftime("%Y-%m-%d %H:%M %Z")
    return (
        f"Current local date and time: {now_local}.\n"
        f"Last Garmin sync: {last_sync or 'none yet'}."
    )


def _truncate_tool_output(data: Any, max_chars: int = 8000) -> str:
    text = data if isinstance(data, str) else json.dumps(data, default=str)
    if len(text) <= max_chars:
        return text
    return text[:max_chars] + "\n...[truncated]"


def _strip_thinking_blocks(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Remove thinking blocks from prior assistant messages when the tools list changes.

    Claude 5.5/5.6 cryptographically binds thinking block signatures to the exact
    tools list they were created with; removing them avoids 400 signature mismatch
    errors after search_garmin_tools unlocks additional tools.
    """
    cleaned: list[dict[str, Any]] = []
    for msg in messages:
        content = msg.get("content")
        if msg.get("role") == "assistant" and isinstance(content, list):
            kept = [
                b
                for b in content
                if not (isinstance(b, dict) and b.get("type") in ("thinking", "redacted_thinking"))
            ]
            cleaned.append({**msg, "content": kept})
        else:
            cleaned.append(msg)
    return cleaned


def _normalize_message_history(history: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Normalize persisted chat history for Anthropic's Messages API.

    Anthropic requires the conversation to begin with a "user" message and
    strictly alternate between "user" and "assistant" roles. Windowed queries
    (e.g. limit=16 after 8 pairs + turn 9) can start on an "assistant" row,
    and failed/aborted turns can leave consecutive same-role rows.
    """
    filtered: list[dict[str, Any]] = [
        {"role": row["role"], "content": row["content"]}
        for row in history
        if row.get("role") in ("user", "assistant") and row.get("content")
    ]
    while filtered and filtered[0]["role"] != "user":
        filtered.pop(0)

    normalized: list[dict[str, Any]] = []
    for msg in filtered:
        if normalized and normalized[-1]["role"] == msg["role"]:
            normalized[-1]["content"] = f"{normalized[-1]['content']}\n\n{msg['content']}"
        else:
            normalized.append(msg)
    return normalized


def _with_history_cache_breakpoint(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Attach a cache breakpoint to the previous turn so multi-turn history reads at 90% off."""
    if len(messages) < 2:
        return messages
    cloned = [dict(m) for m in messages]
    target = cloned[-2]
    content = target.get("content")
    if isinstance(content, str):
        target["content"] = [
            {"type": "text", "text": content, "cache_control": {"type": "ephemeral"}}
        ]
    elif isinstance(content, list) and content:
        blocks = [dict(b) if isinstance(b, dict) else b for b in content]
        for idx in range(len(blocks) - 1, -1, -1):
            blk = blocks[idx]
            if isinstance(blk, dict) and blk.get("type") not in ("thinking", "redacted_thinking"):
                blk["cache_control"] = {"type": "ephemeral"}
                break
        target["content"] = blocks
    return cloned


async def stream_coach_reply(
    *,
    message: str,
    mode: ModelMode,
    session_id: str,
    web_search: bool = False,
    settings: Settings,
    db: Database,
    mcp: GarminMCPClient,
    memory_store: CoachMemoryStore | None = None,
) -> AsyncGenerator[dict[str, Any], None]:
    if not settings.has_anthropic_key:
        yield {
            "type": "error",
            "message": "ANTHROPIC_API_KEY is not set in .env yet. Add your key and restart garmin-web to enable AI Coach.",
        }
        return

    decision = choose_model(mode, message, settings)
    yield {
        "type": "meta",
        "model": decision.model,
        "tier": decision.tier,
        "mode": decision.mode_requested,
        "reason": decision.reason,
        "web_search": web_search,
    }

    await db.add_chat_message("user", message, session_id=session_id)

    await mcp.ensure_connected()
    registry = ToolRegistry(mcp.tools)
    unlocked_tools: set[str] = set()

    history = await db.list_chat_messages(session_id=session_id, limit=16)
    messages = _normalize_message_history(history)

    active_memory = memory_store or CoachMemoryStore(settings.coach_memory_path, db)
    memory_text = active_memory.read_text()
    digest = await build_training_digest(db, settings)

    # Blocks 1+2 form a single cached prefix (static rules + memory + SQLite running digest)
    # that stays invariant between syncs/edits for 90% off cached input tokens.
    # Block 3 holds only the per-minute local clock + last sync stamp (~25 tokens uncached).
    system_blocks = [
        {
            "type": "text",
            "text": STATIC_SYSTEM_PROMPT,
        },
        {
            "type": "text",
            "text": _build_cached_context_block(memory_text, digest["markdown"]),
            "cache_control": {"type": "ephemeral"},
        },
        {
            "type": "text",
            "text": _build_live_context_tail(settings, digest.get("last_sync")),
        },
    ]

    client = anthropic.AsyncAnthropic(api_key=settings.anthropic_api_key)
    accumulated_text: list[str] = []
    recorded_tools: list[dict[str, Any]] = []
    created_workout_ids: list[str] = []
    cited_sources: list[tuple[str, str]] = []
    seen_citation_urls: set[str] = set()
    total_usage: dict[str, int] = {
        "input_tokens": 0,
        "output_tokens": 0,
        "cache_creation_input_tokens": 0,
        "cache_read_input_tokens": 0,
        "web_search_requests": 0,
    }

    try:
        for round_idx in range(MAX_TOOL_ROUNDS):
            tools = registry.build_anthropic_tools(
                unlocked_tools,
                web_search=web_search,
                timezone=settings.tz,
            )
            kwargs: dict[str, Any] = {
                "model": decision.model,
                "max_tokens": 1600,
                "system": system_blocks,
                "messages": _with_history_cache_breakpoint(messages),
            }
            if tools:
                kwargs["tools"] = tools

            need_text_separator = round_idx > 0 and bool(accumulated_text)
            server_tool_queries: dict[str, str] = {}
            async with client.messages.stream(**kwargs) as stream:
                async for event in stream:
                    ev_type = getattr(event, "type", None)
                    if ev_type == "text":
                        text_chunk = getattr(event, "text", "")
                        if not text_chunk:
                            continue
                        # Insert clean paragraph break between pre-tool and post-tool text
                        if need_text_separator and accumulated_text:
                            so_far = "".join(accumulated_text)
                            if so_far.strip() and not so_far.endswith("\n\n"):
                                sep = "\n" if so_far.endswith("\n") else "\n\n"
                                accumulated_text.append(sep)
                                yield {"type": "delta", "text": sep}
                        need_text_separator = False
                        accumulated_text.append(text_chunk)
                        yield {"type": "delta", "text": text_chunk}
                    elif ev_type == "content_block_start":
                        blk = getattr(event, "content_block", None)
                        blk_type = getattr(blk, "type", None)
                        if blk_type == "server_tool_use":
                            if accumulated_text:
                                need_text_separator = True
                            st_name = str(
                                getattr(blk, "name", WEB_SEARCH_TOOL_NAME)
                                or WEB_SEARCH_TOOL_NAME
                            )
                            yield {"type": "tool_start", "name": st_name, "input": {}}
                        elif blk_type == "web_search_tool_result":
                            if accumulated_text:
                                need_text_separator = True
                    elif ev_type == "content_block_stop":
                        blk = getattr(event, "content_block", None)
                        blk_type = getattr(blk, "type", None)
                        if blk_type == "server_tool_use":
                            st_id = str(getattr(blk, "id", "") or "")
                            st_input = getattr(blk, "input", None)
                            if st_id and isinstance(st_input, dict):
                                query = str(st_input.get("query", "") or "").strip()
                                if query:
                                    server_tool_queries[st_id] = query
                        elif blk_type == "web_search_tool_result":
                            st_id = str(getattr(blk, "tool_use_id", "") or "")
                            query = server_tool_queries.get(st_id, "")
                            res_content = getattr(blk, "content", None)
                            if isinstance(res_content, list):
                                count = len(res_content)
                                count_label = (
                                    f"{count} {'result' if count == 1 else 'results'}"
                                )
                                summary = (
                                    f'"{query}" ({count_label})'
                                    if query
                                    else count_label
                                )
                            else:
                                err_code = (
                                    getattr(res_content, "error_code", None)
                                    or "failed"
                                )
                                summary = (
                                    f'"{query}" (error: {err_code})'
                                    if query
                                    else f"Error: {err_code}"
                                )
                            recorded_tools.append(
                                {
                                    "name": WEB_SEARCH_TOOL_NAME,
                                    "is_write_draft": False,
                                    "summary": summary,
                                }
                            )
                            yield {
                                "type": "tool_end",
                                "name": WEB_SEARCH_TOOL_NAME,
                                "is_write_draft": False,
                                "summary": summary,
                            }
                        elif blk_type == "text":
                            for cit in getattr(blk, "citations", None) or []:
                                if (
                                    getattr(cit, "type", None)
                                    != "web_search_result_location"
                                ):
                                    continue
                                url = str(getattr(cit, "url", "") or "").strip()
                                title = str(getattr(cit, "title", "") or "").strip()
                                if (
                                    url.startswith(("http://", "https://"))
                                    and url not in seen_citation_urls
                                ):
                                    seen_citation_urls.add(url)
                                    cited_sources.append((title or url, url))
                final_msg = await stream.get_final_message()

            usage_obj = getattr(final_msg, "usage", None)
            if usage_obj is not None:
                total_usage["input_tokens"] += int(getattr(usage_obj, "input_tokens", 0) or 0)
                total_usage["output_tokens"] += int(getattr(usage_obj, "output_tokens", 0) or 0)
                total_usage["cache_creation_input_tokens"] += int(
                    getattr(usage_obj, "cache_creation_input_tokens", 0) or 0
                )
                total_usage["cache_read_input_tokens"] += int(
                    getattr(usage_obj, "cache_read_input_tokens", 0) or 0
                )
                server_tool_use = getattr(usage_obj, "server_tool_use", None)
                if server_tool_use is not None:
                    total_usage["web_search_requests"] += int(
                        getattr(server_tool_use, "web_search_requests", 0) or 0
                    )

            tool_uses = [b for b in final_msg.content if b.type == "tool_use"]
            if not tool_uses:
                if getattr(final_msg, "stop_reason", None) == "pause_turn":
                    messages.append(
                        {
                            "role": "assistant",
                            "content": [
                                b.model_dump(exclude_none=True)
                                for b in final_msg.content
                            ],
                        }
                    )
                    continue
                break

            messages.append(
                {
                    "role": "assistant",
                    "content": [b.model_dump(exclude_none=True) for b in final_msg.content],
                }
            )

            tool_results_blocks: list[dict[str, Any]] = []
            tools_expanded = False
            for tu in tool_uses:
                tname = tu.name
                tinput = tu.input if isinstance(tu.input, dict) else {}
                yield {"type": "tool_start", "name": tname, "input": tinput}

                is_draft = False
                summary = ""

                if tname == SEARCH_TOOL_NAME:
                    matches = registry.search(
                        str(tinput.get("query", "")),
                        limit=int(tinput.get("limit", 8)),
                    )
                    before_count = len(unlocked_tools)
                    for spec in matches:
                        unlocked_tools.add(spec.name)
                    if len(unlocked_tools) > before_count:
                        tools_expanded = True
                    result_payload = {
                        "unlocked": [
                            {"name": s.name, "description": s.description[:140]}
                            for s in matches
                        ],
                        "total_catalog_size": len(mcp.tools),
                    }
                    summary = f"Unlocked {len(matches)} tools"
                    content_str = _truncate_tool_output(result_payload)
                elif tname == UPDATE_MEMORY_TOOL_NAME:
                    section_arg = str(tinput.get("section", "")).strip()
                    body_arg = str(tinput.get("content", ""))
                    reason_arg = str(tinput.get("reason", "")).strip()
                    try:
                        res = await active_memory.update_section(
                            section_arg,
                            body_arg,
                            reason=reason_arg,
                            source="coach",
                        )
                        sec_title = res["section"]
                        summary = (
                            f"Saved to {sec_title}"
                            if res.get("changed")
                            else f"No change in {sec_title}"
                        )
                        if res.get("changed"):
                            rev = res.get("revision") or {}
                            yield {
                                "type": "memory_updated",
                                "section": sec_title,
                                "reason": reason_arg or summary,
                                "revision_id": rev.get("id"),
                            }
                        content_str = json.dumps(
                            {
                                "status": "saved" if res.get("changed") else "unchanged",
                                "section": sec_title,
                                "char_count": res["char_count"],
                                "max_chars": MAX_MEMORY_CHARS,
                            }
                        )
                    except Exception as exc:
                        content_str = json.dumps({"error": str(exc)})
                        summary = f"Error: {exc}"
                elif is_write_tool(tname):
                    draft = await intercept_write_tool(db, tname, tinput)
                    is_draft = True
                    created_workout_ids.append(draft["id"])
                    summary = f"Saved draft for approval ({draft['name']})"
                    yield {"type": "workout_draft", "workout": draft}
                    content_str = json.dumps(
                        {
                            "status": "awaiting_user_approval",
                            "workout_id": draft["id"],
                            "name": draft["name"],
                            "note": "Draft saved in Trackside. The user must tap Approve & Push to Watch to send it to Garmin Connect.",
                        }
                    )
                else:
                    try:
                        res = await mcp.call_tool(tname, tinput)
                        content_str = _truncate_tool_output(res)
                        summary = "Completed"
                    except Exception as exc:
                        content_str = json.dumps({"error": str(exc)})
                        summary = f"Error: {exc}"

                recorded_tools.append(
                    {
                        "name": tname,
                        "is_write_draft": is_draft,
                        "summary": summary,
                    }
                )
                yield {
                    "type": "tool_end",
                    "name": tname,
                    "is_write_draft": is_draft,
                    "summary": summary,
                }
                tool_results_blocks.append(
                    {
                        "type": "tool_result",
                        "tool_use_id": tu.id,
                        "content": content_str,
                    }
                )

            messages.append({"role": "user", "content": tool_results_blocks})
            if tools_expanded:
                messages = _strip_thinking_blocks(messages)

        body_text = "".join(accumulated_text).strip()
        if cited_sources and body_text:
            missing_sources = [
                (title, url) for title, url in cited_sources if url not in body_text
            ]
            if missing_sources:
                source_lines = ["\n\n**Sources**"]
                for title, url in missing_sources[:8]:
                    safe_title = (
                        title.replace("[", "(")
                        .replace("]", ")")
                        .replace("\n", " ")
                        .strip()
                    )
                    source_lines.append(f"- [{safe_title}]({url})")
                sources_md = "\n".join(source_lines)
                accumulated_text.append(sources_md)
                yield {"type": "delta", "text": sources_md}

        full_reply = "".join(accumulated_text).strip() or "Done."
        cost_usd = estimate_usage_cost_usd(decision.model, total_usage)

        saved = await db.add_chat_message(
            "assistant",
            full_reply,
            session_id=session_id,
            model_used=decision.model,
            tool_calls=recorded_tools,
            workout_ids=created_workout_ids,
            cost_usd=cost_usd,
            usage=total_usage,
        )
        session_cost = await db.session_cost_usd(session_id=session_id)
        yield {"type": "done", "message": saved, "session_cost_usd": session_cost}
    except anthropic.AuthenticationError:
        yield {
            "type": "error",
            "message": "Invalid ANTHROPIC_API_KEY. Check .env and restart garmin-web.",
        }
    except Exception as exc:
        logger.exception("Coach stream error")
        yield {"type": "error", "message": f"Coach error: {exc}"}
