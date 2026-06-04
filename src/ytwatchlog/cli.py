"""Command-line entry point: ingest, enrich, pull, stats."""

from __future__ import annotations

import argparse
import sys

from .config import load_config
from .db import connect, init_db
from .ingest import ingest_dir


def _cmd_ingest(cfg) -> int:
    results = ingest_dir(cfg.db_path, cfg.exports_dir)
    if not results:
        print(f"No .zip or .json exports found in {cfg.exports_dir}")
        return 0
    total_added = 0
    for r in results:
        if r.skipped:
            print(f"  skip   {r.file_name} (already ingested or no watch-history.json)")
        else:
            print(f"  import {r.file_name}: +{r.rows_added} new of {r.rows_seen} events")
            total_added += r.rows_added
    print(f"Done. {total_added} new watch events added.")
    return 0


def _cmd_pull(cfg) -> int:
    from .drive import pull_takeout_zips

    pulled = pull_takeout_zips(cfg.gdrive_client_secret, cfg.exports_dir)
    print(f"Pulled {len(pulled)} new file(s) from Drive: {pulled or '—'}")
    return 0


def _cmd_enrich(cfg, limit: int | None) -> int:
    if not cfg.youtube_api_key:
        print("YTWL_YOUTUBE_API_KEY not set — enrichment skipped.", file=sys.stderr)
        return 1
    from .enrich import enrich

    n = enrich(cfg.db_path, cfg.youtube_api_key, limit=limit)
    print(f"Enriched {n} video(s).")
    return 0


def _cmd_classify(cfg, limit: int | None) -> int:
    if not cfg.anthropic_api_key:
        print("ANTHROPIC_API_KEY not set — classification skipped.", file=sys.stderr)
        return 1
    from .classify import classify

    n = classify(cfg.db_path, cfg.anthropic_api_key, cfg.classify_model, limit=limit)
    print(f"Classified {n} video(s) with {cfg.classify_model}.")
    return 0


def _cmd_stats(cfg) -> int:
    init_db(cfg.db_path)
    with connect(cfg.db_path) as conn:
        total = conn.execute("SELECT COUNT(*) c FROM watches").fetchone()["c"]
        span = conn.execute(
            "SELECT MIN(watched_at) a, MAX(watched_at) b FROM watches"
        ).fetchone()
        channels = conn.execute(
            "SELECT COUNT(DISTINCT channel_name) c FROM watches"
        ).fetchone()["c"]
    print(f"Total watch events : {total}")
    print(f"Date range         : {span['a']}  ->  {span['b']}")
    print(f"Distinct channels  : {channels}")
    return 0


def main(argv: list[str] | None = None) -> int:
    cfg = load_config()
    parser = argparse.ArgumentParser(prog="ytwatchlog", description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("ingest", help="Parse exports in the exports dir into the database.")
    sub.add_parser("pull", help="Download new Takeout zips from Google Drive (optional).")
    p_enrich = sub.add_parser("enrich", help="Add metadata via YouTube Data API (optional).")
    p_enrich.add_argument("--limit", type=int, default=None, help="Max videos to enrich.")
    p_classify = sub.add_parser("classify", help="Tag content type with Claude (optional).")
    p_classify.add_argument("--limit", type=int, default=None, help="Max videos to classify.")
    sub.add_parser("stats", help="Print a quick summary of the log.")
    sub.add_parser("sync", help="pull + ingest + enrich + classify (whichever are configured).")

    args = parser.parse_args(argv)

    if args.cmd == "ingest":
        return _cmd_ingest(cfg)
    if args.cmd == "pull":
        return _cmd_pull(cfg)
    if args.cmd == "enrich":
        return _cmd_enrich(cfg, args.limit)
    if args.cmd == "classify":
        return _cmd_classify(cfg, args.limit)
    if args.cmd == "stats":
        return _cmd_stats(cfg)
    if args.cmd == "sync":
        if cfg.gdrive_client_secret.exists():
            try:
                _cmd_pull(cfg)
            except Exception as e:  # noqa: BLE001
                print(f"Drive pull skipped: {e}", file=sys.stderr)
        _cmd_ingest(cfg)
        if cfg.youtube_api_key:
            _cmd_enrich(cfg, None)
        if cfg.anthropic_api_key:
            _cmd_classify(cfg, None)
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
