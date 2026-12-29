/**
 * Trained hybrid search engine for MoodMovieBot.
 * Combines:
 *  - Auto-refreshing catalog index (detects newly added titles immediately)
 *  - Offline trained semantic hints (ai/search_trained.json: cast, directors, acronyms, Hindi/Anime cues)
 *  - Phonetic & transliteration matching ("subh mangal savdan" -> "Shubh Mangal Savdhan")
 *  - Damerau-Levenshtein typo tolerance + "Did you mean" recovery
 *  - Multi-token compositional queries ("dunki 2023", "funny hindi", "christmas romance")
 *  - Behavioral local learning-to-rank (remembers clicked picks & recent queries in localStorage)
 */
import { isReleasedTitle } from "./release.js";

const HISTORY_KEY = "mmb.search.history.v1";
const AFFINITY_KEY = "mmb.search.affinities.v1";
const RELATED_MIN_PLOT = 0.08;

const GENRE_ALIASES = new Map(Object.entries({
  "sci fi": "science fiction",
  "sci-fi": "science fiction",
  "scifi": "science fiction",
  "rom com": "romance",
  "rom-com": "romance",
  "funny": "comedy",
  "comedy": "comedy",
  "scary": "horror",
  "creepy": "horror",
  "kids": "animation",
  "animated": "animation",
  "cartoon": "animation",
  "space": "science fiction",
  "anime": "anime"
}));

const MOOD_ALIASES = new Map(Object.entries({
  sad: "melancholy",
  emotional: "melancholy",
  crying: "melancholy",
  exciting: "thrilled",
  thrill: "thrilled",
  thrilling: "thrilled",
  intense: "thrilled",
  chill: "relaxed",
  calm: "relaxed",
  cozy: "relaxed",
  happy: "happy",
  upbeat: "happy",
  feelgood: "happy",
  love: "romantic",
  date: "romantic",
  christmas: "romantic",
  holiday: "happy",
  deep: "thoughtful",
  smart: "thoughtful",
  mind: "thoughtful",
  epic: "adventurous",
  adventure: "adventurous"
}));

const STOPWORDS = new Set(
  ("a an the and or but if then else of to in on at by for with from into over under about " +
    "after before between during through until up down out off as is are was were be been being am " +
    "do does did done has have had having he she it its they them their there here this that these " +
    "those who whom whose which what when where while why how his her hers him we you your i me my " +
    "mine our ours us not no nor only own same so than too very can could may might must shall " +
    "should will would just also more most some any all each few other such both s t one two " +
    "however though although become becomes becoming eventually finally later soon try tries find " +
    "finds found begin begins begun help helps get gets got go goes went come comes came take takes " +
    "took see sees seen year years day days night nights man woman men women people friend friends " +
    "group life lives world story new old young back way along set sets").split(" ")
);

const QUERY_FILLERS = new Set(["movie", "movies", "film", "films", "show", "shows", "series", "watch", "best", "top", "good", "find"]);

const CONCEPTS = {
  space: ["space", "spaceship", "spacecraft", "astronaut", "astronauts", "mars", "planet", "planets",
    "galaxy", "galaxies", "wormhole", "orbit", "cosmos", "cosmic", "alien", "aliens", "starship",
    "moon", "interstellar", "rocket", "universe", "nasa"],
  survival: ["survive", "survives", "survival", "surviving", "stranded", "marooned"],
  heist: ["heist", "heists", "rob", "robs", "robbery", "robber", "bank", "thief", "thieves", "steal",
    "steals", "vault", "crew"],
  revenge: ["revenge", "avenge", "vengeance", "payback", "assassin", "assassins", "hitman", "killer",
    "killers", "murder", "murderer"],
  romance: ["love", "loves", "romance", "romantic", "relationship", "relationships", "marriage",
    "married", "wedding", "couple", "couples", "affair"],
  family: ["family", "families", "father", "mother", "daughter", "son", "parents", "child",
    "children", "brother", "sister", "siblings"],
  war: ["war", "wars", "soldier", "soldiers", "army", "battle", "battles", "combat", "military", "troops"],
  crime: ["crime", "crimes", "criminal", "criminals", "police", "detective", "cop", "cops", "drug",
    "drugs", "cartel", "mafia", "gang", "gangster", "investigation"],
  magic: ["magic", "magical", "wizard", "wizards", "witch", "witches", "spell", "spells", "dragon",
    "dragons", "kingdom", "curse", "fairy"],
  superhero: ["superhero", "superheroes", "heroes", "villain", "villains", "mutant", "mutants",
    "comic", "mask", "powers"],
  apocalypse: ["apocalypse", "apocalyptic", "disaster", "extinction", "survivors", "plague", "virus",
    "outbreak", "collapse"],
  school: ["school", "student", "students", "teacher", "college", "campus", "teen", "teenager",
    "teenagers", "class"],
  sports: ["sport", "sports", "coach", "player", "players", "championship", "boxing", "football",
    "basketball", "baseball", "team"],
  music: ["music", "musician", "musicians", "band", "singer", "song", "songs", "concert", "dance", "dancer"],
  time: ["time", "travel", "loop", "memory", "memories", "dream", "dreams", "past", "future"],
  ocean: ["ocean", "sea", "ship", "ships", "boat", "submarine", "water", "beach"],
  spy: ["spy", "spies", "agent", "agents", "espionage", "intelligence", "cia", "mi6", "mission"],
  legal: ["lawyer", "lawyers", "court", "trial", "judge", "legal", "law"],
  prison: ["prison", "jail", "inmate", "inmates", "escape", "escapes", "guard"]
};

