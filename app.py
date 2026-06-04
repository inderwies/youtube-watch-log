"""Streamlit dashboard to review and monitor the YouTube watch log.

Run with:  uv run streamlit run app.py
"""

from __future__ import annotations

from urllib.parse import quote_plus

import pandas as pd
import streamlit as st

from ytwatchlog.config import load_config
from ytwatchlog.db import connect, init_db

st.set_page_config(page_title="YouTube Watch Log", page_icon="📺", layout="wide")

cfg = load_config()
init_db(cfg.db_path)


@st.cache_data(ttl=60)
def load_df() -> pd.DataFrame:
    with connect(cfg.db_path) as conn:
        df = pd.read_sql_query("SELECT * FROM watches", conn)
    if df.empty:
        return df
    df["watched_at"] = pd.to_datetime(df["watched_at"], utc=True, errors="coerce")
    df = df.dropna(subset=["watched_at"]).sort_values("watched_at", ascending=False)
    df["date"] = df["watched_at"].dt.date
    df["watch_url"] = df.apply(_watch_link, axis=1)
    return df


def _watch_link(row) -> str:
    """Direct link if Takeout provided one; else a YouTube search link by title+channel."""
    direct = row.get("video_url")
    if isinstance(direct, str) and direct:
        return direct
    title = row.get("title") or ""
    channel = row.get("channel_name") or ""
    return "https://www.youtube.com/results?search_query=" + quote_plus(f"{title} {channel}".strip())


df = load_df()

st.title("📺 YouTube Watch Log")

if df.empty:
    st.info(
        "No watches logged yet. Drop a Takeout export (.zip or watch-history.json) "
        f"into `{cfg.exports_dir}` and run `uv run ytwatchlog ingest`."
    )
    st.stop()

# --- Sidebar filters ---
st.sidebar.header("Filters")
min_d, max_d = df["date"].min(), df["date"].max()
date_range = st.sidebar.date_input("Date range", value=(min_d, max_d), min_value=min_d, max_value=max_d)
if isinstance(date_range, tuple) and len(date_range) == 2:
    start, end = date_range
    df = df[(df["date"] >= start) & (df["date"] <= end)]

channels = sorted(c for c in df["channel_name"].dropna().unique())
picked = st.sidebar.multiselect("Channels", channels)
if picked:
    df = df[df["channel_name"].isin(picked)]

search = st.sidebar.text_input("Search title")
if search:
    df = df[df["title"].str.contains(search, case=False, na=False)]

product = st.sidebar.multiselect("Product", sorted(df["product"].dropna().unique()))
if product:
    df = df[df["product"].isin(product)]

if "claude_category" in df.columns:
    cats = sorted(c for c in df["claude_category"].dropna().unique())
    picked_cat = st.sidebar.multiselect("Content type (Claude)", cats)
    if picked_cat:
        df = df[df["claude_category"].isin(picked_cat)]

if "category" in df.columns:
    yt_cats = sorted(c for c in df["category"].dropna().unique())
    picked_yt = st.sidebar.multiselect("YouTube category", yt_cats)
    if picked_yt:
        df = df[df["category"].isin(picked_yt)]

# --- Metrics ---
c1, c2, c3, c4 = st.columns(4)
c1.metric("Watch events", f"{len(df):,}")
c2.metric("Distinct videos", f"{df['video_id'].nunique():,}")
c3.metric("Distinct channels", f"{df['channel_name'].nunique():,}")
if df["duration_sec"].notna().any():
    hours = df["duration_sec"].fillna(0).sum() / 3600
    c4.metric("Est. watch time", f"{hours:,.0f} h")
else:
    c4.metric("Est. watch time", "— (enrich)")

# --- Charts ---
left, right = st.columns(2)
with left:
    st.subheader("Watches per day")
    per_day = df.groupby("date").size().rename("watches")
    st.bar_chart(per_day)
with right:
    has_claude = "claude_category" in df.columns and df["claude_category"].notna().any()
    if has_claude:
        st.subheader("Content type (Claude)")
        st.bar_chart(df["claude_category"].value_counts().head(15))
    else:
        st.subheader("Top channels")
        st.bar_chart(df["channel_name"].value_counts().head(15))

# --- Table ---
st.subheader("Log")
cols = ["watched_at", "title", "channel_name", "claude_category", "category",
        "product", "duration_sec", "watch_url"]
cols = [c for c in cols if c in df.columns]
show = df[cols].copy()
show["watched_at"] = show["watched_at"].dt.strftime("%Y-%m-%d %H:%M")
st.dataframe(
    show,
    use_container_width=True,
    hide_index=True,
    column_config={
        "watched_at": st.column_config.TextColumn("watched"),
        "title": st.column_config.TextColumn("title", width="large"),
        "channel_name": st.column_config.TextColumn("channel"),
        "claude_category": st.column_config.TextColumn("content type"),
        "category": st.column_config.TextColumn("yt category"),
        "duration_sec": st.column_config.NumberColumn("sec"),
        "watch_url": st.column_config.LinkColumn(
            "watch", display_text="▶ open", width="small"
        ),
    },
)

st.download_button(
    "Download filtered CSV",
    df.to_csv(index=False).encode("utf-8"),
    file_name="watch_log.csv",
    mime="text/csv",
)
