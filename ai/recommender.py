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
import re
import threading
from collections import Counter
from datetime import date, datetime

import numpy as np

from ai.companion import get_bundle

_INDEX_LOCK = threading.Lock()
_KEY_TO_IDX: dict[tuple[str, str], int] | None = None
_ID_TO_IDX: dict[str, int] | None = None
_CONCEPT_SETS: list[set[str]] | None = None
_CONCEPT_DF: Counter[str] | None = None
_CONCEPT_LEN: int | None = None

# Mirrors js/release.js so the server never recommends an unreleased title.
KNOWN_RELEASE_DATES = {
    ("movie", "1170608"): "2026-12-18",  # Dune: Part Three
}


def _is_upcoming(item: dict) -> bool:
    if item.get("comingSoon") is True:
        return True
    status = str(item.get("status") or "").strip().lower()
    if status in {"upcoming", "planned", "in production", "post production", "rumored", "announced"}:
        return True
    mtype = "tv" if item.get("type") == "tv" else "movie"
    known = KNOWN_RELEASE_DATES.get((mtype, str(item.get("tmdbId") or "")))
    release = item.get("releaseDate") or known
    if release:
        try:
            if datetime.fromisoformat(str(release)).date() > date.today():
                return True
        except ValueError:
            pass
    try:
        return int(item.get("year") or 0) > date.today().year
    except (TypeError, ValueError):
        return False

# Story concepts mirror the browser engine so the server and the instant local
# fallback rank titles the same way. Broad words ("team", "history") are
# deliberately absent: they used to connect a cooking show to Chernobyl.
CONCEPTS: dict[str, list[str]] = {
    "space": ["space", "spaceship", "spacecraft", "astronaut", "astronauts", "mars", "planet", "planets",
              "galaxy", "galaxies", "wormhole", "orbit", "cosmos", "cosmic", "alien", "aliens", "starship",
              "moon", "interstellar", "rocket", "universe", "nasa"],
    "survival": ["survive", "survives", "survival", "surviving", "stranded", "marooned"],
    "heist": ["heist", "heists", "rob", "robs", "robbery", "robber", "bank", "thief", "thieves", "steal",
              "steals", "vault", "crew"],
    "revenge": ["revenge", "avenge", "vengeance", "payback", "assassin", "assassins", "hitman", "killer",
                "killers", "murder", "murderer"],
    "romance": ["love", "loves", "romance", "romantic", "relationship", "relationships", "marriage",
                "married", "wedding", "couple", "couples", "affair"],
    "family": ["family", "families", "father", "mother", "daughter", "son", "parents", "child",
               "children", "brother", "sister", "siblings"],
    "war": ["war", "wars", "soldier", "soldiers", "army", "battle", "battles", "combat", "military", "troops"],
    "crime": ["crime", "crimes", "criminal", "criminals", "police", "detective", "cop", "cops", "drug",
              "drugs", "cartel", "mafia", "gang", "gangster", "investigation"],
    "magic": ["magic", "magical", "wizard", "wizards", "witch", "witches", "spell", "spells", "dragon",
              "dragons", "kingdom", "curse", "fairy"],
    "superhero": ["superhero", "superheroes", "heroes", "villain", "villains", "mutant", "mutants",
                  "comic", "mask", "powers"],
    "apocalypse": ["apocalypse", "apocalyptic", "disaster", "extinction", "survivors", "plague", "virus",
                   "outbreak", "collapse"],
    "disaster": ["catastrophe", "catastrophes", "catastrophic", "meltdown", "reactor", "radiation",
                 "nuclear", "earthquake", "tsunami", "hurricane", "flood", "volcano", "wildfire"],
    "school": ["school", "student", "students", "teacher", "college", "campus", "teen", "teenager",
               "teenagers", "class"],
    "sports": ["sport", "sports", "coach", "player", "players", "championship", "boxing", "football",
               "basketball", "baseball"],
    "music": ["music", "musician", "musicians", "band", "singer", "song", "songs", "concert", "dance", "dancer"],
    "time": ["time", "travel", "loop", "memory", "memories", "dream", "dreams", "past", "future"],
    "ocean": ["ocean", "sea", "ship", "ships", "boat", "submarine", "water", "beach"],
    "spy": ["spy", "spies", "agent", "agents", "espionage", "intelligence", "cia", "mi6", "mission"],
    "legal": ["lawyer", "lawyers", "court", "trial", "judge", "legal", "law"],
    "prison": ["prison", "jail", "inmate", "inmates", "escape", "escapes", "guard"],
}


