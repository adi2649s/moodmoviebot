#!/usr/bin/env python3
"""
MoodMovieBot Cinema Companion runtime — works 100% independently on any website
without paid API keys or Ollama.

Combines:
  1. Trained scikit-learn emotion & intent classifiers (ai/chatbot_model.pkl)
  2. Built-in TF-IDF + trope/era/rating catalog recommender across 4,700+ titles
  3. Live multi-source web scraper (Wikipedia + TVmaze + DuckDuckGo)
  4. Spoiler Shield (safe mid-watch setup vs. full ending/post-credits breakdown)
  5. Multi-mode conversation engine (Recommend, Discuss, Debate) with memory
  6. Optional configured remote/local acceleration with graceful standalone fallback
"""

from __future__ import annotations

import hashlib
import json
import os
import pickle
import re
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer

from ai.train_chatbot import EXAMPLES_PATH, HASH_PATH, MODEL_PATH, train_and_save
from ai.web_scraper import fetch_story_knowledge

OLLAMA_CHAT_URL = "http://127.0.0.1:11434/api/chat"
OLLAMA_TAGS_URL = "http://127.0.0.1:11434/api/tags"
GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions"
GROQ_DEFAULT_MODEL = "openai/gpt-oss-120b"
GROQ_FAST_MODEL = "openai/gpt-oss-20b"
ALLOWED_MODELS = {"qwen3.5:4b", "qwen3.5:2b", "deep", "fast"}
ALLOWED_MODES = {"auto", "recommend", "discuss", "debate"}
DEFAULT_MODEL = "deep"

EMOTION_PROFILES = {
    "heartbroken": {
        "label": "Deeply Moved · Empathetic",
        "tone": "gentle, tender, emotionally resonant",
        "directive": (
            "The user is feeling heartbroken or deeply moved. Meet their emotion with genuine human warmth first, "
            "validate the ache of the story, and reflect gently on why that sacrifice or goodbye hits so hard."
        ),
    },
    "thrilled": {
        "label": "Wired · Hyped",
        "tone": "energetic, intense, vivid",
        "directive": (
            "The user is buzzing from tension or a twist. Match their excitement and dissect the exact turning point "
            "or screenplay payoff that made the scene hit like lightning."
        ),
    },
    "confused": {
        "label": "Focused · Story Detective",
        "tone": "clear, sharp, reassuring",
        "directive": (
            "The user is confused about the plot or ending. Untangle the exact events and timeline step by step using "
            "the grounded story facts, then lay out the strongest competing interpretation."
        ),
    },
    "frustrated_critical": {
        "label": "Passionate · Ready to Debate",
        "tone": "bold, articulate, emotionally honest",
        "directive": (
            "The user is annoyed or critical of the plot or ending. Respect their critique, then step up with a sharp, "
            "passionate counter-argument grounded in character psychology and thematic setup—or concede fair script flaws honestly."
        ),
    },
    "awed": {
        "label": "In Awe · Reflective",
        "tone": "poetic, admiring, expansive",
        "directive": (
            "The user is in awe of the filmmaking or emotional scale. Share that sense of wonder and unpack the "
            "deeper philosophical idea behind the sequence."
        ),
    },
    "romantic_nostalgic": {
        "label": "Wistful · Warm",
        "tone": "intimate, wistful, perceptive",
        "directive": (
            "The user is feeling romantic longing or nostalgia. Reflect softly on unspoken subtext, timing, memory, "
            "and bittersweet human connection."
        ),
    },
    "curious_analytical": {
        "label": "Curious · Deep Dive",
        "tone": "insightful, incisive, conversational",
        "directive": (
            "The user wants thoughtful analysis, recommendations, or comparison. Be sharp, concrete, and conversational "
            "without sounding like a textbook."
        ),
    },
    "playful_banter": {
        "label": "Playful · Sparring",
        "tone": "witty, lively, spirited",
        "directive": (
            "The user wants playful banter or debate. Smile back, keep it brisk, and challenge or defend their hot take "
            "using concrete details from the story."
        ),
    },
    "heavy_reflective": {
        "label": "Gentle · Comforting",
        "tone": "calm, supportive, grounded",
        "directive": (
            "The user sounds low, drained, or heavy-hearted. Be a steady, empathetic companion—don't force fake cheer, "
            "acknowledge how they feel, and offer gentle company or soothing movie picks if helpful."
        ),
    },
}

MODE_DIRECTIVES = {
    "recommend": (
        "MODE: RECOMMEND. Focus on curating sharp, honest movie/TV recommendations from the catalog below. "
        "Respect every requested trope, genre, era, type (movie vs. series), and rating floor. "
        "If nothing in the catalog truly matches a specific ask, say so honestly instead of padding with unrelated picks."
    ),
    "discuss": (
        "MODE: DISCUSS. You are watching or unpacking a film side-by-side with the user. "
        "Talk warmly and insightfully about scenes, characters, motivations, cinematography, cast, and themes. "
        "Ask one engaging follow-up question to keep the dialogue flowing naturally."
    ),
    "debate": (
        "MODE: DEBATE. Play a sharp, fun film critic sparring partner. Take a clear stance, stress-test hot takes, "
        "flag real plot holes or defend bold creative swings with concrete story evidence, and invite a comeback."
    ),
}

_MODEL_LOCK = threading.Lock()
_BUNDLE: dict | None = None


def get_bundle(force_reload: bool = False) -> dict:
    global _BUNDLE
    with _MODEL_LOCK:
        if _BUNDLE is not None and not force_reload:
            return _BUNDLE
        if not MODEL_PATH.exists():
            train_and_save()
        data = MODEL_PATH.read_bytes()
        expected = HASH_PATH.read_text(encoding="utf-8").strip() if HASH_PATH.exists() else ""
        if hashlib.sha256(data).hexdigest() != expected:
            raise RuntimeError("Model hash mismatch: retrain with `python3 -m ai.train_chatbot`")
        _BUNDLE = pickle.loads(data)
        return _BUNDLE


def _sanitize_movie_ctx(movie_ctx: dict | None, catalog_slim: list[dict]) -> dict:
    if not isinstance(movie_ctx, dict):
        return {}
    tmdb_id = movie_ctx.get("tmdbId")
    mtype = "tv" if movie_ctx.get("type") == "tv" else "movie"
    matched = None
    if tmdb_id is not None:
        matched = next(
            (it for it in catalog_slim if str(it.get("tmdbId")) == str(tmdb_id) and it.get("type") == mtype),
            None,
        )
    base = dict(matched) if matched else {}
    title = re.sub(r"[\x00-\x1f<>]", "", str(base.get("title") or movie_ctx.get("title") or "")).strip()[:120]
    plot = re.sub(r"[\x00-\x1f<>]", "", str(base.get("plot") or movie_ctx.get("plot") or "")).strip()[:900]
    year = re.sub(r"[^0-9\-]", "", str(base.get("year") or movie_ctx.get("year") or "")).strip()[:10]
    genres = base.get("genres") or (movie_ctx.get("genres") if isinstance(movie_ctx.get("genres"), list) else [])
    genres = [str(g)[:32] for g in genres[:6]]
    poster = str(base.get("poster") or movie_ctx.get("poster") or "").strip()[:240]
    rating = base.get("rating") if base.get("rating") is not None else movie_ctx.get("rating")
    season = movie_ctx.get("season")
    episode = movie_ctx.get("episode")
    return {
        "tmdbId": tmdb_id,
        "type": mtype,
        "title": title,
        "year": year,
        "rating": rating,
        "genres": genres,
        "plot": plot,
        "poster": poster,
        "season": int(season) if str(season or "").isdigit() else None,
        "episode": int(episode) if str(episode or "").isdigit() else None,
        "episodeName": str(movie_ctx.get("episodeName") or "").strip()[:120],
    }