export function norm(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[\u2019']/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function compact(value) {
  return norm(value).replace(/\s+/g, "");
}

export function phonetic(value) {
  let s = norm(value)
    .replace(/\b(\d+)(st|nd|rd|th)\b/g, "$1")
    .replace(/aa+/g, "a")
    .replace(/ee+/g, "i")
    .replace(/oo+/g, "u")
    .replace(/uu+/g, "u")
    .replace(/ph/g, "f")
    .replace(/bh/g, "b")
    .replace(/dh/g, "d")
    .replace(/gh/g, "g")
    .replace(/kh/g, "k")
    .replace(/sh/g, "s")
    .replace(/th/g, "t")
    .replace(/zh/g, "z")
    .replace(/z/g, "j")
    .replace(/v/g, "w")
    .replace(/q/g, "k");
  return s.replace(/(.)\1+/g, "$1");
}

function stem(token) {
  if (token.length <= 4) return token;
  if (token.endsWith("ies")) return token.slice(0, -3) + "y";
  if (token.endsWith("sses")) return token.slice(0, -2);
  if (token.endsWith("s") && !token.endsWith("ss") && !token.endsWith("us")) return token.slice(0, -1);
  return token;
}

function editDistance(a, b, maxDist = 2) {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (!la) return lb;
  if (!lb) return la;

  const prev = new Array(lb + 1);
  const curr = new Array(lb + 1);
  for (let j = 0; j <= lb; j += 1) prev[j] = j;

  for (let i = 1; i <= la; i += 1) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= lb; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        v = Math.min(v, prev[j - 1]); // transposition boost
      }
      curr[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > maxDist) return maxDist + 1;
    for (let j = 0; j <= lb; j += 1) prev[j] = curr[j];
  }
  return prev[lb];
}

function subsequenceScore(text, query) {
  let textAt = 0;
  let queryAt = 0;
  let first = -1;
  let last = -1;
  while (textAt < text.length && queryAt < query.length) {
    if (text[textAt] === query[queryAt]) {
      if (first < 0) first = textAt;
      last = textAt;
      queryAt += 1;
    }
    textAt += 1;
  }
  if (queryAt < query.length || first < 0) return 0;
  const gaps = last - first + 1 - query.length;
  if (gaps > query.length + 3) return 0;
  return Math.max(1, 56 - gaps * 6);
}

const CONCEPT_BY_TOKEN = new Map();
for (const [concept, words] of Object.entries(CONCEPTS)) {
  for (const word of words) {
    const key = stem(word);
    if (!CONCEPT_BY_TOKEN.has(key)) CONCEPT_BY_TOKEN.set(key, []);
    CONCEPT_BY_TOKEN.get(key).push(concept);
  }
}

let index = null;
let indexSignature = "";
let genreLabels = [];
let catalogSize = 0;
let genreDf = null;
let trainedBundle = null;
let trainedFetchPromise = null;
let trainedApplied = false;

function readJsonStore(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonStore(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota / private mode
  }
}

