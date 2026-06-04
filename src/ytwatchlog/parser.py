"""Parse Google Takeout's YouTube `watch-history.json` into watch events.

Takeout entry shape (fields vary; ads / removed videos omit some):

    {
      "header": "YouTube",
      "title": "Watched <video title>",
      "titleUrl": "https://www.youtube.com/watch?v=VIDEO_ID",
      "subtitles": [{"name": "Channel", "url": "https://www.youtube.com/channel/..."}],
      "time": "2024-01-15T12:34:56.789Z",
      "products": ["YouTube"]
    }
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, dataclass
from typing import Iterable, Iterator
from urllib.parse import parse_qs, urlparse

_WATCHED_PREFIX = "Watched "


@dataclass
class WatchEvent:
    event_id: str
    video_id: str | None
    title: str | None
    video_url: str | None
    channel_name: str | None
    channel_url: str | None
    watched_at: str
    product: str | None
    source_file: str

    def as_row(self) -> dict:
        return asdict(self)


def _video_id_from_url(url: str | None) -> str | None:
    if not url:
        return None
    try:
        q = parse_qs(urlparse(url).query)
    except ValueError:
        return None
    vid = q.get("v", [None])[0]
    return vid


def _make_event_id(video_id: str | None, watched_at: str, title: str | None) -> str:
    # Same video watched at the same timestamp == same event. Fall back to title
    # for entries that have no video id (e.g. removed videos) so they still dedupe.
    key = f"{video_id or title or '?'}|{watched_at}"
    return hashlib.sha1(key.encode("utf-8")).hexdigest()


def parse_watch_history(raw: bytes | str, source_file: str) -> Iterator[WatchEvent]:
    """Yield WatchEvents from the bytes/str of a watch-history.json file."""
    data = json.loads(raw)
    for entry in data:
        time = entry.get("time")
        if not time:
            continue  # no timestamp -> can't log meaningfully

        title = entry.get("title")
        if title and title.startswith(_WATCHED_PREFIX):
            title = title[len(_WATCHED_PREFIX):]

        url = entry.get("titleUrl")
        video_id = _video_id_from_url(url)

        subtitles = entry.get("subtitles") or []
        channel_name = subtitles[0].get("name") if subtitles else None
        channel_url = subtitles[0].get("url") if subtitles else None

        products = entry.get("products") or []
        product = products[0] if products else entry.get("header")

        yield WatchEvent(
            event_id=_make_event_id(video_id, time, title),
            video_id=video_id,
            title=title,
            video_url=url,
            channel_name=channel_name,
            channel_url=channel_url,
            watched_at=time,
            product=product,
            source_file=source_file,
        )


def parse_many(rows: Iterable[WatchEvent]) -> list[dict]:
    return [r.as_row() for r in rows]