def analyze_user_message(text: str) -> dict:
    bundle = get_bundle()
    clean = (text or "").strip() or "Tell me about this movie"

    emo_pipe = bundle["emotion_pipe"]
    int_pipe = bundle["intent_pipe"]

    emo_probs = emo_pipe.predict_proba([clean])[0]
    emo_classes = emo_pipe.classes_
    best_idx = int(np.argmax(emo_probs))
    emotion = str(emo_classes[best_idx])
    confidence = float(emo_probs[best_idx])

    int_probs = int_pipe.predict_proba([clean])[0]
    int_classes = int_pipe.classes_
    intent = str(int_classes[int(np.argmax(int_probs))])

    profile = EMOTION_PROFILES.get(emotion, EMOTION_PROFILES["curious_analytical"])
    return {
        "emotion": emotion,
        "confidence": round(confidence, 2),
        "intent": intent,
        "botFeeling": profile["label"],
        "tone": profile["tone"],
        "directive": profile["directive"],
    }


_AMBIGUOUS_SINGLE_WORDS = {
    "dark", "good", "love", "life", "lost", "home", "blue", "red", "time", "fall",
    "smile", "trap", "help", "alone", "evil", "true", "wild", "slow", "fast",
    "her", "him", "up", "us", "it", "go", "me", "if", "one", "two", "run", "heat",
    "rush", "drive", "crash", "moon", "soul", "hope", "room", "prey", "nope", "sing",
    "chef", "cars", "salt", "glow", "beef", "you", "see", "all", "new", "old", "big",
}

_SHORT_TITLE_CUE_RE = re.compile(
    r"(?:movie|film|show|series|watch(?:ing)?|about|ending of|plot of|cast of|director of|explain|review of|seen|compare|discuss|love|loved|hated|like)\s+(?:the\s+)?$",
    re.IGNORECASE,
)


def _find_mentioned_titles(text: str, catalog_slim: list[dict], limit: int = 2) -> list[dict]:
    raw_text = text or ""
    lower = re.sub(r"[^a-z0-9\s:]", " ", raw_text.lower())
    is_rec_ask = bool(re.search(
        r"\b(recommend|suggest|looking for|find me|give me|want|got any|any good|mood|watch|something|movies?|films?|shows?|series)\b",
        lower,
    ))
    matches: list[tuple[int, int, int, dict]] = []
    for item in catalog_slim:
        t = (item.get("title") or "").strip()
        tl = t.lower()
        if len(tl) < 2:
            continue
        is_short = len(tl) <= 3
        is_ambig = tl in _AMBIGUOUS_SINGLE_WORDS or is_short
        m = re.search(rf"(?<![a-z0-9]){re.escape(tl)}(?![a-z0-9])", lower)
        if not m:
            continue
        exact_case = bool(re.search(rf"(?<![A-Za-z0-9]){re.escape(t)}(?![A-Za-z0-9])", raw_text))
        prefix_before = raw_text[max(0, m.start() - 28):m.start()]
        has_cue = bool(_SHORT_TITLE_CUE_RE.search(prefix_before))

        if is_short:
            # Only match ultra-short titles like "Her", "Up", "Us", "It" when explicitly
            # cued (e.g. "ending of her", "watching up") or exact capitalized standalone cue.
            if not (has_cue or (exact_case and not is_rec_ask and len(raw_text.split()) <= 6)):
                continue
        elif is_ambig:
            if is_rec_ask and not exact_case and not has_cue:
                continue
            if not exact_case and not has_cue and len(raw_text.split()) > 5:
                continue

        rating_bonus = int(float(item.get("rating") or 0) * 10)
        cue_bonus = 20 if (exact_case or has_cue) else 0
        matches.append((len(tl), cue_bonus + rating_bonus, m.start(), item))

    matches.sort(key=lambda x: (-x[0], -x[1], x[2]))

    picked: list[dict] = []
    used_spans: list[tuple[int, int]] = []
    for length, _, pos, item in matches:
        span = (pos, pos + length)
        if any(not (span[1] <= s[0] or span[0] >= s[1]) for s in used_spans):
            continue
        used_spans.append(span)
        picked.append(item)
        if len(picked) >= limit:
            break
    return picked


def _extract_unlisted_subject(text: str) -> str:
    """Pull an explicit unlisted movie/show name from quoted titles or lowercase/capitalized cues."""
    quoted = re.findall(r'["“\']([^"”\']{2,48})["”\']', text or "")
    if quoted:
        return quoted[0].strip()

    skip = {
        "honestly", "wait", "why", "what", "how", "who", "where", "when", "explain",
        "compare", "could", "tell", "should", "would", "recommend", "suggest", "okay",
        "something", "anything", "movie", "movies", "film", "films", "show", "shows",
        "series", "this", "that", "these", "those", "the", "a", "an", "some", "good",
        "best", "great", "scary", "funny", "sad", "aliens", "alien", "heist", "tonight",
    }
    cue_patterns = [
        r"(?:ending of|plot of|cast of|director of|review of|explain|about|seen|watch(?:ing)?|called|discuss)\s+([A-Za-z0-9][A-Za-z0-9:'\- ]{1,42}?)(?:\?|$|\.|,|\s+(?:ending|plot|season|movie|show|film|cast|director|vs|and|spoiler))",
        r"\b([A-Z][A-Za-z0-9:'\-]+(?:\s+[A-Z0-9][A-Za-z0-9:'\-]+){1,4})\b",
    ]
    for pat in cue_patterns:
        m = re.search(pat, text or "", flags=re.IGNORECASE if pat.startswith("(?:ending") else 0)
        if m:
            cand = m.group(1).strip(" ?!.,")
            words = cand.split()
            if not words:
                continue
            if words[0].lower() in skip:
                continue
            if len(cand) >= 2 and all(w.lower() not in {"me", "you", "it", "this", "that"} for w in words[:1]):
                # Don't accidentally capture trope queries as movie titles
                if not re.search(r"\b(sci-fi|thriller|horror|comedy|romance|hidden gem|time travel|aliens?|heist|rated)\b", cand, re.I):
                    return cand.title() if cand.islower() else cand
    return ""


def _resolve_target_from_context(
    user_message: str,
    history: list[dict],
    movie_ctx: dict,
    catalog_slim: list[dict],
    chat_mode: str = "auto",
) -> tuple[dict | None, str, list[dict]]:
    """Resolve active movie/show from current message, page context, or recent history."""
    mentioned_list = _find_mentioned_titles(user_message, catalog_slim, limit=2)
    if mentioned_list:
        return mentioned_list[0], "", mentioned_list

    # In explicit recommend mode, don't treat a generic phrase as an unlisted title
    if chat_mode != "recommend":
        unlisted = _extract_unlisted_subject(user_message)
        if unlisted:
            return None, unlisted, []

    if movie_ctx.get("title"):
        return None, "", []

    # Check conversation history backwards for continuity across follow-ups
    for turn in reversed(history or []):
        content = str(turn.get("content") or "")
        if not content:
            continue
        hist_found = _find_mentioned_titles(content, catalog_slim, limit=1)
        if hist_found:
            return hist_found[0], "", hist_found
        hist_unlisted = _extract_unlisted_subject(content)
        if hist_unlisted:
            return None, hist_unlisted, []

    return None, "", []


