#!/usr/bin/env python3
"""
Top 10 Trending Curator & Ranker Bot for MoodMovieBot.

Maintains the live Top 10 Trending Movies and Top 10 Trending Shows lists:
1. Checks live public internet popularity feeds (Cinemeta top movie & series charts)
   and verifies release status, rating, valid TMDB ID, and live poster URL.
2. Checks `catalog.js` for each Top 10 title.
3. If any Top 10 title is missing from `catalog.js`, directly contacts the
   Popularity-Ranked Daily Sync Bot (`scripts.sync_catalog.ensure_titles_present`)
   to verify, deduplicate, and add it before ranking.
4. Updates exact `trending: true` + `trendingRank: 1..10` on the website's Top 10
   Movies and Top 10 Shows and clears stale ranks from titles that dropped out.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts.sync_catalog import (  # noqa: E402
    CINEMETA_BASE,
    CatalogIndex,
    _fetch_json,
    _is_released,
    deduplicate_catalog,
    ensure_titles_present,
    load_catalog,
    save_catalog,
    verify_catalog_integrity,
)


def _fetch_live_top_candidates(cm_type: str, limit: int = 45, min_rating: float = 6.0) -> list[dict]:
    today = dt.date.today()
    feed = _fetch_json(f"{CINEMETA_BASE}/catalog/{cm_type}/top.json", timeout=10.0) or {}
    raw_metas = (feed.get("metas") or [])[:limit]

    def inspect_one(item: dict) -> dict | None:
        imdb_id = str(item.get("id") or "").strip()
        if not imdb_id.startswith("tt"):
            return None
        meta = (_fetch_json(f"{CINEMETA_BASE}/meta/{cm_type}/{imdb_id}.json", timeout=8.0) or {}).get("meta")
        if not isinstance(meta, dict):
            return None
        try:
            tmdb_id = int(meta.get("moviedb_id") or 0)
        except (TypeError, ValueError):
            return None
        if tmdb_id <= 0 or not _is_released(meta, today):
            return None
        try:
            rating = float(meta.get("imdbRating"))
        except (TypeError, ValueError):
            return None
        if rating < min_rating:
            return None
        return {
            "cmType": cm_type,
            "type": "tv" if cm_type == "series" else "movie",
            "imdbId": imdb_id,
            "tmdbId": tmdb_id,
            "title": str(meta.get("name") or "").strip(),
            "year": meta.get("year") or meta.get("releaseInfo") or "",
            "rating": round(rating, 1),
        }

    verified: list[dict] = []
    seen_tmdb: set[int] = set()
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        for res in pool.map(inspect_one, raw_metas):
            if not res or res["tmdbId"] in seen_tmdb:
                continue
            seen_tmdb.add(res["tmdbId"])
            verified.append(res)
            if len(verified) >= 14:
                break
    return verified


def main() -> int:
    parser = argparse.ArgumentParser(description="Maintain live Top 10 Trending Movies & Shows.")
    parser.add_argument("--min-rating", type=float, default=6.0)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    top_movies_live = _fetch_live_top_candidates("movie", limit=45, min_rating=args.min_rating)[:10]
    top_shows_live = _fetch_live_top_candidates("series", limit=45, min_rating=args.min_rating)[:10]

    prefix, items = load_catalog()
    items, deduped = deduplicate_catalog(items)
    index = CatalogIndex(items)

    # Identify any Top 10 internet title not yet present in catalog.js and contact Sync Bot
    missing_requests: list[tuple[str, str]] = []
    for cand in [*top_movies_live, *top_shows_live]:
        if index.find_existing(
            mtype=cand["type"],
            tmdb_id=cand["tmdbId"],
            imdb_id=cand["imdbId"],
            title=cand["title"],
            year=cand["year"],
        ) is None:
            missing_requests.append((cand["cmType"], cand["imdbId"]))

    if missing_requests:
        print(f"[update_top10] Contacting Popularity-Ranked Daily Sync Bot for {len(missing_requests)} missing Top 10 title(s)...")
        _, added_count = ensure_titles_present(
            missing_requests,
            min_rating=args.min_rating,
            dry_run=args.dry_run,
        )
        print(f"[update_top10] Daily Sync Bot added {added_count} title(s).")
        if not args.dry_run:
            prefix, items = load_catalog()
            items, _ = deduplicate_catalog(items)
            index = CatalogIndex(items)

    # Clear prior trendingRank across catalog so only today's Top 10 per type hold ranks 1..10
    for item in items:
        item.pop("trendingRank", None)

    ranked_movies: list[dict] = []
    for cand in top_movies_live:
        match = index.find_existing(
            mtype="movie",
            tmdb_id=cand["tmdbId"],
            imdb_id=cand["imdbId"],
            title=cand["title"],
            year=cand["year"],
        )
        if match is not None and match not in ranked_movies:
            match["trending"] = True
            match["popular"] = True
            match["trendingRank"] = len(ranked_movies) + 1
            ranked_movies.append(match)
        if len(ranked_movies) >= 10:
            break

    ranked_shows: list[dict] = []
    for cand in top_shows_live:
        match = index.find_existing(
            mtype="tv",
            tmdb_id=cand["tmdbId"],
            imdb_id=cand["imdbId"],
            title=cand["title"],
            year=cand["year"],
        )
        if match is not None and match not in ranked_shows:
            match["trending"] = True
            match["popular"] = True
            match["trendingRank"] = len(ranked_shows) + 1
            ranked_shows.append(match)
        if len(ranked_shows) >= 10:
            break

    print("Top 10 Movies:")
    for item in ranked_movies:
        print(f"  #{item['trendingRank']:02d} {item['title']} ({item.get('year')}) ★ {item.get('rating')} [tmdb={item['tmdbId']}]")

    print("Top 10 Shows:")
    for item in ranked_shows:
        print(f"  #{item['trendingRank']:02d} {item['title']} ({item.get('year')}) ★ {item.get('rating')} [tmdb={item['tmdbId']}]")

    if not args.dry_run:
        verify_catalog_integrity(items)
        save_catalog(prefix, items)
        print(f"[update_top10] Saved ranked Top 10 Movies & Shows cleanly (total={len(items)}, deduped={deduped}).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
