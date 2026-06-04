"""Configuration loaded from environment / .env."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

load_dotenv()

# Project root = two levels up from this file (src/ytwatchlog/config.py -> project root).
ROOT = Path(__file__).resolve().parents[2]


def _path(env_key: str, default: str) -> Path:
    raw = os.getenv(env_key, default)
    p = Path(raw)
    return p if p.is_absolute() else ROOT / p


@dataclass(frozen=True)
class Config:
    db_path: Path
    exports_dir: Path
    youtube_api_key: str | None
    gdrive_client_secret: Path
    gdrive_folder: str
    anthropic_api_key: str | None
    classify_model: str


def load_config() -> Config:
    return Config(
        db_path=_path("YTWL_DB_PATH", "data/watchlog.sqlite"),
        exports_dir=_path("YTWL_EXPORTS_DIR", "data/exports"),
        youtube_api_key=os.getenv("YTWL_YOUTUBE_API_KEY") or None,
        gdrive_client_secret=_path("YTWL_GDRIVE_CLIENT_SECRET", "client_secret.json"),
        gdrive_folder=os.getenv("YTWL_GDRIVE_FOLDER", "Takeout"),
        anthropic_api_key=os.getenv("ANTHROPIC_API_KEY") or None,
        classify_model=os.getenv("YTWL_CLASSIFY_MODEL", "claude-haiku-4-5"),
    )
