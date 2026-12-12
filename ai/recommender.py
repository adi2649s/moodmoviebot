#!/usr/bin/env python3
"""
MoodMovieBot ML & AI Taste Recommender.

Builds a weighted user taste profile vector from live watch engagement
(watch duration, episodes watched, recency decay, favorites, and title views)
over the scikit-learn TF-IDF story matrix + genre/mood distributions, and ranks
unseen recommendations with Maximal Marginal Relevance (MMR) diversity reranking.
"""

from __future__ import annotations

import math
import threading
from collections import Counter

import numpy as np

from ai.companion import get_bundle

_INDEX_LOCK = threading.Lock()
_KEY_TO_IDX: dict[tuple[str, str], int] | None = None
_ID_TO_IDX: dict[str, int] | None = None


def _ensure_lookup(catalog_slim: list[dict]) -> tuple[dict[tuple[str, str], int], dict[str, int]]:
    global _KEY_TO_IDX, _ID_TO_IDX
    with _INDEX_LOCK:
        if _KEY_TO_IDX is not None and _ID_TO_IDX is not None:
            return _KEY_TO_IDX, _ID_TO_IDX
        key_map: dict[tuple[str, str], int] = {}
        id_map: dict[str, int] = {}
        for idx, item in enumerate(catalog_slim):
            mtype = "tv" if item.get("type") == "tv" else "movie"
            tmdb = item.get("tmdbId")
            if tmdb is not None:
                key_map[(mtype, str(tmdb))] = idx
            slug = str(item.get("id") or "").strip()
            if slug:
                id_map[slug] = idx
        _KEY_TO_IDX = key_map
        _ID_TO_IDX = id_map
        return _KEY_TO_IDX, _ID_TO_IDX


def _resolve_index(entry: dict | str, key_map: dict[tuple[str, str], int], id_map: dict[str, int]) -> int | None:
    if isinstance(entry, str):
        slug = entry.strip()
        return id_map.get(slug)
    if not isinstance(entry, dict):
        return None
    mtype = "tv" if entry.get("type") == "tv" else "movie"
    tmdb = entry.get("tmdbId")
    if tmdb is not None and (mtype, str(tmdb)) in key_map:
        return key_map[(mtype, str(tmdb))]
    slug = str(entry.get("id") or "").strip()
    return id_map.get(slug) if slug else None


def _join_names(items: list[str]) -> str:
    if not items:
        return ""
    if len(items) == 1:
        return items[0]
    if len(items) == 2:
        return f"{items[0]} and {items[1]}"
    return f"{', '.join(items[:-1])}, and {items[-1]}"


