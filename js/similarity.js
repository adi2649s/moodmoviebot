/**
 * Local "more like this" engine.
 *
 * Ranks catalog titles against a given movie/series using three signals:
 *   1. plot wording  - TF-IDF cosine over the plot summaries
 *   2. story concepts - shared premises ("space travel", "heist", "revenge")
 *   3. genre affinity - rarity-weighted overlap of genre tags
 *
 * It also writes a short, human explanation for every pick, e.g.
 * "Both are sci-fi adventure films. Their stories both revolve around
 *  space travel and survival."
 *
 * Used by the header search dropdown and by the title detail page.
 */

import { isReleasedTitle } from "./release.js";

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
    "group life lives world story new old young back way along set sets give gives given leave leaves " +
    "left make made turns turn follow follows force forced forces face faces facing work works working " +
    "know known keep keeps bring brings call called away around behind another every thing things " +
    "still first second approach part parts side true history team country").split(" ")
);

// Story concepts used to connect plots that say the same thing in different
// words ("astronaut stranded on Mars" / "wormhole across deep space").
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
  disaster: ["catastrophe", "catastrophes", "catastrophic", "meltdown", "reactor", "radiation",
    "nuclear", "earthquake", "tsunami", "hurricane", "flood", "volcano", "wildfire"],
  school: ["school", "student", "students", "teacher", "college", "campus", "teen", "teenager",
    "teenagers", "class"],
  sports: ["sport", "sports", "coach", "player", "players", "championship", "boxing", "football",
    "basketball", "baseball"],
  music: ["music", "musician", "musicians", "band", "singer", "song", "songs", "concert", "dance", "dancer"],
  time: ["time", "travel", "loop", "memory", "memories", "dream", "dreams", "past", "future"],
  ocean: ["ocean", "sea", "ship", "ships", "boat", "submarine", "water", "beach"],
  spy: ["spy", "spies", "agent", "agents", "espionage", "intelligence", "cia", "mi6", "mission"],
  legal: ["lawyer", "lawyers", "court", "trial", "judge", "legal", "law"],
  prison: ["prison", "jail", "inmate", "inmates", "escape", "escapes", "guard"]
};

const CONCEPT_LABELS = {
  space: "space travel",
  survival: "survival",
  heist: "a heist",
  revenge: "revenge",
  romance: "a love story",
  family: "family",
  war: "war",
  crime: "crime",
  magic: "magic",
  superhero: "superheroes",
  apocalypse: "the end of the world",
  disaster: "a disaster",
  school: "school life",
  sports: "sport",
  music: "music",
  time: "time-bending memories",
  ocean: "the sea",
  spy: "espionage",
  legal: "the courtroom",
  prison: "prison"
};

// Genre tags read badly as adjectives on their own ("animation family films"),
// so each one gets a display form.
const GENRE_WORDS = {
  action: "action",
  adventure: "adventure",
  "science fiction": "sci-fi",
  drama: "drama",
  crime: "crime",
  thriller: "thriller",
  comedy: "comedy",
  romance: "romance",
  animation: "animated",
  family: "family",
  fantasy: "fantasy",
  mystery: "mystery",
  horror: "horror",
  documentary: "documentary",
  war: "war",
  history: "historical",
  music: "music",
  biography: "biographical",
  western: "western",
  musical: "musical",
  sport: "sports",
  short: "short",
  "tv movie": "TV"
};

const MOOD_WORDS = {
  thrilled: "tense",
  thoughtful: "reflective",
  adventurous: "adventurous",
  melancholy: "melancholy",
  romantic: "romantic",
  happy: "uplifting",
  relaxed: "easygoing"
};

const MIN_COSINE = 0.06;
const MIN_CONCEPT = 0.16;

let index = null;
let genreDf = null;
let conceptDf = null;
let catalogSize = 0;

