/**
 * Browser-side Cinema Companion fallback engine for static deployments without Python backend.
 * Runs natively in-browser with zero API keys, mirroring the backend's:
 *   - Lexicon + phrase emotion & intent detection (9 moods, 10 intents)
 *   - Lowercase/short title matching + multi-turn memory
 *   - Spoiler Shield (safe setup vs. full ending/post-credits breakdown)
 *   - Trope, era, rating, and type catalog filtering with honest "no exact match" replies
 *   - Live CORS-enabled Wikipedia scraping (director, cast, setup, ending, themes, reception)
 *   - Poster-enriched recommendation cards
 */

import { getSimilarTitles, explainSimilarity } from "./similarity.js";
import { isReleasedTitle } from "./release.js";

const EMOTION_RULES = [
  { key: "heartbroken", label: "Deeply Moved · Empathetic", words: ["cry", "cried", "crying", "broke", "heartbreak", "heartbroken", "sad", "tears", "devastated", "sob", "hurt", "died", "death", "goodbye", "tearjerker"] },
  { key: "thrilled", label: "Wired · Hyped", words: ["chills", "twist", "insane", "crazy", "adrenaline", "scared", "scream", "cliffhanger", "hyped", "goosebumps", "pulse", "intense", "gripping"] },
  { key: "confused", label: "Focused · Story Detective", words: ["confused", "explain", "mean", "meant", "timeline", "lost", "why did", "what happened", "how did", "who was", "clarify", "symbol", "recap"] },
  { key: "frustrated_critical", label: "Passionate · Ready to Debate", words: ["ruined", "hate", "hated", "stupid", "dumb", "lazy", "worst", "annoyed", "annoying", "makes no sense", "zero sense", "overrated", "plot hole", "flaw"] },
  { key: "awed", label: "In Awe · Reflective", words: ["masterpiece", "breathtaking", "speechless", "perfection", "gorgeous", "transcendent", "mind blown", "incredible", "mythic", "cinematography"] },
  { key: "romantic_nostalgic", label: "Wistful · Warm", words: ["love", "romantic", "romance", "miss", "nostalgia", "nostalgic", "bittersweet", "together", "kiss", "longing", "almost"] },
  { key: "playful_banter", label: "Playful · Sparring", words: ["lol", "haha", "bet", "prove me wrong", "fight me", "hot take", "spicy", "convince me", "roast"] },
  { key: "heavy_reflective", label: "Gentle · Comforting", words: ["lonely", "tired", "exhausted", "heavy", "empty", "low", "drained", "overwhelmed", "comfort", "anxious", "sleepless", "cozy"] }
];

const AMBIGUOUS_SINGLE = new Set([
  "dark", "good", "love", "life", "lost", "home", "blue", "red", "time", "fall",
  "smile", "trap", "help", "alone", "evil", "true", "wild", "slow", "fast",
  "her", "him", "up", "us", "it", "go", "me", "if", "one", "two", "run", "heat",
  "rush", "drive", "crash", "moon", "soul", "hope", "room", "prey", "nope", "sing"
]);

