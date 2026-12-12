#!/usr/bin/env python3
"""
Train lightweight scikit-learn Emotion & Intent/Stance classifiers plus a
catalog TF-IDF story index for MoodMovieBot's cinema companion.

Runs in ~1 second on Apple Silicon CPU (~1.3 MB saved artifact: ai/chatbot_model.pkl).
"""

from __future__ import annotations

import hashlib
import json
import pickle
from collections import Counter
from pathlib import Path

from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import StratifiedKFold, cross_val_score
from sklearn.pipeline import FeatureUnion, Pipeline

ROOT = Path(__file__).resolve().parent.parent
AI_DIR = ROOT / "ai"
CATALOG_JS = ROOT / "catalog.js"
EXAMPLES_PATH = AI_DIR / "training_examples.jsonl"
MODEL_PATH = AI_DIR / "chatbot_model.pkl"
HASH_PATH = MODEL_PATH.with_suffix(".sha256")


# Rich multi-style training corpus spanning all 9 emotion states and 6 intents
# so unseen colloquial, poetic, argumentative, and casual phrasings classify accurately.
SYNTHETIC_SUPPLEMENTS = [
    # heartbroken
    ("this broke me emotionally i am sobbing", "heartbroken", "emotional_vent"),
    ("why is this film so tragic and sad", "heartbroken", "emotional_vent"),
    ("that sacrifice at the end destroyed me", "heartbroken", "argue_ending"),
    ("my heart hurts after watching that goodbye", "heartbroken", "emotional_vent"),
    ("i cried through the entire third act", "heartbroken", "emotional_vent"),
    ("devastated by the death of the lead character", "heartbroken", "argue_ending"),
    ("why would the writer kill them right when they made it", "heartbroken", "argue_ending"),
    ("tears won't stop falling after those credits rolled", "heartbroken", "emotional_vent"),
    ("that letter scene shattered my soul", "heartbroken", "emotional_vent"),
    ("so painful watching them miss each other forever", "heartbroken", "character_motivation"),
    ("i feel gutted and heartbroken right now", "heartbroken", "emotional_vent"),
    # thrilled
    ("unbelievable twist my jaw dropped", "thrilled", "emotional_vent"),
    ("that chase scene was pure adrenaline", "thrilled", "trivia_story"),
    ("omg what an insane cliffhanger", "thrilled", "argue_ending"),
    ("my pulse is still pounding that climax was wild", "thrilled", "emotional_vent"),
    ("edge of my seat tension the entire time", "thrilled", "emotional_vent"),
    ("what a crazy plot reveal nobody saw that coming", "thrilled", "plot_question"),
    ("that shootout sequence had insane pacing", "thrilled", "trivia_story"),
    ("i literally gasped out loud at the ending twist", "thrilled", "argue_ending"),
    ("so intense i forgot to breathe during the finale", "thrilled", "argue_ending"),
    ("thrilling ride start to finish pure hype", "thrilled", "emotional_vent"),
    ("how did the director build so much suspense there", "thrilled", "trivia_story"),
    # confused
    ("explain what that final shot meant", "confused", "argue_ending"),
    ("i got lost in the middle of the timeline", "confused", "plot_question"),
    ("who was actually behind the conspiracy", "confused", "plot_question"),
    ("wait i don't get why he did that in the last scene", "confused", "argue_ending"),
    ("can you break down the timeline paradox for me", "confused", "plot_question"),
    ("what happened in the ending i missed the clue", "confused", "argue_ending"),
    ("wait so was she alive the whole time or was it a hallucination", "confused", "plot_question"),
    ("i'm completely puzzled by how they escaped at the end", "confused", "plot_question"),
    ("why did everyone say he betrayed them i didn't catch it", "confused", "character_motivation"),
    ("hold on what does the spinning top symbolize here", "confused", "argue_ending"),
    ("can someone clarify that confusing ending please", "confused", "argue_ending"),
    # frustrated_critical
    ("this ending makes zero sense what a waste", "frustrated_critical", "argue_ending"),
    ("terrible writing the characters acted dumb", "frustrated_critical", "plot_hole"),
    ("no way that ending was good fight me", "frustrated_critical", "argue_ending"),
    ("biggest plot hole i have ever seen ruins the story", "frustrated_critical", "plot_hole"),
    ("such a lazy cop out ending i hate when movies do that", "frustrated_critical", "argue_ending"),
    ("the villain had pathetic logic and weak writing", "frustrated_critical", "character_motivation"),
    ("annoyed how overrated this climax is completely underwhelming", "frustrated_critical", "argue_ending"),
    ("stop defending that flawed script it broke its own rules", "frustrated_critical", "plot_hole"),
    ("i hated how she forgave him without any earned arc", "frustrated_critical", "character_motivation"),
    ("totally ruined a great setup with a rushed finish", "frustrated_critical", "argue_ending"),
    ("that betrayal made zero logical sense", "frustrated_critical", "plot_hole"),
    # awed
    ("pure cinema masterpiece breathtaking visuals", "awed", "emotional_vent"),
    ("mind blown by the scale and music", "awed", "trivia_story"),
    ("still thinking about that ending days later", "awed", "argue_ending"),
    ("speechless by the cinematography and haunting score", "awed", "trivia_story"),
    ("one of the greatest stories ever put on screen", "awed", "emotional_vent"),
    ("that docking sequence is absolute cinematic perfection", "awed", "trivia_story"),
    ("in total awe of how everything connected seamlessly", "awed", "argue_ending"),
    ("what an unforgettable piece of art truly transcendent", "awed", "emotional_vent"),
    ("chills and wonder the whole third act was mythic", "awed", "argue_ending"),
    ("the scale of this worldbuilding is astonishing", "awed", "trivia_story"),
    ("cannot stop admiring how poetic that ending frame was", "awed", "argue_ending"),
    # romantic_nostalgic
    ("such a sweet aching romantic vibe", "romantic_nostalgic", "emotional_vent"),
    ("reminds me of falling in love for the first time", "romantic_nostalgic", "emotional_vent"),
    ("why couldn't they just stay together", "romantic_nostalgic", "character_motivation"),
    ("do you think they still loved each other years later", "romantic_nostalgic", "character_motivation"),
    ("bittersweet longing that final glance tore me gently", "romantic_nostalgic", "argue_ending"),
    ("missing my old friends and simpler summer nights", "romantic_nostalgic", "emotional_vent"),
    ("what a gorgeous slow burn love story full of warmth", "romantic_nostalgic", "emotional_vent"),
    ("part of me wishes they chose love over their dreams", "romantic_nostalgic", "argue_ending"),
    ("this soundtrack hits pure nostalgia right in the chest", "romantic_nostalgic", "trivia_story"),
    ("that unspoken affection between them felt so real", "romantic_nostalgic", "character_motivation"),
    ("recommend a bittersweet romance like this one", "romantic_nostalgic", "recommend_by_mood"),
    # curious_analytical
    ("let's analyze the symbolism and themes", "curious_analytical", "argue_ending"),
    ("what is the philosophy behind the antagonist", "curious_analytical", "character_motivation"),
    ("compare this movie to another film with similar vibe", "curious_analytical", "compare_titles"),
    ("recommend something with the same emotional mood", "curious_analytical", "recommend_by_mood"),
    ("how does the director parallel the opening and final scene", "curious_analytical", "argue_ending"),
    ("what motivates the protagonist to cross that moral line", "curious_analytical", "character_motivation"),
    ("break down the allegory and political subtext in the story", "curious_analytical", "argue_ending"),
    ("find films with similar psychological depth and plot pacing", "curious_analytical", "compare_titles"),
    ("what real world inspiration or book trivia shaped this ending", "curious_analytical", "trivia_story"),
    ("which character represents the flaw in the system here", "curious_analytical", "character_motivation"),
    ("suggest movies or series that share this philosophical tone", "curious_analytical", "recommend_by_mood"),
    ("compare how Interstellar and Arrival treat time", "curious_analytical", "compare_titles"),
    ("compare the themes in Dune and Blade Runner", "curious_analytical", "compare_titles"),
    ("how is this show different from Breaking Bad", "curious_analytical", "compare_titles"),
    ("what other movie feels like this one plot wise", "curious_analytical", "compare_titles"),
    # playful_banter
    ("lol alright argue with me about this plot", "playful_banter", "plot_hole"),
    ("hot take this sequel is way better than the original", "playful_banter", "argue_ending"),
    ("prove me wrong on this movie theory", "playful_banter", "argue_ending"),
    ("haha okay defend that ridiculous stunt with a straight face", "playful_banter", "plot_hole"),
    ("bet you can't convince me the hero made the smart play", "playful_banter", "character_motivation"),
    ("spicy opinion the villain actually had the better point", "playful_banter", "character_motivation"),
    ("let's spar over this ending you take the other side", "playful_banter", "argue_ending"),
    ("okay film buff give me your wildest theory", "playful_banter", "plot_question"),
    ("no spoilers lol wait never mind convince me anyway", "playful_banter", "emotional_vent"),
    ("roast that terrible disguise trope right now", "playful_banter", "plot_hole"),
    ("that counterargument was sneaky nice try haha", "playful_banter", "argue_ending"),
    # heavy_reflective
    ("feeling lonely tonight need something comforting", "heavy_reflective", "recommend_by_mood"),
    ("feeling down and tired want a gentle talk", "heavy_reflective", "emotional_vent"),
    ("everything feels heavy right now", "heavy_reflective", "emotional_vent"),
    ("long exhausting day i just want to unwind quietly", "heavy_reflective", "recommend_by_mood"),
    ("why do quiet movies make me think about my own life choices", "heavy_reflective", "emotional_vent"),
    ("feeling burned out and detached tonight", "heavy_reflective", "emotional_vent"),
    ("need a warm comforting film to keep me company", "heavy_reflective", "recommend_by_mood"),
    ("feeling bittersweet about growing older and drifting away", "heavy_reflective", "emotional_vent"),
    ("nothing hits anymore just feeling drained and low", "heavy_reflective", "emotional_vent"),
    ("suggest something gentle and peaceful for a sleepless night", "heavy_reflective", "recommend_by_mood"),
    # extra intent balance for plot_hole, plot_question, compare_titles, trivia_story
    ("how did the characters survive that explosion logically", "confused", "plot_hole"),
    ("why wasn't the security camera checked in the vault scene", "playful_banter", "plot_hole"),
    ("explain why the time loop reset at midnight", "confused", "plot_question"),
    ("who directed this movie and what changed from the book", "curious_analytical", "trivia_story"),
    ("what happened in the post credits scene", "confused", "trivia_story"),
    ("who played the detective in this series", "curious_analytical", "trivia_story"),
    ("how does the protagonist differ from Tony Soprano or Walter White", "curious_analytical", "compare_titles"),
    ("compare this ending with Shutter Island", "curious_analytical", "compare_titles"),
    ("recommend three comedies when i feel sad", "heavy_reflective", "recommend_by_mood"),
    ("what movie matches an anxious late night mood", "heavy_reflective", "recommend_by_mood"),
]