_GENRE_HINTS = {
    "comedy": "Comedy", "funny": "Comedy", "hilarious": "Comedy", "romcom": "Comedy", "rom-com": "Comedy",
    "horror": "Horror", "scary": "Horror", "spooky": "Horror", "slasher": "Horror", "creep": "Horror",
    "thriller": "Thriller", "suspense": "Thriller", "gripping": "Thriller",
    "sci-fi": "Science Fiction", "science fiction": "Science Fiction", "scifi": "Science Fiction", "sci fi": "Science Fiction",
    "romance": "Romance", "romantic": "Romance", "love story": "Romance",
    "action": "Action", "drama": "Drama", "mystery": "Mystery", "whodunit": "Mystery",
    "animation": "Animation", "animated": "Animation", "anime": "Anime",
    "fantasy": "Fantasy", "crime": "Crime", "adventure": "Adventure", "documentary": "Documentary",
    "war": "War", "history": "History", "historical": "History", "music": "Music", "musical": "Music",
    "family": "Family", "western": "Western",
}

_TROPE_CLUSTERS: dict[str, tuple[list[str], list[str]]] = {
    # trigger keywords -> plot/title search terms
    "aliens": (
        ["alien", "aliens", "extraterrestrial", "ufo", "first contact", "invasion", "martian", "xenomorph", "predator", "et"],
        ["alien", "extraterrestrial", "first contact", "species", "invasion", "ufo", "arrival", "cosmos", "spacecraft", "planet", "predator", "martian"],
    ),
    "time_travel": (
        ["time travel", "time loop", "timeloop", "temporal", "paradox", "back in time", "rewind", "timeline"],
        ["time travel", "time loop", "loop", "timeline", "temporal", "past", "future", "paradox", "decade", "year", "reset"],
    ),
    "heist": (
        ["heist", "robbery", "rob a bank", "vault", "con artist", "capers", "caper", "ocean's", "steal"],
        ["heist", "rob", "robbery", "bank", "vault", "thief", "thieves", "steal", "con", "crew", "mastermind"],
    ),
    "revenge": (
        ["revenge", "payback", "vengeance", "vigilante", "avenge"],
        ["revenge", "avenge", "vengeance", "payback", "assassin", "murder", "kill", "justice", "betray"],
    ),
    "space": (
        ["space", "mars", "astronaut", "galaxy", "wormhole", "interstellar", "orbit", "cosmos", "nasa", "moon"],
        ["space", "astronaut", "mars", "planet", "galaxy", "wormhole", "orbit", "ship", "mission", "cosmos", "moon", "nasa"],
    ),
    "mind_bending": (
        ["mind-bending", "mind bending", "mindbending", "mindfuck", "dream", "simulation", "reality", "twist", "inception"],
        ["dream", "memory", "reality", "twist", "simulation", "illusion", "hallucination", "consciousness", "mind", "paradox", "identity"],
    ),
    "ai_robot": (
        ["robot", "robots", "ai ", "artificial intelligence", "android", "cyborg", "cyberpunk", "dystopian", "dystopia"],
        ["robot", "artificial intelligence", "ai", "android", "cyborg", "machine", "cyberpunk", "dystopia", "humanoid", "virtual"],
    ),
    "apocalypse": (
        ["zombie", "zombies", "apocalypse", "post-apocalyptic", "post apocalyptic", "virus", "outbreak", "pandemic", "extinction"],
        ["zombie", "apocalypse", "virus", "outbreak", "survivor", "pandemic", "infected", "extinction", "wasteland", "collapse"],
    ),
    "cozy": (
        ["cozy", "comfort", "comforting", "feel-good", "feel good", "wholesome", "healing", "warm", "gentle", "soothing"],
        ["friend", "friendship", "family", "warm", "heart", "life", "love", "dream", "home", "small town", "music", "hope"],
    ),
    "prison": (
        ["prison", "jail", "escape", "inmate"],
        ["prison", "jail", "inmate", "escape", "warden", "cell", "convict"],
    ),
    "legal": (
        ["courtroom", "lawyer", "legal", "trial", "judge"],
        ["lawyer", "court", "trial", "judge", "attorney", "jury", "verdict", "legal", "justice"],
    ),
    "samurai": (
        ["samurai", "martial arts", "kung fu", "ninja", "sword"],
        ["samurai", "martial", "warrior", "sword", "assassin", "clan", "honor", "fighter"],
    ),
    "shark_ocean": (
        ["shark", "sharks", "ocean", "submarine", "deep sea", "sea monster"],
        ["shark", "ocean", "sea", "submarine", "water", "island", "ship", "deep", "boat"],
    ),
    "spy": (
        ["spy", "espionage", "secret agent", "cia", "mi6", "undercover"],
        ["spy", "agent", "espionage", "cia", "mi6", "undercover", "intelligence", "operative", "mission"],
    ),
    "sports": (
        ["sports", "boxing", "football", "basketball", "chess", "racing", "f1", "cricket"],
        ["box", "boxing", "coach", "team", "champion", "chess", "race", "racing", "player", "tournament", "match", "cricket"],
    ),
    "korean": (
        ["korean", "k-drama", "kdrama", "seoul"],
        ["korean", "korea", "seoul"],
    ),
    "indian": (
        ["bollywood", "hindi", "indian", "india", "mumbai", "delhi"],
        ["india", "indian", "mumbai", "delhi", "hindi", "bollywood", "village", "punjab"],
    ),
}


def _parse_era_range(q_low: str) -> tuple[int | None, int | None]:
    m_dec = re.search(r"\b(19[5-9]0|20[0-2]0)s\b", q_low)
    if m_dec:
        start = int(m_dec.group(1))
        return start, start + 9
    m_short = re.search(r"\b([5-9]0)s\b", q_low)
    if m_short:
        start = 1900 + int(m_short.group(1))
        return start, start + 9
    if re.search(r"\b(recent|latest|new|modern|202\d)\b", q_low):
        m_yr = re.search(r"\b(202[0-6]|19\d\d|20[01]\d)\b", q_low)
        if m_yr:
            y = int(m_yr.group(1))
            return y, y
        return 2020, 2026
    if re.search(r"\b(classic|old school|vintage|retro)\b", q_low):
        return 1920, 1995
    m_yr = re.search(r"\b(19\d\d|20[0-2]\d)\b", q_low)
    if m_yr:
        y = int(m_yr.group(1))
        return y, y
    return None, None


def _parse_min_rating(q_low: str) -> float:
    m = re.search(r"(?:rated\s*(?:above|over)?\s*|above\s*|over\s*|minimum\s*|\b)([6-9](?:\.\d)?)\s*\+", q_low)
    if m:
        return float(m.group(1))
    m2 = re.search(r"(?:rated|rating|score)\s*(?:above|over|at least|>=?)\s*([6-9](?:\.\d)?)", q_low)
    if m2:
        return float(m2.group(1))
    if re.search(r"\b(hidden gem|underrated|masterpiece|critically acclaimed|top rated|best)\b", q_low):
        return 7.6
    return 0.0