export function getRecentSearches() {
  const list = readJsonStore(HISTORY_KEY, []);
  return Array.isArray(list) ? list.slice(0, 6) : [];
}

export function clearRecentSearches() {
  writeJsonStore(HISTORY_KEY, []);
}

export function recordSearchPick(rawQuery, item) {
  const q = norm(rawQuery);
  if (q && q.length >= 2) {
    const prev = getRecentSearches().filter((x) => norm(x) !== q);
    prev.unshift(String(rawQuery).trim());
    writeJsonStore(HISTORY_KEY, prev.slice(0, 6));
  }
  if (item?.id && q) {
    const aff = readJsonStore(AFFINITY_KEY, {});
    const key = `${q}::${item.id}`;
    aff[key] = Math.min(20, (Number(aff[key]) || 0) + 1);
    const keys = Object.keys(aff);
    if (keys.length > 240) {
      keys.slice(0, keys.length - 200).forEach((k) => delete aff[k]);
    }
    writeJsonStore(AFFINITY_KEY, aff);
  }
}

function ensureTrainedBundleLoaded(onReady) {
  if (trainedBundle) return;
  if (!trainedFetchPromise && typeof fetch === "function") {
    trainedFetchPromise = fetch("/ai/search_trained.json", { headers: { Accept: "application/json" } })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && typeof data === "object") {
          trainedBundle = data;
          trainedApplied = false;
          if (typeof onReady === "function") onReady();
        }
      })
      .catch(() => {});
  }
}

export async function reloadTrainedBundle(version) {
  if (typeof fetch !== "function") return false;
  try {
    const q = version ? `?v=${encodeURIComponent(String(version))}` : `?v=${Date.now()}`;
    const resp = await fetch(`/ai/search_trained.json${q}`, { headers: { Accept: "application/json" } });
    if (!resp.ok) return false;
    const data = await resp.json();
    if (data && typeof data === "object") {
      trainedBundle = data;
      trainedApplied = false;
      indexSignature = "";
      return true;
    }
  } catch {
    // Ignore transient network errors on hot-reload
  }
  return false;
}

function catalogSignature(movies) {
  if (!movies.length) return "0";
  const last = movies[movies.length - 1];
  const first = movies[0];
  return `${movies.length}:${first?.id || ""}:${last?.id || ""}:${last?.addedAt || ""}`;
}

export function isNewlyAddedItem(item) {
  if (!item?.addedAt) return false;
  const ts = Date.parse(item.addedAt);
  if (!Number.isFinite(ts)) return false;
  return Date.now() - ts <= 21 * 86400 * 1000;
}

export function isAnimeEntry(item) {
  const genres = (item?.genres || []).map((g) => String(g).toLowerCase());
  if (genres.includes("anime")) return true;
  if (genres.includes("animation") && /anime|japanese|tokyo|isekai|manga|shonen/i.test(String(item?.plot || ""))) {
    return true;
  }
  return false;
}