def load_training_records() -> list[dict]:
    records: list[dict] = []
    if EXAMPLES_PATH.exists():
        for line in EXAMPLES_PATH.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
                if obj.get("text") and obj.get("emotion"):
                    records.append(obj)
            except Exception:
                continue
    for text, emotion, intent in SYNTHETIC_SUPPLEMENTS:
        records.append({"text": text, "emotion": emotion, "intent": intent, "source": "synthetic"})
    return records


def load_catalog_items() -> list[dict]:
    raw = CATALOG_JS.read_text(encoding="utf-8")
    body = raw.split("window.MOOD_MOVIES =", 1)[1].strip().rstrip(";")
    return json.loads(body)


def make_text_clf() -> Pipeline:
    feats = FeatureUnion([
        ("word", TfidfVectorizer(ngram_range=(1, 2), sublinear_tf=True, min_df=1)),
        ("char", TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5), sublinear_tf=True, min_df=2)),
    ])
    return Pipeline([
        ("feats", feats),
        ("clf", LogisticRegression(C=4.5, max_iter=800, class_weight="balanced")),
    ])


def train_and_save() -> dict:
    AI_DIR.mkdir(parents=True, exist_ok=True)
    records = load_training_records()
    texts = [r["text"] for r in records]
    emotions = [r["emotion"] for r in records]
    intents = [r.get("intent") or "emotional_vent" for r in records]

    emotion_pipe = make_text_clf()
    emotion_pipe.fit(texts, emotions)

    intent_pipe = make_text_clf()
    intent_pipe.fit(texts, intents)

    min_emo = min(Counter(emotions).values())
    min_int = min(Counter(intents).values())
    emo_cv = float(cross_val_score(
        make_text_clf(), texts, emotions,
        cv=StratifiedKFold(n_splits=min(5, min_emo), shuffle=True, random_state=42)
    ).mean())
    int_cv = float(cross_val_score(
        make_text_clf(), texts, intents,
        cv=StratifiedKFold(n_splits=min(5, min_int), shuffle=True, random_state=42)
    ).mean())

    catalog = load_catalog_items()
    docs = [
        " ".join([
            str(it.get("title", "")),
            " ".join(it.get("genres") or []),
            " ".join(it.get("moods") or []),
            " ".join(it.get("preferences") or []),
            str(it.get("plot", "")),
        ])
        for it in catalog
    ]
    story_vec = TfidfVectorizer(stop_words="english", max_features=6000, sublinear_tf=True)
    story_matrix = story_vec.fit_transform(docs)

    catalog_slim = [
        {
            "id": it.get("id", ""),
            "tmdbId": it.get("tmdbId"),
            "type": it.get("type", "movie"),
            "title": it.get("title", ""),
            "year": it.get("year", ""),
            "rating": it.get("rating"),
            "genres": it.get("genres") or [],
            "moods": it.get("moods") or [],
            "preferences": it.get("preferences") or [],
            "plot": it.get("plot", ""),
            "seasonsCount": len(it.get("seasons") or []),
        }
        for it in catalog
    ]

    bundle = {
        "emotion_pipe": emotion_pipe,
        "intent_pipe": intent_pipe,
        "story_vec": story_vec,
        "story_matrix": story_matrix,
        "catalog_slim": catalog_slim,
        "metrics": {
            "training_samples": len(records),
            "emotion_cv_accuracy": round(emo_cv, 3),
            "intent_cv_accuracy": round(int_cv, 3),
            "catalog_titles_indexed": len(catalog_slim),
        },
    }

    data = pickle.dumps(bundle, protocol=pickle.HIGHEST_PROTOCOL)
    MODEL_PATH.write_bytes(data)
    HASH_PATH.write_text(hashlib.sha256(data).hexdigest() + "\n", encoding="utf-8")

    return bundle["metrics"]


if __name__ == "__main__":
    metrics = train_and_save()
    size_kb = round(MODEL_PATH.stat().st_size / 1024, 1)
    print(f"Trained MoodMovieBot ML bundle ({size_kb} KB): {json.dumps(metrics)}")
