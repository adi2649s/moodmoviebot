/**
 * Browser-side Cinema Companion fallback engine for static deployments without Python backend.
 * Runs natively in-browser with zero API keys, combining:
 *   - Lexicon + phrase emotion & intent detection (9 companion moods)
 *   - Multi-turn title memory across chat history
 *   - Live CORS-enabled Wikipedia & TVmaze scraping (director, cast, setup, ending, themes, reception)
 *   - Built-in catalog & similarity lookups (catalog.js + js/similarity.js)
 */

import { getSimilarTitles, explainSimilarity } from "./similarity.js";
import { isReleasedTitle } from "./release.js";

const EMOTION_RULES = [
  { key: "heartbroken", label: "Deeply Moved · Empathetic", words: ["cry", "cried", "crying", "broke", "heartbreak", "heartbroken", "sad", "tears", "devastated", "sob", "hurt", "died", "death", "goodbye"] },
  { key: "thrilled", label: "Wired · Hyped", words: ["chills", "twist", "insane", "crazy", "adrenaline", "scared", "scream", "cliffhanger", "hyped", "goosebumps", "pulse", "intense"] },
  { key: "confused", label: "Focused · Story Detective", words: ["confused", "explain", "mean", "meant", "timeline", "lost", "why did", "what happened", "how did", "who was", "clarify", "symbol"] },
  { key: "frustrated_critical", label: "Passionate · Ready to Debate", words: ["ruined", "hate", "hated", "stupid", "dumb", "lazy", "worst", "annoyed", "annoying", "makes no sense", "zero sense", "overrated", "plot hole", "flaw"] },
  { key: "awed", label: "In Awe · Reflective", words: ["masterpiece", "breathtaking", "speechless", "perfection", "gorgeous", "transcendent", "mind blown", "incredible", "mythic", "cinematography"] },
  { key: "romantic_nostalgic", label: "Wistful · Warm", words: ["love", "romantic", "romance", "miss", "nostalgia", "nostalgic", "bittersweet", "together", "kiss", "longing", "almost"] },
  { key: "playful_banter", label: "Playful · Sparring", words: ["lol", "haha", "bet", "prove me wrong", "fight me", "hot take", "spicy", "convince me", "roast"] },
  { key: "heavy_reflective", label: "Gentle · Comforting", words: ["lonely", "tired", "exhausted", "heavy", "empty", "low", "drained", "overwhelmed", "comfort", "anxious", "sleepless"] }
];

const STORAGE_KEY = "moodmovie.companionFeedback.v1";
const webCache = new Map();

function analyzeLocalState(text) {
  const low = String(text || "").toLowerCase();
  let best = { key: "curious_analytical", label: "Curious · Deep Dive", hits: 0 };
  for (const rule of EMOTION_RULES) {
    let hits = 0;
    for (const w of rule.words) {
      if (low.includes(w)) hits += 1;
    }
    if (hits > best.hits) best = { key: rule.key, label: rule.label, hits };
  }

  let intent = "emotional_vent";
  if (/(recommend|suggest|similar|vibe|like this|watch next|mood)/i.test(low)) intent = "recommend_by_mood";
  else if (/(ending|finale|last scene|final|credits)/i.test(low)) intent = "argue_ending";
  else if (/(plot hole|logic|makes no sense|contrived)/i.test(low)) intent = "plot_hole";
  else if (/(compare|versus|vs\b|better than)/i.test(low)) intent = "compare_titles";
  else if (/(who|why|explain|what happened|twist)/i.test(low)) intent = "plot_question";

  return { emotion: best.key, botFeeling: best.label, intent };
}

function findCatalogTitleInText(text) {
  const catalog = (Array.isArray(window.MOOD_MOVIES) ? window.MOOD_MOVIES : [])
    .filter((item) => isReleasedTitle(item));
  const low = ` ${String(text || "").toLowerCase().replace(/[^a-z0-9\s:]/g, " ")} `;
  let best = null;
  for (const item of catalog) {
    const t = String(item.title || "").trim().toLowerCase();
    if (t.length < 4) continue;
    if (low.includes(` ${t} `)) {
      if (!best || t.length > best.title.length) best = item;
    }
  }
  return best;
}