export function buildIndex(onBundleReady) {
  ensureTrainedBundleLoaded(onBundleReady);
  const rawList = Array.isArray(window.MOOD_MOVIES) ? window.MOOD_MOVIES : [];
  const sig = catalogSignature(rawList);
  if (index && sig === indexSignature && (trainedApplied || !trainedBundle)) {
    return index;
  }

  const movies = rawList.filter((item) => isReleasedTitle(item));
  const hintsMap = trainedBundle?.itemHints || {};
  genreLabels = [...new Set(movies.flatMap((item) => (item.genres || []).map(norm)))];

  index = movies.map((item, idx) => {
    const title = norm(item.title);
    const titleCompact = compact(item.title);
    const titlePhonetic = phonetic(item.title);
    const words = title.split(" ").filter(Boolean);
    const phoneticWords = words.map(phonetic);
    const hints = Array.isArray(hintsMap[item.id]) ? hintsMap[item.id] : [];
    const hintTokens = hints.flatMap((h) => norm(h).split(" ")).filter((t) => t.length >= 2);
    const plotNorm = norm(item.plot);
    const tokens = plotNorm
      .split(" ")
      .filter((token) => token.length >= 3 && !STOPWORDS.has(token))
      .map(stem);

    const tf = new Map();
    for (const token of tokens) tf.set(token, (tf.get(token) || 0) + 1);
    const concepts = new Set();
    for (const token of tf.keys()) {
      for (const concept of CONCEPT_BY_TOKEN.get(token) || []) concepts.add(concept);
    }
    for (const concept of concepts) tf.set("#" + concept, 1);

    const addedTs = item.addedAt ? Date.parse(item.addedAt) || 0 : 0;
    return {
      item,
      idx,
      title,
      titleCompact,
      titlePhonetic,
      titlePhoneticCompact: titlePhonetic.replace(/\s+/g, ""),
      words,
      phoneticWords,
      genres: (item.genres || []).map(norm),
      moods: (item.moods || []).map(norm),
      prefs: (item.preferences || []).map(norm),
      hints: new Set(hints),
      hintTokens: new Set(hintTokens),
      plotWords: new Set(tokens),
      concepts,
      tf,
      yearStr: item.year ? String(item.year) : "",
      tmdbStr: item.tmdbId ? String(item.tmdbId) : "",
      imdbStr: item.imdbId ? String(item.imdbId).toLowerCase() : "",
      isNew: isNewlyAddedItem(item),
      isAnime: isAnimeEntry(item),
      addedTs,
      rating: Number(item.rating) || 0,
      heat: item.trending ? 3 : item.popular ? 2 : 0
    };
  });

  const documentFrequency = new Map();
  for (const entry of index) {
    for (const token of entry.tf.keys()) {
      documentFrequency.set(token, (documentFrequency.get(token) || 0) + 1);
    }
  }
  const total = index.length;
  catalogSize = total;
  genreDf = new Map();
  for (const entry of index) {
    for (const genre of new Set(entry.genres)) {
      genreDf.set(genre, (genreDf.get(genre) || 0) + 1);
    }
  }
  for (const entry of index) {
    const vector = new Map();
    let sumSquares = 0;
    for (const [token, count] of entry.tf) {
      const weight = (1 + Math.log(count))
        * Math.log((total + 1) / ((documentFrequency.get(token) || 0) + 0.5));
      vector.set(token, weight);
      sumSquares += weight * weight;
    }
    entry.vector = vector;
    entry.norm = Math.sqrt(sumSquares) || 1;
    entry.tf = null;
  }

  indexSignature = sig;
  trainedApplied = Boolean(trainedBundle);
  return index;
}

export function plotSimilarity(a, b) {
  let cosine = 0;
  if (a.vector && b.vector) {
    const [small, large] = a.vector.size <= b.vector.size ? [a.vector, b.vector] : [b.vector, a.vector];
    let dot = 0;
    for (const [token, weight] of small) {
      const other = large.get(token);
      if (other) dot += weight * other;
    }
    cosine = dot / (a.norm * b.norm);
  }

  let shared = 0;
  const [conceptSmall, conceptLarge] = a.concepts.size <= b.concepts.size
    ? [a.concepts, b.concepts]
    : [b.concepts, a.concepts];
  for (const concept of conceptSmall) {
    if (conceptLarge.has(concept)) shared += 1;
  }
  const smallest = Math.min(a.concepts.size, b.concepts.size);
  const concept = shared >= 2 && smallest ? shared / smallest : 0;
  return { cosine, concept, total: cosine + concept * 0.25 };
}

function resolveAlias(map, query) {
  if (map.has(query)) return map.get(query);
  if (query.length < 3) return "";
  for (const [key, value] of map) {
    if (key.startsWith(query) && query.length >= Math.min(key.length, 4)) return value;
  }
  return "";
}