function norm(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[\u2019']/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function stem(token) {
  if (token.length <= 4) return token;
  if (token.endsWith("ies")) return token.slice(0, -3) + "y";
  if (token.endsWith("sses")) return token.slice(0, -2);
  if (token.endsWith("s") && !token.endsWith("ss") && !token.endsWith("us")) return token.slice(0, -1);
  return token;
}

function joinList(items) {
  if (!items.length) return "";
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

const CONCEPT_BY_TOKEN = new Map();
for (const [concept, words] of Object.entries(CONCEPTS)) {
  for (const word of words) {
    const key = stem(word);
    if (!CONCEPT_BY_TOKEN.has(key)) CONCEPT_BY_TOKEN.set(key, []);
    CONCEPT_BY_TOKEN.get(key).push(concept);
  }
}

function buildIndex() {
  if (index) return index;
  const movies = (Array.isArray(window.MOOD_MOVIES) ? window.MOOD_MOVIES : [])
    .filter((item) => isReleasedTitle(item));

  index = movies.map((item) => {
    const tokens = [];
    const originals = new Map();
    for (const raw of norm(item.plot).split(/[^a-z0-9]+/)) {
      if (raw.length < 3 || STOPWORDS.has(raw)) continue;
      const key = stem(raw);
      tokens.push(key);
      if (!originals.has(key)) originals.set(key, raw);
    }

    const tf = new Map();
    for (const token of tokens) tf.set(token, (tf.get(token) || 0) + 1);

    const concepts = new Set();
    for (const token of tf.keys()) {
      for (const concept of CONCEPT_BY_TOKEN.get(token) || []) concepts.add(concept);
    }
    // Concepts enter the vector under a reserved prefix so they can never
    // collide with a real word.
    for (const concept of concepts) tf.set("#" + concept, 1);

    return {
      item,
      title: norm(item.title),
      genres: (item.genres || []).map(norm),
      moods: (item.moods || []).map(norm),
      prefs: (item.preferences || []).map(norm),
      concepts,
      originals,
      tf,
      rating: Number(item.rating) || 0,
      heat: item.trending ? 3 : item.popular ? 2 : 0
    };
  });

  // Inverse document frequency makes "wormhole" or "heist" count far more
  // than "the" or "life".
  const documentFrequency = new Map();
  for (const entry of index) {
    for (const token of entry.tf.keys()) {
      documentFrequency.set(token, (documentFrequency.get(token) || 0) + 1);
    }
  }

  catalogSize = index.length;
  genreDf = new Map();
  conceptDf = new Map();
  for (const entry of index) {
    for (const genre of new Set(entry.genres)) {
      genreDf.set(genre, (genreDf.get(genre) || 0) + 1);
    }
    for (const concept of entry.concepts) {
      conceptDf.set(concept, (conceptDf.get(concept) || 0) + 1);
    }
  }

  for (const entry of index) {
    const vector = new Map();
    let sumSquares = 0;
    for (const [token, count] of entry.tf) {
      const weight = (1 + Math.log(count))
        * Math.log((catalogSize + 1) / ((documentFrequency.get(token) || 0) + 0.5));
      vector.set(token, weight);
      sumSquares += weight * weight;
    }
    entry.vector = vector;
    entry.norm = Math.sqrt(sumSquares) || 1;
    entry.tf = null;
  }

  return index;
}

function genreWeight(genre) {
  return Math.log((catalogSize + 1) / ((genreDf?.get(genre) || 1) + 0.5));
}

function plotSimilarity(a, b) {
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

  // Concept overlap is IDF-weighted and scored as a Jaccard ratio. An earlier
  // version divided by the smaller concept set, so any two shows that both
  // mentioned "space" and "time" scored a perfect 1.0, which pulled in wildly
  // unrelated titles. Weighting by rarity keeps a shared "heist" meaningful
  // while "family" or "time" alone stays cheap.
  let sharedWeight = 0;
  let unionWeight = 0;
  for (const concept of new Set([...a.concepts, ...b.concepts])) {
    const weight = Math.log((catalogSize + 1) / ((conceptDf?.get(concept) || 1) + 0.5));
    unionWeight += weight;
    if (a.concepts.has(concept) && b.concepts.has(concept)) sharedWeight += weight;
  }
  // Dampened Jaccard: two titles whose only concept is "time" should not look
  // like a perfect concept match just because their sets are identical.
  const concept = unionWeight ? sharedWeight / (unionWeight + 2) : 0;

  return { cosine, concept, conceptWeight: sharedWeight, total: cosine + concept * 0.45 };
}

// A single shared genre used to produce a perfect 1.0 affinity because the
// union contained only that genre. That made "Drama" look identical to every
// other drama, including cooking shows. A prior keeps one broad genre modest
// while still rewarding a strong multi-genre match.
const GENRE_PRIOR = 1.4;

function genreAffinityScore(sharedGenres, genresA, genresB) {
  let sharedWeight = 0;
  let unionWeight = 0;
  for (const genre of new Set([...genresA, ...genresB])) {
    const weight = genreWeight(genre);
    unionWeight += weight;
    if (sharedGenres.includes(genre)) sharedWeight += weight;
  }
  return unionWeight ? sharedWeight / (unionWeight + GENRE_PRIOR) : 0;
}

function findEntry(item) {
  const entries = buildIndex();
  if (!item) return null;
  const byRef = entries.find((entry) => entry.item === item);
  if (byRef) return byRef;
  const id = item.id ? String(item.id) : "";
  const tmdbId = item.tmdbId != null ? String(item.tmdbId) : "";
  const type = item.type === "tv" ? "tv" : "movie";
  return entries.find((entry) => {
    if (entry.item.type !== type) return false;
    if (id && entry.item.id && String(entry.item.id) === id) return true;
    return tmdbId && String(entry.item.tmdbId) === tmdbId;
  }) || null;
}

function sharedKeywords(a, b, limit) {
  const hits = [];
  const [small, large] = a.vector.size <= b.vector.size ? [a.vector, b.vector] : [b.vector, a.vector];
  for (const [token, weight] of small) {
    if (token.startsWith("#")) continue;
    const other = large.get(token);
    if (!other) continue;
    const word = a.originals.get(token) || b.originals.get(token) || token;
    if (word.length < 4) continue;
    hits.push({ word, weight: weight * other });
  }
  hits.sort((x, y) => y.weight - x.weight);
  const seen = new Set();
  const out = [];
  for (const hit of hits) {
    if (seen.has(hit.word)) continue;
    seen.add(hit.word);
    out.push(hit.word);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * All catalog titles that feel like `item`, best first.
 * Each result carries everything needed to explain the pick.
 */
export function getSimilarTitles(item, { limit = 6 } = {}) {
  const entries = buildIndex();
  const best = findEntry(item);
  if (!best) return [];

  const pool = [];
  const seen = new Set([`${best.item.type}:${best.item.tmdbId}`]);

  for (const entry of entries) {
    if (entry === best) continue;
    const key = `${entry.item.type}:${entry.item.tmdbId}`;
    if (seen.has(key)) continue;

    const sharedGenres = entry.genres.filter((genre) => best.genres.includes(genre));
    const plot = plotSimilarity(best, entry);
    const genreAffinity = genreAffinityScore(sharedGenres, entry.genres, best.genres);
    const sharedMoods = entry.moods.filter((mood) => best.moods.includes(mood));
    const sharedPrefs = entry.prefs.filter((pref) => best.prefs.includes(pref));

    // Precision over recall: a title must earn its place with shared plot
    // language, a rare shared concept, or a strong genre+mood lane. Broad
    // genre overlap alone is no longer enough to recommend a cooking show
    // next to a nuclear-disaster drama.
    const sharedConceptCount = [...entry.concepts].filter((concept) => best.concepts.has(concept)).length;
    const keywords = sharedKeywords(best, entry, 3);
    // One shared word is usually a coincidence ("teacher", "team"), so a plot
    // match needs either two supporting keywords or a strongly overlapping
    // plot. This is what keeps a chemistry-teacher drama from recommending
    // every movie set in a school.
    const plotMatch = (plot.cosine >= MIN_COSINE && keywords.length >= 2)
      || plot.cosine >= 0.16;
    // A single shared concept is also too weak on its own.
    const conceptMatch = sharedConceptCount >= 2
      && plot.conceptWeight >= 1.6
      && plot.concept >= MIN_CONCEPT;
    const laneMatch = sharedGenres.length > 0 && genreAffinity >= 0.5 && sharedMoods.length > 0;
    if (!plotMatch && !conceptMatch && !laneMatch) continue;
    if (!sharedGenres.length && plot.cosine < 0.12 && plot.conceptWeight < 2.5) continue;
    if (!plotMatch && !conceptMatch && genreAffinity < 0.5) continue;

    // Sequels and franchise entries are the closest plot match there is.
    const franchise = entry.title.startsWith(best.title) || best.title.startsWith(entry.title) ? 26 : 0;

    const score = plot.cosine * 190
      + plot.concept * 120
      + genreAffinity * 50
      + sharedMoods.length * 4
      + sharedPrefs.length * 7
      + franchise
      + entry.heat * 0.8
      + entry.rating * 0.3;

    pool.push({
      item: entry.item,
      entry,
      score,
      plot: plot.total,
      cosine: plot.cosine,
      concept: plot.concept,
      genreAffinity,
      sharedGenres,
      sharedMoods,
      sharedPrefs,
      sharedConcepts: [...entry.concepts].filter((concept) => best.concepts.has(concept)),
      sharedKeywords: keywords
    });
    seen.add(key);
  }

  pool.sort((a, b) => b.score - a.score || b.plot - a.plot || (b.item.rating || 0) - (a.item.rating || 0));

  // Different TMDB entries can share a title (classic vs revival series).
  // Keep the best-scoring one so a rail never shows the same name twice.
  const seenTitles = new Set();
  const unique = [];
  for (const match of pool) {
    const key = `${match.item.type}:${norm(match.item.title)}`;
    if (seenTitles.has(key)) continue;
    seenTitles.add(key);
    unique.push(match);
    if (unique.length >= limit) break;
  }
  return unique;
}

/**
 * The written explanation shown on recommendations.
 * `short` trims it to a single compact line for the search dropdown.
 */
export function explainSimilarity(bestItem, match, { short = false } = {}) {
  const best = findEntry(bestItem);
  if (!best || !match) return "";

  // Cross-genre matches have no shared genre, but the explanation still needs
  // a noun phrase. Fall back to the candidate's own genres instead of
  // producing "both are  titles".
  const genreSource = (match.sharedGenres && match.sharedGenres.length)
    ? match.sharedGenres
    : (match.item?.genres || []).map(norm);
  const genres = genreSource.map((genre) => GENRE_WORDS[genre] || genre).filter(Boolean);
  const genrePhrase = genres.length ? joinList(genres.slice(0, 3)) : "cross-genre";

  if (short) {
    const detail = match.sharedConcepts?.length >= 2
      ? joinList(match.sharedConcepts.slice(0, 2).map((c) => CONCEPT_LABELS[c] || c))
      : (match.sharedKeywords?.length ? joinList(match.sharedKeywords.slice(0, 2)) : "");
    return detail ? `${genrePhrase} · ${detail}` : genrePhrase;
  }

  const both = best.item.type === match.item.type;
  const noun = best.item.type === "tv" ? (both ? "shows" : "titles") : (both ? "films" : "titles");
  const moods = (match.sharedMoods || []).slice(0, 2).map((mood) => MOOD_WORDS[mood] || mood);
  const moodPhrase = moods.length
    ? `${/^[aeiou]/i.test(moods[0]) ? "an" : "a"} ${joinList(moods)} vibe`
    : "";
  const opener = moodPhrase
    ? `Like ${best.item.title}, both are ${genrePhrase} ${noun} with ${moodPhrase}.`
    : `Like ${best.item.title}, both are ${genrePhrase} ${noun}.`;
  const sentences = [opener];

  if (match.sharedConcepts?.length >= 2) {
    sentences.push(
      `Comparing their plots, both revolve around ${joinList(match.sharedConcepts.slice(0, 3).map((c) => CONCEPT_LABELS[c] || c))}.`
    );
  } else if (match.sharedKeywords?.length >= 2) {
    sentences.push(`Comparing their stories, both share plot threads around ${joinList(match.sharedKeywords.slice(0, 3))}.`);
  } else if (match.sharedConcepts?.length === 1 && match.sharedKeywords?.length === 1) {
    const label = CONCEPT_LABELS[match.sharedConcepts[0]] || match.sharedConcepts[0];
    sentences.push(`Comparing their plots, both center on ${label} and share plot threads around ${match.sharedKeywords[0]}.`);
  } else if (match.sharedConcepts?.length === 1) {
    const label = CONCEPT_LABELS[match.sharedConcepts[0]] || match.sharedConcepts[0];
    sentences.push(`Comparing their plots, both center on themes of ${label}.`);
  } else if (match.sharedKeywords?.length === 1 && match.sharedKeywords[0].length >= 5) {
    sentences.push(`Comparing their plots, both touch on ${match.sharedKeywords[0]}.`);
  } else {
    sentences.push(`Both deliver a closely matched tone and pacing within the ${genrePhrase} genre.`);
  }

  return sentences.join(" ");
}

/**
 * Multi-signal ML taste recommender fallback for instant client updates.
 * Combines weighted watched + favorite TF-IDF vectors with concept, genre,
 * and mood affinity, then reranks top results with MMR diversity.
 */
export function getPersonalizedRecommendations({ watched = [], favorites = [], limit = 18 } = {}) {
  const entries = buildIndex();
  if (!entries.length) return { ready: false, tasteSummary: "", items: [] };

  const seedWeights = new Map();
  const seedMeta = new Map();

  const sortedWatch = [...(Array.isArray(watched) ? watched : [])]
    .filter((w) => w && w.tmdbId)
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
    .slice(0, 36);

  sortedWatch.forEach((w, rank) => {
    const entry = findEntry({ type: w.type, tmdbId: w.tmdbId, id: w.id });
    if (!entry) return;
    const recency = Math.exp(-rank * 0.24);
    const sec = Math.max(0, Math.min(14400, Number(w.watchSeconds) || 0));
    const eps = Math.max(1, Math.min(30, Number(w.episodesWatched) || 1));
    const views = Math.max(1, Math.min(20, Number(w.views) || 1));
    const engagement = 0.85 + Math.min(1.3, Math.log1p(sec / 25) * 0.36) + Math.min(0.65, (eps - 1) * 0.2) + Math.min(0.35, (views - 1) * 0.12);
    const scale = w.eventType === "detail" ? 0.35 : 1.0;
    const weight = recency * engagement * scale;
    seedWeights.set(entry, (seedWeights.get(entry) || 0) + weight);
    if (!seedMeta.has(entry) || weight > seedMeta.get(entry)) seedMeta.set(entry, weight);
  });

  for (const fav of (Array.isArray(favorites) ? favorites : []).slice(0, 36)) {
    const entry = findEntry(typeof fav === "string" ? { id: fav } : fav);
    if (!entry) continue;
    const weight = 1.55;
    seedWeights.set(entry, (seedWeights.get(entry) || 0) + weight);
    if (!seedMeta.has(entry)) seedMeta.set(entry, weight);
  }

  if (!seedWeights.size) return { ready: false, tasteSummary: "", items: [] };

  const userVec = new Map();
  const genreWeights = new Map();
  const moodWeights = new Map();
  const conceptWeights = new Map();
  const prefWeights = new Map();
  const conceptIdf = (concept) => Math.log((catalogSize + 1) / ((conceptDf?.get(concept) || 1) + 0.5));

  for (const [entry, w] of seedWeights) {
    const invNorm = w / (entry.norm || 1);
    for (const [token, val] of entry.vector) {
      userVec.set(token, (userVec.get(token) || 0) + val * invNorm);
    }
    for (const g of entry.genres) genreWeights.set(g, (genreWeights.get(g) || 0) + w * genreWeight(g));
    for (const m of entry.moods) moodWeights.set(m, (moodWeights.get(m) || 0) + w);
    for (const c of entry.concepts) conceptWeights.set(c, (conceptWeights.get(c) || 0) + w * conceptIdf(c));
    for (const p of entry.prefs) prefWeights.set(p, (prefWeights.get(p) || 0) + w);
  }

  let uSq = 0;
  for (const val of userVec.values()) uSq += val * val;
  const uNorm = Math.sqrt(uSq) || 1;
  const topGenresSet = new Set([...genreWeights.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([g]) => g));
  const topGenreSum = [...topGenresSet].reduce((acc, g) => acc + (genreWeights.get(g) || 0), 0) || 1;
  const moodSum = [...moodWeights.values()].reduce((a, b) => a + b, 0) || 1;
  const conceptSum = [...conceptWeights.values()].reduce((a, b) => a + b, 0) || 1;
  const prefSum = [...prefWeights.values()].reduce((a, b) => a + b, 0) || 1;

  const seenSet = new Set(seedWeights.keys());
  const seedList = [...seedWeights.entries()];
  const candidates = [];

  for (const entry of entries) {
    if (seenSet.has(entry)) continue;
    let dot = 0;
    for (const [token, val] of entry.vector) {
      const uVal = userVec.get(token);
      if (uVal) dot += val * uVal;
    }
    const cosine = dot / ((entry.norm || 1) * uNorm);
    const sharedGenres = entry.genres.filter((g) => topGenresSet.has(g));
    const sharedGw = sharedGenres.reduce((acc, g) => acc + (genreWeights.get(g) || 0), 0);
    const extraGw = entry.genres.filter((g) => !topGenresSet.has(g)).reduce((acc, g) => acc + genreWeight(g) * 0.4, 0);
    const gScore = sharedGw / (topGenreSum + extraGw);
    const mScore = entry.moods.reduce((acc, m) => acc + (moodWeights.get(m) || 0), 0) / moodSum;
    const sharedConcepts = [...entry.concepts].filter((c) => conceptWeights.has(c));
    const cScore = sharedConcepts.reduce((acc, c) => acc + (conceptWeights.get(c) || 0), 0) / conceptSum;
    const sharedPrefs = entry.prefs.filter((p) => prefWeights.has(p));
    const pScore = sharedPrefs.reduce((acc, p) => acc + (prefWeights.get(p) || 0), 0) / prefSum;
    const plotSignal = Math.min(1, cosine * 3.2);

    // Same precision rule as the title-to-title engine: plot language or at
    // least two shared concepts earns a slot. Broad genre+mood matching is
    // allowed only when two genres and a preference profile line up, which
    // keeps single-genre noise (cooking shows beside Chernobyl) out.
    const strongPlot = cosine >= 0.05;
    const strongConcept = sharedConcepts.length >= 2 && cScore >= 0.18;
    const strongLane = sharedGenres.length >= 2
      && gScore >= 0.55
      && mScore >= 0.25
      && pScore >= 0.35
      && (entry.rating || 0) >= 6.8;
    if (!strongPlot && !strongConcept && !strongLane) continue;
    if (!sharedGenres.length && cosine < 0.06 && !strongConcept) continue;
    if ((entry.rating || 0) < 5.5) continue;

    const ratingVal = Math.max(0, Math.min(1, ((entry.rating || 6.5) - 4) / 6));
    const score = plotSignal * 0.46
      + cScore * 0.18
      + gScore * 0.16
      + mScore * 0.10
      + pScore * 0.06
      + ratingVal * 0.04;
    if (score <= 0.10) continue;
    candidates.push({ entry, score, cosine, cScore, mScore, pScore, gScore });
  }

  candidates.sort((a, b) => b.score - a.score);
  const pool = candidates.slice(0, Math.max(60, limit * 4));
  const picked = [];
  const used = new Set();
  const usedTitles = new Set();

  while (picked.length < limit && used.size < pool.length) {
    let bestCand = null;
    let bestMmr = -Infinity;
    for (const cand of pool) {
      if (used.has(cand)) continue;
      const titleKey = `${cand.entry.item.type}:${norm(cand.entry.item.title)}`;
      if (usedTitles.has(titleKey)) continue;
      let maxSim = 0;
      for (const prev of picked) {
        const sim = plotSimilarity(cand.entry, prev.entry).cosine;
        if (sim > maxSim) maxSim = sim;
      }
      const mmr = 0.78 * cand.score - 0.22 * maxSim;
      if (mmr > bestMmr) {
        bestMmr = mmr;
        bestCand = cand;
      }
    }
    if (!bestCand) break;
    used.add(bestCand);
    usedTitles.add(`${bestCand.entry.item.type}:${norm(bestCand.entry.item.title)}`);
    picked.push(bestCand);
  }

  const topSeeds = [...seedMeta.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([e]) => e.item.title);
  const topGenres = [...genreWeights.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([g]) => GENRE_WORDS[g] || g);
  const tasteSummary = topSeeds.length && topGenres.length
    ? `Learned from ${joinList(topSeeds)} · tuned for ${joinList(topGenres)}`
    : "AI taste profile from your activity";

  const maxScore = picked.length ? Math.max(...picked.map((p) => p.score)) : 1;
  const minScore = picked.length ? Math.min(...picked.map((p) => p.score)) : 1;
  const scoreSpan = Math.max(0.0001, maxScore - minScore);

  const items = picked.map(({ entry, score }, index) => {
    let bestSeed = topSeeds[0] || "";
    let bestSeedScore = -1;
    for (const [seedEntry, w] of seedList) {
      const rel = plotSimilarity(entry, seedEntry);
      const s = (rel.cosine * 0.7 + rel.concept * 0.2) * w;
      if (s > bestSeedScore) {
        bestSeedScore = s;
        bestSeed = seedEntry.item.title;
      }
    }
    // Blend rank and score so match percentages spread across the rail
    // instead of every card claiming 98%.
    const rankNorm = picked.length > 1 ? 1 - index / (picked.length - 1) : 1;
    const scoreNorm = (score - minScore) / scoreSpan;
    const matchPct = Math.max(72, Math.min(97, Math.round(72 + 25 * (rankNorm * 0.62 + scoreNorm * 0.38))));
    return {
      ...entry.item,
      matchPct,
      reason: bestSeed ? `${matchPct}% match · Like ${bestSeed}` : `${matchPct}% AI match`
    };
  });

  return { ready: Boolean(items.length), tasteSummary, items };
}

export { CONCEPT_LABELS, MOOD_WORDS };
