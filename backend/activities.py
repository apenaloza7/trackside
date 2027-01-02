from __future__ import annotations

import re

# Known Garmin Connect running typeKeys (parentTypeId = 1).
# Classification uses whole-token matching on "run" / "running" so both known
# and future Garmin running subtypes match without false positives on non-run
# words that merely contain the substring "run" (e.g., "crunch").
KNOWN_RUNNING_SPORT_TYPES: frozenset[str] = frozenset(
    {
        "run",
        "running",
        "running_v2",
        "street_running",
        "track_running",
        "trail_running",
        "treadmill_running",
        "indoor_running",
        "obstacle_run",
        "virtual_run",
        "ultra_run",
    }
)

_TOKEN_SPLIT_RE = re.compile(r"[\s_\-]+")
_RUNNING_TOKENS: frozenset[str] = frozenset({"run", "running"})

# SQLite boolean expression mirroring `is_running_sport(sport_type)`.
# Always wrapped in parentheses so callers can safely combine it with AND/OR.
RUNNING_SPORT_SQL_CLAUSE: str = (
    "(('_' || replace(replace(lower(trim(COALESCE(sport_type, ''))), '-', '_'), ' ', '_') || '_') "
    "LIKE '%\\_run\\_%' ESCAPE '\\' "
    "OR ('_' || replace(replace(lower(trim(COALESCE(sport_type, ''))), '-', '_'), ' ', '_') || '_') "
    "LIKE '%\\_running\\_%' ESCAPE '\\')"
)


def is_running_sport(sport_type: str | None) -> bool:
    """Return True iff Garmin sport_type represents a running activity."""
    if not sport_type:
        return False
    normalized = str(sport_type).strip().lower()
    if not normalized:
        return False
    if normalized in KNOWN_RUNNING_SPORT_TYPES:
        return True
    tokens = _TOKEN_SPLIT_RE.split(normalized)
    return any(tok in _RUNNING_TOKENS for tok in tokens)
