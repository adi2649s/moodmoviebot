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
    "still first second approach part parts side").split(" ")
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

const MIN_PLOT = 0.08;
const MIN_GENRE_AFFINITY = 0.2;

let index = null;
let genreDf = null;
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
  const movies = Array.isArray(window.MOOD_MOVIES) ? window.MOOD_MOVIES : [];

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

  // A single shared premise is too weak to count: "space" alone would match
  // half the catalog, so require at least two concepts before it adds signal.
  let sharedConcepts = 0;
  const [conceptSmall, conceptLarge] = a.concepts.size <= b.concepts.size
    ? [a.concepts, b.concepts]
    : [b.concepts, a.concepts];
  for (const concept of conceptSmall) {
    if (conceptLarge.has(concept)) sharedConcepts += 1;
  }
  const smallest = Math.min(a.concepts.size, b.concepts.size);
  const concept = sharedConcepts >= 2 && smallest ? sharedConcepts / smallest : 0;

  return { cosine, concept, total: cosine + concept * 0.25 };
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
    // "Similar genre" is a hard requirement: without one shared genre the pick
    // reads as random even if a word or two of the plot lines up.
    if (!sharedGenres.length) continue;

    let sharedWeight = 0;
    let unionWeight = 0;
    for (const genre of new Set([...entry.genres, ...best.genres])) {
      const weight = genreWeight(genre);
      unionWeight += weight;
      if (sharedGenres.includes(genre)) sharedWeight += weight;
    }
    const genreAffinity = unionWeight ? sharedWeight / unionWeight : 0;
    if (genreAffinity < MIN_GENRE_AFFINITY) continue;

    const plot = plotSimilarity(best, entry);
    // Either the plots overlap, or the genre match is strong enough that the
    // pick still belongs in the same lane (common for TV with generic plots).
    if (plot.total < MIN_PLOT && genreAffinity < 0.4) continue;

    const sharedMoods = entry.moods.filter((mood) => best.moods.includes(mood));

    // Sequels and franchise entries are the closest plot match there is.
    const franchise = entry.title.startsWith(best.title) || best.title.startsWith(entry.title) ? 30 : 0;

    const score = plot.total * 250
      + genreAffinity * 55
      + sharedMoods.length * 5
      + franchise
      + entry.heat * 1.2
      + entry.rating * 0.4;

    pool.push({
      item: entry.item,
      entry,
      score,
      plot: plot.total,
      cosine: plot.cosine,
      genreAffinity,
      sharedGenres,
      sharedMoods,
      sharedConcepts: [...entry.concepts].filter((concept) => best.concepts.has(concept)),
      sharedKeywords: sharedKeywords(best, entry, 3)
    });
    seen.add(key);
  }

  pool.sort((a, b) => b.score - a.score || b.plot - a.plot || (b.item.rating || 0) - (a.item.rating || 0));
  return pool.slice(0, limit);
}

/**
 * The written explanation shown on recommendations.
 * `short` trims it to a single compact line for the search dropdown.
 */
export function explainSimilarity(bestItem, match, { short = false } = {}) {
  const best = findEntry(bestItem);
  if (!best || !match) return "";

  const genres = (match.sharedGenres || []).map((genre) => GENRE_WORDS[genre] || genre);
  const genrePhrase = joinList(genres.slice(0, 3));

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
    sentences.push(`Comparing their plots, both center on ${label} and ${match.sharedKeywords[0]}.`);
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

export { CONCEPT_LABELS, MOOD_WORDS };
