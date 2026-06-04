"""Ingest Takeout exports (zip or raw json) from a folder into SQLite. Idempotent."""

from __future__ import annotations

import hashlib
import sqlite3
import zipfile
from dataclasses import dataclass
from pathlib import Path

from .db import connect, init_db
from .parser import parse_watch_history

# Inside a Takeout zip the file lives here (path may vary slightly by locale/version).
_WATCH_HISTORY_SUFFIX = "watch-history.json"


@dataclass
class IngestResult:
    file_name: str
    skipped: bool
    rows_seen: int
    rows_added: int


def _hash_bytes(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _watch_history_bytes(path: Path) -> tuple[bytes | None, str]:
    """Return (json_bytes, logical_name) for a .json or .zip export, or (None, name)."""
    if path.suffix.lower() == ".json" and path.name.endswith(_WATCH_HISTORY_SUFFIX):
        return path.read_bytes(), path.name
    if path.suffix.lower() == ".json":
        # Any json named differently — assume it's the history file.
        return path.read_bytes(), path.name
    if path.suffix.lower() == ".zip":
        with zipfile.ZipFile(path) as zf:
            matches = [n for n in zf.namelist() if n.endswith(_WATCH_HISTORY_SUFFIX)]
            if not matches:
                return None, path.name
            inner = matches[0]
            return zf.read(inner), f"{path.name}:{inner}"
    return None, path.name


def _already_ingested(conn: sqlite3.Connection, file_hash: str) -> bool:
    cur = conn.execute(
        "SELECT 1 FROM ingested_files WHERE file_hash = ?", (file_hash,)
    )
    return cur.fetchone() is not None


def ingest_file(conn: sqlite3.Connection, path: Path) -> IngestResult:
    raw, logical_name = _watch_history_bytes(path)
    if raw is None:
        return IngestResult(logical_name, skipped=True, rows_seen=0, rows_added=0)

    file_hash = _hash_bytes(raw)
    if _already_ingested(conn, file_hash):
        return IngestResult(logical_name, skipped=True, rows_seen=0, rows_added=0)

    events = list(parse_watch_history(raw, source_file=logical_name))
    rows_added = 0
    cols = (
        "event_id, video_id, title, video_url, channel_name, channel_url, "
        "watched_at, product, source_file"
    )
    placeholders = ", ".join(["?"] * 9)
    for ev in events:
        cur = conn.execute(
            f"INSERT OR IGNORE INTO watches ({cols}) VALUES ({placeholders})",
            (
                ev.event_id, ev.video_id, ev.title, ev.video_url, ev.channel_name,
                ev.channel_url, ev.watched_at, ev.product, ev.source_file,
            ),
        )
        rows_added += cur.rowcount

    conn.execute(
        "INSERT OR REPLACE INTO ingested_files "
        "(file_hash, file_name, rows_seen, rows_added) VALUES (?, ?, ?, ?)",
        (file_hash, logical_name, len(events), rows_added),
    )
    conn.commit()
    return IngestResult(logical_name, skipped=False, rows_seen=len(events), rows_added=rows_added)


def ingest_dir(db_path: Path, exports_dir: Path) -> list[IngestResult]:
    init_db(db_path)
    exports_dir.mkdir(parents=True, exist_ok=True)
    candidates = sorted(
        [p for p in exports_dir.rglob("*") if p.suffix.lower() in {".zip", ".json"}]
    )
    results: list[IngestResult] = []
    with connect(db_path) as conn:
        for path in candidates:
            results.append(ingest_file(conn, path))
    return results