def _stem(token: str) -> str:
    if len(token) <= 4:
        return token
    if token.endswith("ies"):
        return token[:-3] + "y"
    if token.endswith("sses"):
        return token[:-2]
    if token.endswith("s") and not token.endswith("ss") and not token.endswith("us"):
        return token[:-1]
    return token


_TOKEN_CONCEPTS: dict[str, list[str]] = {}
for _concept, _words in CONCEPTS.items():
    for _word in _words:
        _TOKEN_CONCEPTS.setdefault(_stem(_word), []).append(_concept)


def _concept_data(catalog_slim: list[dict]) -> tuple[list[set[str]], Counter[str]]:
    global _CONCEPT_SETS, _CONCEPT_DF, _CONCEPT_LEN
    with _INDEX_LOCK:
        if _CONCEPT_SETS is not None and _CONCEPT_DF is not None and _CONCEPT_LEN == len(catalog_slim):
            return _CONCEPT_SETS, _CONCEPT_DF
        sets: list[set[str]] = []
        df: Counter[str] = Counter()
        for item in catalog_slim:
            tokens = re.findall(r"[a-z0-9]+", str(item.get("plot") or "").lower())
            concepts = {c for token in tokens for c in _TOKEN_CONCEPTS.get(_stem(token), [])}
            sets.append(concepts)
            for concept in concepts:
                df[concept] += 1
        _CONCEPT_SETS = sets
        _CONCEPT_DF = df
        _CONCEPT_LEN = len(catalog_slim)
        return sets, df


