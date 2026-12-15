#!/usr/bin/env python3
"""
Pure keyless catalog updater for MoodMovieBot.

Fetches released movies, TV shows, and anime with verified TMDB IDs and posters
from public, zero-API-key feeds (Cinemeta top, year, and IMDb-rating catalogs),
deduplicates against `catalog.js`, infers mood/preference tags, updates
`catalog.js` atomically, and optionally retrains `ai/chatbot_model.pkl`.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import json
import re
import ssl
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CATALOG_PATH = ROOT / "catalog.js"
CINEMETA_BASE = "https://v3-cinemeta.strem.io"
SSL_CTX = ssl.create_default_context()
HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; MoodMovieBot-Sync/1.0)"}

GENRE_MAP = {
    "Sci-Fi": "Science Fiction",
}

TOP_GENRES = [
    "Action", "Adventure", "Animation", "Biography", "Comedy", "Crime",
    "Drama", "Family", "Fantasy", "History", "Horror", "Mystery",
    "Romance", "Sci-Fi", "Sport", "Thriller",
]


def _fetch_json(url: str, timeout: float = 10.0) -> dict | None:
    req = urllib.request.Request(url, headers=HEADERS)
    try:
        with urllib.request.urlopen(req, context=SSL_CTX, timeout=timeout) as resp:
            if resp.status != 200:
                return None
            return json.loads(resp.read().decode("utf-8", errors="ignore"))
    except Exception:
        return None


def _url_ok(url: str, timeout: float = 6.0) -> bool:
    for method in ("HEAD", "GET"):
        req = urllib.request.Request(url, headers=HEADERS, method=method)
        try:
            with urllib.request.urlopen(req, context=SSL_CTX, timeout=timeout) as resp:
                if 200 <= resp.status < 300:
                    ctype = (resp.headers.get("Content-Type") or "").lower()
                    return not ctype or "image" in ctype or "octet-stream" in ctype
        except urllib.error.HTTPError as exc:
            if method == "HEAD" and exc.code in (403, 405, 501):
                continue
            return False
        except Exception:
            return False
    return False


def _slugify(title: str, tmdb_id: int) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (title or "").lower()).strip("-")[:42]
    return f"{slug}-{tmdb_id}" if slug else f"title-{tmdb_id}"


def _parse_year(meta: dict) -> int | None:
    for raw in (meta.get("year"), meta.get("releaseInfo"), meta.get("released")):
        m = re.search(r"\b(19\d\d|20\d\d)\b", str(raw or ""))
        if m:
            return int(m.group(1))
    return None


def _is_released(meta: dict, today: dt.date) -> bool:
    year = _parse_year(meta)
    if not year or year > today.year:
        return False
    released_raw = str(meta.get("released") or "").strip()
    if released_raw:
        m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", released_raw)
        if m:
            try:
                rel_date = dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
                if rel_date > today:
                    return False
            except ValueError:
                pass
    return True


def _infer_moods_and_prefs(genres: list[str], plot: str) -> tuple[list[str], list[str]]:
    gset = {g.lower() for g in genres}
    text = f"{' '.join(genres)} {plot}".lower()
    moods: list[str] = []
    prefs: list[str] = []

    if gset & {"action", "adventure", "fantasy", "science fiction"}:
        moods.append("adventurous")
    if gset & {"thriller", "crime", "horror", "mystery"}:
        moods.append("thrilled")
    if gset & {"comedy", "family"}:
        moods.append("happy")
    if gset & {"romance"}:
        moods.append("romantic")
    if gset & {"drama", "biography", "history"}:
        moods.append("thoughtful")
    if gset & {"animation"} and "happy" not in moods:
        moods.append("relaxed")
    if any(w in text for w in ("grief", "loss", "lonely", "goodbye", "memory", "tragic")):
        moods.append("melancholy")
    if not moods:
        moods = ["thoughtful"]

    if gset & {"action"}:
        prefs.append("action")
    if gset & {"adventure", "fantasy", "history", "science fiction"}:
        prefs.append("epic")
    if gset & {"mystery", "thriller", "crime"}:
        prefs.append("twists")
    if gset & {"comedy", "family"}:
        prefs.append("feelgood")
    if gset & {"drama", "biography", "romance"}:
        prefs.append("character")
    if any(w in text for w in ("dream", "memory", "parallel", "time", "consciousness", "mind")):
        prefs.append("mind")
    if not prefs:
        prefs = ["character"]

    return moods[:3], prefs[:3]


def _normalize_genres(raw_genres: object, meta: dict) -> list[str]:
    if not isinstance(raw_genres, list):
        return []
    out: list[str] = []
    for g in raw_genres:
        clean = GENRE_MAP.get(str(g).strip(), str(g).strip())
        if clean and clean not in out:
            out.append(clean)
    country = str(meta.get("country") or "").lower()
    lang = str(meta.get("language") or "").lower()
    if "Animation" in out and ("japan" in country or "japanese" in lang) and "Anime" not in out:
        out.append("Anime")
    return out[:4]


def _build_seasons(meta: dict) -> list[dict] | None:
    videos = meta.get("videos")
    if not isinstance(videos, list) or not videos:
        return None
    by_season: dict[int, list[str]] = {}
    for ep in videos:
        if not isinstance(ep, dict):
            continue
        try:
            s_num = int(ep.get("season") or 0)
        except (TypeError, ValueError):
            continue
        if s_num <= 0 or s_num > 40:
            continue
        title = str(ep.get("name") or ep.get("title") or "").strip()
        by_season.setdefault(s_num, [])
        if title:
            by_season[s_num].append(title)
    if not by_season:
        return None
    seasons = []
    for s_num in sorted(by_season):
        ep_titles = by_season[s_num]
        entry: dict[str, object] = {
            "season": s_num,
            "name": f"Season {s_num}",
            "episodeCount": max(len(ep_titles), 1),
        }
        if ep_titles and len(ep_titles) <= 30:
            entry["episodes"] = ep_titles
        seasons.append(entry)
    return seasons[:12] if seasons else None


def build_feed_urls(mode: str, today: dt.date, pages_per_feed: int) -> list[tuple[str, str]]:
    urls: list[tuple[str, str]] = []
    years = [today.year, today.year - 1]
    if mode == "backfill":
        years = list(range(today.year, max(1979, today.year - 45), -1))

    # Prioritize latest releases and top charts before deeper pagination
    for mtype in ("movie", "series"):
        urls.append((mtype, f"{CINEMETA_BASE}/catalog/{mtype}/year/genre={today.year}.json"))
        urls.append((mtype, f"{CINEMETA_BASE}/catalog/{mtype}/top.json"))
        urls.append((mtype, f"{CINEMETA_BASE}/catalog/{mtype}/year/genre={today.year - 1}.json"))

    for mtype in ("movie", "series"):
        for skip in range(0, pages_per_feed * 100, 100):
            suffix = f"/skip={skip}" if skip else ""
            urls.append((mtype, f"{CINEMETA_BASE}/catalog/{mtype}/top{suffix}.json"))
            urls.append((mtype, f"{CINEMETA_BASE}/catalog/{mtype}/imdbRating{suffix}.json"))

        if mode == "backfill":
            for yr in years:
                urls.append((mtype, f"{CINEMETA_BASE}/catalog/{mtype}/year/genre={yr}.json"))
                urls.append((mtype, f"{CINEMETA_BASE}/catalog/{mtype}/year/genre={yr}&skip=100.json"))
            for genre in TOP_GENRES:
                enc = urllib.parse.quote(genre)
                urls.append((mtype, f"{CINEMETA_BASE}/catalog/{mtype}/top/genre={enc}.json"))
                urls.append((mtype, f"{CINEMETA_BASE}/catalog/{mtype}/imdbRating/genre={enc}.json"))

    # Deduplicate feed URLs while preserving priority order
    seen: set[str] = set()
    unique: list[tuple[str, str]] = []
    for mtype, url in urls:
        if url not in seen:
            seen.add(url)
            unique.append((mtype, url))
    return unique


def hydrate_candidate(
    imdb_id: str,
    cm_type: str,
    today: dt.date,
    min_rating: float,
) -> dict | None:
    data = _fetch_json(f"{CINEMETA_BASE}/meta/{cm_type}/{imdb_id}.json", timeout=8.0)
    meta = (data or {}).get("meta")
    if not isinstance(meta, dict):
        return None

    try:
        tmdb_id = int(meta.get("moviedb_id") or 0)
    except (TypeError, ValueError):
        return None
    if tmdb_id <= 0:
        return None

    if not _is_released(meta, today):
        return None

    title = str(meta.get("name") or "").strip()
    plot = re.sub(r"\s+", " ", str(meta.get("description") or "")).strip()
    if not title or len(plot) < 20:
        return None

    year = _parse_year(meta) or today.year
    rel_match = re.match(r"^(\d{4}-\d{2}-\d{2})", str(meta.get("released") or "").strip())
    has_explicit_released = bool(rel_match)

    rating: float | None = None
    raw_rating = meta.get("imdbRating")
    if raw_rating not in (None, ""):
        try:
            rating = round(float(raw_rating), 1)
        except (TypeError, ValueError):
            rating = None
    if rating is not None:
        if rating < min_rating:
            return None
    elif not (has_explicit_released and year >= today.year - 1):
        return None

    genres = _normalize_genres(meta.get("genres"), meta)
    if not genres:
        return None

    poster = f"https://images.metahub.space/poster/medium/{imdb_id}/img"
    if not _url_ok(poster):
        raw_poster = str(meta.get("poster") or "").strip()
        if not (raw_poster.startswith("https://") and _url_ok(raw_poster)):
            return None
        poster = raw_poster

    still = f"https://images.metahub.space/background/medium/{imdb_id}/img"
    if not _url_ok(still):
        raw_bg = str(meta.get("background") or "").strip()
        still = raw_bg if raw_bg.startswith("https://") else poster

    trailer = ""
    trailers = meta.get("trailers")
    if isinstance(trailers, list):
        for tr in trailers:
            if isinstance(tr, dict) and tr.get("source"):
                trailer = str(tr["source"]).strip()
                break

    out_type = "tv" if cm_type == "series" else "movie"
    moods, prefs = _infer_moods_and_prefs(genres, plot)

    entry: dict[str, object] = {
        "id": _slugify(title, tmdb_id),
        "tmdbId": tmdb_id,
        "type": out_type,
        "title": title,
        "year": year,
        "rating": rating,
        "ratingSource": "IMDb",
        "runtime": str(meta.get("runtime") or ("" if out_type == "movie" else "45 min")).strip(),
        "certificate": str(meta.get("certification") or "").strip(),
        "genres": genres,
        "trending": year >= today.year - 1 and (rating is None or rating >= 6.8),
        "popular": rating is not None and rating >= 6.8,
        "plot": plot[:480],
        "source": f"https://www.themoviedb.org/{out_type}/{tmdb_id}",
        "trailer": trailer,
        "moods": moods,
        "preferences": prefs,
        "poster": poster,
        "posterSize": [500, 750],
        "still": still,
        "stillSize": [1280, 720],
    }
    if rel_match:
        entry["releaseDate"] = rel_match.group(1)
    if out_type == "tv":
        seasons = _build_seasons(meta)
        if seasons:
            entry["seasons"] = seasons
    return entry


def main() -> int:
    parser = argparse.ArgumentParser(description="Keylessly sync released movies and shows into catalog.js.")
    parser.add_argument("--mode", choices=("daily", "backfill"), default="daily")
    parser.add_argument("--max-add", type=int, default=120, help="Max new titles to add in this run")
    parser.add_argument("--max-catalog", type=int, default=12000, help="Keep catalog bounded for browser performance")
    parser.add_argument("--pages-per-feed", type=int, default=2, help="100-item pages per Cinemeta top/rating feed")
    parser.add_argument("--min-rating", type=float, default=5.8, help="Minimum IMDb rating to include")
    parser.add_argument("--retrain", action="store_true", help="Retrain ai/chatbot_model.pkl if titles are added")
    parser.add_argument("--dry-run", action="store_true", help="Preview additions without modifying catalog.js")
    args = parser.parse_args()

    raw = CATALOG_PATH.read_text(encoding="utf-8")
    prefix = "window.MOOD_MOVIES = "
    if not raw.startswith(prefix):
        raise RuntimeError("Unexpected catalog.js header format")
    tail = ";\n" if raw.endswith(";\n") else (";" if raw.endswith(";") else "")
    existing = json.loads(raw[len(prefix):len(raw) - len(tail)])

    if len(existing) >= args.max_catalog:
        print(f"Catalog already at {len(existing)} titles (cap {args.max_catalog}); skipping additions.")
        return 0

    existing_keys = {(x.get("type"), str(x.get("tmdbId"))) for x in existing}
    existing_ids = {str(x.get("id")) for x in existing}
    today = dt.date.today()

    feeds = build_feed_urls(args.mode, today, max(1, args.pages_per_feed))
    candidate_pairs: list[tuple[str, str]] = []
    seen_imdb: set[tuple[str, str]] = set()

    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        ordered = [(cm_type, pool.submit(_fetch_json, url, 10.0)) for cm_type, url in feeds]
        for cm_type, fut in ordered:
            res = fut.result() or {}
            for item in res.get("metas") or []:
                imdb_id = str(item.get("id") or "").strip()
                if not imdb_id.startswith("tt"):
                    continue
                pair = (cm_type, imdb_id)
                if pair not in seen_imdb:
                    seen_imdb.add(pair)
                    candidate_pairs.append(pair)

    max_to_add = min(args.max_add, args.max_catalog - len(existing))
    new_movies: list[dict] = []
    new_shows: list[dict] = []
    scan_limit = len(candidate_pairs) if args.mode == "daily" else min(len(candidate_pairs), max(max_to_add * 6, 400))

    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
        batch_size = 60
        for start in range(0, scan_limit, batch_size):
            if len(new_movies) + len(new_shows) >= max_to_add:
                break
            chunk = candidate_pairs[start:start + batch_size]
            futs = [
                pool.submit(hydrate_candidate, imdb_id, cm_type, today, args.min_rating)
                for cm_type, imdb_id in chunk
            ]
            for fut in concurrent.futures.as_completed(futs):
                entry = fut.result()
                if not entry:
                    continue
                key = (entry["type"], str(entry["tmdbId"]))
                if key in existing_keys:
                    continue
                if entry["id"] in existing_ids:
                    entry["id"] = f"{entry['id']}-{entry['type']}"
                existing_keys.add(key)
                existing_ids.add(str(entry["id"]))
                if entry["type"] == "tv":
                    new_shows.append(entry)
                else:
                    new_movies.append(entry)
                if len(new_movies) + len(new_shows) >= max_to_add:
                    break

    # Interleave newly added movies and shows evenly
    added: list[dict] = []
    mi = si = 0
    while len(added) < max_to_add and (mi < len(new_movies) or si < len(new_shows)):
        if mi < len(new_movies):
            added.append(new_movies[mi])
            mi += 1
        if len(added) < max_to_add and si < len(new_shows):
            added.append(new_shows[si])
            si += 1

    print(f"Checked {len(candidate_pairs)} feed entries; found {len(added)} new verified titles ({mi} movies, {si} shows).")
    for sample in added[:8]:
        print(f"  + [{sample['type']}] {sample['title']} ({sample['year']}) tmdb={sample['tmdbId']} rating={sample['rating']}")

    if not added or args.dry_run:
        return 0

    updated = existing + added
    tmp_path = CATALOG_PATH.with_suffix(".tmp.js")
    tmp_path.write_text(prefix + json.dumps(updated, ensure_ascii=False) + ";\n", encoding="utf-8")
    tmp_path.replace(CATALOG_PATH)

    subprocess.run(["node", "--check", str(CATALOG_PATH)], check=True)
    print(f"Updated catalog.js cleanly: {len(existing)} -> {len(updated)} titles.")

    if args.retrain:
        subprocess.run([sys.executable, "-m", "ai.train_chatbot"], cwd=str(ROOT), check=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
