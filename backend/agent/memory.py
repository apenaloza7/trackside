from __future__ import annotations

import asyncio
import os
import re
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from backend.activities import is_running_sport
from backend.config import Settings
from backend.db import Database

MAX_MEMORY_CHARS = 6000
_METERS_PER_MILE = 1609.344
_FEET_PER_METER = 3.28084

MEMORY_SECTIONS: tuple[tuple[str, str], ...] = (
    ("goals", "Goals & Race Calendar"),
    ("paces", "Training Paces & Zones"),
    ("schedule", "Schedule & Preferences"),
    ("body", "Body, Niggles & Gear"),
    ("notes", "Coaching Notes & Active Block"),
)

DEFAULT_MEMORY_TEMPLATE = (
    "# Athlete & Coach Memory\n\n"
    + "\n\n".join(f"## {title}\n" for _, title in MEMORY_SECTIONS)
    + "\n"
)

_SECTION_HEADING_RE = re.compile(r"^##\s+(.+?)\s*$", re.MULTILINE)


def resolve_section_title(section_ref: str) -> str:
    """Resolve a section key (e.g. 'goals') or heading title into canonical title."""
    raw = section_ref.strip()
    if not raw:
        raise ValueError("Section name cannot be empty.")
    low = raw.lower()
    for key, title in MEMORY_SECTIONS:
        if low == key or low == title.lower():
            return title
    for key, title in MEMORY_SECTIONS:
        if low in title.lower() or key in low:
            return title
    # Allow explicit custom section titles cleanly trimmed
    return raw[:60]


def has_meaningful_memory(markdown: str) -> bool:
    """Return True if the memory file contains any non-heading user/coach notes."""
    for line in markdown.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        if stripped.startswith("#"):
            continue
        if stripped.startswith("<!--") and stripped.endswith("-->"):
            continue
        return True
    return False


def _replace_or_append_section(markdown: str, section_title: str, new_body: str) -> str:
    """Replace only the body of `## <section_title>` while preserving all other sections."""
    base = markdown.strip()
    if not base:
        base = DEFAULT_MEMORY_TEMPLATE.strip()

    clean_body = new_body.strip()
    matches = list(_SECTION_HEADING_RE.finditer(base))

    target_idx: int | None = None
    for idx, match in enumerate(matches):
        if match.group(1).strip().lower() == section_title.lower():
            target_idx = idx
            break

    if target_idx is not None:
        m = matches[target_idx]
        heading_end = m.end()
        section_end = matches[target_idx + 1].start() if target_idx + 1 < len(matches) else len(base)
        before = base[:heading_end].rstrip()
        after = base[section_end:].lstrip("\n")
        if clean_body:
            rebuilt = f"{before}\n{clean_body}"
        else:
            rebuilt = before
        if after:
            rebuilt = f"{rebuilt}\n\n{after}"
        return rebuilt.rstrip() + "\n"

    # Append new section cleanly at the end
    suffix = f"\n\n## {section_title}\n{clean_body}\n" if clean_body else f"\n\n## {section_title}\n"
    return base.rstrip() + suffix


def _estimate_tokens(text: str) -> int:
    if not text:
        return 0
    return max(1, round(len(text) / 4))