def _concept_idf(concept: str, df: Counter[str], total_docs: int) -> float:
    return math.log((total_docs + 1) / (df.get(concept, 1) + 0.5))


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
        if idx is None or _is_upcoming(catalog_slim[idx]):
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
        if idx is None or _is_upcoming(catalog_slim[idx]):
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
    concept_sets, concept_df = _concept_data(catalog_slim)
    genre_df: Counter[str] = Counter()
    for it in catalog_slim:
        for g in set(it.get("genres") or []):
            genre_df[str(g)] += 1
    genre_idf = {g: math.log((total_docs + 1) / (df + 0.5)) for g, df in genre_df.items()}

    # Learned genre, mood, and story-preference distributions
    genre_weights: Counter[str] = Counter()
    mood_weights: Counter[str] = Counter()
    pref_weights: Counter[str] = Counter()
    concept_weights: Counter[str] = Counter()
    for idx, w_val in weights_by_idx.items():
        it = catalog_slim[idx]
        for g in it.get("genres") or []:
            genre_weights[str(g)] += w_val * genre_idf.get(str(g), 1.0)
        for m in it.get("moods") or []:
            mood_weights[str(m)] += w_val
        for p in it.get("preferences") or []:
            pref_weights[str(p)] += w_val
        for c in concept_sets[idx]:
            concept_weights[c] += w_val * _concept_idf(c, concept_df, total_docs)

    top_user_genres = {g for g, _ in genre_weights.most_common(4)}
    top_user_genre_sum = sum(genre_weights[g] for g in top_user_genres) or 1.0
    mood_sum = sum(mood_weights.values()) or 1.0
    pref_sum = sum(pref_weights.values()) or 1.0
    concept_sum = sum(concept_weights.values()) or 1.0
    user_concepts = set(concept_weights)

    # Find each candidate's closest seed title for clear attribution
    seed_sim_matrix = (story_matrix @ sub_mat.T).toarray() if len(seed_indices) else None
    seen_set = set(seed_indices)

    candidates = []
    for i, item in enumerate(catalog_slim):
        if i in seen_set or _is_upcoming(item):
            continue
        cos_val = max(0.0, float(tfidf_sims[i]))
        item_genres = set(str(g) for g in (item.get("genres") or []))
        item_moods = set(str(m) for m in (item.get("moods") or []))
        item_prefs = set(str(p) for p in (item.get("preferences") or []))

        # Weighted Jaccard over user's learned top genres so 1-tag daytime shows don't game the score
        shared_g = item_genres & top_user_genres
        shared_gw = sum(genre_weights.get(g, 0.0) for g in shared_g)
        extra_gw = sum(genre_idf.get(g, 1.0) * 0.4 for g in (item_genres - top_user_genres))
        g_score = shared_gw / (top_user_genre_sum + extra_gw) if top_user_genre_sum else 0.0

        m_score = sum(mood_weights.get(m, 0.0) for m in item_moods) / mood_sum if item_moods and mood_weights else 0.0
        p_score = sum(pref_weights.get(p, 0.0) for p in item_prefs) / pref_sum if item_prefs and pref_weights else 0.0
        shared_concepts = concept_sets[i] & user_concepts
        c_score = sum(concept_weights.get(c, 0.0) for c in shared_concepts) / concept_sum if shared_concepts else 0.0
        plot_signal = min(1.0, cos_val * 3.2)

        # Precision gate: plot language or two shared concepts. Broad genre and
        # mood alone only qualify when two genres and a preference profile line
        # up, which keeps single-genre noise out of the rail.
        strong_plot = cos_val >= 0.05
        strong_concept = len(shared_concepts) >= 2 and c_score >= 0.18
        strong_lane = (
            len(shared_g) >= 2
            and g_score >= 0.55
            and m_score >= 0.25
            and p_score >= 0.35
            and float(item.get("rating") or 0) >= 6.8
        )
        if not (strong_plot or strong_concept or strong_lane):
            continue
        if not shared_g and cos_val < 0.06 and not strong_concept:
            continue
        if float(item.get("rating") or 0) < 5.5:
            continue

        plot_len_factor = 0.55 if len(str(item.get("plot") or "")) < 45 else 1.0
        rating_val = max(0.0, min(1.0, (float(item.get("rating") or 6.5) - 4.0) / 6.0))

        score = (
            0.46 * plot_signal
            + 0.18 * c_score
            + 0.16 * g_score
            + 0.10 * m_score
            + 0.06 * p_score
            + 0.04 * rating_val
        ) * plot_len_factor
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
        used_titles: set[str] = set()
        lam = 0.78

        for _ in range(min(limit, len(pool))):
            best_pos = -1
            best_mmr = -1e9
            for pos, (_, idx_cand, _, _) in enumerate(pool):
                if used[pos]:
                    continue
                title_key = str(catalog_slim[idx_cand].get("title") or "").strip().lower()
                if title_key in used_titles:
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
            used_titles.add(str(catalog_slim[pool[best_pos][1]].get("title") or "").strip().lower())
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

    max_score = max((s[0] for s in selected), default=1.0)
    min_score = min((s[0] for s in selected), default=1.0)
    score_span = max(0.0001, max_score - min_score)

    results = []
    for rank, (base_score, idx, cos_val, g_score) in enumerate(selected):
        item = catalog_slim[idx]
        best_seed_title = seed_names[0] if seed_names else ""
        if seed_sim_matrix is not None and len(seed_indices):
            weighted_seed_hits = seed_sim_matrix[idx] * seed_weights
            best_pos = int(np.argmax(weighted_seed_hits))
            best_seed_title = str(catalog_slim[seed_indices[best_pos]].get("title") or best_seed_title)
        rank_norm = 1.0 - rank / (len(selected) - 1) if len(selected) > 1 else 1.0
        score_norm = (base_score - min_score) / score_span
        match_pct = int(max(72, min(97, round(72 + 25 * (rank_norm * 0.62 + score_norm * 0.38)))))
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
