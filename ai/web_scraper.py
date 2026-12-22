#!/usr/bin/env python3
"""
Polite, fast, zero-API-key web story & film intelligence scraper for MoodMovieBot.

Sources (all public HTTPS, no API keys required):
1. Wikipedia MediaWiki API (Lead, Director/Creator, Cast, Plot Setup & Ending,
   Themes/Analysis, Critical Reception & Accolades)
2. TVmaze Public API (TV series overview & per-episode summaries)
3. DuckDuckGo Instant Answer JSON (fallback for brand-new or obscure titles)

Results are cached cleanly in ai/web_knowledge_cache.json for fast follow-up turns.
"""

from __future__ import annotations

import json
import re
import ssl
import threading
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE_PATH = ROOT / "ai" / "web_knowledge_cache.json"
CACHE_VERSION = 3

SSL_CTX = ssl.create_default_context()
OPENER = urllib.request.build_opener(urllib.request.HTTPSHandler(context=SSL_CTX))
HEADERS = {"User-Agent": "MoodMovieBot-Companion/2.0 (cinema-companion)"}
_CACHE_LOCK = threading.Lock()


def _load_cache() -> dict:
    with _CACHE_LOCK:
        if not CACHE_PATH.exists():
            return {}
        try:
            data = json.loads(CACHE_PATH.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except Exception:
            return {}


def _save_cache(cache: dict) -> None:
    with _CACHE_LOCK:
        try:
            CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
            tmp = CACHE_PATH.with_suffix(".tmp.json")
            tmp.write_text(json.dumps(cache, indent=2, ensure_ascii=False), encoding="utf-8")
            tmp.replace(CACHE_PATH)
        except Exception:
            pass


def _get_json(url: str, timeout: float = 6.5) -> dict | list | None:
    req = urllib.request.Request(url, headers=HEADERS)
    try:
        with OPENER.open(req, timeout=timeout) as resp:
            if not (200 <= resp.status < 300):
                return None
            return json.loads(resp.read().decode("utf-8", errors="ignore"))
    except Exception:
        return None


def _strip_html(text: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", text or "")).strip()


def _extract_director(lead: str) -> str:
    patterns = [
        r"(?:directed|co-directed)\s+by\s+([A-Z][A-Za-zÀ-ÖØ-öø-ÿ.'\-]+(?:\s+[A-Z][A-Za-zÀ-ÖØ-öø-ÿ.'\-]+){0,3}(?:\s+and\s+[A-Z][A-Za-zÀ-ÖØ-öø-ÿ.'\-]+(?:\s+[A-Z][A-Za-zÀ-ÖØ-öø-ÿ.'\-]+){0,3})?)",
        r"(?:created|developed)\s+by\s+([A-Z][A-Za-zÀ-ÖØ-öø-ÿ.'\-]+(?:\s+[A-Z][A-Za-zÀ-ÖØ-öø-ÿ.'\-]+){0,3}(?:\s+and\s+[A-Z][A-Za-zÀ-ÖØ-öø-ÿ.'\-]+(?:\s+[A-Z][A-Za-zÀ-ÖØ-öø-ÿ.'\-]+){0,3})?)",
    ]
    for pat in patterns:
        m = re.search(pat, lead or "")
        if m:
            return m.group(1).strip(" ,.")
    return ""


def _extract_cast_lines(cast_text: str, lead: str) -> list[str]:
    names: list[str] = []
    for line in (cast_text or "").splitlines():
        clean = re.sub(r"^[\*\-\•\s]+", "", line).strip()
        if not clean or len(clean) < 4:
            continue
        if ":" in clean and len(clean.split(":", 1)[0]) < 30:
            clean = clean.split(":", 1)[1].strip()
        if len(clean) > 95:
            clean = clean[:92].rsplit(" ", 1)[0] + "…"
        if clean not in names:
            names.append(clean)
        if len(names) >= 7:
            break

    if not names and lead:
        m = re.search(
            r"(?:stars|starring)\s+([^.;]+)",
            lead,
            flags=re.IGNORECASE,
        )
        if m:
            raw = re.sub(r"\s+and\s+", ", ", m.group(1))
            for part in raw.split(","):
                p = part.strip(" .")
                if 3 <= len(p) <= 45 and p not in names:
                    names.append(p)
                if len(names) >= 6:
                    break
    return names


def _extract_sections(full_text: str) -> dict:
    """Split Wikipedia plain-text extract into structured cinema sections."""
    parts = re.split(r"\n(={2,4}\s*[^=\n]+\s*={2,4})\n", "\n" + full_text.strip())
    lead = re.sub(r"\s+", " ", parts[0].strip())

    sections: list[tuple[str, str]] = []
    for i in range(1, len(parts), 2):
        heading = parts[i].strip("= \t").lower()
        body = parts[i + 1].strip() if i + 1 < len(parts) else ""
        if body:
            sections.append((heading, body))

    plot_chunks: list[str] = []
    cast_chunks: list[str] = []
    themes_chunks: list[str] = []
    reception_chunks: list[str] = []

    for heading, body in sections:
        if any(k in heading for k in ("plot", "synopsis", "premise", "story", "summary")):
            plot_chunks.append(body)
        elif any(k in heading for k in ("cast", "starring", "voice")):
            cast_chunks.append(body)
        elif any(k in heading for k in ("theme", "analysis", "interpretation", "symbolism")):
            themes_chunks.append(body)
        elif any(k in heading for k in ("reception", "critical", "review", "accolade", "award", "box office")):
            reception_chunks.append(body)

    full_plot = "\n".join(plot_chunks).strip()
    paragraphs = [p.strip() for p in re.split(r"\n{2,}", full_plot) if len(p.strip()) > 35]
    if len(paragraphs) >= 2:
        ending_text = "\n".join(paragraphs[-2:])
        setup_text = "\n".join(paragraphs[:-1])
    elif full_plot:
        sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", full_plot) if len(s.strip()) > 20]
        split_at = max(1, int(len(sentences) * 0.6))
        setup_text = " ".join(sentences[:split_at])
        ending_text = " ".join(sentences[split_at:]) or full_plot[-900:]
    else:
        setup_text = lead[:900]
        ending_text = ""

    if len(full_plot) > 3600:
        plot_compact = full_plot[:1400].rstrip() + "\n[...]\n" + full_plot[-2000:].lstrip()
    else:
        plot_compact = full_plot

    return {
        "lead": lead[:950],
        "director": _extract_director(lead),
        "cast": _extract_cast_lines("\n".join(cast_chunks), lead),
        "plot": plot_compact or lead[:950],
        "setup": setup_text[:1800],
        "ending": ending_text[:1800],
        "themes": "\n".join(themes_chunks).strip()[:1400],
        "reception": "\n".join(reception_chunks).strip()[:1400],
    }


def scrape_wikipedia_story(title: str, year: str | int = "", media_type: str = "movie") -> dict | None:
    kind_hint = "TV series" if media_type == "tv" else "film"
    queries = [
        f"{title} {year} {kind_hint}".strip(),
        f"{title} {kind_hint}".strip(),
        title.strip(),
    ]
    best_page_id = None
    best_title = ""

    norm_target = re.sub(r"[^a-z0-9]+", " ", title.lower()).strip()
    for q in queries:
        if not q:
            continue
        qs = urllib.parse.urlencode({
            "action": "query",
            "list": "search",
            "srsearch": q,
            "srlimit": 6,
            "format": "json",
            "utf8": 1,
        })
        data = _get_json(f"https://en.wikipedia.org/w/api.php?{qs}")
        hits = (data or {}).get("query", {}).get("search", [])
        if not hits:
            continue

        scored_hits = []
        for idx, hit in enumerate(hits):
            htitle = hit.get("title", "")
            hnorm = re.sub(r"[^a-z0-9]+", " ", htitle.lower()).strip()
            snippet = _strip_html(hit.get("snippet", "")).lower()
            score = max(0, 6 - idx)
            if norm_target == hnorm:
                score += 12
            elif norm_target and norm_target in hnorm:
                score += 6
            if year and (str(year) in hnorm or str(year) in snippet):
                score += 5
            if media_type == "tv" and any(k in hnorm or k in snippet for k in ("tv series", "television", "series")):
                score += 4
            elif media_type != "tv" and any(k in hnorm or k in snippet for k in ("film", "movie")):
                score += 4
            if "disambiguation" in hnorm or "disambiguation" in snippet or "may refer to" in snippet:
                score -= 25
            scored_hits.append((score, hit))

        scored_hits.sort(key=lambda x: x[0], reverse=True)
        for _, cand_hit in scored_hits[:3]:
            cid = cand_hit.get("pageid")
            if not cid:
                continue
            qs_ext = urllib.parse.urlencode({
                "action": "query",
                "prop": "extracts|info",
                "inprop": "url",
                "explaintext": 1,
                "pageids": cid,
                "format": "json",
                "utf8": 1,
            })
            ext_data = _get_json(f"https://en.wikipedia.org/w/api.php?{qs_ext}", timeout=7.5)
            page = (ext_data or {}).get("query", {}).get("pages", {}).get(str(cid), {})
            full_text = page.get("extract", "")
            if not full_text:
                continue
            head_low = full_text[:320].lower()
            if "may refer to:" in head_low and "==" in full_text:
                continue
            best_page_id = cid
            best_title = cand_hit.get("title", "")
            break
        if best_page_id:
            break

    if not best_page_id or not page or not full_text:
        return None

    sec = _extract_sections(full_text)
    return {
        "v": CACHE_VERSION,
        "found": True,
        "title": page.get("title", best_title),
        "sourceLabel": f"Wikipedia ({page.get('title', best_title)})",
        "sourceUrl": page.get("fullurl", f"https://en.wikipedia.org/?curid={best_page_id}"),
        "summary": sec["lead"],
        "director": sec["director"],
        "cast": sec["cast"],
        "plot": sec["plot"],
        "setup": sec["setup"],
        "ending": sec["ending"],
        "themes": sec["themes"],
        "reception": sec["reception"],
        "episodeSummary": "",
    }


def scrape_tvmaze_episode(title: str, season: int | None = None, episode: int | None = None) -> dict:
    """Fetch public TVmaze show & optional episode summary (free, no API key)."""
    if not title:
        return {}
    qs = urllib.parse.urlencode({"q": title})
    show = _get_json(f"https://api.tvmaze.com/singlesearch/shows?{qs}", timeout=5.0)
    if not isinstance(show, dict) or not show.get("id"):
        return {}

    out = {
        "showName": show.get("name", title),
        "network": (show.get("network") or show.get("webChannel") or {}).get("name", ""),
        "status": show.get("status", ""),
        "rating": (show.get("rating") or {}).get("average"),
        "showSummary": _strip_html(show.get("summary") or "")[:600],
        "episodeName": "",
        "episodeSummary": "",
    }
    if season and episode:
        ep_qs = urllib.parse.urlencode({"season": int(season), "number": int(episode)})
        ep = _get_json(f"https://api.tvmaze.com/shows/{int(show['id'])}/episodebynumber?{ep_qs}", timeout=4.5)
        if isinstance(ep, dict):
            out["episodeName"] = ep.get("name", "")
            out["episodeSummary"] = _strip_html(ep.get("summary") or "")[:700]
    return out


def scrape_duckduckgo_instant(query: str) -> dict | None:
    qs = urllib.parse.urlencode({
        "q": query,
        "format": "json",
        "no_html": 1,
        "skip_disambig": 1,
    })
    data = _get_json(f"https://api.duckduckgo.com/?{qs}", timeout=5.0)
    if not isinstance(data, dict):
        return None
    abstract = (data.get("AbstractText") or "").strip()
    related = [
        r.get("Text", "").strip()
        for r in (data.get("RelatedTopics") or [])[:4]
        if isinstance(r, dict) and r.get("Text")
    ]
    combined = "\n".join([x for x in [abstract, *related] if x]).strip()
    if not combined:
        return None
    return {
        "v": CACHE_VERSION,
        "found": True,
        "title": data.get("Heading") or query,
        "sourceLabel": data.get("AbstractSource") or "Web Search",
        "sourceUrl": data.get("AbstractURL") or "",
        "summary": combined[:900],
        "director": "",
        "cast": [],
        "plot": combined[:1800],
        "setup": combined[:1000],
        "ending": "",
        "themes": "",
        "reception": "",
        "episodeSummary": "",
    }


def fetch_story_knowledge(
    title: str,
    year: str | int = "",
    media_type: str = "movie",
    season: int | None = None,
    episode: int | None = None,
    force_web: bool = False,
) -> dict:
    clean_title = (title or "").strip()[:120]
    if not clean_title:
        return {
            "found": False, "title": "", "sourceLabel": "", "sourceUrl": "",
            "summary": "", "director": "", "cast": [], "plot": "",
            "setup": "", "ending": "", "themes": "", "reception": "", "episodeSummary": "",
        }

    ep_tag = f":s{season}e{episode}" if (media_type == "tv" and season and episode) else ""
    cache_key = f"{media_type}:{clean_title.lower()}:{year}{ep_tag}"
    cache = _load_cache()
    cached = cache.get(cache_key)
    if not force_web and isinstance(cached, dict) and cached.get("v") == CACHE_VERSION:
        return cached

    result = scrape_wikipedia_story(clean_title, year=year, media_type=media_type)
    if not result or not result.get("plot"):
        ddg = scrape_duckduckgo_instant(f"{clean_title} {year} {media_type} plot".strip())
        if ddg:
            result = ddg

    if media_type == "tv":
        tvm = scrape_tvmaze_episode(clean_title, season=season, episode=episode)
        if tvm:
            if not result:
                result = {
                    "v": CACHE_VERSION,
                    "found": True,
                    "title": tvm.get("showName") or clean_title,
                    "sourceLabel": "TVmaze",
                    "sourceUrl": "",
                    "summary": tvm.get("showSummary", ""),
                    "director": tvm.get("network", ""),
                    "cast": [],
                    "plot": tvm.get("showSummary", ""),
                    "setup": tvm.get("showSummary", ""),
                    "ending": "",
                    "themes": "",
                    "reception": f"Status: {tvm.get('status')}. Rating: {tvm.get('rating')}/10" if tvm.get("rating") else "",
                    "episodeSummary": "",
                }
            if tvm.get("episodeSummary"):
                ep_label = f"S{season}E{episode}" + (f" ({tvm['episodeName']})" if tvm.get("episodeName") else "")
                result["episodeSummary"] = f"{ep_label}: {tvm['episodeSummary']}"
                if "TVmaze" not in (result.get("sourceLabel") or ""):
                    result["sourceLabel"] = f"{result.get('sourceLabel', 'Web')} + TVmaze"

    if not result:
        result = {
            "v": CACHE_VERSION, "found": False, "title": clean_title, "sourceLabel": "", "sourceUrl": "",
            "summary": "", "director": "", "cast": [], "plot": "",
            "setup": "", "ending": "", "themes": "", "reception": "", "episodeSummary": "",
        }

    if result.get("found"):
        cache[cache_key] = result
        if len(cache) > 350:
            oldest = list(cache.keys())[:-350]
            for k in oldest:
                cache.pop(k, None)
        _save_cache(cache)

    return result
