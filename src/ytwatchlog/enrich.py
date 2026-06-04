"""Optional enrichment of watch rows via the YouTube Data API v3.

Takeout already gives title + channel + timestamp. This fills in duration,
category, channel_id, and a thumbnail for rows that have a real video_id.

Requires: pip install '.[google]' and YTWL_YOUTUBE_API_KEY set.
"""

from __future__ import annotations

import datetime as _dt
import re
from pathlib import Path

from .db import connect, init_db

_DURATION_RE = re.compile(
    r"P(?:(?P<d>\d+)D)?T(?:(?P<h>\d+)H)?(?:(?P<m>\d+)M)?(?:(?P<s>\d+)S)?"
)


def _iso8601_duration_to_seconds(value: str | None) -> int | None:
    if not value:
        return None
    m = _DURATION_RE.fullmatch(value)
    if not m:
        return None
    parts = {k: int(v) if v else 0 for k, v in m.groupdict().items()}
    return parts["d"] * 86400 + parts["h"] * 3600 + parts["m"] * 60 + parts["s"]


def _category_map(youtube) -> dict[str, str]:
    resp = youtube.videoCategories().list(part="snippet", regionCode="US").execute()
    return {item["id"]: item["snippet"]["title"] for item in resp.get("items", [])}


def enrich(db_path: Path, api_key: str, limit: int | None = None) -> int:
    """Enrich un-enriched rows. Returns number of distinct videos enriched."""
    from googleapiclient.discovery import build  # lazy import (optional dep)

    init_db(db_path)
    youtube = build("youtube", "v3", developerKey=api_key, cache_discovery=False)
    categories = _category_map(youtube)

    with connect(db_path) as conn:
        rows = conn.execute(
            "SELECT DISTINCT video_id FROM watches "
            "WHERE video_id IS NOT NULL AND enriched_at IS NULL"
        ).fetchall()
        video_ids = [r["video_id"] for r in rows]
        if limit:
            video_ids = video_ids[:limit]

        enriched = 0
        now = _dt.datetime.now(_dt.timezone.utc).isoformat()
        # API allows up to 50 ids per call.
        for i in range(0, len(video_ids), 50):
            batch = video_ids[i : i + 50]
            resp = youtube.videos().list(
                part="snippet,contentDetails", id=",".join(batch)
            ).execute()
            found = set()
            for item in resp.get("items", []):
                vid = item["id"]
                found.add(vid)
                snip = item.get("snippet", {})
                content = item.get("contentDetails", {})
                conn.execute(
                    "UPDATE watches SET channel_id=?, duration_sec=?, category=?, "
                    "thumbnail_url=?, enriched_at=? WHERE video_id=?",
                    (
                        snip.get("channelId"),
                        _iso8601_duration_to_seconds(content.get("duration")),
                        categories.get(snip.get("categoryId"), None),
                        (snip.get("thumbnails", {}).get("medium", {}) or {}).get("url"),
                        now,
                        vid,
                    ),
                )
                enriched += 1
            # Mark not-found ids (private/deleted) as enriched so we don't retry forever.
            missing = [v for v in batch if v not in found]
            for vid in missing:
                conn.execute(
                    "UPDATE watches SET enriched_at=? WHERE video_id=?", (now, vid)
                )
        conn.commit()
    return enriched