function resolveIntent(query, tokens) {
  let typeHint = "";
  let newHint = false;
  let yearFilter = "";
  let decadeStart = 0;
  const coreTokens = [];

  for (const tok of tokens) {
    if (/^(19\d\d|20[0-3]\d)$/.test(tok)) {
      yearFilter = tok;
      continue;
    }
    if (/^(19\d0|20[0-2]0|\d0)s$/.test(tok)) {
      const d = parseInt(tok, 10);
      decadeStart = d < 100 ? (d >= 30 ? 1900 + d : 2000 + d) : d;
      continue;
    }
    if (tok === "tv" || tok === "series" || tok === "show" || tok === "shows") {
      typeHint = "tv";
      continue;
    }
    if (tok === "movie" || tok === "movies" || tok === "film" || tok === "films") {
      typeHint = "movie";
      continue;
    }
    if (tok === "new" || tok === "latest" || tok === "recent" || tok === "added") {
      newHint = true;
      continue;
    }
    if (!QUERY_FILLERS.has(tok)) coreTokens.push(tok);
  }

  const cleanCore = coreTokens.join(" ") || query;
  let genre = "";
  if (genreLabels.length && cleanCore.length >= 3) {
    genre = genreLabels.find((g) => g === cleanCore)
      || genreLabels.find((g) => g.split(" ").some((w) => w.startsWith(cleanCore)))
      || "";
  }
  if (!genre) genre = resolveAlias(GENRE_ALIASES, cleanCore);
  const mood = genre ? "" : resolveAlias(MOOD_ALIASES, cleanCore);

  return { typeHint, newHint, yearFilter, decadeStart, coreTokens, cleanCore, genre, mood };
}

function tokenMatchTitle(entry, tok, pTok) {
  if (entry.words.some((w) => w === tok)) return 3;
  if (entry.words.some((w) => w.startsWith(tok))) return 2.4;
  if (entry.phoneticWords.some((w) => w === pTok || w.startsWith(pTok))) return 2.0;
  if (entry.title.includes(tok) || entry.titlePhonetic.includes(pTok)) return 1.5;
  if (tok.length >= 4) {
    const maxD = tok.length >= 7 ? 2 : 1;
    for (const pw of entry.phoneticWords) {
      if (Math.abs(pw.length - pTok.length) <= maxD && editDistance(pTok, pw, maxD) <= maxD) {
        return 1.25;
      }
    }
  }
  return 0;
}

