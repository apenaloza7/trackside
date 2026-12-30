from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

ROOT_DIR = Path(__file__).resolve().parent.parent
load_dotenv(ROOT_DIR / ".env")


@dataclass(frozen=True)
class Settings:
    anthropic_api_key: str
    claude_fast_model: str
    claude_coach_model: str
    host: str
    port: int
    db_path: Path
    coach_memory_path: Path
    garmin_tokens_dir: Path
    garmin_mcp_cmd: str
    tz: str

    @property
    def has_anthropic_key(self) -> bool:
        return bool(self.anthropic_api_key.strip())

    @property
    def has_garmin_tokens(self) -> bool:
        try:
            if not self.garmin_tokens_dir.exists():
                return False
            return any(self.garmin_tokens_dir.iterdir())
        except OSError:
            return False


def load_settings() -> Settings:
    raw_db = os.getenv("DB_PATH", "data/activities.db")
    db_path = Path(raw_db)
    if not db_path.is_absolute():
        db_path = ROOT_DIR / db_path

    raw_memory = os.getenv("COACH_MEMORY_PATH", "data/coach_memory.md")
    coach_memory_path = Path(raw_memory)
    if not coach_memory_path.is_absolute():
        coach_memory_path = ROOT_DIR / coach_memory_path

    raw_tokens = os.getenv("GARMIN_TOKENS_DIR", "~/.garminconnect")
    garmin_tokens_dir = Path(raw_tokens).expanduser()

    return Settings(
        anthropic_api_key=os.getenv("ANTHROPIC_API_KEY", "").strip(),
        claude_fast_model=os.getenv("CLAUDE_FAST_MODEL", "claude-haiku-5-5").strip(),
        claude_coach_model=os.getenv("CLAUDE_COACH_MODEL", "claude-sonnet-5-6").strip(),
        host=os.getenv("HOST", "127.0.0.1").strip(),
        port=int(os.getenv("PORT", "8081")),
        db_path=db_path,
        coach_memory_path=coach_memory_path,
        garmin_tokens_dir=garmin_tokens_dir,
        garmin_mcp_cmd=os.getenv("GARMIN_MCP_CMD", "").strip(),
        tz=os.getenv("TZ", "America/New_York").strip(),
    )


settings = load_settings()
