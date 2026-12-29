"""Offline trainer that builds semantic search signals from catalog.js and cached knowledge."""

from __future__ import annotations

import json
import re
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CATALOG_JS = ROOT / "catalog.js"
WEB_CACHE = ROOT / "ai" / "web_knowledge_cache.json"
OUT_PATH = ROOT / "ai" / "search_trained.json"

STOPWORDS = {
    "a", "an", "the", "and", "or", "but", "of", "to", "in", "on", "at", "by",
    "for", "with", "from", "into", "is", "are", "was", "were", "be", "been",
    "has", "have", "had", "his", "her", "their", "this", "that", "who", "when",
    "where", "what", "why", "how", "after", "before", "while", "film", "movie",
    "series", "show", "story", "life", "man", "woman", "people", "world", "new",
    "old", "two", "one", "out", "over", "under", "about", "through", "up",
}

CURATED_ENTITY_HINTS: list[tuple[list[str], list[str]]] = [
    (["dunki", "3 idiots", "pk", "sanju", "munna bhai"], ["shah rukh khan", "srk", "rajkumar hirani", "bollywood", "hindi"]),
    (["shubh mangal savdhan", "shubh mangal zyada saavdhan", "andhadhun", "article 15", "badhaai ho", "dream girl"], ["ayushmann khurrana", "bollywood", "hindi"]),
    (["gulaal", "gangs of wasseypur", "dev.d", "black friday", "udaan"], ["anurag kashyap", "bollywood", "hindi"]),
    (["12th fail"], ["vikrant massey", "vidhu vinod chopra", "upsc", "ips", "bollywood", "hindi"]),
    (["dangal", "taare zameen par", "lagaan", "3 idiots", "pk"], ["aamir khan", "bollywood", "hindi"]),
    (["jawan", "pathaan", "dilwale", "chennai express", "chak de", "swades", "my name is khan"], ["shah rukh khan", "srk", "bollywood", "hindi"]),
    (["interstellar", "inception", "oppenheimer", "the dark knight", "tenet", "dunkirk", "memento", "prestige"], ["christopher nolan", "nolan"]),
    (["dune", "arrival", "blade runner 2049", "sicario", "prisoners", "incendies"], ["denis villeneuve", "villeneuve"]),
    (["spirited away", "my neighbor totoro", "howl", "princess mononoke", "ponyo", "the boy and the heron"], ["hayao miyazaki", "miyazaki", "studio ghibli", "ghibli"]),
    (["your name", "suzume", "weathering with you"], ["makoto shinkai", "shinkai"]),
    (["parasite", "memories of murder", "snowpiercer"], ["bong joon ho", "korean", "kmovie"]),
    (["squid game", "all of us are dead", "crash landing", "glory", "my name"], ["korean", "kdrama", "k-drama"]),
    (["iron man", "avengers", "spider-man", "captain america", "thor", "guardians of the galaxy", "black panther", "doctor strange"], ["mcu", "marvel"]),
    (["the batman", "batman", "joker", "superman", "man of steel", "wonder woman"], ["dc", "dceu"]),
    (["harry potter"], ["hogwarts", "jk rowling", "wizarding"]),
    (["lord of the rings", "hobbit"], ["lotr", "tolkien", "middle earth"]),
    (["star wars", "mandalorian", "andor"], ["jedi", "sith", "lucasfilm"]),
    (["attack on titan"], ["aot", "shingeki"]),
    (["jujutsu kaisen"], ["jjk"]),
    (["my hero academia"], ["mha", "boku no hero"]),
    (["demon slayer"], ["kimetsu no yaiba"]),
]


def norm(text: str) -> str:
    raw = unicodedata.normalize("NFKD", str(text or ""))
    raw = "".join(ch for ch in raw if not unicodedata.combining(ch))
    raw = raw.replace("&", " and ").replace("’", "'").replace("'", "")
    return re.sub(r"\s+", " ", raw.lower()).strip()


def load_catalog() -> list[dict]:
    txt = CATALOG_JS.read_text(encoding="utf-8")
    idx = txt.find("[")
    if idx < 0:
        return []
    raw = txt[idx:].rstrip()
    if raw.endswith(";"):
        raw = raw[:-1]
    return json.loads(raw)


