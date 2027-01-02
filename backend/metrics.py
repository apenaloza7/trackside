from __future__ import annotations

import re
from typing import Any


def format_race_time(seconds: Any) -> str | None:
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


def _clean_phrase(raw: Any) -> str | None:
    if raw is None or isinstance(raw, bool):
        return None
    text = str(raw).strip()
    if not text:
        return None
    # Strip trailing numeric enum suffixes Garmin sometimes appends (e.g. PRODUCTIVE_4)
    text = re.sub(r"_\d+$", "", text)
    text = text.replace("_", " ").strip()
    return text or None


def parse_race_predictions(payload: Any) -> dict[str, str] | None:
    """Parse Garmin race predictions into a structured dict of distance -> formatted time."""
    if not isinstance(payload, dict):
        return None
    source = payload
    for key in ("racePredictions", "predictions", "data"):
        if isinstance(payload.get(key), dict):
            source = payload[key]
            break

    pairs: list[tuple[str, tuple[str, ...]]] = [
        ("5K", ("5K", "5k", "time5K", "time_5k", "fiveK", "raceTime5K")),
        ("10K", ("10K", "10k", "time10K", "time_10k", "tenK", "raceTime10K")),
        (
            "HM",
            ("half_marathon", "halfMarathon", "timeHalfMarathon", "time_half_marathon", "HM"),
        ),
        ("M", ("marathon", "timeMarathon", "time_marathon", "M")),
    ]
    out: dict[str, str] = {}
    for label, keys in pairs:
        val: Any = None
        for k in keys:
            if source.get(k) is not None:
                val = source[k]
                break
        if isinstance(val, dict):
            val = val.get("time") or val.get("time_seconds") or val.get("seconds")
        if isinstance(val, str) and ":" in val:
            cleaned = val.strip()
            if cleaned:
                out[label] = cleaned
        else:
            fmt = format_race_time(val)
            if fmt:
                out[label] = fmt

    return out or None


def parse_training_status(payload: Any) -> dict[str, Any] | None:
    """Parse Garmin training status & VO2 max into structured telemetry fields."""
    if not isinstance(payload, dict):
        return None

    vo2_raw: Any = (
        payload.get("vo2_max_precise")
        or payload.get("vo2MaxPreciseValue")
        or payload.get("vo2_max")
        or payload.get("vo2Max")
        or payload.get("vo2MaxValue")
    )
    if vo2_raw is None:
        most_recent_vo2 = payload.get("mostRecentVO2Max")
        if isinstance(most_recent_vo2, dict):
            generic = most_recent_vo2.get("generic")
            if isinstance(generic, dict):
                vo2_raw = generic.get("vo2MaxPreciseValue") or generic.get("vo2MaxValue")
            if vo2_raw is None:
                vo2_raw = most_recent_vo2.get("vo2MaxValue") or most_recent_vo2.get("vo2_max")

    vo2_max: float | None = None
    if vo2_raw is not None and not isinstance(vo2_raw, bool):
        try:
            vo2_max = round(float(vo2_raw), 1)
        except (TypeError, ValueError):
            vo2_max = None

    status_phrase: Any = payload.get("training_status_feedback") or payload.get(
        "trainingStatusFeedbackPhrase"
    )
    load_focus: Any = payload.get("training_balance_feedback") or payload.get(
        "trainingBalanceFeedbackPhrase"
    )
    acute_raw: Any = payload.get("acute_load") or payload.get("dailyTrainingLoadAcute")
    chronic_raw: Any = payload.get("chronic_load") or payload.get("dailyTrainingLoadChronic")
    ratio_raw: Any = payload.get("load_ratio")
    acwr_raw: Any = payload.get("acwr_status")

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
                    if acute_raw is None:
                        acute_raw = acute_dto.get("dailyTrainingLoadAcute")
                    if chronic_raw is None:
                        chronic_raw = acute_dto.get("dailyTrainingLoadChronic")
                    if ratio_raw is None:
                        ratio_raw = acute_dto.get("dailyAcuteChronicWorkloadRatio")
                    if acwr_raw is None:
                        acwr_raw = acute_dto.get("acwrStatus")

    if status_phrase is None:
        fallback_status = (
            payload.get("training_status")
            or payload.get("trainingStatus")
            or payload.get("status")
        )
        if isinstance(fallback_status, str) and fallback_status.strip():
            status_phrase = fallback_status

    if not load_focus:
        load_obj = payload.get("mostRecentTrainingLoadBalance")
        if isinstance(load_obj, dict):
            metrics_map = load_obj.get("metricsTrainingLoadBalanceDTOMap")
            if isinstance(metrics_map, dict) and metrics_map:
                first_lb = next((v for v in metrics_map.values() if isinstance(v, dict)), None)
                if isinstance(first_lb, dict):
                    load_focus = first_lb.get("trainingBalanceFeedbackPhrase")

    def _to_int(val: Any) -> int | None:
        if val is None or isinstance(val, bool):
            return None
        try:
            return int(round(float(val)))
        except (TypeError, ValueError):
            return None

    def _to_float(val: Any) -> float | None:
        if val is None or isinstance(val, bool):
            return None
        try:
            return round(float(val), 2)
        except (TypeError, ValueError):
            return None

    acute_load = _to_int(acute_raw)
    chronic_load = _to_int(chronic_raw)
    load_ratio = _to_float(ratio_raw)
    if load_ratio is None and acute_load is not None and chronic_load and chronic_load > 0:
        load_ratio = round(acute_load / chronic_load, 2)

    status_clean = _clean_phrase(status_phrase)
    load_focus_clean = _clean_phrase(load_focus)
    acwr_clean = _clean_phrase(acwr_raw)

    if (
        vo2_max is None
        and status_clean is None
        and load_focus_clean is None
        and (acute_load is None or chronic_load is None)
    ):
        return None

    return {
        "vo2_max": vo2_max,
        "status": status_clean,
        "load_focus": load_focus_clean,
        "acute_load": acute_load,
        "chronic_load": chronic_load,
        "load_ratio": load_ratio,
        "acwr_status": acwr_clean,
    }


def format_race_predictions_line(payload: Any) -> str | None:
    parsed = parse_race_predictions(payload)
    if not parsed:
        return None
    parts = [f"{label} {time_str}" for label, time_str in parsed.items()]
    return "Race predictions: " + ", ".join(parts)


def format_training_status_line(payload: Any) -> str | None:
    parsed = parse_training_status(payload)
    if not parsed:
        return None
    parts: list[str] = []
    if parsed["vo2_max"] is not None:
        parts.append(f"VO2 max {parsed['vo2_max']:.1f}")
    if parsed["status"]:
        parts.append(f"Status: {parsed['status']}")
    if parsed["load_focus"]:
        parts.append(f"Load focus: {parsed['load_focus']}")
    if parsed["acute_load"] is not None and parsed["chronic_load"] is not None:
        load_str = f"Load {parsed['acute_load']}/{parsed['chronic_load']}"
        extra_bits: list[str] = []
        if parsed["load_ratio"] is not None:
            extra_bits.append(f"ratio {parsed['load_ratio']:.2f}")
        if parsed["acwr_status"]:
            extra_bits.append(parsed["acwr_status"])
        if extra_bits:
            load_str += f" ({', '.join(extra_bits)})"
        else:
            load_str += " (acute/chronic)"
        parts.append(load_str)
    return " · ".join(parts) if parts else None