function extractDirectorAndCast(lead, full) {
  const dirMatch = lead.match(/(?:directed|created|developed)\s+by\s+([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){0,3})/);
  const castMatch = full.match(/\n==+\s*Cast\s*==+\n([\s\S]+?)(?=\n==+|$)/i);
  let castList = [];
  if (castMatch) {
    castList = castMatch[1]
      .split("\n")
      .map((l) => l.replace(/^[*•\-\s]+/, "").trim())
      .filter((l) => l.length > 4)
      .slice(0, 5);
  }
  return {
    director: dirMatch ? dirMatch[1] : "",
    cast: castList
  };
}

async function fetchWikipediaStoryBrowser(title, year = "", type = "movie", forceWeb = false) {
  const clean = String(title || "").trim();
  if (!clean) return null;
  const cacheKey = `${type}:${clean.toLowerCase()}:${year}`;
  if (!forceWeb && webCache.has(cacheKey)) return webCache.get(cacheKey);

  try {
    const hint = type === "tv" ? "TV series" : "film";
    const searchUrl = new URL("https://en.wikipedia.org/w/api.php");
    searchUrl.search = new URLSearchParams({
      action: "query",
      list: "search",
      srsearch: `${clean} ${year} ${hint}`.trim(),
      srlimit: "4",
      format: "json",
      origin: "*"
    }).toString();

    const sRes = await fetch(searchUrl.toString());
    if (!sRes.ok) return null;
    const sJson = await sRes.json();
    const hit = sJson?.query?.search?.[0];
    if (!hit?.pageid) return null;

    const extUrl = new URL("https://en.wikipedia.org/w/api.php");
    extUrl.search = new URLSearchParams({
      action: "query",
      prop: "extracts|info",
      inprop: "url",
      explaintext: "1",
      pageids: String(hit.pageid),
      format: "json",
      origin: "*"
    }).toString();

    const eRes = await fetch(extUrl.toString());
    if (!eRes.ok) return null;
    const eJson = await eRes.json();
    const page = eJson?.query?.pages?.[String(hit.pageid)];
    const full = page?.extract || "";
    if (!full) return null;

    const lead = full.split(/\n==+/)[0].trim();
    const plotMatch = full.match(/\n==+\s*(?:Plot|Premise|Synopsis|Story)\s*==+\n([\s\S]+?)(?=\n==+|$)/i);
    const themesMatch = full.match(/\n==+\s*(?:Themes?|Analysis|Interpretation)\s*==+\n([\s\S]+?)(?=\n==+|$)/i);
    const receptionMatch = full.match(/\n==+\s*(?:Reception|Critical reception|Accolades)\s*==+\n([\s\S]+?)(?=\n==+|$)/i);
    const plotText = (plotMatch ? plotMatch[1] : lead.slice(0, 1400)).trim();
    const paras = plotText.split(/\n{2,}/).filter((p) => p.trim().length > 35);
    const endingText = paras.length >= 2 ? paras.slice(-2).join("\n") : plotText.slice(-900);
    const crew = extractDirectorAndCast(lead, full);

    const out = {
      found: true,
      sourceLabel: `Wikipedia (${page.title || clean})`,
      sourceUrl: page.fullurl || "",
      lead: lead.slice(0, 900),
      plot: plotText,
      ending: endingText,
      themes: themesMatch ? themesMatch[1].trim().slice(0, 1200) : "",
      reception: receptionMatch ? receptionMatch[1].trim().slice(0, 1200) : "",
      director: crew.director,
      cast: crew.cast
    };
    webCache.set(cacheKey, out);
    return out;
  } catch {
    return null;
  }
}

