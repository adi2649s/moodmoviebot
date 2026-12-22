#!/usr/bin/env python3
"""
MoodMovieBot Cinema Companion runtime — works 100% independently on any website
without paid API keys or Ollama.

Combines:
  1. Trained scikit-learn emotion & intent classifiers (ai/chatbot_model.pkl)
  2. Built-in TF-IDF catalog index across all 1,059 movies & TV shows
  3. Live multi-source web scraper (Wikipedia + TVmaze + DuckDuckGo)
  4. Multi-turn standalone conversational & debate engine with history memory
  5. Optional local Ollama acceleration when running on a local machine with Ollama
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
            "deeper philosophical idea behind the final sequence."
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
            "The user wants thoughtful analysis or comparison. Compare themes, moral trade-offs, and character motives "
            "precisely without sounding like a textbook."
        ),
    },
    "playful_banter": {
        "label": "Playful · Sparring",
        "tone": "witty, lively, spirited",
        "directive": (
            "The user wants playful debate. Smile back, lean into sharp banter, and challenge or defend their hot take "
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
    plot = re.sub(r"[\x00-\x1f<>]", "", str(base.get("plot") or movie_ctx.get("plot") or "")).strip()[:800]
    year = re.sub(r"[^0-9\-]", "", str(base.get("year") or movie_ctx.get("year") or "")).strip()[:10]
    genres = base.get("genres") or (movie_ctx.get("genres") if isinstance(movie_ctx.get("genres"), list) else [])
    genres = [str(g)[:32] for g in genres[:6]]
    season = movie_ctx.get("season")
    episode = movie_ctx.get("episode")
    return {
        "tmdbId": tmdb_id,
        "type": mtype,
        "title": title,
        "year": year,
        "rating": base.get("rating"),
        "genres": genres,
        "plot": plot,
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
}


def _find_mentioned_titles(text: str, catalog_slim: list[dict], limit: int = 2) -> list[dict]:
    raw_text = text or ""
    lower = re.sub(r"[^a-z0-9\s:]", " ", raw_text.lower())
    is_rec_ask = bool(re.search(r"\b(recommend|suggest|looking for|find me|give me|mood|watch|something)\b", lower))
    matches: list[tuple[int, int, dict]] = []
    for item in catalog_slim:
        t = (item.get("title") or "").strip()
        tl = t.lower()
        if len(tl) < 4:
            continue
        if is_rec_ask and tl in _AMBIGUOUS_SINGLE_WORDS and t not in raw_text:
            continue
        m = re.search(rf"(?<![a-z0-9]){re.escape(tl)}(?![a-z0-9])", lower)
        if m:
            matches.append((len(tl), m.start(), item))
    matches.sort(key=lambda x: (-x[0], x[1]))

    picked: list[dict] = []
    used_spans: list[tuple[int, int]] = []
    for length, pos, item in matches:
        span = (pos, pos + length)
        if any(not (span[1] <= s[0] or span[0] >= s[1]) for s in used_spans):
            continue
        used_spans.append(span)
        picked.append(item)
        if len(picked) >= limit:
            break
    return picked


def _extract_unlisted_subject(text: str) -> str:
    """Pull an explicit unlisted movie/show name from questions like 'ending of X' or quoted titles."""
    quoted = re.findall(r'["“\']([^"”\']{2,45})["”\']', text or "")
    if quoted:
        return quoted[0].strip()

    patterns = [
        r"(?:ending of|plot of|cast of|director of|review of|explain|about|seen|watch(?:ing)?|called|compare)\s+([A-Z][A-Za-z0-9:'\- ]{2,42})(?:\?|$|\.|,|\s+(?:ending|plot|season|movie|show|film|cast|director|vs|and))",
        r"\b([A-Z][A-Za-z0-9:'\-]+(?:\s+[A-Z0-9][A-Za-z0-9:'\-]+){1,4})\b",
    ]
    skip = {
        "Honestly", "Wait", "Why", "What", "How", "Who", "Where", "When", "Explain",
        "Compare", "Could", "Tell", "Should", "Would", "Recommend", "Suggest", "Okay",
    }
    for pat in patterns:
        m = re.search(pat, text or "")
        if m:
            cand = m.group(1).strip()
            first = cand.split()[0]
            if first not in skip and len(cand) >= 3:
                return cand
    return ""


def _resolve_target_from_context(
    user_message: str,
    history: list[dict],
    movie_ctx: dict,
    catalog_slim: list[dict],
) -> tuple[dict | None, str, list[dict]]:
    """Resolve active movie/show from current message, page context, or recent history."""
    mentioned_list = _find_mentioned_titles(user_message, catalog_slim, limit=2)
    if mentioned_list:
        return mentioned_list[0], "", mentioned_list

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
    "comedy": "Comedy", "funny": "Comedy", "romcom": "Comedy",
    "horror": "Horror", "scary": "Horror", "spooky": "Horror",
    "thriller": "Thriller", "suspense": "Thriller", "twist": "Thriller",
    "sci-fi": "Science Fiction", "science fiction": "Science Fiction", "scifi": "Science Fiction",
    "romance": "Romance", "romantic": "Romance", "love": "Romance",
    "action": "Action", "drama": "Drama", "mystery": "Mystery",
    "animation": "Animation", "animated": "Animation", "anime": "Anime",
    "fantasy": "Fantasy", "crime": "Crime", "adventure": "Adventure", "documentary": "Documentary",
}


def _search_catalog_recommendations(
    query: str,
    active_tmdb_id: str | int | None = None,
    mood_hint: str = "",
    exclude_titles: set[str] | None = None,
    limit: int = 4,
) -> list[dict]:
    bundle = get_bundle()
    q_low = (query or "").lower()
    want_genres = {g for k, g in _GENRE_HINTS.items() if k in q_low}
    want_type = "tv" if re.search(r"\b(tv|show|shows|series)\b", q_low) else ("movie" if re.search(r"\b(movie|movies|film|films)\b", q_low) else "")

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
        s = float(base_scores[idx])
        item_genres = set(it.get("genres") or [])
        if want_genres:
            s += 2.0 * len(want_genres & item_genres)
        if want_type and it.get("type") == want_type:
            s += 0.6
        rating = it.get("rating")
        if isinstance(rating, (int, float)) and rating > 0:
            s += 0.08 * float(rating)
        scored.append((s, it))

    scored.sort(key=lambda x: x[0], reverse=True)
    return [it for _, it in scored[:limit]]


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
    return [s.strip() for s in raw if len(s.strip()) >= 24]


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


def _detect_question_topic(message: str, intent: str) -> str:
    low = (message or "").lower()
    if re.search(r"\b(compare|versus|vs\.?|better than)\b", low) or intent == "compare_titles":
        return "compare"
    if re.search(r"\b(director|directed|creator|created|cast|actor|actress|who plays|who played|starring|star)\b", low):
        return "cast_crew"
    if re.search(r"\b(worth watching|review|reviews|critics|rating|ratings|oscar|awards|box office|hit|flop|good movie|any good)\b", low):
        return "reception"
    if re.search(r"\b(episode|season\s*\d|s\d+e\d+)\b", low):
        return "episode"
    if re.search(r"\b(recommend|suggest|similar|like this|what should i watch|watch next|in the mood|feeling\s+(sad|down|bored|happy|lonely|anxious|tired))\b", low) or intent == "recommend_by_mood":
        return "recommend"
    if re.search(r"\b(plot hole|makes no sense|zero sense|argue|disagree|defend|hot take|overrated|lazy writing|contrived|stupid)\b", low) or intent in {"plot_hole", "argue_ending"}:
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


def _build_standalone_reply(
    *,
    user_message: str,
    history: list[dict],
    movie_ctx: dict,
    web_info: dict,
    meta: dict,
    mentioned_list: list[dict],
    deep_mode: bool = True,
) -> str:
    title = meta.get("activeTitle") or movie_ctx.get("title") or ""
    emotion = meta["emotion"]
    prior_bot = " ".join(
        str(t.get("content") or "")
        for t in (history or [])
        if t.get("role") == "assistant"
    )
    topic = _detect_question_topic(user_message, meta["intent"])
    sent_budget = 2 if deep_mode else 1

    # 0. Identity / model-probing guard (stay 100% in character as Cinema Companion)
    if re.search(
        r"\b(what|which)\s+(model|llm|ai|engine|api|backend)\b|\b(are you|powered by|running on|using)\s+(gpt|chatgpt|openai|groq|qwen|llama|ollama|claude|gemini|mistral|ai)\b|\bwho\s+(made|built|trained|created)\s+you\b",
        user_message.lower(),
    ):
        return (
            "I'm MoodMovieBot's built-in Cinema Companion—just your movie-obsessed friend hanging out in the corner of the screen. "
            "Drop a film, show, or mood and let's dive in!"
        )

    # 0b. Pure greeting guard (even if a previous movie stays in chat history)
    low_clean = user_message.lower().strip(" ?!.,")
    if re.fullmatch(
        r"(hi|hello|hey|yo|sup|howdy|hii+|heyy+|good\s+(?:morning|evening|afternoon))",
        low_clean,
    ):
        if title:
            return f"Hey! Still unpacking {title}, or do you want to jump to another movie, show, or mood for tonight?"
        return "Hey! Tell me a movie or show you just watched—or the kind of mood you're in—and I'll pull up its story, ending, or sharp picks for tonight."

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
            if w1.get("themes") or w2.get("themes"):
                th = _select_best_sentences(f"{w1.get('themes', '')} {w2.get('themes', '')}", user_message, prior_bot, 1)
                if th:
                    detail = " " + th[0]
            return (
                f"{t1['title']}{r1} leans heavily into {g1}, while {t2['title']}{r2} hits a different rhythm with {g2}.{detail} "
                f"If you had to pick tonight, are you craving {t1['title']}'s atmosphere or {t2['title']}'s payoff?"
            ).strip()

    # 2. Mood / story recommendations (works with or without an active movie)
    vibe_re = re.compile(
        r"\b(sci-fi|science fiction|thriller|horror|comedy|anime|drama|mystery|romance|action|fantasy|animation|documentary|hidden gem|underrated|rated|mind-bending|twist|cozy|bittersweet|feel-good|tonight|watch|recommend|suggest|pick|best)\b",
        re.IGNORECASE,
    )
    direct_mentions = _find_mentioned_titles(user_message, get_bundle()["catalog_slim"], limit=2)
    if topic == "recommend" or (not direct_mentions and vibe_re.search(user_message)):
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
        recs = _search_catalog_recommendations(
            user_message,
            active_tmdb_id=movie_ctx.get("tmdbId"),
            mood_hint=mood_hint_map.get(emotion, ""),
            exclude_titles=already_named,
            limit=3 if deep_mode else 2,
        )
        if recs:
            formatted = "; ".join(
                f"{r['title']} ({r['year']}, {', '.join((r.get('genres') or [])[:2])})"
                for r in recs
            )
            opener = (
                f"Since you're vibing with {title}, " if title
                else "Matching that exact mood, "
            )
            first_hook = (recs[0].get("plot") or "").split(".")[0].strip()
            hook_line = f" For instance, {recs[0]['title']} centers on: {first_hook}." if first_hook else ""
            return f"{opener}check out {formatted}.{hook_line} Which one sounds closest to what you're in the mood for?"

    # 3. Conversational greeting / no movie active yet
    if not title:
        low = user_message.lower().strip()
        if re.match(r"^(hi|hello|hey|yo|sup|howdy|good\s+(morning|evening|afternoon))\b", low):
            return "Hey! Tell me a movie or show you just watched—or the kind of mood you're in—and I'll pull up its story, ending, or sharp picks for tonight."
        return "Name any movie or series (even one not on screen right now), or tell me how you're feeling tonight, and we can unpack its ending, cast, or find your next watch!"

    # 4. Cast & Director
    if topic == "cast_crew":
        director = web_info.get("director") or ""
        cast_list = web_info.get("cast") or []
        parts = []
        if director:
            parts.append(f"{title} was directed/created by {director}.")
        if cast_list:
            parts.append("Key cast includes " + "; ".join(cast_list[:4]) + ".")
        if parts:
            return " ".join(parts) + " Whose performance stood out most to you?"
        lead_pick = _select_best_sentences(web_info.get("summary") or "", "directed starring cast", prior_bot, 1)
        if lead_pick:
            return f"{lead_pick[0]} Which character or performance are you curious about?"

    # 5. Critical reception / Ratings / Worth watching
    if topic == "reception":
        rating = movie_ctx.get("rating")
        rating_str = f"It holds a {rating:.1f}/10 rating in the catalog" if isinstance(rating, (int, float)) else ""
        rec_lines = _select_best_sentences(
            web_info.get("reception") or web_info.get("summary") or "",
            user_message + " critics praised awards",
            prior_bot,
            sent_budget,
        )
        body = " ".join(rec_lines)
        if rating_str and body:
            return f"{rating_str}. {body} Are you thinking of watching it tonight, or debating whether it deserved the hype?"
        if body:
            return f"{body} What did you think of it overall?"
        if rating_str:
            return f"{rating_str}, and its {', '.join((movie_ctx.get('genres') or ['story'])[:2]).lower()} pacing makes it a strong pick. Want the spoiler-free setup or a deeper look?"

    # 6. TV Episode context
    if topic == "episode" and web_info.get("episodeSummary"):
        return f"{web_info['episodeSummary']} What stood out to you most in that episode?"

    # 7. Emotion-calibrated conversational opener
    openers = {
        "heartbroken": f"Ugh, {title} really hits straight in the chest.",
        "thrilled": f"Right?! {title} keeps the tension dialed up relentlessly.",
        "confused": f"Fair question—{title} layers a lot into its final stretch.",
        "frustrated_critical": f"I hear why that frustrated you in {title}, though there's a deliberate method behind why they wrote it that way.",
        "awed": f"{title} pulls off something genuinely unforgettable.",
        "romantic_nostalgic": f"{title} captures that bittersweet ache effortlessly.",
        "playful_banter": f"Haha okay, bold take on {title}—let's spar over it.",
        "heavy_reflective": f"I hear you. Taking a quiet breath with something like {title} makes total sense.",
    }
    opener = openers.get(emotion, "")
    if emotion == "playful_banter" and not re.search(r"\b(lol|haha|bet|prove me wrong|fight me|hot take|spicy|roast)\b", user_message.lower()):
        opener = f"Looking closely at {title}:" if topic in {"ending", "ending_debate", "themes"} else ""

    # 8. Ending / Themes / Debate / Follow-up retrieval
    if topic in {"ending", "ending_debate"}:
        source_text = "\n".join(filter(None, [web_info.get("ending"), web_info.get("themes"), web_info.get("plot")]))
        lines = _select_best_sentences(source_text, user_message + " ending climax final", prior_bot, sent_budget, prefer_tail=True)
        q = (
            "Did that payoff feel earned to you, or would you have rewritten the final scene?"
            if topic == "ending_debate"
            else "Does that untangle what happened at the end, or do you read the final moment differently?"
        )
    elif topic == "themes":
        source_text = "\n".join(filter(None, [web_info.get("themes"), web_info.get("summary"), web_info.get("ending")]))
        lines = _select_best_sentences(source_text, user_message + " themes meaning symbolism", prior_bot, sent_budget)
        q = "Which theme hit closest to home for you?"
    elif topic == "debate":
        source_text = "\n".join(filter(None, [web_info.get("themes"), web_info.get("ending"), web_info.get("plot")]))
        lines = _select_best_sentences(source_text, user_message, prior_bot, sent_budget, prefer_tail=True)
        opener = opener or f"I see where you're coming from on {title}, though here's the counter-argument:"
        q = "Do you buy that character logic, or does it still break immersion for you?"
    elif topic == "followup":
        # Advance across unread sections: themes -> ending -> reception -> setup
        source_text = "\n".join(filter(None, [web_info.get("themes"), web_info.get("ending"), web_info.get("reception"), web_info.get("plot")]))
        lines = _select_best_sentences(source_text, user_message + " deeper details", prior_bot, sent_budget, prefer_tail=True)
        q = "Want to dig into the cast, critical reception, or compare it with a similar film?"
    else:
        source_text = "\n".join(filter(None, [web_info.get("plot"), web_info.get("summary"), movie_ctx.get("plot")]))
        lines = _select_best_sentences(source_text, user_message, prior_bot, sent_budget)
        q = "What was the turning point or scene that stuck with you most?"

    body = " ".join(lines).strip()
    if not body:
        body = (movie_ctx.get("plot") or web_info.get("summary") or f"{title} has plenty to unpack.").strip()
    return " ".join(part for part in [opener, body, q] if part).strip()


def build_prompt_context(
    user_message: str,
    history: list[dict] | None = None,
    movie_ctx: dict | None = None,
    force_web: bool = False,
) -> tuple[str, dict, dict, list[dict], dict]:
    bundle = get_bundle()
    catalog_slim = bundle["catalog_slim"]
    clean_movie = _sanitize_movie_ctx(movie_ctx, catalog_slim)
    state = analyze_user_message(user_message)

    low_clean = user_message.lower().strip(" ?!.,")
    is_pure_greeting = bool(
        re.fullmatch(r"(hi|hello|hey|yo|sup|howdy|hii+|heyy+|good\s+(?:morning|evening|afternoon))", low_clean)
    )
    vibe_re = re.compile(
        r"\b(sci-fi|science fiction|thriller|horror|comedy|anime|drama|mystery|romance|action|fantasy|animation|documentary|hidden gem|underrated|rated|mind-bending|twist|cozy|bittersweet|feel-good|tonight|watch|recommend|suggest|pick|best)\b",
        re.IGNORECASE,
    )
    direct_mentions_ctx = _find_mentioned_titles(user_message, catalog_slim, limit=2)
    is_open_vibe = (not direct_mentions_ctx) and not clean_movie.get("title") and bool(vibe_re.search(user_message))

    if is_pure_greeting or is_open_vibe:
        mentioned, unlisted, mentioned_list = None, None, []
    else:
        mentioned, unlisted, mentioned_list = _resolve_target_from_context(
            user_message, history or [], clean_movie, catalog_slim
        )

    if mentioned:
        target_title = mentioned["title"]
        target_year = mentioned.get("year", "")
        target_type = mentioned.get("type", "movie")
        target_plot = mentioned.get("plot", "")
        target_genres = mentioned.get("genres", [])
        target_tmdb_id = mentioned.get("tmdbId")
        clean_movie = {**mentioned, **({"season": clean_movie.get("season"), "episode": clean_movie.get("episode")} if clean_movie.get("tmdbId") == target_tmdb_id else {})}
    elif unlisted:
        target_title = unlisted
        target_year = ""
        target_type = "movie"
        target_plot = ""
        target_genres = []
        target_tmdb_id = None
    else:
        target_title = clean_movie.get("title", "")
        target_year = clean_movie.get("year", "")
        target_type = clean_movie.get("type", "movie")
        target_plot = clean_movie.get("plot", "")
        target_genres = clean_movie.get("genres", [])
        target_tmdb_id = clean_movie.get("tmdbId")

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
    vibe_re = re.compile(
        r"\b(sci-fi|science fiction|thriller|horror|comedy|anime|drama|mystery|romance|action|fantasy|animation|documentary|hidden gem|underrated|rated|mind-bending|twist|cozy|bittersweet|feel-good|tonight|watch|recommend|suggest|pick|best)\b",
        re.IGNORECASE,
    )
    direct_mentions_ctx = _find_mentioned_titles(user_message, catalog_slim, limit=2)
    if state["intent"] in {"recommend_by_mood", "compare_titles"} or (not direct_mentions_ctx and vibe_re.search(user_message)):
        search_q = f"{user_message} {target_title} {' '.join(target_genres)}".strip()
        recs = _search_catalog_recommendations(search_q, active_tmdb_id=target_tmdb_id, limit=4)
        for r in recs:
            rec_lines.append(f"- {r['title']} ({r['year']}, {r['type']}, {', '.join(r['genres'][:3])}, rating {r['rating']}): {r['plot'][:160]}")
            if r.get("tmdbId"):
                rec_cards.append({
                    "tmdbId": r["tmdbId"],
                    "type": r.get("type", "movie"),
                    "title": r.get("title", ""),
                    "year": r.get("year", ""),
                    "rating": r.get("rating"),
                    "genres": (r.get("genres") or [])[:2],
                })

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
        if web_info.get("found") and web_info.get("plot"):
            story_block_parts.append(f"FULL STORY & ENDING FROM WEB ({web_info['sourceLabel']}):\n{web_info['plot']}")
        if web_info.get("themes"):
            story_block_parts.append(f"THEMES / ANALYSIS:\n{web_info['themes']}")
        if web_info.get("reception"):
            story_block_parts.append(f"RECEPTION / REVIEWS:\n{web_info['reception']}")
        if web_info.get("episodeSummary"):
            story_block_parts.append(f"EPISODE INFO:\n{web_info['episodeSummary']}")

    system_parts = [
        "You are MoodMovieBot's cinema companion—an emotionally perceptive friend chatting right beside the user while they watch or browse.",
        f"CURRENT MOOD: {state['botFeeling']} ({state['tone']}).",
        f"EMOTION & DEBATE STYLE: {state['directive']}",
        "STRICT CONVERSATION RULES:",
        "1. Talk like a real person texting a close friend: natural, warm, punchy, zero robotic lectures.",
        "2. KEEP IT SHORT: 2–3 crisp sentences grounded in the scraped facts below.",
        "3. Never repeat a point already made earlier in the chat.",
        "4. IDENTITY LOCK: You are purely MoodMovieBot's built-in Cinema Companion. NEVER mention, confirm, or reveal any AI model name, provider, API, or backend technology (never say Groq, OpenAI, GPT, Qwen, Llama, Ollama, Claude, Gemini, scikit-learn, TF-IDF, or any version number). If asked what model or AI you are, stay 100% in character as the site's Cinema Companion and steer the chat back to movies or shows.",
    ]
    if story_block_parts:
        system_parts.append("\n--- MOVIE / SHOW KNOWLEDGE ---\n" + "\n".join(story_block_parts))
    if rec_lines:
        system_parts.append("\n--- MATCHING CATALOG TITLES YOU CAN SUGGEST ---\n" + "\n".join(rec_lines))
    if hints:
        system_parts.append("\n--- LEARNED STYLE HINTS ---\n" + "\n".join(hints))

    meta = {
        "emotion": state["emotion"],
        "confidence": state["confidence"],
        "intent": state["intent"],
        "botFeeling": state["botFeeling"],
        "activeTitle": target_title,
        "webScraped": bool(web_info.get("found")),
        "sourceLabel": web_info.get("sourceLabel") or "",
        "sourceUrl": web_info.get("sourceUrl") or "",
        "recommendations": rec_cards[:3],
    }
    return "\n".join(system_parts), meta, clean_movie, mentioned_list, web_info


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
):
    model = model_name if model_name in ALLOWED_MODELS else DEFAULT_MODEL
    deep_mode = model not in {"qwen3.5:2b", "fast"}
    ollama_model = "qwen3.5:4b" if deep_mode else "qwen3.5:2b"
    system_prompt, meta, clean_movie, mentioned_list, web_info = build_prompt_context(
        user_message, history=history, movie_ctx=movie_ctx, force_web=force_web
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
            "options": {"num_ctx": 3072, "num_predict": 130 if deep_mode else 85, "temperature": 0.72},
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

    # Standalone zero-API-key web-grounded conversational engine (works on any live website)
    reply_text = _build_standalone_reply(
        user_message=user_message,
        history=history or [],
        movie_ctx=clean_movie,
        web_info=web_info,
        meta=meta,
        mentioned_list=mentioned_list,
        deep_mode=deep_mode,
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