function scoreEntry(entry, rawQuery, query, qCompact, qPhonetic, qPhoneticCompact, intent, affinities) {
  if (intent.typeHint && entry.item.type !== intent.typeHint) return null;
  if (intent.yearFilter && entry.yearStr !== intent.yearFilter && !entry.words.includes(intent.yearFilter)) return null;
  if (intent.decadeStart) {
    const y = Number(entry.yearStr);
    if (!y || y < intent.decadeStart || y >= intent.decadeStart + 10) return null;
  }

  let score = 0;
  let kind = "";
  let badge = "";

  // Exact ID match (IMDb tt... or TMDB numeric ID)
  if (/^tt\d{5,12}$/i.test(rawQuery.trim()) && entry.imdbStr === rawQuery.trim().toLowerCase()) {
    score = 3200;
    kind = "title";
    badge = "IMDb ID";
  } else if (/^\d{2,9}$/.test(query) && entry.tmdbStr === query) {
    score = 3100;
    kind = "title";
    badge = "TMDB ID";
  }

  const effectiveQ = intent.cleanCore;
  const effCompact = effectiveQ.replace(/\s+/g, "");
  const effPhonetic = phonetic(effectiveQ);
  const effPhoneticCompact = effPhonetic.replace(/\s+/g, "");
  const firstWord = entry.words[0] || entry.title;

  if (!score && effectiveQ) {
    if (entry.title === effectiveQ || entry.title === query) {
      score = 2800;
      kind = "title";
      badge = "Exact";
    } else if (entry.titleCompact === effCompact || entry.titlePhoneticCompact === effPhoneticCompact) {
      score = 2550;
      kind = "title";
      badge = "Exact";
    } else if (entry.title.startsWith(effectiveQ)) {
      score = 2350 - Math.min(entry.title.length - effectiveQ.length, 40) * 6;
      kind = "title";
    } else if (firstWord.startsWith(effectiveQ)) {
      score = 2250 - Math.min(firstWord.length - effectiveQ.length, 36) * 8 - Math.min(entry.title.length, 40);
      kind = "title";
    } else {
      const wordAt = entry.words.findIndex((w) => w.startsWith(effectiveQ));
      if (wordAt > 0) {
        score = 2050 - wordAt * 14;
        kind = "title";
      } else if (entry.title.includes(effectiveQ)) {
        score = 1750 - entry.title.indexOf(effectiveQ);
        kind = "title";
      } else if (entry.titlePhonetic.includes(effPhonetic) || entry.titlePhoneticCompact.includes(effPhoneticCompact)) {
        score = 1620;
        kind = "fuzzy";
        badge = "Phonetic";
      }
    }
  }

  // Multi-word compositional title / hint matching (handles out-of-order + typos!)
  if (!score && intent.coreTokens.length >= 1) {
    let matchedCount = 0;
    let totalWeight = 0;
    let hadTypo = false;
    for (const tok of intent.coreTokens) {
      const pTok = phonetic(tok);
      const isStop = STOPWORDS.has(tok) && intent.coreTokens.length > 1;
      const tHit = tokenMatchTitle(entry, tok, pTok);
      if (tHit > 0) {
        matchedCount += 1;
        totalWeight += tHit * (isStop ? 60 : 460);
        if (tHit < 1.5 && !isStop) hadTypo = true;
      } else if (entry.hintTokens.has(tok) || entry.hintTokens.has(pTok)) {
        matchedCount += 1;
        totalWeight += 320;
        if (!badge) badge = "Cast / Creator";
      } else if (entry.genres.some((g) => g.includes(tok)) || entry.moods.some((m) => m.includes(tok))) {
        matchedCount += 1;
        totalWeight += 260;
      } else if (tok.length >= 3 && entry.plotWords.has(stem(tok))) {
        matchedCount += 1;
        totalWeight += 190;
        if (!badge) badge = "Plot";
      }
    }
    if (matchedCount === intent.coreTokens.length) {
      score = 920 + totalWeight;
      kind = hadTypo ? "fuzzy" : "title";
      if (hadTypo && !badge) badge = "Typo fix";
    } else if (intent.coreTokens.length === 1 && effectiveQ.length >= 3) {
      // Single-token edit distance or subsequence tolerance
      const tok = intent.coreTokens[0];
      const pTok = phonetic(tok);
      const maxD = tok.length >= 6 ? 2 : 1;
      let bestDist = maxD + 1;
      for (const pw of entry.phoneticWords) {
        const d = editDistance(pTok, pw, maxD);
        if (d < bestDist) bestDist = d;
      }
      if (bestDist <= maxD) {
        score = 1320 - bestDist * 190;
        kind = "fuzzy";
        badge = "Typo fix";
      } else if (entry.words.some((w) => w[0] === tok[0])) {
        const sub = subsequenceScore(entry.title, tok);
        if (sub) {
          score = 880 + sub;
          kind = "fuzzy";
          badge = "Fuzzy";
        }
      }
    }
  }

  // Trained entity / acronym / franchise match
  if (!score && entry.hints.has(effectiveQ)) {
    score = 1480;
    kind = "tag";
    badge = "Cast / Creator";
  }

  // Genre / mood / tag match
  if (!score) {
    if (entry.genres.some((g) => g === effectiveQ)) {
      score = 940;
      kind = "tag";
    } else if (entry.genres.some((g) => g.startsWith(effectiveQ))) {
      score = 880;
      kind = "tag";
    } else if (intent.genre && entry.genres.some((g) => g.includes(intent.genre))) {
      score = 820;
      kind = "intent";
      badge = "Genre";
    } else if (intent.mood && entry.moods.includes(intent.mood)) {
      score = 780;
      kind = "intent";
      badge = "Mood";
    } else if (entry.prefs.some((p) => p.includes(effectiveQ)) || entry.moods.some((m) => m.includes(effectiveQ))) {
      score = 720;
      kind = "tag";
    } else if (intent.newHint && entry.isNew) {
      score = 900;
      kind = "title";
      badge = "New";
    } else if ((intent.yearFilter || intent.decadeStart) && !intent.coreTokens.length) {
      score = 760;
      kind = "tag";
    }
  }

  // Single-word plot keyword fallback
  if (!score && effectiveQ.length >= 3 && entry.plotWords.has(stem(effectiveQ))) {
    score = 480;
    kind = "plot";
    badge = "Plot";
  }

  if (!score) return null;

  // Behavioral click boost + newly added freshness boost
  const affBoost = (Number(affinities?.[`${query}::${entry.item.id}`]) || 0) * 65;
  const freshBoost = entry.isNew ? 36 : 0;
  const totalScore = score + affBoost + freshBoost + entry.rating * 2.5 + entry.heat * 4;

  return {
    entry,
    kind,
    badge: entry.isNew && (!badge || badge === "Exact") ? "New" : badge,
    score: totalScore
  };
}

