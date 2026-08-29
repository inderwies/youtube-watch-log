# YouTube Watch Log

> Also in this repo: [`foodlog/`](foodlog/) — a private calorie and protein tracker
> that installs to your iPhone home screen. Unrelated to the watch log below.

Log every YouTube video you watch **on any device**, store it in a local SQLite
database, and review/monitor it from a Streamlit dashboard.

## Why Takeout (read this first)

YouTube's official Data API **does not expose your watch history** (the old
`watchHistory` playlist was disabled years ago, and Premium doesn't change that).
The only complete, all-devices source of your watch history is **Google Takeout**,
which exports account-level activity (phone, TV, browser — everything).

Google's *scheduled* Takeout exports run **every 2 months**, not daily — that's a
Google limitation, not this app's. So the realistic cadence is:

- **Hands-off:** set up a recurring Takeout → Google Drive export once; this app
  auto-pulls and ingests new exports (`ytwatchlog sync`).
- **On-demand:** request a Takeout export whenever you want fresher data and drop
  the file into `data/exports/`.

Either way, **ingest is idempotent** — re-importing the same or overlapping
exports never creates duplicates, so import as often as you like.

## Heads-up: some exports omit video links

Google strips the `titleUrl` (direct `watch?v=…` link) from watch-history on some
accounts — every entry then has a title + channel but **no video ID or URL**. When
that happens:

- The dashboard generates a **YouTube search link** per video (title + channel), so
  each row is still clickable and lands on the video. Real links are used when present.
- **YouTube Data API enrichment** (duration/category) can't run — it needs a video ID.
- **Claude classification** still works (it only needs title + channel) and becomes
  your main way to categorize content. Try a Takeout export in **HTML** format if you
  want to attempt recovering real links.

## Setup

```bash
cd youtube-watch-log
uv sync                      # core deps
# Optional extras (enrichment + Drive auto-pull):
uv sync --extra google

cp .env.example .env         # all values optional for the local-folder workflow
```

## Get your data (one-time, then repeatable)

1. Go to <https://takeout.google.com>, **Deselect all**, select **YouTube and
   YouTube Music**.
2. Under "Multiple formats", set **history → JSON**. Under "All YouTube data
   included", keep at least **history**.
3. Choose **export once** (manual) or **every 2 months** (scheduled to Drive).
4. When the export is ready, put the `.zip` (or the extracted
   `watch-history.json`) into `data/exports/`.

## Daily use

```bash
# Parse anything in data/exports/ into the DB (safe to re-run anytime):
uv run ytwatchlog ingest

# Quick summary:
uv run ytwatchlog stats

# Open the dashboard:
uv run streamlit run app.py
```

### Optional: enrichment (duration, category, thumbnails)

```bash
# Put a YouTube Data API v3 key in .env as YTWL_YOUTUBE_API_KEY, then:
uv run ytwatchlog enrich
```

### Optional: fully automated Drive pull

```bash
# Put your OAuth client_secret.json in the project root, set YTWL_GDRIVE_* in .env:
uv run ytwatchlog pull        # downloads new Takeout zips from Drive
uv run ytwatchlog sync        # pull + ingest + enrich in one shot
```

### Optional: schedule it locally (macOS)

Add a cron entry / launchd job (or Claude Code's `/schedule`) to run daily:

```bash
cd /Users/binderwi/Projects/youtube-watch-log && uv run ytwatchlog sync
```

## Commands

| Command | What it does |
|---|---|
| `ytwatchlog ingest` | Parse exports in `data/exports/` into SQLite (idempotent). |
| `ytwatchlog pull`   | Download new Takeout zips from Google Drive (optional). |
| `ytwatchlog enrich` | Add duration/category/thumbnail via YouTube Data API (optional). |
| `ytwatchlog classify` | Tag each video's content type with Claude (needs `ANTHROPIC_API_KEY`). |
| `ytwatchlog stats`  | Print a quick summary. |
| `ytwatchlog sync`   | pull → ingest → enrich (whichever are configured). |

## Data model

One row per **watch event** (`watches` table), keyed by a hash of
`video_id + timestamp`, so watching the same video twice is two rows but importing
the same export twice is not. Enrichment columns (`duration_sec`, `category`,
`channel_id`, `thumbnail_url`) fill in later and are optional.

Everything (DB, exports, tokens) stays under `data/` and is gitignored.