def _search_catalog_recommendations(
    query: str,
    active_tmdb_id: str | int | None = None,
    mood_hint: str = "",
    exclude_titles: set[str] | None = None,
    limit: int = 4,
) -> tuple[list[dict], dict]:
    """Return (matching_items, search_diagnostics) with honest empty detection."""
    bundle = get_bundle()
    q_low = f" {(query or '').lower()} "
    want_genres = {g for k, g in _GENRE_HINTS.items() if k in q_low}
    want_type = (
        "tv" if re.search(r"\b(tv|show|shows|series|binge|season|seasons|k-drama|kdrama)\b", q_low)
        else ("movie" if re.search(r"\b(movie|movies|film|films)\b", q_low) else "")
    )
    era_min, era_max = _parse_era_range(q_low)
    min_rating = _parse_min_rating(q_low)
    want_hidden_gem = bool(re.search(r"\b(hidden gem|underrated|lesser known|overlooked)\b", q_low))

    active_tropes: list[tuple[str, list[str]]] = []
    for name, (triggers, terms) in _TROPE_CLUSTERS.items():
        if any(tr in q_low for tr in triggers):
            active_tropes.append((name, terms))

    q_text = f"{query} {mood_hint}".strip()
    q_vec = bundle["story_vec"].transform([q_text])
    base_scores = (bundle["story_matrix"] @ q_vec.T).toarray().ravel()
    excluded = {t.lower() for t in (exclude_titles or set())}

    scored: list[tuple[float, dict]] = []
    for idx, it in enumerate(bundle["catalog_slim"]):
        if active_tmdb_id and str(it.get("tmdbId")) == str(active_tmdb_id):
            continue
        if (it.get("title") or "").lower() in excluded:
            continue
        item_type = it.get("type", "movie")
        if want_type and item_type != want_type:
            continue

        year_str = str(it.get("year") or "")[:4]
        year_num = int(year_str) if year_str.isdigit() else 0
        if era_min is not None and era_max is not None:
            if not year_num or year_num < era_min or year_num > era_max:
                continue

        rating_val = float(it.get("rating") or 0)
        if min_rating > 0 and rating_val < min_rating:
            continue

        item_genres = set(it.get("genres") or [])
        item_moods = set(it.get("moods") or [])
        hay = f"{it.get('title', '')} {' '.join(item_genres)} {' '.join(item_moods)} {it.get('plot', '')}".lower()

        # Hard trope filter when user names a concrete story subject (e.g. aliens, heist, shark, zombie)
        trope_hits = 0
        strict_trope_names = {t for t, _ in active_tropes} - {"cozy", "mind_bending"}
        for name, terms in active_tropes:
            matched_terms = sum(
                1 for term in terms
                if re.search(rf"(?<![a-z]){re.escape(term)}(?![a-z])", hay)
            )
            if name in strict_trope_names and matched_terms == 0:
                trope_hits = -1
                break
            trope_hits += matched_terms
        if trope_hits < 0:
            continue

        s = float(base_scores[idx])
        if want_genres:
            overlap = len(want_genres & item_genres)
            if overlap == 0 and not active_tropes:
                continue
            s += 2.2 * overlap
        if active_tropes:
            s += 1.4 * min(4, trope_hits)
        if want_hidden_gem:
            # Slightly prefer strong ratings that aren't the single most obvious franchise blockbusters
            if 7.6 <= rating_val <= 8.7:
                s += 0.45
        if rating_val > 0:
            s += 0.12 * rating_val
        if "cozy" in {t for t, _ in active_tropes} and ({"Comedy", "Animation", "Family", "Romance"} & item_genres):
            s += 1.0
        if "mind_bending" in {t for t, _ in active_tropes} and ({"Science Fiction", "Mystery", "Thriller"} & item_genres):
            s += 0.8

        # Require meaningful relevance if there's no filter match at all
        if not want_genres and not active_tropes and era_min is None and min_rating == 0 and s < 0.08:
            continue
        scored.append((s, it))

    scored.sort(key=lambda x: x[0], reverse=True)
    # Deduplicate by lower title
    seen_titles: set[str] = set()
    final_items: list[dict] = []
    for _, it in scored:
        tk = (it.get("title") or "").strip().lower()
        if tk in seen_titles:
            continue
        seen_titles.add(tk)
        final_items.append(it)
        if len(final_items) >= limit:
            break

    diag = {
        "hasFilters": bool(want_genres or active_tropes or era_min is not None or min_rating > 0 or want_type),
        "tropes": [t for t, _ in active_tropes],
        "genres": sorted(want_genres),
        "type": want_type,
        "era": f"{era_min}-{era_max}" if era_min is not None else "",
        "minRating": min_rating,
        "noExactMatch": len(final_items) == 0,
    }
    return final_items, diag


def _load_matching_hints(emotion: str, intent: str, limit: int = 3) -> list[str]:
    if not EXAMPLES_PATH.exists():
        return []
    user_hints = []
    seed_hints = []
    for line in EXAMPLES_PATH.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
        except Exception:
            continue
        hint = (obj.get("ideal_hint") or "").strip()
        if not hint:
            continue
        score = int(obj.get("emotion") == emotion) * 2 + int(obj.get("intent") == intent)
        if score <= 0:
            continue
        entry = (score, obj.get("text", ""), hint)
        if obj.get("source") == "user_feedback":
            user_hints.append(entry)
        else:
            seed_hints.append(entry)

    user_hints.sort(key=lambda x: x[0], reverse=True)
    seed_hints.sort(key=lambda x: x[0], reverse=True)
    combined = (user_hints[:limit] + seed_hints)[:limit]
    return [f"- When user says \"{txt}\": {h}" for _, txt, h in combined]


def _split_sentences(text: str) -> list[str]:
    raw = re.split(r"(?<=[.!?])\s+", re.sub(r"\s+", " ", text or "").strip())
    return [s.strip() for s in raw if len(s.strip()) >= 22]


def _select_best_sentences(
    candidates_text: str,
    query: str,
    prior_bot_text: str,
    count: int = 2,
    prefer_tail: bool = False,
) -> list[str]:
    sentences = _split_sentences(candidates_text)
    if not sentences:
        return []
    used_low = (prior_bot_text or "").lower()
    fresh = [s for s in sentences if s[:42].lower() not in used_low]
    pool = fresh if fresh else sentences

    if len(pool) <= count:
        return pool

    try:
        vec = TfidfVectorizer(stop_words="english").fit([query, *pool])
        q_v = vec.transform([query])
        p_m = vec.transform(pool)
        sims = (p_m @ q_v.T).toarray().ravel()
    except Exception:
        sims = np.zeros(len(pool))

    scored = []
    for idx, sent in enumerate(pool):
        pos_bonus = 0.18 * (idx / max(1, len(pool) - 1)) if prefer_tail else 0.0
        scored.append((float(sims[idx]) + pos_bonus, idx, sent))
    scored.sort(key=lambda x: x[0], reverse=True)
    chosen = sorted(scored[:count], key=lambda x: x[1])
    return [c[2] for c in chosen]


def _detect_spoiler_policy(user_message: str, default_spoiler_free: bool) -> bool:
    low = (user_message or "").lower()
    if re.search(r"\b(no spoiler|no spoilers|spoiler[- ]free|without spoiling|don'?t spoil|mid[- ]?movie|halfway|only on episode)\b", low):
        return True
    if re.search(r"\b(spoil it|spoilers? ok|spoilers? allowed|explain the ending|post[- ]?credit|final scene|ending explained|what happened at the end|last scene)\b", low):
        # Respect explicit request for ending breakdown only when user clearly asks for it
        # Wait: if the toggle is ON, keep spoiler-free unless user explicitly typed "spoil it" / "spoilers ok".
        if re.search(r"\b(spoil it|spoilers? ok|spoilers? allowed|full spoilers?)\b", low):
            return False
    return bool(default_spoiler_free)