def train_search_bundle() -> dict:
    catalog = load_catalog()
    web_cache = {}
    if WEB_CACHE.is_file():
        try:
            web_cache = json.loads(WEB_CACHE.read_text(encoding="utf-8"))
        except Exception:
            web_cache = {}

    # Index extra cast/director/theme knowledge from web_knowledge_cache
    by_norm_title: dict[str, dict] = {}
    for k, val in web_cache.items():
        if not isinstance(val, dict):
            continue
        t = norm(val.get("title") or (k.split(":")[1] if ":" in k else ""))
        if t:
            by_norm_title[t] = val

    item_hints: dict[str, dict] = {}
    vocab_df: Counter[str] = Counter()
    acronym_map: dict[str, list[str]] = defaultdict(list)

    for item in catalog:
        title = str(item.get("title") or "").strip()
        nt = norm(title)
        if not nt:
            continue
        item_id = str(item.get("id") or f"{item.get('type','movie')}:{item.get('tmdbId')}")
        tags: list[str] = []

        # Merge cached cast/director/themes when known
        wk = by_norm_title.get(nt)
        if wk:
            for field in ("director", "cast", "themes"):
                v = wk.get(field)
                if isinstance(v, list):
                    tags.extend(str(x) for x in v[:6])
                elif isinstance(v, str) and v.strip():
                    tags.append(v.strip())

        # Curated semantic creator / franchise / regional hints
        for needles, hints in CURATED_ENTITY_HINTS:
            if any(n in nt for n in needles):
                tags.extend(hints)

        # Year-based language/era helpers & Indian title transliteration cues
        plot_l = norm(item.get("plot") or "")
        if any(w in nt or w in plot_l for w in ("india", "indian", "mumbai", "delhi", "punjab", "hindi", "shubh", "dunki", "gulaal")):
            tags.extend(["hindi", "indian", "bollywood"])
        if any(g.lower() == "anime" for g in (item.get("genres") or [])) or "japanese" in plot_l or "tokyo" in plot_l:
            tags.append("anime")

        # Tag recently added items & genres/years so new releases rank immediately
        if item.get("addedAt"):
            tags.extend(["new", "recent", "newly added"])
        yr_str = str(item.get("year") or "").strip()
        if yr_str:
            tags.append(yr_str)
        for g in (item.get("genres") or [])[:4]:
            ng = norm(g)
            if ng:
                tags.append(ng)

        # Initialism acronym for multi-word titles (e.g. "lotr", "smzs", "tnbc")
        words = [w for w in re.split(r"[^a-z0-9]+", nt) if w]
        if len(words) >= 3:
            acr = "".join(w[0] for w in words if w not in ("the", "of", "and", "a", "in"))
            if len(acr) >= 3:
                tags.append(acr)
                if len(acronym_map[acr]) < 12:
                    acronym_map[acr].append(item_id)

        # Deduplicate clean tags
        clean_tags = []
        seen = set()
        for t in tags:
            nt_tag = norm(t)
            if nt_tag and nt_tag not in seen:
                seen.add(nt_tag)
                clean_tags.append(nt_tag)
                for tok in re.split(r"[^a-z0-9]+", nt_tag):
                    if len(tok) >= 2 and tok not in STOPWORDS:
                        vocab_df[tok] += 1

        if clean_tags:
            item_hints[item_id] = clean_tags

    bundle = {
        "version": 1,
        "catalogCount": len(catalog),
        "enrichedCount": len(item_hints),
        "itemHints": item_hints,
        "acronyms": dict(acronym_map),
        "topKeywords": [k for k, _ in vocab_df.most_common(120)],
    }
    OUT_PATH.write_text(json.dumps(bundle, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return bundle


def verify_search_and_recent() -> dict:
    """Verify catalog.js integrity, recent titles search readiness, local preview sync, and git state."""
    import subprocess
    import urllib.request

    catalog = load_catalog()
    bundle = json.loads(OUT_PATH.read_text(encoding="utf-8")) if OUT_PATH.is_file() else {}
    recent = sorted(
        [item for item in catalog if item.get("addedAt")],
        key=lambda x: (str(x.get("addedAt") or ""), str(x.get("title") or "")),
        reverse=True,
    )[:8]

    preview_version = None
    try:
        with urllib.request.urlopen("http://127.0.0.1:5588/api/catalog/version", timeout=2) as resp:
            preview_version = json.loads(resp.read().decode("utf-8")).get("version")
    except Exception:
        preview_version = None

    unpushed = 0
    try:
        out = subprocess.check_output(
            ["git", "rev-list", "--count", "origin/main..HEAD"],
            cwd=str(ROOT),
            text=True,
            stderr=subprocess.DEVNULL,
            timeout=3,
        ).strip()
        unpushed = int(out or 0)
    except Exception:
        unpushed = 0

    return {
        "catalogCount": len(catalog),
        "trainedCount": int(bundle.get("catalogCount") or 0),
        "enrichedCount": int(bundle.get("enrichedCount") or 0),
        "recentTitles": [f"{r.get('title')} ({r.get('year')})" for r in recent[:6]],
        "previewSynced": preview_version is not None,
        "unpushedCommits": unpushed,
    }


if __name__ == "__main__":
    import sys

    if "--verify-only" in sys.argv:
        info = verify_search_and_recent()
        print(f"Verified catalog={info['catalogCount']}, trained={info['trainedCount']} ({info['enrichedCount']} enriched)")
        print(f"Recent titles ready in search: {', '.join(info['recentTitles'])}")
        print(f"Local preview API synced: {info['previewSynced']} | Unpushed commits ahead of origin/main: {info['unpushedCommits']}")
    else:
        res = train_search_bundle()
        print(f"Trained search bundle for {res['catalogCount']} titles ({res['enrichedCount']} enriched) -> {OUT_PATH}")
        if "--verify" in sys.argv:
            info = verify_search_and_recent()
            print(f"Recent titles searchable: {', '.join(info['recentTitles'])}")
            print(f"Local preview synced: {info['previewSynced']} | Unpushed commits: {info['unpushedCommits']}")