class CoachMemoryStore:
    """Atomic, lock-guarded file store for data/coach_memory.md with SQLite revision history."""

    def __init__(self, path: Path, db: Database) -> None:
        self.path = path
        self.db = db
        self._lock = asyncio.Lock()

    def ensure_initialized(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        if not self.path.exists():
            self._write_atomic(DEFAULT_MEMORY_TEMPLATE)

    def _write_atomic(self, content: str) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = self.path.with_suffix(self.path.suffix + ".tmp")
        tmp_path.write_text(content, encoding="utf-8")
        os.replace(tmp_path, self.path)

    def read_text(self) -> str:
        self.ensure_initialized()
        try:
            return self.path.read_text(encoding="utf-8")
        except OSError:
            return DEFAULT_MEMORY_TEMPLATE

    def updated_at_iso(self) -> str | None:
        try:
            if not self.path.exists():
                return None
            mtime = self.path.stat().st_mtime
            return datetime.fromtimestamp(mtime).astimezone().isoformat()
        except OSError:
            return None

    async def save_full(
        self,
        content: str,
        *,
        source: str = "user",
        reason: str = "Manual edit",
    ) -> dict[str, Any]:
        normalized = content.replace("\r\n", "\n").rstrip() + "\n"
        if len(normalized) > MAX_MEMORY_CHARS:
            raise ValueError(
                f"Coach memory exceeds {MAX_MEMORY_CHARS:,} character limit "
                f"({len(normalized):,} chars). Prune older notes first."
            )

        async with self._lock:
            before = self.read_text()
            if before == normalized:
                return {
                    "changed": False,
                    "content": normalized,
                    "char_count": len(normalized),
                    "estimated_tokens": _estimate_tokens(normalized),
                    "updated_at": self.updated_at_iso(),
                }

            existing_revs = await self.db.list_coach_memory_revisions(limit=1)
            if not existing_revs:
                await self.db.add_coach_memory_revision(
                    before,
                    source="initial",
                    section=None,
                    reason="Baseline before first edit",
                )

            self._write_atomic(normalized)
            rev = await self.db.add_coach_memory_revision(
                normalized,
                source=source,
                section=None,
                reason=reason,
            )
            return {
                "changed": True,
                "content": normalized,
                "char_count": len(normalized),
                "estimated_tokens": _estimate_tokens(normalized),
                "updated_at": self.updated_at_iso(),
                "revision": rev,
            }

    async def update_section(
        self,
        section: str,
        content: str,
        *,
        reason: str = "",
        source: str = "coach",
    ) -> dict[str, Any]:
        canonical_title = resolve_section_title(section)
        async with self._lock:
            before = self.read_text()
            updated = _replace_or_append_section(before, canonical_title, content)
            if len(updated) > MAX_MEMORY_CHARS:
                raise ValueError(
                    f"Updating '{canonical_title}' would exceed {MAX_MEMORY_CHARS:,} chars "
                    f"({len(updated):,} chars). Keep section notes concise and overwrite stale lines."
                )

            if before == updated:
                return {
                    "changed": False,
                    "section": canonical_title,
                    "content": updated,
                    "char_count": len(updated),
                    "estimated_tokens": _estimate_tokens(updated),
                    "updated_at": self.updated_at_iso(),
                }

            existing_revs = await self.db.list_coach_memory_revisions(limit=1)
            if not existing_revs:
                await self.db.add_coach_memory_revision(
                    before,
                    source="initial",
                    section=None,
                    reason="Baseline before first edit",
                )

            self._write_atomic(updated)
            rev = await self.db.add_coach_memory_revision(
                updated,
                source=source,
                section=canonical_title,
                reason=reason or f"Updated {canonical_title}",
            )
            return {
                "changed": True,
                "section": canonical_title,
                "content": updated,
                "char_count": len(updated),
                "estimated_tokens": _estimate_tokens(updated),
                "updated_at": self.updated_at_iso(),
                "revision": rev,
            }

    async def revert_to_revision(self, revision_id: int) -> dict[str, Any]:
        target = await self.db.get_coach_memory_revision(revision_id)
        if target is None:
            raise KeyError(f"Revision #{revision_id} not found.")
        return await self.save_full(
            target["content"],
            source="revert",
            reason=f"Reverted to revision #{revision_id}",
        )


# --- Deterministic Running Digest Builder ---


def _safe_tz(tz_name: str) -> Any:
    try:
        return ZoneInfo(tz_name)
    except (ZoneInfoNotFoundError, KeyError, ValueError):
        return ZoneInfo("UTC")


def _fmt_duration(seconds: float | None) -> str:
    if not seconds or seconds <= 0:
        return "0m"
    total = int(round(seconds))
    hrs, rem = divmod(total, 3600)
    mins, secs = divmod(rem, 60)
    if hrs > 0:
        return f"{hrs}h{mins:02d}m"
    return f"{mins}:{secs:02d}"


def _fmt_pace_mi(distance_m: float | None, duration_s: float | None) -> str | None:
    if not distance_m or distance_m < 100 or not duration_s or duration_s <= 0:
        return None
    sec_per_mi = duration_s / (distance_m / _METERS_PER_MILE)
    if sec_per_mi < 180 or sec_per_mi > 1800:
        return None
    mins, secs = divmod(int(round(sec_per_mi)), 60)
    return f"{mins}:{secs:02d}/mi"


def _fmt_race_time(seconds: Any) -> str | None:
    try:
        total = int(round(float(seconds)))
    except (TypeError, ValueError):
        return None
    if total <= 0 or total > 86400:
        return None
    hrs, rem = divmod(total, 3600)
    mins, secs = divmod(rem, 60)
    if hrs > 0:
        return f"{hrs}:{mins:02d}:{secs:02d}"
    return f"{mins}:{secs:02d}"


def _avg(vals: list[float]) -> float | None:
    return (sum(vals) / len(vals)) if vals else None


def _short_sport_tag(sport_type: str) -> str:
    low = (sport_type or "").lower()
    if is_running_sport(low):
        if "track" in low:
            return "track"
        if "treadmill" in low:
            return "treadmill"
        if "trail" in low:
            return "trail"
        return "road"
    return low.replace("_", " ")


def _format_race_predictions_line(payload: Any) -> str | None:
    if not isinstance(payload, dict):
        return None
    # Support flat or nested Garmin race prediction shapes (including curated garmin_mcp dicts)
    source = payload
    for key in ("racePredictions", "predictions", "data"):
        if isinstance(payload.get(key), dict):
            source = payload[key]
            break

    pairs: list[tuple[str, tuple[str, ...]]] = [
        ("5K", ("5K", "5k", "time5K", "time_5k", "fiveK", "raceTime5K")),
        ("10K", ("10K", "10k", "time10K", "time_10k", "tenK", "raceTime10K")),
        ("HM", ("half_marathon", "halfMarathon", "timeHalfMarathon", "time_half_marathon", "HM")),
        ("M", ("marathon", "timeMarathon", "time_marathon", "M")),
    ]
    found: list[str] = []
    for label, keys in pairs:
        val: Any = None
        for k in keys:
            if source.get(k) is not None:
                val = source[k]
                break
        if isinstance(val, dict):
            val = val.get("time") or val.get("time_seconds") or val.get("seconds")
        if isinstance(val, str) and ":" in val:
            found.append(f"{label} {val.strip()}")
        else:
            fmt = _fmt_race_time(val)
            if fmt:
                found.append(f"{label} {fmt}")

    if not found:
        return None
    return "Race predictions: " + ", ".join(found)


def _format_training_status_line(payload: Any) -> str | None:
    if not isinstance(payload, dict):
        return None

    parts: list[str] = []

    # VO2 Max (prefer precise value when present across curated garmin_mcp & raw DTO shapes)
    vo2: Any = (
        payload.get("vo2_max_precise")
        or payload.get("vo2MaxPreciseValue")
        or payload.get("vo2_max")
        or payload.get("vo2Max")
        or payload.get("vo2MaxValue")
    )
    if vo2 is None:
        most_recent_vo2 = payload.get("mostRecentVO2Max")
        if isinstance(most_recent_vo2, dict):
            generic = most_recent_vo2.get("generic")
            if isinstance(generic, dict):
                vo2 = generic.get("vo2MaxPreciseValue") or generic.get("vo2MaxValue")
            if vo2 is None:
                vo2 = most_recent_vo2.get("vo2MaxValue") or most_recent_vo2.get("vo2_max")
    if vo2 is not None:
        try:
            parts.append(f"VO2 max {float(vo2):.1f}")
        except (TypeError, ValueError):
            parts.append(f"VO2 max {vo2}")

    # Training status phrase & acute/chronic load
    status_phrase: Any = payload.get("training_status_feedback") or payload.get("trainingStatusFeedbackPhrase")
    load_focus: Any = payload.get("training_balance_feedback") or payload.get("trainingBalanceFeedbackPhrase")
    acute_load: Any = payload.get("acute_load") or payload.get("dailyTrainingLoadAcute")
    chronic_load: Any = payload.get("chronic_load") or payload.get("dailyTrainingLoadChronic")
    load_ratio: Any = payload.get("load_ratio")
    acwr_status: Any = payload.get("acwr_status")

    status_obj = payload.get("mostRecentTrainingStatus")
    if isinstance(status_obj, dict):
        latest_map = status_obj.get("latestTrainingStatusData")
        if isinstance(latest_map, dict) and latest_map:
            first_entry = next((v for v in latest_map.values() if isinstance(v, dict)), None)
            if isinstance(first_entry, dict):
                status_phrase = status_phrase or (
                    first_entry.get("trainingStatusFeedbackPhrase")
                    or first_entry.get("trainingStatus")
                )
                acute_dto = first_entry.get("acuteTrainingLoadDTO")
                if isinstance(acute_dto, dict):
                    acute_load = acute_load if acute_load is not None else acute_dto.get("dailyTrainingLoadAcute")
                    chronic_load = chronic_load if chronic_load is not None else acute_dto.get("dailyTrainingLoadChronic")

    if status_phrase is None:
        fallback_status = (
            payload.get("training_status")
            or payload.get("trainingStatus")
            or payload.get("status")
        )
        # Avoid printing bare integer enum codes if no readable phrase exists
        if isinstance(fallback_status, str) and fallback_status.strip():
            status_phrase = fallback_status

    if status_phrase:
        clean_phrase = str(status_phrase).replace("_", " ").strip()
        parts.append(f"Status: {clean_phrase}")

    if not load_focus:
        load_obj = payload.get("mostRecentTrainingLoadBalance")
        if isinstance(load_obj, dict):
            metrics_map = load_obj.get("metricsTrainingLoadBalanceDTOMap")
            if isinstance(metrics_map, dict) and metrics_map:
                first_lb = next((v for v in metrics_map.values() if isinstance(v, dict)), None)
                if isinstance(first_lb, dict):
                    load_focus = first_lb.get("trainingBalanceFeedbackPhrase")
    if load_focus:
        parts.append(f"Load focus: {str(load_focus).replace('_', ' ').strip()}")

    if acute_load is not None and chronic_load is not None:
        try:
            load_str = f"Load {int(round(float(acute_load)))}/{int(round(float(chronic_load)))}"
            extra_bits: list[str] = []
            if load_ratio is not None:
                extra_bits.append(f"ratio {float(load_ratio):.2f}")
            if acwr_status:
                extra_bits.append(str(acwr_status).replace("_", " ").strip())
            if extra_bits:
                load_str += f" ({', '.join(extra_bits)})"
            else:
                load_str += " (acute/chronic)"
            parts.append(load_str)
        except (TypeError, ValueError):
            pass

    return " · ".join(parts) if parts else None


async def build_training_digest(db: Database, settings: Settings) -> dict[str, Any]:
    """Build a compact, deterministic Markdown running digest from local SQLite data."""
    tz = _safe_tz(settings.tz)
    today = datetime.now(tz).date()
    start_act_date = (today - timedelta(days=63)).isoformat()
    start_health_date = (today - timedelta(days=30)).isoformat()

    activities = await db.list_activities_since(start_act_date, limit=300)
    health_days = await db.list_daily_health_since(start_health_date, limit=60)
    workouts = await db.list_workouts(limit=25)
    athlete_metrics = await db.list_athlete_metrics()
    latest_sync = await db.latest_sync_run()

    runs = [a for a in activities if is_running_sport(a.get("sport_type"))]
    cross = [a for a in activities if not is_running_sport(a.get("sport_type"))]

    lines: list[str] = ["## Running Digest (Auto-Computed from Local Garmin SQLite)"]

    # Compute available date span
    act_dates: list[date] = []
    for a in activities:
        try:
            act_dates.append(date.fromisoformat(str(a["date"])[:10]))
        except ValueError:
            pass
    earliest_act = min(act_dates) if act_dates else None
    span_days = (today - earliest_act).days + 1 if earliest_act else 0

    # --- 1. Weekly Running Volume (Mon-Sun) ---
    if runs:
        current_monday = today - timedelta(days=today.weekday())
        earliest_run_date = min(
            date.fromisoformat(str(r["date"])[:10])
            for r in runs
            if len(str(r.get("date", ""))) >= 10
        )
        earliest_monday = earliest_run_date - timedelta(days=earliest_run_date.weekday())

        # Show up to 8 weeks back, bounded by available history so we don't print empty un-synced weeks
        week_starts: list[date] = []
        cursor = current_monday
        while len(week_starts) < 8 and cursor >= earliest_monday:
            week_starts.append(cursor)
            cursor -= timedelta(days=7)

        buckets: dict[date, dict[str, Any]] = {
            ws: {
                "dist_m": 0.0,
                "dur_s": 0.0,
                "count": 0,
                "longest_m": 0.0,
                "elev_m": 0.0,
                "hr_weighted": 0.0,
                "hr_dur": 0.0,
            }
            for ws in week_starts
        }

        dist_7d_m = 0.0
        runs_7d = 0
        dist_28d_m = 0.0
        runs_28d = 0
        cutoff_7d = today - timedelta(days=6)
        cutoff_28d = today - timedelta(days=27)

        for r in runs:
            try:
                rdate = date.fromisoformat(str(r["date"])[:10])
            except ValueError:
                continue
            d_m = float(r.get("distance_m") or 0.0)
            dur_s = float(r.get("duration_s") or 0.0)
            elev_m = float(r.get("elevation_m") or 0.0)
            avg_hr = r.get("avg_hr")

            if rdate >= cutoff_7d:
                dist_7d_m += d_m
                runs_7d += 1
            if rdate >= cutoff_28d:
                dist_28d_m += d_m
                runs_28d += 1

            ws = rdate - timedelta(days=rdate.weekday())
            b = buckets.get(ws)
            if b is not None:
                b["dist_m"] += d_m
                b["dur_s"] += dur_s
                b["count"] += 1
                if d_m > b["longest_m"]:
                    b["longest_m"] = d_m
                b["elev_m"] += elev_m
                if avg_hr and dur_s > 0:
                    b["hr_weighted"] += float(avg_hr) * dur_s
                    b["hr_dur"] += dur_s

        lines.append(
            f"\n### Weekly Running Volume (local history: {earliest_run_date.isoformat()} to {today.isoformat()})"
        )
        mi_7d = dist_7d_m / _METERS_PER_MILE
        if span_days >= 21:
            avg_wk_28d = (dist_28d_m / _METERS_PER_MILE) / 4.0
            ratio_str = f" | 7d:28d ratio {mi_7d / avg_wk_28d:.2f}" if avg_wk_28d > 0.5 else ""
            lines.append(
                f"- Rolling load: 7d = {mi_7d:.1f} mi ({runs_7d} runs) | "
                f"28d avg = {avg_wk_28d:.1f} mi/wk ({runs_28d} runs){ratio_str}"
            )
        else:
            lines.append(
                f"- Rolling load: last 7d = {mi_7d:.1f} mi ({runs_7d} runs) "
                f"| total in {span_days}d local window = {dist_28d_m / _METERS_PER_MILE:.1f} mi ({runs_28d} runs)"
            )

        for ws in week_starts:
            b = buckets[ws]
            mi = b["dist_m"] / _METERS_PER_MILE
            long_mi = b["longest_m"] / _METERS_PER_MILE
            tag = " (WTD)" if ws == current_monday else ""
            hr_part = (
                f", avg HR {round(b['hr_weighted'] / b['hr_dur'])}"
                if b["hr_dur"] > 0
                else ""
            )
            elev_ft = int(round(b["elev_m"] * _FEET_PER_METER))
            elev_part = f", +{elev_ft} ft" if elev_ft > 0 else ""
            lines.append(
                f"- Wk {ws.isoformat()}{tag}: {mi:.1f} mi ({b['count']} runs, "
                f"{_fmt_duration(b['dur_s'])}, long {long_mi:.1f} mi{hr_part}{elev_part})"
            )

        # --- 2. Recent Runs (last 10) ---
        lines.append("\n### Recent Runs (last 10)")
        for r in runs[:10]:
            rdate = str(r["date"])[:10]
            mi = float(r.get("distance_m") or 0.0) / _METERS_PER_MILE
            dur_s = float(r.get("duration_s") or 0.0)
            pace = _fmt_pace_mi(r.get("distance_m"), dur_s) or "—"
            tag = _short_sport_tag(str(r.get("sport_type", "")))
            type_label = f" [{tag}]" if tag != "road" else ""
            hr_bits: list[str] = []
            if r.get("avg_hr"):
                hr_bits.append(f"HR {r['avg_hr']}")
            if r.get("max_hr"):
                hr_bits.append(f"max {r['max_hr']}")
            hr_str = f" | {'/'.join(hr_bits)}" if hr_bits else ""
            lines.append(
                f"- {rdate} | {r['name']}{type_label} | {mi:.2f} mi in {_fmt_duration(dur_s)} "
                f"({pace}){hr_str} [id:{r['activity_id']}]"
            )
    else:
        lines.append("\n- No running activities synced in local SQLite yet.")

    # Cross-training summary (last 14d)
    recent_cross = [
        a for a in cross if str(a.get("date", ""))[:10] >= (today - timedelta(days=13)).isoformat()
    ]
    if recent_cross:
        by_sport: dict[str, int] = {}
        for a in recent_cross:
            s = _short_sport_tag(str(a.get("sport_type", "other")))
            by_sport[s] = by_sport.get(s, 0) + 1
        cross_str = ", ".join(f"{cnt} {sp}" for sp, cnt in sorted(by_sport.items()))
        lines.append(f"\n### Other Activities (14d)\n- {cross_str}")

    # --- 3. Cached Garmin Fitness & Race Predictions ---
    metric_lines: list[str] = []
    if "training_status" in athlete_metrics:
        ts_line = _format_training_status_line(athlete_metrics["training_status"]["payload"])
        if ts_line:
            metric_lines.append(f"- {ts_line}")
    if "race_predictions" in athlete_metrics:
        rp_line = _format_race_predictions_line(athlete_metrics["race_predictions"]["payload"])
        if rp_line:
            metric_lines.append(f"- {rp_line}")
    if metric_lines:
        lines.append("\n### Garmin Fitness & Predictions")
        lines.extend(metric_lines)

    # --- 4. Recovery & Health Baselines ---
    if health_days:
        lines.append("\n### Recovery & Health Baselines")
        cutoff_7d_str = (today - timedelta(days=6)).isoformat()
        h_7d = [h for h in health_days if str(h["date"]) >= cutoff_7d_str]
        h_28d = health_days

        def _metric_summary(label: str, key: str, unit: str = "", scale: float = 1.0, decimals: int = 0) -> str | None:
            v7 = [float(h[key]) * scale for h in h_7d if h.get(key) is not None]
            v28 = [float(h[key]) * scale for h in h_28d if h.get(key) is not None]
            a7 = _avg(v7)
            a28 = _avg(v28)
            if a7 is None and a28 is None:
                return None
            fmt = f".{decimals}f"
            if a7 is not None and a28 is not None and len(v28) > len(v7) + 2:
                return f"{label} {a7:{fmt}}{unit} (28d {a28:{fmt}}{unit})"
            val = a7 if a7 is not None else a28
            return f"{label} {val:{fmt}}{unit}"

        baseline_bits = [
            b
            for b in (
                _metric_summary("HRV", "hrv", " ms", 1.0, 0),
                _metric_summary("RHR", "resting_hr", " bpm", 1.0, 0),
                _metric_summary("Sleep", "sleep_seconds", "h", 1.0 / 3600.0, 1),
                _metric_summary("SleepScore", "sleep_score", "", 1.0, 0),
                _metric_summary("Readiness", "readiness_score", "", 1.0, 0),
            )
            if b is not None
        ]
        if baseline_bits:
            lines.append("- 7d avg: " + " | ".join(baseline_bits))

        for h in health_days[:3]:
            bits: list[str] = []
            if h.get("readiness_score") is not None:
                bits.append(f"readiness {h['readiness_score']}")
            if h.get("sleep_seconds"):
                hrs = round(float(h["sleep_seconds"]) / 3600.0, 1)
                sc = f" ({h['sleep_score']})" if h.get("sleep_score") is not None else ""
                bits.append(f"sleep {hrs}h{sc}")
            if h.get("hrv") is not None:
                st = f" {h['hrv_status']}" if h.get("hrv_status") else ""
                bits.append(f"HRV {int(round(float(h['hrv'])))} ms{st}")
            if h.get("resting_hr") is not None:
                bits.append(f"RHR {h['resting_hr']}")
            if h.get("body_battery") is not None:
                bits.append(f"BB {h['body_battery']}")
            if bits:
                lines.append(f"- {h['date']}: " + ", ".join(bits))

    # --- 5. Active Drafts & Upcoming Scheduled Workouts ---
    today_iso = today.isoformat()
    relevant_workouts = [
        w
        for w in workouts
        if w.get("status") == "draft"
        or (
            w.get("status") == "pushed"
            and w.get("scheduled_date")
            and str(w["scheduled_date"])[:10] >= today_iso
        )
    ]
    if relevant_workouts:
        lines.append("\n### Pending & Upcoming Workouts")
        for w in relevant_workouts[:6]:
            sched = f" ({w['scheduled_date']})" if w.get("scheduled_date") else ""
            lines.append(f"- [{w['status']}] {w['name']}{sched}: {w.get('description') or w['tool_name']}")

    markdown = "\n".join(lines).strip()
    return {
        "markdown": markdown,
        "char_count": len(markdown),
        "estimated_tokens": _estimate_tokens(markdown),
        "activity_count": len(activities),
        "run_count": len(runs),
        "health_days": len(health_days),
        "span_days": span_days,
        "earliest_activity_date": earliest_act.isoformat() if earliest_act else None,
        "has_race_predictions": "race_predictions" in athlete_metrics,
        "has_training_status": "training_status" in athlete_metrics,
        "last_sync": latest_sync["ran_at"] if latest_sync else None,
    }