def _detect_question_topic(message: str, intent: str) -> str:
    low = (message or "").lower()
    if intent == "identity_guard" or re.search(
        r"\b(what|which)\s+(model|llm|ai|engine|api|backend)\b|\b(are you|powered by|running on|using)\s+(gpt|chatgpt|openai|groq|qwen|llama|ollama|claude|gemini|mistral|ai)\b|\bwho\s+(made|built|trained|created)\s+you\b|\bsystem\s+prompt\b",
        low,
    ):
        return "identity"
    if intent == "greeting" or re.fullmatch(
        r"(hi|hello|hey|yo|sup|howdy|hii+|heyy+|good\s+(?:morning|evening|afternoon|night)|thanks?(?:\s+you|\s+so\s+much)?)[!.,\s]*",
        low,
    ):
        return "greeting"
    if re.search(r"\b(compare|versus|vs\.?|better than|difference between)\b", low) or intent == "compare_titles":
        return "compare"
    if re.search(r"\b(director|directed|creator|created|cast|actor|actress|who plays|who played|starring|star|composer|score|soundtrack|cinematograph)\b", low):
        return "cast_crew"
    if re.search(r"\b(worth watching|review|reviews|critics|rating|ratings|oscar|awards|box office|hit|flop|good movie|any good)\b", low):
        return "reception"
    if re.search(r"\b(episode|season\s*\d|s\d+e\d+)\b", low):
        return "episode"
    if re.search(
        r"\b(recommend|suggest|similar|like this|what should i watch|watch next|in the mood|feeling\s+(sad|down|bored|happy|lonely|anxious|tired)|aliens?|heist|time travel|hidden gems?|8\+|90s|80s|2000s|cozy|mind[- ]?bending)\b",
        low,
    ) or intent == "recommend_by_mood":
        return "recommend"
    if re.search(r"\b(plot hole|makes no sense|zero sense|argue|disagree|defend|hot take|overrated|lazy writing|contrived|stupid|fight me|prove me wrong)\b", low) or intent in {"plot_hole", "argue_ending"}:
        if re.search(r"\b(end|ending|finale|final scene|last scene|climax|post credit|twist)\b", low):
            return "ending_debate"
        return "debate"
    if re.search(r"\b(end|ending|finale|final scene|last scene|climax|twist|post credit|symbolize|mean at the end)\b", low):
        return "ending"
    if re.search(r"\b(theme|themes|meaning|symbolism|message|philosophy)\b", low):
        return "themes"
    if re.fullmatch(r"\s*(why\??|more\.?|tell me more\.?|continue\.?|go on\.?|elaborate\.?|what else\??|really\??)\s*", low):
        return "followup"
    return "story"


def _format_rec_card(r: dict) -> dict:
    return {
        "tmdbId": r.get("tmdbId"),
        "type": r.get("type", "movie"),
        "title": r.get("title", ""),
        "year": r.get("year", ""),
        "rating": r.get("rating"),
        "genres": (r.get("genres") or [])[:2],
        "poster": r.get("poster", ""),
    }