def recommend_for_user(
    watched: list[dict] | None = None,
    favorites: list | None = None,
    limit: int = 18,
) -> dict:
    bundle = get_bundle()
    catalog_slim = bundle["catalog_slim"]
    story_matrix = bundle["story_matrix"]
    key_map, id_map = _ensure_lookup(catalog_slim)

    weights_by_idx: dict[int, float] = {}
    seed_meta: dict[int, tuple[float, dict]] = {}

    watched_list = [w for w in (watched or []) if isinstance(w, dict)][:40]
    watched_list.sort(key=lambda w: float(w.get("updatedAt") or 0), reverse=True)

    for rank, w in enumerate(watched_list):
        idx = _resolve_index(w, key_map, id_map)
        if idx is None:
            continue
        recency = math.exp(-rank * 0.24)
        seconds = max(0.0, min(float(w.get("watchSeconds") or 0), 14400.0))
        episodes = max(1, min(int(w.get("episodesWatched") or 1), 30))
        views = max(1, min(int(w.get("views") or 1), 20))
        event_type = str(w.get("eventType") or "watch").lower()
        engagement = 0.85 + min(1.3, math.log1p(seconds / 25.0) * 0.36) + min(0.65, (episodes - 1) * 0.2) + min(0.35, (views - 1) * 0.12)
        scale = 0.35 if event_type == "detail" else 1.0
        w_val = recency * engagement * scale
        weights_by_idx[idx] = weights_by_idx.get(idx, 0.0) + w_val
        if idx not in seed_meta or w_val > seed_meta[idx][0]:
            seed_meta[idx] = (w_val, catalog_slim[idx])

    for fav in (favorites or [])[:40]:
        idx = _resolve_index(fav, key_map, id_map)
        if idx is None:
            continue
        w_val = 1.55
        weights_by_idx[idx] = weights_by_idx.get(idx, 0.0) + w_val
        if idx not in seed_meta:
            seed_meta[idx] = (w_val, catalog_slim[idx])

    if not weights_by_idx:
        return {
            "ready": False,
            "tasteSummary": "",
            "topGenres": [],
            "topMoods": [],
            "seeds": [],
            "items": [],
        }

    seed_indices = list(weights_by_idx.keys())
    seed_weights = np.array([weights_by_idx[i] for i in seed_indices], dtype=np.float64)

    # Weighted centroid vector in the scikit-learn TF-IDF feature space
    sub_mat = story_matrix[seed_indices]
    user_vec = np.asarray(sub_mat.T.dot(seed_weights)).ravel()
    norm = float(np.linalg.norm(user_vec))
    if norm > 0:
        user_vec = user_vec / norm

    tfidf_sims = np.asarray(story_matrix.dot(user_vec)).ravel()

    # Genre rarity IDF so niche genres (Sci-Fi, Mystery, Crime) carry more weight than broad Drama/Comedy
    total_docs = max(1, len(catalog_slim))
    genre_df: Counter[str] = Counter()
    for it in catalog_slim:
        for g in set(it.get("genres") or []):
            genre_df[str(g)] += 1
    genre_idf = {g: math.log((total_docs + 1) / (df + 0.5)) for g, df in genre_df.items()}

    # Learned genre, mood, and story-preference distributions
    genre_weights: Counter[str] = Counter()
    mood_weights: Counter[str] = Counter()
    pref_weights: Counter[str] = Counter()
    for idx, w_val in weights_by_idx.items():
        it = catalog_slim[idx]
        for g in it.get("genres") or []:
            genre_weights[str(g)] += w_val * genre_idf.get(str(g), 1.0)
        for m in it.get("moods") or []:
            mood_weights[str(m)] += w_val
        for p in it.get("preferences") or []:
            pref_weights[str(p)] += w_val

    top_user_genres = {g for g, _ in genre_weights.most_common(4)}
    top_user_genre_sum = sum(genre_weights[g] for g in top_user_genres) or 1.0
    mood_sum = sum(mood_weights.values()) or 1.0
    pref_sum = sum(pref_weights.values()) or 1.0

    # Find each candidate's closest seed title for clear attribution
    seed_sim_matrix = (story_matrix @ sub_mat.T).toarray() if len(seed_indices) else None
    seen_set = set(seed_indices)

    candidates = []
    for i, item in enumerate(catalog_slim):
        if i in seen_set:
            continue
        cos_val = max(0.0, float(tfidf_sims[i]))
        item_genres = set(str(g) for g in (item.get("genres") or []))
        item_moods = set(str(m) for m in (item.get("moods") or []))
        item_prefs = set(str(p) for p in (item.get("preferences") or []))

        # Weighted Jaccard over user's learned top genres so 1-tag daytime shows don't game the score
        shared_g = item_genres & top_user_genres
        if not shared_g and cos_val < 0.08:
            continue
        shared_gw = sum(genre_weights.get(g, 0.0) for g in shared_g)
        extra_gw = sum(genre_idf.get(g, 1.0) * 0.4 for g in (item_genres - top_user_genres))
        g_score = shared_gw / (top_user_genre_sum + extra_gw) if top_user_genre_sum else 0.0

        m_score = sum(mood_weights.get(m, 0.0) for m in item_moods) / mood_sum if item_moods and mood_weights else 0.0
        p_score = sum(pref_weights.get(p, 0.0) for p in item_prefs) / pref_sum if item_prefs and pref_weights else 0.0
        plot_signal = min(1.0, cos_val * 2.8)
        if plot_signal < 0.08 and g_score < 0.35:
            continue

        plot_len_factor = 0.55 if len(str(item.get("plot") or "")) < 45 else 1.0
        rating_val = max(0.0, min(1.0, (float(item.get("rating") or 6.5) - 4.0) / 6.0))

        score = (0.58 * plot_signal + 0.24 * g_score + 0.08 * m_score + 0.04 * p_score + 0.06 * rating_val) * plot_len_factor
        if score <= 0.10:
            continue
        candidates.append((score, i, cos_val, g_score))

    candidates.sort(key=lambda x: x[0], reverse=True)
    pool = candidates[: max(80, limit * 5)]

    # MMR diversity reranking over top pool so picks stay varied yet deeply relevant
    selected: list[tuple[float, int, float, float]] = []
    if pool:
        pool_indices = [p[1] for p in pool]
        pool_mat = story_matrix[pool_indices]
        pair_sims = (pool_mat @ pool_mat.T).toarray()
        used = [False] * len(pool)
        lam = 0.78

        for _ in range(min(limit, len(pool))):
            best_pos = -1
            best_mmr = -1e9
            selected_positions = []
            for pos, (_, idx_cand, _, _) in enumerate(pool):
                if used[pos]:
                    continue
                rel = pool[pos][0]
                max_redundancy = 0.0
                if selected:
                    # Look up similarity to already selected positions
                    for s_pos in [k for k, u in enumerate(used) if u]:
                        sim = float(pair_sims[pos, s_pos])
                        if sim > max_redundancy:
                            max_redundancy = sim
                mmr = lam * rel - (1.0 - lam) * max_redundancy
                if mmr > best_mmr:
                    best_mmr = mmr
                    best_pos = pos
            if best_pos < 0:
                break
            used[best_pos] = True
            selected.append(pool[best_pos])

    top_seeds = [
        item for _, (_, item) in sorted(seed_meta.items(), key=lambda kv: kv[1][0], reverse=True)[:3]
    ]
    top_genres = [g for g, _ in genre_weights.most_common(3)]
    top_moods = [m for m, _ in mood_weights.most_common(2)]

    seed_names = [str(s.get("title") or "") for s in top_seeds if s.get("title")]
    display_genres = ["Sci-Fi" if g == "Science Fiction" else g for g in top_genres]
    if seed_names and display_genres:
        taste_summary = (
            f"Learned from {_join_names(seed_names[:2])} · "
            f"tuned for {_join_names(display_genres[:3])}"
        )
    elif display_genres:
        taste_summary = f"AI taste model tuned for {_join_names(display_genres[:3])}"
    else:
        taste_summary = "AI taste recommendations from your activity"

    results = []
    for base_score, idx, cos_val, g_score in selected:
        item = catalog_slim[idx]
        best_seed_title = seed_names[0] if seed_names else ""
        if seed_sim_matrix is not None and len(seed_indices):
            weighted_seed_hits = seed_sim_matrix[idx] * seed_weights
            best_pos = int(np.argmax(weighted_seed_hits))
            best_seed_title = str(catalog_slim[seed_indices[best_pos]].get("title") or best_seed_title)
        match_pct = int(max(72, min(98, round(68 + base_score * 58))))
        reason = f"{match_pct}% match · Like {best_seed_title}" if best_seed_title else f"{match_pct}% AI match"
        results.append({
            "tmdbId": item.get("tmdbId"),
            "type": item.get("type", "movie"),
            "title": item.get("title", ""),
            "year": item.get("year", ""),
            "rating": item.get("rating"),
            "matchPct": match_pct,
            "reason": reason,
        })

    return {
        "ready": bool(results),
        "tasteSummary": taste_summary,
        "topGenres": top_genres,
        "topMoods": top_moods,
        "seeds": [
            {"tmdbId": s.get("tmdbId"), "type": s.get("type"), "title": s.get("title")}
            for s in top_seeds
        ],
        "items": results,
    }
