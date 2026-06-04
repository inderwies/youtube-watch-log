"""SQLite schema and connection helpers."""

from __future__ import annotations

import sqlite3
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS watches (
    -- Stable id for a single watch EVENT: hash of (video_id|watched_at).
    -- Re-importing overlapping Takeout exports is therefore idempotent.
    event_id      TEXT PRIMARY KEY,
    video_id      TEXT,
    title         TEXT,
    video_url     TEXT,
    channel_name  TEXT,
    channel_url   TEXT,
    watched_at    TEXT NOT NULL,      -- ISO-8601 UTC
    product       TEXT,               -- "YouTube" or "YouTube Music"
    source_file   TEXT,               -- which export it came from
    imported_at   TEXT NOT NULL DEFAULT (datetime('now')),

    -- Enrichment fields (filled in later by the YouTube Data API, optional).
    channel_id    TEXT,
    duration_sec  INTEGER,
    category      TEXT,               -- YouTube's built-in category
    thumbnail_url TEXT,
    enriched_at   TEXT,

    -- Claude content classification (optional), separate from YouTube's category.
    claude_category TEXT,
    classified_at   TEXT
);

CREATE INDEX IF NOT EXISTS idx_watches_watched_at ON watches(watched_at);
CREATE INDEX IF NOT EXISTS idx_watches_video_id   ON watches(video_id);
CREATE INDEX IF NOT EXISTS idx_watches_channel    ON watches(channel_name);

-- Records which export files we've already processed (by content hash).
CREATE TABLE IF NOT EXISTS ingested_files (
    file_hash    TEXT PRIMARY KEY,
    file_name    TEXT,
    rows_seen    INTEGER,
    rows_added   INTEGER,
    ingested_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
"""


def connect(db_path: Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    return conn


# Columns added after v0.1.0; applied to pre-existing databases on init.
_MIGRATIONS = {
    "claude_category": "ALTER TABLE watches ADD COLUMN claude_category TEXT",
    "classified_at": "ALTER TABLE watches ADD COLUMN classified_at TEXT",
}


def _apply_migrations(conn: sqlite3.Connection) -> None:
    existing = {row["name"] for row in conn.execute("PRAGMA table_info(watches)")}
    for col, ddl in _MIGRATIONS.items():
        if col not in existing:
            conn.execute(ddl)


def init_db(db_path: Path) -> None:
    with connect(db_path) as conn:
        conn.executescript(SCHEMA)
        _apply_migrations(conn)