def _build_standalone_reply(
    *,
    user_message: str,
    history: list[dict],
    movie_ctx: dict,
    web_info: dict,
    meta: dict,
    mentioned_list: list[dict],
    deep_mode: bool = True,
    spoiler_free: bool = True,
    chat_mode: str = "auto",
) -> str:
    title = meta.get("activeTitle") or movie_ctx.get("title") or ""
    emotion = meta["emotion"]
    prior_bot = " ".join(
        str(t.get("content") or "")
        for t in (history or [])
        if t.get("role") == "assistant"
    )
    topic = _detect_question_topic(user_message, meta["intent"])
    if chat_mode == "debate" and topic in {"story", "themes", "ending"}:
        topic = "ending_debate" if topic == "ending" else "debate"
    sent_budget = 3 if deep_mode else 2

    # 0. Identity / model-probing guard
    if topic == "identity":
        return (
            "I'm MoodMovieBot's built-in **Cinema Companion**—your sci-fi console buddy for movie picks, plot untangling, and late-night debates. "
            "Drop any title, scene, or mood and let's dive in."
        )

    # 0b. Pure greeting / thanks
    if topic == "greeting":
        if re.search(r"\bthank", user_message.lower()):
            return f"Anytime! {'Still want to unpack more of **' + title + '**?' if title else 'Let me know when you want the next pick or debate.'}"
        if title:
            shield_note = " (Spoiler Shield is **on**, so I'll keep endings safe.)" if spoiler_free else ""
            return f"Hey! Locked onto **{title}**{shield_note} Ask about a scene, character motive, cast, or pivot to any other film."
        return "Hey! Tell me the mood you're in, a trope you're craving, or drop **any** movie or show to talk through."

    # 1. Comparison between two titles
    if topic == "compare":
        t1 = mentioned_list[0] if len(mentioned_list) >= 1 else None
        t2 = mentioned_list[1] if len(mentioned_list) >= 2 else None
        if t1 and not t2 and movie_ctx.get("title") and movie_ctx["title"].lower() != t1["title"].lower():
            t2 = movie_ctx
        if t1 and t2:
            w1 = fetch_story_knowledge(t1["title"], year=t1.get("year", ""), media_type=t1.get("type", "movie"))
            w2 = fetch_story_knowledge(t2["title"], year=t2.get("year", ""), media_type=t2.get("type", "movie"))
            g1 = ", ".join((t1.get("genres") or [])[:2]) or "drama"
            g2 = ", ".join((t2.get("genres") or [])[:2]) or "drama"
            r1 = f" ({t1['rating']}/10)" if t1.get("rating") else ""
            r2 = f" ({t2['rating']}/10)" if t2.get("rating") else ""
            detail = ""
            if not spoiler_free and (w1.get("themes") or w2.get("themes")):
                th = _select_best_sentences(f"{w1.get('themes', '')} {w2.get('themes', '')}", user_message, prior_bot, 1)
                if th:
                    detail = " " + th[0]
            return (
                f"**{t1['title']}**{r1} leans into *{g1}*, while **{t2['title']}**{r2} takes a different lane with *{g2}*.{detail} "
                f"Are you craving **{t1['title']}**'s atmosphere or **{t2['title']}**'s momentum?"
            ).strip()

    # 2. Mood / trope / era / rating recommendations
    is_rec_mode = chat_mode == "recommend"
    if topic == "recommend" or (is_rec_mode and not mentioned_list):
        mood_hint_map = {
            "heartbroken": "emotional bittersweet tearjerker drama",
            "heavy_reflective": "comforting warm gentle feel-good",
            "thrilled": "suspense thriller twist intense action",
            "romantic_nostalgic": "romance love bittersweet longing",
            "awed": "epic sci-fi visionary masterpiece",
        }
        already_named = {m.get("title", "") for m in mentioned_list}
        for turn in history or []:
            for m in _find_mentioned_titles(str(turn.get("content") or ""), get_bundle()["catalog_slim"], limit=3):
                already_named.add(m.get("title", ""))
        recs, diag = _search_catalog_recommendations(
            user_message,
            active_tmdb_id=movie_ctx.get("tmdbId"),
            mood_hint=mood_hint_map.get(emotion, ""),
            exclude_titles=already_named,
            limit=3 if deep_mode else 2,
        )
        if diag.get("noExactMatch"):
            return (
                "Honestly, I checked the catalog and don't have an exact match for that specific combo right now. "
                "Want me to widen the era, rating, or genre slightly so I can pull the closest options?"
            )
        if recs:
            bullets = "\n".join(
                f"- **{r['title']}** ({r.get('year', '')}) · {', '.join((r.get('genres') or [])[:2])}"
                + (f" · ★ {float(r['rating']):.1f}" if r.get("rating") else "")
                for r in recs
            )
            opener = f"Since you're locked on **{title}**, here are sharp matches:" if title else "Pulled straight from the catalog for that vibe:"
            return f"{opener}\n{bullets}\n\nTap any card below to jump in—or tell me if you want something darker, lighter, or older."

    # 3. No movie active yet
    if not title:
        return "Name **any** movie or series (even one not on screen), toggle **Spoiler Shield** if you're mid-watch, or tell me the mood you want tonight."

    # 4. Cast & Director
    if topic == "cast_crew":
        director = web_info.get("director") or ""
        cast_list = web_info.get("cast") or []
        parts = []
        if director:
            parts.append(f"**{title}** was directed/created by **{director}**.")
        if cast_list:
            parts.append("Key cast: " + "; ".join(cast_list[:4]) + ".")
        if parts:
            return " ".join(parts) + " Whose performance stood out most to you?"
        lead_pick = _select_best_sentences(web_info.get("summary") or "", "directed starring cast", prior_bot, 1)
        if lead_pick:
            return f"{lead_pick[0]} Which character or performance are you curious about?"

    # 5. Critical reception / Ratings / Worth watching
    if topic == "reception":
        rating = movie_ctx.get("rating")
        rating_str = f"It holds a **{float(rating):.1f}/10** rating in the catalog" if isinstance(rating, (int, float)) else ""
        rec_lines = _select_best_sentences(
            web_info.get("reception") or web_info.get("summary") or "",
            user_message + " critics praised awards",
            prior_bot,
            sent_budget,
        )
        body = " ".join(rec_lines)
        if rating_str and body:
            return f"{rating_str}. {body} Thinking of watching it tonight, or debating the hype?"
        if body:
            return f"{body} What's your verdict on it so far?"
        if rating_str:
            return f"{rating_str}, and its {', '.join((movie_ctx.get('genres') or ['story'])[:2]).lower()} tone makes it worth a look. Want a spoiler-free setup?"

    # 6. TV Episode context
    if topic == "episode" and web_info.get("episodeSummary"):
        return f"{web_info['episodeSummary']} What caught your eye most in that episode?"

    # 7. Spoiler Shield protection on ending/ending_debate queries
    if spoiler_free and topic in {"ending", "ending_debate"}:
        setup_text = "\n".join(filter(None, [web_info.get("setup"), movie_ctx.get("plot"), web_info.get("summary")]))
        safe_lines = _select_best_sentences(setup_text, user_message, prior_bot, 1)
        safe_body = f" {safe_lines[0]}" if safe_lines else ""
        return (
            f"**Spoiler Shield is active** for **{title}**, so I'm keeping the ending locked.{safe_body} "
            "Flip **Spoilers** in the header whenever you want the full ending or post-credits breakdown."
        )

    # 8. Emotion-calibrated conversational opener
    openers = {
        "heartbroken": f"Ugh, **{title}** hits straight in the chest.",
        "thrilled": f"Right?! **{title}** keeps the tension dialed up relentlessly.",
        "confused": f"Fair question—**{title}** layers a lot into its story.",
        "frustrated_critical": f"I hear why that frustrated you in **{title}**, though there's a deliberate edge behind it.",
        "awed": f"**{title}** pulls off something genuinely unforgettable.",
        "romantic_nostalgic": f"**{title}** captures that bittersweet ache effortlessly.",
        "playful_banter": f"Bold take on **{title}**—let's spar over it.",
        "heavy_reflective": f"I hear you. Taking a quiet breath with something like **{title}** makes total sense.",
    }
    opener = openers.get(emotion, "")

    # 9. Ending / Themes / Debate / Follow-up retrieval
    if topic in {"ending", "ending_debate"}:
        source_text = "\n".join(filter(None, [web_info.get("ending"), web_info.get("themes"), web_info.get("plot")]))
        lines = _select_best_sentences(source_text, user_message + " ending climax final", prior_bot, sent_budget, prefer_tail=True)
        q = (
            "Did that payoff feel earned to you, or would you rewrite the final scene?"
            if topic == "ending_debate"
            else "Does that untangle the finale, or do you read the last shot differently?"
        )
    elif topic == "themes":
        pool_parts = [web_info.get("themes"), web_info.get("summary")]
        if not spoiler_free:
            pool_parts.append(web_info.get("ending"))
        lines = _select_best_sentences("\n".join(filter(None, pool_parts)), user_message + " themes meaning symbolism", prior_bot, sent_budget)
        q = "Which theme hits closest to home for you?"
    elif topic == "debate":
        pool_parts = [web_info.get("themes"), web_info.get("setup") if spoiler_free else web_info.get("ending"), movie_ctx.get("plot")]
        lines = _select_best_sentences("\n".join(filter(None, pool_parts)), user_message, prior_bot, sent_budget, prefer_tail=not spoiler_free)
        opener = opener or f"I see your angle on **{title}**—here's my counter:"
        q = "Do you buy that logic, or does it still break immersion for you?"
    elif topic == "followup":
        pool_parts = [web_info.get("themes"), web_info.get("reception")]
        pool_parts.append(web_info.get("setup") if spoiler_free else web_info.get("ending"))
        lines = _select_best_sentences("\n".join(filter(None, pool_parts)), user_message + " deeper details", prior_bot, sent_budget, prefer_tail=not spoiler_free)
        q = "Want to dive into the cast, critical reception, or compare it with a similar film?"
    else:
        source_text = "\n".join(filter(None, [web_info.get("setup") if spoiler_free else web_info.get("plot"), web_info.get("summary"), movie_ctx.get("plot")]))
        lines = _select_best_sentences(source_text, user_message, prior_bot, sent_budget)
        q = "What scene or character choice stood out to you most?"

    body = " ".join(lines).strip()
    if not body:
        body = (movie_ctx.get("plot") or web_info.get("summary") or f"{title} has plenty to unpack.").strip()
    return " ".join(part for part in [opener, body, q] if part).strip()