function pickPlotSentences(storyText, query, usedTexts = [], count = 2, preferTail = false) {
  const sentences = String(storyText || "")
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 26);
  if (!sentences.length) return [];

  const usedBlock = usedTexts.join(" ").toLowerCase();
  const fresh = sentences.filter((s) => !usedBlock.includes(s.slice(0, 38).toLowerCase()));
  const pool = fresh.length ? fresh : sentences;
  const qWords = new Set((query.toLowerCase().match(/[a-z]{4,}/g) || []).filter((w) => !["what", "that", "this", "with", "about", "ending", "movie"].includes(w)));

  const scored = pool.map((s, idx) => {
    const low = s.toLowerCase();
    let score = 0;
    qWords.forEach((w) => { if (low.includes(w)) score += 1.5; });
    if (preferTail) score += 1.2 * (idx / Math.max(1, pool.length - 1));
    return { s, idx, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, count).sort((a, b) => a.idx - b.idx).map((x) => x.s);
}

export function saveLocalBrowserFeedback(entry) {
  try {
    const cur = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    cur.push({ ...entry, at: Date.now() });
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cur.slice(-100)));
  } catch {
    // Ignore storage restriction
  }
}

export async function runLocalBrowserChat(message, movieCtx = null, history = [], forceWeb = false) {
  const state = analyzeLocalState(message);
  let target = findCatalogTitleInText(message) || (movieCtx?.title ? movieCtx : null);
  if (!target && Array.isArray(history)) {
    for (let i = history.length - 1; i >= 0; i -= 1) {
      const found = findCatalogTitleInText(history[i]?.content || "");
      if (found) { target = found; break; }
    }
  }

  const targetTitle = target?.title || "";
  const priorReplies = (history || []).filter((h) => h.role === "assistant").map((h) => h.content || "");
  const low = String(message || "").toLowerCase();

  let webInfo = null;
  if (targetTitle) {
    webInfo = await fetchWikipediaStoryBrowser(targetTitle, target?.year || "", target?.type || "movie", forceWeb);
  }

  const openers = {
    heartbroken: targetTitle ? `Ugh, I felt that ache after ${targetTitle} too.` : "That kind of heartbreak lingers way past the credits.",
    thrilled: targetTitle ? `Right?! ${targetTitle} keeps you gripping your seat the whole time.` : "Love when a story gets your heart racing like that.",
    confused: targetTitle ? `Fair question—${targetTitle} packs a lot into its final act.` : "Let's untangle that together.",
    frustrated_critical: targetTitle ? `I hear your gripe with ${targetTitle}, though I think the payoff was intentional.` : "Ooh, strong critique—let's test that take.",
    awed: targetTitle ? `${targetTitle} really pulls off something unforgettable.` : "Pure cinema magic when a film hits that scale.",
    romantic_nostalgic: targetTitle ? `${targetTitle} nails that bittersweet longing effortlessly.` : "Stories about almost-moments always stay with you.",
    playful_banter: "Haha alright, hot take accepted—let's spar over it.",
    heavy_reflective: "I hear you. On nights like this, gentle pacing beats loud spectacle every time."
  };

  let reply = "";
  let recCards = [];
  if (state.intent === "recommend_by_mood" && target) {
    const recs = getSimilarTitles(target, { limit: 2 });
    if (recs.length) {
      const top = recs[0];
      const why = explainSimilarity(target, top);
      reply = `${openers[state.emotion] || "Good call."} Try ${top.item.title} (${top.item.year})—${why} Want another pick in that lane?`;
      recCards = recs.map((r) => ({
        tmdbId: r.item.tmdbId,
        type: r.item.type || "movie",
        title: r.item.title,
        year: r.item.year || "",
        rating: r.item.rating,
        genres: (r.item.genres || []).slice(0, 2)
      }));
    }
  } else if (!target && /\b(sci-fi|science fiction|thriller|horror|comedy|anime|drama|mystery|romance|action|fantasy|hidden gem|rated|mind-bending|twist|cozy|bittersweet|tonight|watch|recommend|suggest|pick)\b/i.test(low)) {
    const catalog = (Array.isArray(window.MOOD_MOVIES) ? window.MOOD_MOVIES : []).filter((item) => isReleasedTitle(item));
    const words = low.replace(/sci-fi/g, "science fiction sci-fi").match(/[a-z0-9+]{3,}/g) || [];
    const wantMin8 = /\b8\+|rated 8|top rated|hidden gem\b/i.test(low);
    const scored = catalog.map((item) => {
      const hay = `${item.title || ""} ${(item.genres || []).join(" ")} ${item.plot || ""} ${item.mood || ""}`.toLowerCase();
      let score = 0;
      for (const w of words) {
        if (hay.includes(w)) score += 2;
      }
      if (low.includes("sci-fi") && /sci-fi|science fiction/i.test(hay)) score += 4;
      if (low.includes("cozy") && /comedy|romance|animation|family|drama/i.test(hay)) score += 2;
      if (low.includes("mind-bending") && /sci-fi|mystery|thriller|time|memory|dream/i.test(hay)) score += 3;
      const rating = Number(item.rating || 0);
      if (wantMin8 && rating >= 8) score += 2.5;
      score += Math.min(2, rating / 5);
      return { item, score };
    }).sort((a, b) => b.score - a.score).slice(0, 3);
    if (scored.length) {
      recCards = scored.map(({ item }) => ({
        tmdbId: item.tmdbId,
        type: item.type || "movie",
        title: item.title,
        year: item.year || "",
        rating: item.rating,
        genres: (item.genres || []).slice(0, 2)
      }));
      const names = scored.map(({ item }) => `${item.title} (${item.year})`).join("; ");
      reply = `Matching that vibe right from the catalog: check out ${names}. Click any pick below to jump straight in!`;
    }
  } else if (targetTitle && /\b(director|directed|cast|actor|actress|who plays|starring)\b/i.test(low)) {
    const bits = [];
    if (webInfo?.director) bits.push(`${targetTitle} was directed/created by ${webInfo.director}.`);
    if (webInfo?.cast?.length) bits.push(`Cast includes ${webInfo.cast.slice(0, 4).join("; ")}.`);
    if (bits.length) reply = `${bits.join(" ")} Whose performance stood out most to you?`;
  } else if (targetTitle && /\b(worth watching|review|reviews|critics|rating|awards|hit)\b/i.test(low)) {
    const lines = pickPlotSentences(webInfo?.reception || webInfo?.lead || "", message, priorReplies, 2);
    if (lines.length) reply = `${lines.join(" ")} Are you thinking of watching it tonight?`;
  }

  if (!reply && targetTitle) {
    const askingEnding = /\b(end|ending|finale|twist|final|last scene|climax)\b/i.test(low);
    const storyPool = askingEnding
      ? [webInfo?.ending, webInfo?.themes, webInfo?.plot, target?.plot].filter(Boolean).join("\n")
      : [webInfo?.plot, webInfo?.themes, target?.plot].filter(Boolean).join("\n");
    const picked = pickPlotSentences(storyPool, message, priorReplies, 2, askingEnding);
    const question = state.intent === "argue_ending"
      ? "Did that ending work for you, or would you change it?"
      : state.intent === "plot_hole"
        ? "Do you buy that motivation, or did it pull you out of the scene?"
        : "What part stuck with you the most?";
    reply = `${openers[state.emotion] || `Let's talk ${targetTitle}.`} ${picked.join(" ")} ${question}`.trim();
  }

  if (!reply) {
    reply = `${openers[state.emotion] || "Always down to talk cinema."} Name any movie, show, or vibe you're in the mood to argue or explore!`;
  }

  return {
    meta: {
      emotion: state.emotion,
      intent: state.intent,
      botFeeling: state.botFeeling,
      activeTitle: targetTitle,
      webScraped: Boolean(webInfo?.found),
      sourceLabel: webInfo?.sourceLabel || "",
      sourceUrl: webInfo?.sourceUrl || "",
      recommendations: recCards
    },
    reply
  };
}