export function relatedTo(best, exclude, limit) {
  const pool = [];
  for (const entry of buildIndex()) {
    if (entry === best || exclude.has(entry.item.id)) continue;
    if (entry.item.title === best.item.title && entry.item.year === best.item.year) continue;

    const sharedGenres = entry.genres.filter((genre) => best.genres.includes(genre));
    if (!sharedGenres.length) continue;

    let sharedWeight = 0;
    let unionWeight = 0;
    for (const genre of new Set([...entry.genres, ...best.genres])) {
      const weight = Math.log((catalogSize + 1) / ((genreDf?.get(genre) || 1) + 0.5));
      unionWeight += weight;
      if (sharedGenres.includes(genre)) sharedWeight += weight;
    }
    const genreAffinity = unionWeight ? sharedWeight / unionWeight : 0;
    if (genreAffinity < 0.2) continue;

    const plot = plotSimilarity(best, entry);
    if (plot.total < RELATED_MIN_PLOT && genreAffinity < 0.6) continue;

    const bestTitle = best.item.title.toLowerCase();
    const entryTitle = entry.item.title.toLowerCase();
    const franchise = entryTitle.startsWith(bestTitle) || bestTitle.startsWith(entryTitle) ? 22 : 0;

    const score = genreAffinity * 80
      + plot.total * 100
      + franchise
      + entry.heat * 1.2
      + entry.rating * 0.4;
    pool.push({ entry, plot: plot.total, cosine: plot.cosine, genreHits: sharedGenres.length, genreAffinity, score });
  }
  pool.sort((a, b) => b.score - a.score || b.plot - a.plot || b.entry.rating - a.entry.rating);
  return pool.slice(0, limit);
}

export function advancedSearch(rawQuery, { scope = "all", maxMatches = 8, maxRelated = 4, onBundleReady = null } = {}) {
  const entries = buildIndex(onBundleReady);
  const query = norm(rawQuery);
  const scopedPool = entries.filter((entry) => {
    if (scope === "movie") return entry.item.type === "movie";
    if (scope === "tv") return entry.item.type === "tv";
    if (scope === "anime") return entry.isAnime;
    if (scope === "new") return entry.isNew;
    return true;
  });

  if (!query) {
    const newlyAdded = [...scopedPool]
      .filter((e) => e.addedTs > 0 || scope === "new")
      .sort((a, b) => b.addedTs - a.addedTs || b.idx - a.idx)
      .slice(0, 5);
    const trending = [...scopedPool]
      .filter((e) => e.item.trending)
      .sort((a, b) => b.rating - a.rating)
      .slice(0, 5);
    return {
      query,
      matches: [],
      hits: [],
      related: [],
      newlyAdded,
      trending,
      recentSearches: getRecentSearches(),
      total: 0,
      best: null,
      didYouMean: ""
    };
  }

  const tokens = query.split(" ").filter(Boolean);
  const intent = resolveIntent(query, tokens);
  const qCompact = query.replace(/\s+/g, "");
  const qPhonetic = phonetic(query);
  const qPhoneticCompact = qPhonetic.replace(/\s+/g, "");
  const affinities = readJsonStore(AFFINITY_KEY, {});

  const scored = [];
  for (const entry of scopedPool) {
    const hit = scoreEntry(entry, rawQuery, query, qCompact, qPhonetic, qPhoneticCompact, intent, affinities);
    if (hit) scored.push(hit);
  }
  scored.sort((a, b) => b.score - a.score
    || b.entry.addedTs - a.entry.addedTs
    || b.entry.rating - a.entry.rating
    || a.entry.title.localeCompare(b.entry.title));

  const hits = scored.slice(0, maxMatches);
  const matches = hits.map((h) => h.entry);
  const top = scored[0];
  const best = matches.length && top && (top.kind === "title" || top.kind === "fuzzy") && top.score >= 700
    ? matches[0]
    : null;
  const didYouMean = top && top.kind === "fuzzy" && top.entry.title !== query
    ? top.entry.item.title
    : "";
  const related = best && maxRelated > 0
    ? relatedTo(best, new Set(matches.map((e) => e.item.id)), maxRelated)
    : [];

  return {
    query,
    hits,
    matches,
    related,
    newlyAdded: [],
    trending: [],
    recentSearches: [],
    total: scored.length,
    best,
    didYouMean
  };
}