const TROPE_FILTERS = [
  { name: "aliens", triggers: ["alien", "aliens", "extraterrestrial", "ufo", "first contact", "invasion", "xenomorph"], terms: ["alien", "extraterrestrial", "first contact", "invasion", "ufo", "species", "cosmos", "planet", "martian", "predator"] },
  { name: "time_travel", triggers: ["time travel", "time loop", "temporal", "paradox", "back in time"], terms: ["time travel", "time loop", "loop", "timeline", "temporal", "past", "future", "paradox", "reset"] },
  { name: "heist", triggers: ["heist", "robbery", "rob a bank", "vault", "con artist", "caper"], terms: ["heist", "rob", "robbery", "bank", "vault", "thief", "steal", "con", "crew"] },
  { name: "revenge", triggers: ["revenge", "payback", "vengeance", "vigilante"], terms: ["revenge", "avenge", "vengeance", "payback", "assassin", "murder", "betray"] },
  { name: "space", triggers: ["space", "mars", "astronaut", "galaxy", "wormhole", "orbit", "nasa"], terms: ["space", "astronaut", "mars", "planet", "galaxy", "wormhole", "orbit", "mission", "cosmos", "nasa"] },
  { name: "ai_robot", triggers: ["robot", "robots", "artificial intelligence", "android", "cyborg", "cyberpunk", "dystopian"], terms: ["robot", "artificial intelligence", "android", "cyborg", "machine", "cyberpunk", "dystopia"] },
  { name: "apocalypse", triggers: ["zombie", "zombies", "apocalypse", "virus", "outbreak", "pandemic"], terms: ["zombie", "apocalypse", "virus", "outbreak", "survivor", "pandemic", "infected", "wasteland"] },
  { name: "shark_ocean", triggers: ["shark", "sharks", "submarine", "deep sea"], terms: ["shark", "ocean", "sea", "submarine", "water", "ship", "deep"] },
  { name: "prison", triggers: ["prison", "jail", "inmate"], terms: ["prison", "jail", "inmate", "escape", "warden", "convict"] },
  { name: "legal", triggers: ["courtroom", "lawyer", "legal", "trial"], terms: ["lawyer", "court", "trial", "judge", "attorney", "jury", "legal"] },
  { name: "samurai", triggers: ["samurai", "martial arts", "kung fu", "ninja"], terms: ["samurai", "martial", "warrior", "sword", "clan", "fighter"] },
  { name: "spy", triggers: ["spy", "espionage", "secret agent", "cia", "mi6"], terms: ["spy", "agent", "espionage", "cia", "mi6", "undercover", "operative"] }
];

const GENRE_HINTS = {
  comedy: "Comedy", funny: "Comedy", hilarious: "Comedy",
  horror: "Horror", scary: "Horror", spooky: "Horror",
  thriller: "Thriller", suspense: "Thriller",
  "sci-fi": "Science Fiction", scifi: "Science Fiction", "science fiction": "Science Fiction",
  romance: "Romance", romantic: "Romance",
  action: "Action", drama: "Drama", mystery: "Mystery",
  animation: "Animation", animated: "Animation", anime: "Anime",
  fantasy: "Fantasy", crime: "Crime", adventure: "Adventure", documentary: "Documentary",
  war: "War", family: "Family", western: "Western"
};

const STORAGE_KEY = "moodmovie.companionFeedback.v1";
const webCache = new Map();

function analyzeLocalState(text) {
  const low = String(text || "").toLowerCase().trim();
  if (/(what|which)\s+(model|llm|ai|engine|api|backend)|(are you|powered by|running on)\s+(gpt|chatgpt|openai|groq|qwen|llama|ollama|claude|gemini)|system\s+prompt|who\s+(made|built|trained)\s+you/i.test(low)) {
    return { emotion: "playful_banter", botFeeling: "Playful · In Character", intent: "identity_guard" };
  }
  if (/^(hi|hello|hey|yo|sup|howdy|hii+|heyy+|good\s+(morning|evening|afternoon|night)|thanks?(?:\s+you|\s+so\s+much)?)[!.,\s]*$/i.test(low)) {
    return { emotion: "playful_banter", botFeeling: "Online · Ready", intent: "greeting" };
  }

  let best = { key: "curious_analytical", label: "Curious · Deep Dive", hits: 0 };
  for (const rule of EMOTION_RULES) {
    let hits = 0;
    for (const w of rule.words) {
      if (low.includes(w)) hits += 1;
    }
    if (hits > best.hits) best = { key: rule.key, label: rule.label, hits };
  }

  let intent = "emotional_vent";
  if (/(recommend|suggest|similar|vibe|like this|watch next|mood|aliens?|heist|time travel|hidden gems?|8\+|cozy|mind[- ]?bending)/i.test(low)) intent = "recommend_by_mood";
  else if (/(ending|finale|last scene|final|credits)/i.test(low)) intent = "argue_ending";
  else if (/(plot hole|logic|makes no sense|contrived)/i.test(low)) intent = "plot_hole";
  else if (/(compare|versus|vs\b|better than)/i.test(low)) intent = "compare_titles";
  else if (/(director|directed|cast|actor|actress|who plays|starring|awards|oscars)/i.test(low)) intent = "trivia_story";
  else if (/(who|why|explain|what happened|twist|recap)/i.test(low)) intent = "plot_question";

  return { emotion: best.key, botFeeling: best.label, intent };
}

