from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal

from backend.config import Settings

ModelMode = Literal["auto", "fast", "coach"]

COACH_KEYWORDS = re.compile(
    r"\b("
    r"workout|interval|intervals|tempo|threshold|fartlek|progression|"
    r"plan|schedule|push|create|build|design|program|coach|training|"
    r"marathon|half marathon|10k|5k|race|taper|peak|block|cycle|"
    r"analyze|analysis|trend|trends|compare|fatigue|overtrain|recovery plan|"
    r"zone|zones|pace target|heart rate target|adjust|modify|recommend"
    r")\b",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class RouteDecision:
    model: str
    tier: Literal["fast", "coach"]
    mode_requested: ModelMode
    reason: str


def choose_model(mode: ModelMode, prompt: str, settings: Settings) -> RouteDecision:
    if mode == "fast":
        return RouteDecision(
            model=settings.claude_fast_model,
            tier="fast",
            mode_requested="fast",
            reason="Manual Fast (Haiku)",
        )
    if mode == "coach":
        return RouteDecision(
            model=settings.claude_coach_model,
            tier="coach",
            mode_requested="coach",
            reason="Manual Coach (Sonnet)",
        )

    # Auto routing: upgrade coaching / workout creation / deeper analysis to Sonnet
    words = prompt.strip().split()
    if COACH_KEYWORDS.search(prompt) or len(words) > 28:
        return RouteDecision(
            model=settings.claude_coach_model,
            tier="coach",
            mode_requested="auto",
            reason="Auto -> Coach (planning/analysis)",
        )
    return RouteDecision(
        model=settings.claude_fast_model,
        tier="fast",
        mode_requested="auto",
        reason="Auto -> Fast (quick lookup)",
    )
