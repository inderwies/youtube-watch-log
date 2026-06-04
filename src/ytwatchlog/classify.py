"""Optional content classification of watched videos with Claude.

Adds a free-form but concise `claude_category` per video (e.g. "AI/ML tutorial",
"home automation", "lofi music", "finance news"). This is separate from and
complementary to YouTube's built-in `category` from the Data API.

Requires: pip install '.[classify]' and ANTHROPIC_API_KEY set.
Cost is small — uses Haiku and batches many videos per request with prompt caching.
"""

from __future__ import annotations

import json
from pathlib import Path

from .db import connect, init_db

_BATCH = 30  # videos per Claude request

# Cached system prompt: stable across calls so it hits the prompt cache.
_SYSTEM = """You classify YouTube videos by content type for a personal watch-history dashboard.

For each video you are given an id, title, channel, and (optionally) YouTube's coarse category.
Assign ONE concise category label describing the content, 1-4 words, Title Case.

Guidelines:
- Reuse consistent labels across similar videos (e.g. always "AI/ML" not sometimes "Machine Learning").
- Prefer specific-but-reusable topics: "Home Automation", "Personal Finance", "Lofi Music",
  "Software Engineering", "Cooking", "Politics/News", "Gaming", "Science", "Comedy", "Fitness".
- If a video is clearly music, label by genre/use ("Lofi Music", "Pop Music") not just "Music".
- If you genuinely cannot tell, use "Unknown".

Return ONLY a JSON array, one object per input video, in the same order:
[{"id": "<video_id>", "category": "<label>"}]
No prose, no markdown fences."""


def _build_user_block(rows: list[dict]) -> str:
    # Use a per-batch integer id; this export often lacks video ids entirely.
    lines = []
    for i, r in enumerate(rows):
        yt = f" | youtube_category={r['category']}" if r.get("category") else ""
        lines.append(
            f'id={i} | title="{r["title"]}" | channel="{r.get("channel_name") or ""}"{yt}'
        )
    return "Classify these videos:\n" + "\n".join(lines)


def _parse_response(text: str) -> dict[str, str]:
    text = text.strip()
    if text.startswith("```"):
        text = text.split("```")[1].lstrip("json").strip()
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        return {}
    return {str(item["id"]): item.get("category", "Unknown") for item in data if "id" in item}


def classify(db_path: Path, api_key: str, model: str, limit: int | None = None) -> int:
    """Classify videos lacking a claude_category. Returns count classified."""
    from anthropic import Anthropic  # lazy import (optional dep)

    init_db(db_path)
    client = Anthropic(api_key=api_key)

    with connect(db_path) as conn:
        # Classify distinct (title, channel) pairs — robust even when video_id is
        # absent (common in Takeout exports that strip titleUrl).
        rows = [
            dict(r)
            for r in conn.execute(
                "SELECT title, channel_name, MAX(category) AS category "
                "FROM watches "
                "WHERE claude_category IS NULL AND title IS NOT NULL "
                "GROUP BY title, channel_name"
            ).fetchall()
        ]
        if limit:
            rows = rows[:limit]

        for i in range(0, len(rows), _BATCH):
            batch = rows[i : i + _BATCH]
            resp = client.messages.create(
                model=model,
                max_tokens=2000,
                system=[
                    {
                        "type": "text",
                        "text": _SYSTEM,
                        "cache_control": {"type": "ephemeral"},
                    }
                ],
                messages=[{"role": "user", "content": _build_user_block(batch)}],
            )
            text = "".join(b.text for b in resp.content if b.type == "text")
            labels = _parse_response(text)
            for idx, r in enumerate(batch):
                label = labels.get(str(idx), "Unknown")
                # NULL-safe match on channel (IS binds NULL correctly in SQLite).
                conn.execute(
                    "UPDATE watches SET claude_category=?, classified_at=datetime('now') "
                    "WHERE title IS ? AND channel_name IS ?",
                    (label, r["title"], r["channel_name"]),
                )
            conn.commit()
    return len(rows)  # distinct (title, channel) pairs classified