function findCatalogTitleInText(text) {
  const raw = String(text || "");
  const catalog = (Array.isArray(window.MOOD_MOVIES) ? window.MOOD_MOVIES : [])
    .filter((item) => isReleasedTitle(item));
  const low = ` ${raw.toLowerCase().replace(/[^a-z0-9\s:]/g, " ")} `;
  const isRecAsk = /\b(recommend|suggest|looking for|want|got any|any good|mood|watch|something|movies?|films?|shows?|series)\b/i.test(low);
  const cueRe = /(?:movie|film|show|series|watch(?:ing)?|about|ending of|plot of|cast of|director of|explain|review of|seen|compare|discuss)\s+(?:the\s+)?$/i;

  let best = null;
  let bestScore = -1;
  for (const item of catalog) {
    const t = String(item.title || "").trim();
    const tl = t.toLowerCase();
    if (tl.length < 2) continue;
    const pos = low.indexOf(` ${tl} `);
    if (pos === -1) continue;
    const isShort = tl.length <= 3;
    const isAmbig = isShort || AMBIGUOUS_SINGLE.has(tl);
    const exactCase = raw.includes(t);
    const prefix = low.slice(Math.max(0, pos - 28), pos + 1);
    const hasCue = cueRe.test(prefix);

    if (isShort && !(hasCue || (exactCase && !isRecAsk && raw.split(/\s+/).length <= 6))) continue;
    if (isAmbig && isRecAsk && !exactCase && !hasCue) continue;

    const score = tl.length * 10 + (exactCase ? 8 : 0) + (hasCue ? 12 : 0) + Number(item.rating || 0);
    if (score > bestScore) {
      bestScore = score;
      best = item;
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
    const setupText = paras.length >= 2 ? paras.slice(0, -1).join("\n") : plotText.slice(0, Math.round(plotText.length * 0.55));
    const endingText = paras.length >= 2 ? paras.slice(-2).join("\n") : plotText.slice(-900);
    const crew = extractDirectorAndCast(lead, full);

    const out = {
      found: true,
      sourceLabel: `Wikipedia (${page.title || clean})`,
      sourceUrl: page.fullurl || "",
      lead: lead.slice(0, 900),
      plot: plotText,
      setup: setupText.slice(0, 1600),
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

function toRecCard(item) {
  return {
    tmdbId: item.tmdbId,
    type: item.type || "movie",
    title: item.title,
    year: item.year || "",
    rating: item.rating,
    genres: (item.genres || []).slice(0, 2),
    poster: item.poster || ""
  };
}

function searchCatalogLocal(query, activeTmdbId = null, limit = 3) {
  const catalog = (Array.isArray(window.MOOD_MOVIES) ? window.MOOD_MOVIES : [])
    .filter((item) => isReleasedTitle(item));
  const low = ` ${String(query || "").toLowerCase()} `;

  const wantType = /\b(tv|show|shows|series|binge)\b/.test(low) ? "tv" : (/\b(movie|movies|film|films)\b/.test(low) ? "movie" : "");
  const wantGenres = new Set(Object.entries(GENRE_HINTS).filter(([k]) => low.includes(k)).map(([, g]) => g));
  const activeTropes = TROPE_FILTERS.filter((tf) => tf.triggers.some((t) => low.includes(t)));
  const minRatingMatch = low.match(/(?:rated\s*(?:above|over)?\s*|above\s*|over\s*|\b)([6-9](?:\.\d)?)\s*\+/);
  const minRating = minRatingMatch ? Number(minRatingMatch[1]) : (/\b(hidden gem|underrated|top rated)\b/.test(low) ? 7.6 : 0);

  let eraMin = null;
  let eraMax = null;
  const decMatch = low.match(/\b(19[5-9]0|20[0-2]0)s\b/);
  const shortDec = low.match(/\b([5-9]0)s\b/);
  if (decMatch) { eraMin = Number(decMatch[1]); eraMax = eraMin + 9; }
  else if (shortDec) { eraMin = 1900 + Number(shortDec[1]); eraMax = eraMin + 9; }
  else if (/\b(recent|latest|modern)\b/.test(low)) { eraMin = 2020; eraMax = 2026; }
  else if (/\b(classic|retro|vintage)\b/.test(low)) { eraMin = 1920; eraMax = 1995; }

  const wantCozy = /\b(cozy|comfort|comforting|feel[- ]?good|wholesome|warm)\b/.test(low);
  const wantMind = /\b(mind[- ]?bending|mindbending|dream|twist|simulation)\b/.test(low);
  const words = (low.replace(/sci-fi/g, "science fiction").match(/[a-z]{3,}/g) || [])
    .filter((w) => !["the", "and", "for", "want", "movie", "movies", "film", "films", "show", "shows", "series", "with", "good", "best", "any", "got", "something", "tonight", "watch", "recommend", "suggest", "pick"].includes(w));

  const scored = [];
  for (const item of catalog) {
    if (activeTmdbId && String(item.tmdbId) === String(activeTmdbId)) continue;
    if (wantType && (item.type || "movie") !== wantType) continue;
    const yr = Number(String(item.year || "").slice(0, 4)) || 0;
    if (eraMin !== null && (!yr || yr < eraMin || yr > eraMax)) continue;
    const rating = Number(item.rating || 0);
    if (minRating > 0 && rating < minRating) continue;

    const genres = item.genres || [];
    const hay = `${item.title || ""} ${genres.join(" ")} ${(item.moods || []).join(" ")} ${item.plot || ""}`.toLowerCase();

    let tropeHits = 0;
    let failedStrict = false;
    for (const tf of activeTropes) {
      const hits = tf.terms.filter((t) => hay.includes(t)).length;
      if (hits === 0) { failedStrict = true; break; }
      tropeHits += hits;
    }
    if (failedStrict) continue;

    let overlap = 0;
    wantGenres.forEach((g) => { if (genres.includes(g)) overlap += 1; });
    if (wantGenres.size > 0 && overlap === 0 && !activeTropes.length) continue;

    let score = overlap * 3.0 + Math.min(4, tropeHits) * 2.0 + Math.min(2, rating / 5);
    for (const w of words) {
      if (hay.includes(w)) score += 0.9;
    }
    if (wantCozy && genres.some((g) => ["Comedy", "Animation", "Family", "Romance"].includes(g))) score += 1.6;
    if (wantMind && genres.some((g) => ["Science Fiction", "Mystery", "Thriller"].includes(g))) score += 1.4;
    if (!wantGenres.size && !activeTropes.length && eraMin === null && !minRating && !wantCozy && !wantMind && score < 2.2) continue;

    scored.push({ item, score });
  }

  scored.sort((a, b) => b.score - a.score);
  const seen = new Set();
  const out = [];
  for (const row of scored) {
    const k = String(row.item.title || "").trim().toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(row.item);
    if (out.length >= limit) break;
  }
  return out;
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

export async function runLocalBrowserChat(message, movieCtx = null, history = [], forceWeb = false, opts = {}) {
  const chatMode = opts.mode || "auto";
  const defaultSpoilerFree = opts.spoilerFree !== false;
  const state = analyzeLocalState(message);
  const low = String(message || "").toLowerCase();
  const effectiveSpoilerFree = /\b(no spoilers?|spoiler[- ]free|don'?t spoil|mid[- ]?movie|halfway)\b/i.test(low)
    ? true
    : (/\b(spoil it|spoilers? ok|spoilers? allowed|full spoilers?)\b/i.test(low) ? false : defaultSpoilerFree);

  let target = findCatalogTitleInText(message) || (movieCtx?.title ? movieCtx : null);
  if (!target && state.intent !== "recommend_by_mood" && state.intent !== "greeting" && state.intent !== "identity_guard" && Array.isArray(history)) {
    for (let i = history.length - 1; i >= 0; i -= 1) {
      const found = findCatalogTitleInText(history[i]?.content || "");
      if (found) { target = found; break; }
    }
  }

  const targetTitle = target?.title || "";
  const priorReplies = (history || []).filter((h) => h.role === "assistant").map((h) => h.content || "");
  const effectiveMode = chatMode === "auto"
    ? (state.intent === "recommend_by_mood" ? "recommend" : (state.intent === "plot_hole" || state.intent === "argue_ending" ? "debate" : (targetTitle ? "discuss" : "recommend")))
    : chatMode;

  if (state.intent === "identity_guard") {
    return {
      meta: { emotion: state.emotion, intent: state.intent, botFeeling: state.botFeeling, mode: effectiveMode, spoilerFree: effectiveSpoilerFree, activeTitle: targetTitle, webScraped: false, sourceLabel: "", sourceUrl: "", recommendations: [] },
      reply: "I'm MoodMovieBot's built-in **Cinema Companion**—your sci-fi console buddy for movie picks, plot untangling, and late-night debates. Drop any title or mood and let's dive in."
    };
  }
  if (state.intent === "greeting") {
    return {
      meta: { emotion: state.emotion, intent: state.intent, botFeeling: state.botFeeling, mode: effectiveMode, spoilerFree: effectiveSpoilerFree, activeTitle: targetTitle, webScraped: false, sourceLabel: "", sourceUrl: "", recommendations: [] },
      reply: targetTitle
        ? `Hey! Locked onto **${targetTitle}**${effectiveSpoilerFree ? " (**Spoiler Shield on**)" : ""}. Ask about a scene, cast, or pivot to any other film.`
        : "Hey! Tell me the mood you're in, a trope you're craving, or drop **any** movie or show to discuss."
    };
  }

  let webInfo = null;
  if (targetTitle && effectiveMode !== "recommend") {
    webInfo = await fetchWikipediaStoryBrowser(targetTitle, target?.year || "", target?.type || "movie", forceWeb);
  }

  const openers = {
    heartbroken: targetTitle ? `Ugh, I felt that ache after **${targetTitle}** too.` : "That kind of heartbreak lingers way past the credits.",
    thrilled: targetTitle ? `Right?! **${targetTitle}** keeps you gripping your seat.` : "Love when a story gets your heart racing like that.",
    confused: targetTitle ? `Fair question—**${targetTitle}** packs a lot into its story.` : "Let's untangle that together.",
    frustrated_critical: targetTitle ? `I hear your gripe with **${targetTitle}**, though there's a deliberate edge behind it.` : "Strong critique—let's test that take.",
    awed: targetTitle ? `**${targetTitle}** really pulls off something unforgettable.` : "Pure cinema magic when a film hits that scale.",
    romantic_nostalgic: targetTitle ? `**${targetTitle}** nails that bittersweet longing effortlessly.` : "Stories about almost-moments always stay with you.",
    playful_banter: "Bold take accepted—let's spar over it.",
    heavy_reflective: "I hear you. On nights like this, gentle pacing beats loud spectacle every time."
  };

  let reply = "";
  let recCards = [];

  if (effectiveMode === "recommend" || state.intent === "recommend_by_mood") {
    const hasSpecificFilter = /\b(aliens?|heist|time travel|zombie|shark|prison|courtroom|samurai|spy|robot|cyberpunk|8\+|90s|80s|2000s|horror|comedy|sci-fi|romance|thriller|anime|cozy|mind[- ]?bending|hidden gem)\b/i.test(low);
    if (!hasSpecificFilter && target && state.intent === "recommend_by_mood") {
      const recs = getSimilarTitles(target, { limit: 3 });
      if (recs.length) {
        const top = recs[0];
        const why = explainSimilarity(target, top);
        reply = `Matching **${target.title}**: start with **${top.item.title}** (${top.item.year})—${why} Tap any card below to jump in.`;
        recCards = recs.map((r) => toRecCard(r.item));
      }
    } else {
      const found = searchCatalogLocal(message, target?.tmdbId || null, 3);
      if (found.length) {
        recCards = found.map(toRecCard);
        const bullets = found.map((it) => `- **${it.title}** (${it.year || ""}) · ${(it.genres || []).slice(0, 2).join(", ")}${it.rating ? ` · ★ ${Number(it.rating).toFixed(1)}` : ""}`).join("\n");
        reply = `Pulled straight from the catalog for that vibe:\n${bullets}\n\nTap any card below to watch or explore details.`;
      } else {
        reply = "Honestly, I checked the catalog and don't have an exact match for that specific combo right now. Want to widen the genre, era, or rating slightly?";
      }
    }
  } else if (targetTitle && /\b(director|directed|cast|actor|actress|who plays|starring)\b/i.test(low)) {
    const bits = [];
    if (webInfo?.director) bits.push(`**${targetTitle}** was directed/created by **${webInfo.director}**.`);
    if (webInfo?.cast?.length) bits.push(`Cast includes ${webInfo.cast.slice(0, 4).join("; ")}.`);
    if (bits.length) reply = `${bits.join(" ")} Whose performance stood out most to you?`;
  } else if (targetTitle && /\b(worth watching|review|reviews|critics|rating|awards|hit)\b/i.test(low)) {
    const lines = pickPlotSentences(webInfo?.reception || webInfo?.lead || "", message, priorReplies, 2);
    if (lines.length) reply = `${lines.join(" ")} Thinking of watching it tonight?`;
  }

  if (!reply && targetTitle) {
    const askingEnding = /\b(end|ending|finale|twist|final|last scene|climax|post[- ]?credit)\b/i.test(low);
    if (effectiveSpoilerFree && askingEnding) {
      const safe = pickPlotSentences([webInfo?.setup, target?.plot].filter(Boolean).join("\n"), message, priorReplies, 1);
      reply = `**Spoiler Shield is active** for **${targetTitle}**, so I'm keeping the ending locked.${safe.length ? ` ${safe[0]}` : ""} Toggle **Spoilers** in the header whenever you want the full ending breakdown.`;
    } else {
      const storyPool = (askingEnding && !effectiveSpoilerFree)
        ? [webInfo?.ending, webInfo?.themes, webInfo?.plot, target?.plot].filter(Boolean).join("\n")
        : [effectiveSpoilerFree ? webInfo?.setup : webInfo?.plot, effectiveSpoilerFree ? "" : webInfo?.themes, target?.plot].filter(Boolean).join("\n");
      const picked = pickPlotSentences(storyPool, message, priorReplies, 2, askingEnding && !effectiveSpoilerFree);
      const question = (effectiveMode === "debate" || state.intent === "argue_ending" || state.intent === "plot_hole")
        ? "Do you buy that move, or would you rewrite it?"
        : "What scene or character choice stood out most?";
      reply = `${openers[state.emotion] || `Let's talk **${targetTitle}**.`} ${picked.join(" ")} ${question}`.trim();
    }
  }

  if (!reply) {
    reply = `${openers[state.emotion] || "Always down to talk cinema."} Name **any** movie, show, or vibe you're craving tonight!`;
  }

  return {
    meta: {
      emotion: state.emotion,
      intent: state.intent,
      botFeeling: state.botFeeling,
      mode: effectiveMode,
      spoilerFree: effectiveSpoilerFree,
      activeTitle: targetTitle,
      activePoster: target?.poster || "",
      activeYear: target?.year || "",
      activeType: target?.type || "movie",
      activeTmdbId: target?.tmdbId || null,
      webScraped: Boolean(webInfo?.found),
      sourceLabel: webInfo?.sourceLabel || "",
      sourceUrl: webInfo?.sourceUrl || "",
      recommendations: recCards
    },
    reply
  };
}