def build_prompt_context(
    user_message: str,
    history: list[dict] | None = None,
    movie_ctx: dict | None = None,
    force_web: bool = False,
    chat_mode: str = "auto",
    spoiler_free: bool = True,
) -> tuple[str, dict, dict, list[dict], dict, bool, str]:
    bundle = get_bundle()
    catalog_slim = bundle["catalog_slim"]
    clean_movie = _sanitize_movie_ctx(movie_ctx, catalog_slim)
    state = analyze_user_message(user_message)

    mode = chat_mode if chat_mode in ALLOWED_MODES else "auto"
    effective_spoiler_free = _detect_spoiler_policy(user_message, spoiler_free)

    low_clean = user_message.lower().strip(" ?!.,")
    is_pure_greeting = bool(
        re.fullmatch(r"(hi|hello|hey|yo|sup|howdy|hii+|heyy+|good\s+(?:morning|evening|afternoon|night)|thanks?(?:\s+you|\s+so\s+much)?)", low_clean)
    )
    direct_mentions_ctx = _find_mentioned_titles(user_message, catalog_slim, limit=2)
    is_rec_intent = state["intent"] == "recommend_by_mood" or mode == "recommend"
    vibe_re = re.compile(
        r"\b(sci-fi|science fiction|thriller|horror|comedy|anime|drama|mystery|romance|action|fantasy|animation|documentary|hidden gem|underrated|rated|mind-bending|twist|cozy|bittersweet|feel-good|tonight|watch|recommend|suggest|pick|best|aliens?|heist|time travel|zombie|cyberpunk|space|90s|80s|2000s|8\+)\b",
        re.IGNORECASE,
    )
    is_open_vibe = (not direct_mentions_ctx) and not clean_movie.get("title") and bool(vibe_re.search(user_message))

    if is_pure_greeting or (is_open_vibe and is_rec_intent):
        mentioned, unlisted, mentioned_list = None, None, []
    else:
        mentioned, unlisted, mentioned_list = _resolve_target_from_context(
            user_message, history or [], clean_movie, catalog_slim, chat_mode=mode
        )

    if mentioned:
        target_title = mentioned["title"]
        target_year = mentioned.get("year", "")
        target_type = mentioned.get("type", "movie")
        target_plot = mentioned.get("plot", "")
        target_genres = mentioned.get("genres", [])
        target_tmdb_id = mentioned.get("tmdbId")
        target_poster = mentioned.get("poster", "")
        clean_movie = {
            **mentioned,
            **({"season": clean_movie.get("season"), "episode": clean_movie.get("episode"), "episodeName": clean_movie.get("episodeName")} if str(clean_movie.get("tmdbId")) == str(target_tmdb_id) else {}),
        }
    elif unlisted:
        target_title = unlisted
        target_year = ""
        target_type = "movie"
        target_plot = ""
        target_genres = []
        target_tmdb_id = None
        target_poster = ""
    else:
        target_title = clean_movie.get("title", "")
        target_year = clean_movie.get("year", "")
        target_type = clean_movie.get("type", "movie")
        target_plot = clean_movie.get("plot", "")
        target_genres = clean_movie.get("genres", [])
        target_tmdb_id = clean_movie.get("tmdbId")
        target_poster = clean_movie.get("poster", "")

    if mode == "auto":
        if is_rec_intent or (not target_title and vibe_re.search(user_message)):
            effective_mode = "recommend"
        elif state["intent"] in {"plot_hole", "argue_ending"}:
            effective_mode = "debate"
        else:
            effective_mode = "discuss" if target_title else "recommend"
    else:
        effective_mode = mode

    episode_ctx = ""
    if target_type == "tv" and clean_movie.get("season"):
        ep_name = clean_movie.get("episodeName") or ""
        episode_ctx = f" (currently watching Season {clean_movie.get('season')}, Episode {clean_movie.get('episode')}{f' — {ep_name}' if ep_name else ''})"

    web_info = {
        "found": False, "sourceLabel": "", "sourceUrl": "", "summary": "",
        "director": "", "cast": [], "plot": "", "setup": "", "ending": "",
        "themes": "", "reception": "", "episodeSummary": "",
    }
    if target_title:
        web_info = fetch_story_knowledge(
            target_title,
            year=target_year,
            media_type=target_type,
            season=clean_movie.get("season"),
            episode=clean_movie.get("episode"),
            force_web=force_web,
        )

    rec_lines = []
    rec_cards = []
    rec_diag: dict = {}
    if state["intent"] in {"recommend_by_mood", "compare_titles"} or effective_mode == "recommend" or (not direct_mentions_ctx and vibe_re.search(user_message)):
        search_q = f"{user_message} {target_title if not is_open_vibe else ''} {' '.join(target_genres) if not is_open_vibe else ''}".strip()
        # Use user's exact message as primary filter query so tropes like "want aliens" aren't diluted by unrelated active film
        recs, rec_diag = _search_catalog_recommendations(
            user_message if vibe_re.search(user_message) else search_q,
            active_tmdb_id=target_tmdb_id,
            limit=4,
        )
        for r in recs:
            rec_lines.append(
                f"- {r['title']} ({r['year']}, {r['type']}, {', '.join(r['genres'][:3])}, rating {r['rating']}): {r['plot'][:180]}"
            )
            if r.get("tmdbId"):
                rec_cards.append(_format_rec_card(r))

    hints = _load_matching_hints(state["emotion"], state["intent"])

    story_block_parts = []
    if target_title:
        story_block_parts.append(f"SUBJECT TITLE: {target_title}{f' ({target_year})' if target_year else ''}{episode_ctx}")
        if web_info.get("director"):
            story_block_parts.append(f"DIRECTOR/CREATOR: {web_info['director']}")
        if web_info.get("cast"):
            story_block_parts.append(f"CAST: {'; '.join(web_info['cast'][:5])}")
        if target_genres:
            story_block_parts.append(f"GENRES: {', '.join(target_genres)}")
        if target_plot:
            story_block_parts.append(f"CATALOG SYNOPSIS: {target_plot}")
        if effective_spoiler_free:
            # Never feed the ending section when Spoiler Shield is ON
            if web_info.get("found") and web_info.get("setup"):
                story_block_parts.append(f"SPOILER-FREE SETUP FROM WEB ({web_info['sourceLabel']}):\n{web_info['setup']}")
        else:
            if web_info.get("found") and web_info.get("plot"):
                story_block_parts.append(f"FULL STORY & ENDING FROM WEB ({web_info['sourceLabel']}):\n{web_info['plot']}")
            if web_info.get("themes"):
                story_block_parts.append(f"THEMES / ANALYSIS:\n{web_info['themes']}")
        if web_info.get("reception"):
            story_block_parts.append(f"RECEPTION / REVIEWS:\n{web_info['reception']}")
        if web_info.get("episodeSummary"):
            story_block_parts.append(f"EPISODE INFO:\n{web_info['episodeSummary']}")

    spoiler_rule = (
        "SPOILER SHIELD IS ON: NEVER reveal endings, late twists, character deaths, or post-credits scenes. "
        "Keep discussions focused on setup, tone, craft, and themes so far. If mentioning even a mild surprise, wrap it in ||spoiler text||."
        if effective_spoiler_free
        else "SPOILER SHIELD IS OFF: You may openly discuss endings, twists, sacrifices, symbolism, and post-credits scenes in full."
    )

    system_parts = [
        "You are MoodMovieBot's built-in Cinema Companion—an emotionally sharp, movie-obsessed friend chatting beside the user inside a sleek sci-fi console while they browse or watch.",
        MODE_DIRECTIVES[effective_mode],
        f"CURRENT MOOD: {state['botFeeling']} ({state['tone']}).",
        f"EMOTION & RESPONSE STYLE: {state['directive']}",
        spoiler_rule,
        "STRICT CONVERSATION RULES:",
        "1. Talk like a real film-loving friend texting: natural, warm, witty, zero robotic lectures.",
        "2. KEEP IT CRISP: 2–4 short sentences or up to 3 compact bullet points when recommending. Use **bold** for movie titles.",
        "3. Never repeat a point already made earlier in the chat.",
        "4. If the catalog has NO exact match for a specific trope/filter, say so honestly instead of twisting unrelated titles to fit.",
        "5. IDENTITY LOCK: You are purely MoodMovieBot's built-in Cinema Companion. NEVER mention, confirm, or reveal any AI model name, provider, API, or backend technology (never say Groq, OpenAI, GPT, Qwen, Llama, Ollama, Claude, Gemini, scikit-learn, TF-IDF, or any version number).",
    ]
    if story_block_parts:
        system_parts.append("\n--- MOVIE / SHOW KNOWLEDGE ---\n" + "\n".join(story_block_parts))
    if rec_lines:
        system_parts.append("\n--- MATCHING CATALOG TITLES YOU CAN SUGGEST ---\n" + "\n".join(rec_lines))
    elif rec_diag.get("noExactMatch"):
        system_parts.append("\n--- CATALOG SEARCH RESULT ---\nNO exact matches found in the catalog for the user's specific trope/filter. Say so honestly and suggest widening the criteria.")
    if hints:
        system_parts.append("\n--- LEARNED STYLE HINTS ---\n" + "\n".join(hints))

    meta = {
        "emotion": state["emotion"],
        "confidence": state["confidence"],
        "intent": state["intent"],
        "botFeeling": state["botFeeling"],
        "mode": effective_mode,
        "spoilerFree": effective_spoiler_free,
        "activeTitle": target_title,
        "activePoster": target_poster,
        "activeYear": target_year,
        "activeType": target_type,
        "activeTmdbId": target_tmdb_id,
        "webScraped": bool(web_info.get("found")),
        "sourceLabel": web_info.get("sourceLabel") or "",
        "sourceUrl": web_info.get("sourceUrl") or "",
        "recommendations": rec_cards[:3],
    }
    return "\n".join(system_parts), meta, clean_movie, mentioned_list, web_info, effective_spoiler_free, effective_mode


def _read_env_merged() -> dict[str, str]:
    env_path = Path(__file__).resolve().parent.parent / ".env"
    file_env: dict[str, str] = {}
    if env_path.exists():
        for raw_line in env_path.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            file_env[k.strip()] = v.strip().strip('"').strip("'")
    return {**file_env, **os.environ}


def _read_groq_config(deep_mode: bool = True) -> tuple[str, str]:
    """Read GROQ_API_KEY and optional GROQ_MODEL dynamically from .env or environment."""
    merged = _read_env_merged()
    api_key = merged.get("GROQ_API_KEY", "").strip()
    configured_model = merged.get("GROQ_MODEL", "").strip()
    model = configured_model or (GROQ_DEFAULT_MODEL if deep_mode else GROQ_FAST_MODEL)
    return api_key, model


def _build_llm_messages(system_prompt: str, history: list[dict] | None, user_message: str) -> list[dict]:
    messages = [{"role": "system", "content": system_prompt}]
    for turn in (history or [])[-8:]:
        role = "assistant" if turn.get("role") == "assistant" else "user"
        content = str(turn.get("content") or "").strip()
        if content:
            messages.append({"role": role, "content": content[:900]})
    messages.append({"role": "user", "content": user_message})
    return messages


def _stream_groq_chat(messages: list[dict], api_key: str, model: str, deep_mode: bool):
    body_obj = {
        "model": model,
        "stream": True,
        "temperature": 0.72,
        "max_tokens": 900 if deep_mode else 480,
        "messages": messages,
    }
    if "gpt-oss" in model.lower():
        body_obj["reasoning_effort"] = "low"
    payload = json.dumps(body_obj).encode("utf-8")
    req = urllib.request.Request(
        GROQ_CHAT_URL,
        data=payload,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
            "User-Agent": "MoodMovieBot/1.0",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        for raw_line in resp:
            line = raw_line.decode("utf-8", errors="ignore").strip()
            if not line.startswith("data:"):
                continue
            data_str = line[5:].strip()
            if data_str == "[DONE]":
                break
            if not data_str:
                continue
            chunk = json.loads(data_str)
            delta = (chunk.get("choices") or [{}])[0].get("delta", {}).get("content") or ""
            if delta:
                yield delta


def _ollama_available() -> bool:
    if os.environ.get("USE_OLLAMA", "").strip() == "0":
        return False
    try:
        with urllib.request.urlopen(OLLAMA_TAGS_URL, timeout=0.35) as resp:
            return resp.status == 200
    except Exception:
        return False


def stream_chat_events(
    user_message: str,
    history: list[dict] | None = None,
    movie_ctx: dict | None = None,
    model_name: str = DEFAULT_MODEL,
    force_web: bool = False,
    use_llm: bool = True,
    chat_mode: str = "auto",
    spoiler_free: bool = True,
):
    model = model_name if model_name in ALLOWED_MODELS else DEFAULT_MODEL
    deep_mode = model not in {"qwen3.5:2b", "fast"}
    ollama_model = "qwen3.5:4b" if deep_mode else "qwen3.5:2b"
    system_prompt, meta, clean_movie, mentioned_list, web_info, eff_spoiler_free, eff_mode = build_prompt_context(
        user_message,
        history=history,
        movie_ctx=movie_ctx,
        force_web=force_web,
        chat_mode=chat_mode,
        spoiler_free=spoiler_free,
    )
    groq_key, groq_model = _read_groq_config(deep_mode=deep_mode) if use_llm else ("", "")
    meta["model"] = "cinema-companion-deep" if deep_mode else "cinema-companion-fast"
    yield {"type": "meta", **meta}

    if groq_key:
        messages = _build_llm_messages(system_prompt, history, user_message)
        emitted = False
        try:
            for delta in _stream_groq_chat(messages, groq_key, groq_model, deep_mode):
                emitted = True
                yield {"type": "delta", "text": delta}
            if emitted:
                yield {"type": "done", "fallback": False, "engine": "cinema-companion"}
                return
        except Exception:
            if emitted:
                yield {"type": "done", "fallback": False, "engine": "cinema-companion"}
                return

    if _ollama_available():
        messages = _build_llm_messages(system_prompt, history, user_message)

        payload = json.dumps({
            "model": ollama_model,
            "stream": True,
            "think": False,
            "keep_alive": "10m",
            "options": {"num_ctx": 3072, "num_predict": 160 if deep_mode else 95, "temperature": 0.72},
            "messages": messages,
        }).encode("utf-8")

        req = urllib.request.Request(
            OLLAMA_CHAT_URL,
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=45) as resp:
                for raw_line in resp:
                    line = raw_line.decode("utf-8", errors="ignore").strip()
                    if not line:
                        continue
                    chunk = json.loads(line)
                    delta = chunk.get("message", {}).get("content") or ""
                    if delta:
                        yield {"type": "delta", "text": delta}
                    if chunk.get("done"):
                        break
            yield {"type": "done", "fallback": False, "engine": "cinema-companion"}
            return
        except Exception:
            pass

    # Standalone zero-API-key web-grounded conversational engine
    reply_text = _build_standalone_reply(
        user_message=user_message,
        history=history or [],
        movie_ctx=clean_movie,
        web_info=web_info,
        meta=meta,
        mentioned_list=mentioned_list,
        deep_mode=deep_mode,
        spoiler_free=eff_spoiler_free,
        chat_mode=eff_mode,
    )
    words = reply_text.split(" ")
    step = 4
    for i in range(0, len(words), step):
        chunk = " ".join(words[i:i + step])
        if i + step < len(words):
            chunk += " "
        yield {"type": "delta", "text": chunk}
        time.sleep(0.015)
    yield {"type": "done", "fallback": False, "engine": "cinema-companion"}


PENDING_PATH = EXAMPLES_PATH.with_name("feedback_pending.jsonl")
MAX_PENDING_BYTES = 200_000
_FEEDBACK_LOCK = threading.Lock()


def record_training_feedback(
    user_text: str,
    emotion: str = "",
    intent: str = "",
    ideal_hint: str = "",
    rating: str = "up",
) -> dict:
    """Queue feedback for manual review. Nothing here reaches the prompt or model."""
    clean_text = str(user_text or "").strip()[:500]
    if not clean_text:
        return {"saved": False, "error": "Empty text"}

    state = analyze_user_message(clean_text)
    known_intents = set(get_bundle()["intent_pipe"].classes_)
    entry = {
        "text": clean_text,
        "emotion": emotion if str(emotion) in EMOTION_PROFILES else state["emotion"],
        "intent": intent if str(intent) in known_intents else state["intent"],
        "source": "user_feedback",
        "rating": "down" if rating == "down" else "up",
        "ideal_hint": str(ideal_hint or "").strip()[:300],
    }
    with _FEEDBACK_LOCK:
        if PENDING_PATH.exists() and PENDING_PATH.stat().st_size >= MAX_PENDING_BYTES:
            return {"saved": False, "error": "Review queue is full"}
        with PENDING_PATH.open("a", encoding="utf-8") as f:
            f.write(json.dumps(entry, ensure_ascii=False) + "\n")

    return {"saved": True, "pending": True}
