/**
 * Smart header search.
 *
 * Turns the header search field into a combobox that suggests titles as soon as
 * you type the first letters of a word ("du" -> Dune: Part Two), tolerates small
 * typos, understands genres and moods ("scary" -> horror, "sad" -> melancholy)
 * and slides down a panel of matches plus related titles picked from the same
 * genre / mood / plot DNA.
 *
 * Everything is local: it ranks the built-in catalog, no network calls.
 */
import { navigate } from "./router.js";
import { getSimilarTitles, explainSimilarity } from "./similarity.js";
import { isReleasedTitle } from "./release.js";

const MAX_MATCHES = 7;
const MAX_RELATED = 4;
const MAX_TRENDING = 5;

const GENRE_ALIASES = new Map(Object.entries({
  "sci fi": "science fiction",
  "sci-fi": "science fiction",
  "scifi": "science fiction",
  "rom com": "romance",
  "rom-com": "romance",
  "funny": "comedy",
  "scary": "horror",
  "creepy": "horror",
  "kids": "animation",
  "animated": "animation",
  "cartoon": "animation",
  "space": "science fiction"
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
  love: "romantic",
  date: "romantic",
  deep: "thoughtful",
  smart: "thoughtful",
  epic: "adventurous",
  adventure: "adventurous"
}));

const RELATED_MIN_PLOT = 0.08;

let index = null;
let genreLabels = null;
let catalogSize = 0;
let genreDf = null;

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

// Story concepts used to connect plots that say the same thing in different
// words ("astronaut stranded on Mars" / "wormhole in deep space").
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

function stem(token) {
  if (token.length <= 4) return token;
  if (token.endsWith("ies")) return token.slice(0, -3) + "y";
  if (token.endsWith("sses")) return token.slice(0, -2);
  if (token.endsWith("s") && !token.endsWith("ss") && !token.endsWith("us")) return token.slice(0, -1);
  return token;
}

function norm(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[\u2019']/g, "")
    .replace(/\s+/g, " ")
    .trim();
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
  genreLabels = [...new Set(movies.flatMap((item) => (item.genres || []).map(norm)))];
  index = movies.map((item) => {
    const title = norm(item.title);
    const tokens = norm(item.plot)
      .split(/[^a-z0-9]+/)
      .filter((token) => token.length >= 3 && !STOPWORDS.has(token))
      .map(stem);
    const tf = new Map();
    for (const token of tokens) tf.set(token, (tf.get(token) || 0) + 1);
    const concepts = new Set();
    for (const token of tf.keys()) {
      for (const concept of CONCEPT_BY_TOKEN.get(token) || []) concepts.add(concept);
    }
    for (const concept of concepts) tf.set("#" + concept, 1);
    return {
      item,
      title,
      words: title.split(/[^a-z0-9]+/).filter(Boolean),
      genres: (item.genres || []).map(norm),
      moods: (item.moods || []).map(norm),
      prefs: (item.preferences || []).map(norm),
      plotWords: new Set(tokens),
      concepts,
      tf,
      rating: Number(item.rating) || 0,
      heat: item.trending ? 3 : item.popular ? 2 : 0
    };
  });

  // TF-IDF vectors so shared plot language ("astronaut", "heist", "revenge")
  // counts more than common words. Cosine similarity lives on each entry.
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
  return index;
}

function plotSimilarity(a, b) {
  // Wording overlap: shared distinctive words ("wormhole", "heist", "Mars")
  // weigh far more than common ones thanks to the TF-IDF vectors.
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

  // Premise overlap: plots can describe the same idea in different words
  // ("astronaut stranded on Mars" vs "wormhole across deep space"). A single
  // shared concept is too weak to count, so require at least two.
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
  const span = last - first + 1;
  const gaps = span - query.length;
  if (gaps > query.length + 3) return 0;
  return Math.max(1, 54 - gaps * 7);
}

function resolveAlias(map, query) {
  if (map.has(query)) return map.get(query);
  if (query.length < 3) return "";
  for (const [key, value] of map) {
    if (key.startsWith(query) && query.length >= Math.min(key.length, 4)) return value;
  }
  return "";
}

function resolveIntent(query) {
  // A literal genre (or genre word prefix, e.g. "thri" -> thriller) wins over
  // mood aliases so "thri" means thriller, not "thrilled".
  if (genreLabels && query.length >= 3) {
    const direct = genreLabels.find((genre) => genre === query)
      || genreLabels.find((genre) => genre.split(" ").some((word) => word.startsWith(query)));
    if (direct) return { genre: direct, mood: "" };
  }
  const genre = resolveAlias(GENRE_ALIASES, query);
  const mood = genre ? "" : resolveAlias(MOOD_ALIASES, query);
  return { genre, mood };
}

function scoreEntry(entry, query, intent) {
  const title = entry.title;
  const firstWord = entry.words[0] || title;
  let score = 0;
  let kind = "";

  if (title === query) {
    score = 2000;
    kind = "title";
  } else if (firstWord.startsWith(query)) {
    // "Starting word" match: the query begins the title's first word.
    score = 1700
      - Math.min(firstWord.length - query.length, 40) * 8
      - Math.min(title.length - query.length, 40);
    kind = "title";
  } else {
    const wordAt = entry.words.findIndex((word) => word.startsWith(query));
    if (wordAt > 0) {
      score = 1620 - wordAt * 12;
      kind = "title";
    } else if (title.includes(query)) {
      score = 1300 - title.indexOf(query);
      kind = "title";
    } else if (query.length >= 3 && !intent.genre && !intent.mood
      && entry.words.some((word) => word[0] === query[0])) {
      // Tolerate small typos, but only when the query is not a genre/mood alias
      // and its first letter starts one of the title's words.
      const fuzzy = subsequenceScore(title, query);
      if (fuzzy) {
        score = 560 + fuzzy;
        kind = "fuzzy";
      }
    }
  }

  if (!score) {
    // Genre labels are the strongest tag signal; mood/plot labels only count
    // when the query is not already a genre intent (so "thri" means thriller).
    if (entry.genres.some((label) => label === query)) {
      score = 780;
      kind = "tag";
    } else if (entry.genres.some((label) => label.startsWith(query))) {
      score = 740;
      kind = "tag";
    } else if (query.length >= 3 && entry.genres.some((label) => label.includes(query))) {
      score = 700;
      kind = "tag";
    } else if (!intent.genre) {
      const labels = entry.moods.concat(entry.prefs);
      if (labels.some((label) => label === query)) {
        score = 620;
        kind = "tag";
      } else if (labels.some((label) => label.startsWith(query))) {
        score = 600;
        kind = "tag";
      } else if (query.length >= 3 && labels.some((label) => label.includes(query))) {
        score = 580;
        kind = "tag";
      }
    }
  }

  if (!score && intent.genre && entry.genres.some((genre) => genre.includes(intent.genre))) {
    score = 660;
    kind = "intent";
  }

  if (!score && intent.mood && entry.moods.includes(intent.mood)) {
    score = 640;
    kind = "intent";
  }

  if (!score && query.length >= 3 && entry.plotWords.has(query)) {
    score = 340;
    kind = "plot";
  }

  if (!score) return null;
  return {
    entry,
    kind,
    score: score + entry.rating * 2 + entry.heat * 3
  };
}

function relatedTo(best, exclude, limit) {
  const pool = [];
  for (const entry of buildIndex()) {
    if (entry === best || exclude.has(entry.item.id)) continue;
    if (entry.item.title === best.item.title && entry.item.year === best.item.year) continue;

    const sharedGenres = entry.genres.filter((genre) => best.genres.includes(genre));
    // "Similar genre" is a hard requirement: without one shared genre the
    // pick reads as random even if a word or two of the plot lines up.
    if (!sharedGenres.length) continue;

    // Genres are weighted by rarity, so sharing "science fiction" or "horror"
    // counts far more than sharing "drama". The union includes both sets so a
    // title with wildly different tags is still pushed down.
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
    // Either the plots overlap, or the genre match is strong enough that the
    // pick still belongs in the same lane (common for TV with generic plots).
    if (plot.total < RELATED_MIN_PLOT && genreAffinity < 0.6) continue;

    // Sequels and franchise entries are the closest plot match there is.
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

function buildResults(rawQuery) {
  const query = norm(rawQuery);
  const entries = buildIndex();

  if (!query) {
    const trending = entries
      .filter((entry) => entry.item.trending)
      .sort((a, b) => b.rating - a.rating)
      .slice(0, MAX_TRENDING);
    return { query, matches: [], related: [], total: 0, trending, best: null };
  }

  const intent = resolveIntent(query);
  const scored = [];
  for (const entry of entries) {
    const hit = scoreEntry(entry, query, intent);
    if (hit) scored.push(hit);
  }
  scored.sort((a, b) => b.score - a.score
    || b.entry.rating - a.entry.rating
    || a.entry.title.localeCompare(b.entry.title));

  const matches = scored.slice(0, MAX_MATCHES).map((hit) => hit.entry);
  const top = scored[0];
  const best = matches.length && top
    && (top.kind === "title" || top.kind === "fuzzy")
    && top.score >= (top.kind === "fuzzy" ? 580 : 700)
    ? matches[0]
    : null;
  const related = best
    ? relatedTo(best, new Set(matches.map((entry) => entry.item.id)), MAX_RELATED)
    : [];

  return { query, matches, related, total: scored.length, trending: [], best };
}

function metaLine(item) {
  const bits = [];
  if (item.year) bits.push(String(item.year));
  bits.push(item.type === "tv" ? "Series" : "Movie");
  const rating = Number(item.rating);
  if (rating) bits.push("★ " + rating.toFixed(1));
  return bits.join(" · ");
}

function detailPath(item) {
  return `/${item.type === "tv" ? "tv" : "movie"}/${item.tmdbId}`;
}

function highlightTitle(node, text, query) {
  if (!query) {
    node.textContent = text;
    return;
  }
  const at = String(text).toLowerCase().indexOf(query);
  if (at < 0) {
    node.textContent = text;
    return;
  }
  node.append(text.slice(0, at));
  const mark = document.createElement("mark");
  mark.textContent = text.slice(at, at + query.length);
  node.append(mark, text.slice(at + query.length));
}

function icon(id, className) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", className);
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#${id}`);
  svg.append(use);
  return svg;
}

function createGroupLabel(text, hint) {
  const group = document.createElement("div");
  group.className = "ss-group";
  group.setAttribute("role", "presentation");
  const label = document.createElement("span");
  label.className = "ss-group-label";
  label.textContent = text;
  group.append(label);
  if (hint) {
    const note = document.createElement("span");
    note.className = "ss-group-hint";
    note.textContent = hint;
    group.append(note);
  }
  return group;
}

function createOption(entry, query, index, plotScore) {
  const option = document.createElement("button");
  option.type = "button";
  option.className = "ss-option";
  option.id = `ss-option-${index}`;
  option.setAttribute("role", "option");
  option.setAttribute("aria-selected", "false");
  option.dataset.path = detailPath(entry.item);

  const thumb = document.createElement("span");
  thumb.className = "ss-thumb";
  if (entry.item.poster) {
    const img = document.createElement("img");
    img.referrerPolicy = "no-referrer";
    img.src = entry.item.poster;
    img.alt = "";
    img.loading = "lazy";
    img.decoding = "async";
    img.addEventListener("error", () => img.remove(), { once: true });
    thumb.append(img);
  }
  option.append(thumb);

  const copy = document.createElement("span");
  copy.className = "ss-copy";
  const title = document.createElement("span");
  title.className = "ss-title";
  highlightTitle(title, entry.item.title, query);
  const meta = document.createElement("span");
  meta.className = "ss-meta";
  meta.textContent = metaLine(entry.item);
  if (typeof plotScore === "number" && plotScore >= 0.08) {
    const percent = Math.round(Math.max(0.4, Math.min(0.98, plotScore * 2.4)) * 100);
    const plotTag = document.createElement("span");
    plotTag.className = "ss-plot";
    plotTag.textContent = ` · ${percent}% plot`;
    meta.append(plotTag);
  }
  copy.append(title, meta);
  option.append(copy);

  option.append(icon("i-chevron-right", "ss-go od-icon"));
  return option;
}

function createEmpty(query) {
  const empty = document.createElement("div");
  empty.className = "ss-empty";
  empty.setAttribute("role", "status");
  empty.append("No title, genre or mood matches ");
  const strong = document.createElement("strong");
  strong.textContent = `“${query}”`;
  empty.append(strong, " yet.");
  const hint = document.createElement("span");
  hint.className = "ss-empty-hint";
  hint.textContent = "Try a first word (du, stra), a genre (thriller) or a mood (sad).";
  empty.append(hint);
  return empty;
}

export function initSearchSuggestions() {
  const form = document.getElementById("header-search-form");
  const input = document.getElementById("header-search-input");
  if (!form || !input) return;

  const panel = document.createElement("div");
  panel.className = "search-suggest";
  panel.id = "header-search-suggestions";
  panel.hidden = true;
  form.append(panel);

  const list = document.createElement("div");
  list.className = "ss-list";
  list.id = "header-search-suggestions-list";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Search suggestions");
  panel.append(list);

  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "false");
  input.setAttribute("aria-controls", list.id);

  window.__rel = (title) => {
    const best = buildIndex().find((entry) => entry.title === norm(title));
    if (!best) return [];
    return relatedTo(best, new Set(), 10)
      .map((hit) => ({
        t: hit.entry.title,
        total: Math.round(hit.plot * 1000) / 1000,
        cos: Math.round(hit.cosine * 1000) / 1000,
        g: hit.genreHits,
        s: Math.round(hit.score * 10) / 10
      }));
  };
  window.__why = (a, b) => {
    const entries = buildIndex();
    const one = entries.find((entry) => entry.title === norm(a));
    const two = entries.find((entry) => entry.title === norm(b));
    if (!one || !two) return null;
    const shared = [];
    for (const [token, weight] of one.vector) {
      const other = two.vector.get(token);
      if (other) shared.push([token, Math.round(weight * other * 1000) / 1000]);
    }
    shared.sort((x, y) => y[1] - x[1]);
    const sim = plotSimilarity(one, two);
    return {
      total: Math.round(sim.total * 1000) / 1000,
      cos: Math.round(sim.cosine * 1000) / 1000,
      concept: Math.round(sim.concept * 1000) / 1000,
      genres: [one.genres, two.genres],
      shared: shared.slice(0, 12)
    };
  };

  let options = [];
  let activeIndex = -1;

  function close() {
    if (panel.hidden) return;
    panel.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    activeIndex = -1;
  }

  function open() {
    if (!panel.hidden) return;
    panel.hidden = false;
    input.setAttribute("aria-expanded", "true");
  }

  function setActive(nextIndex) {
    if (!options.length) return;
    activeIndex = (nextIndex + options.length) % options.length;
    options.forEach((option, position) => {
      option.setAttribute("aria-selected", String(position === activeIndex));
    });
    const active = options[activeIndex];
    if (active) {
      input.setAttribute("aria-activedescendant", active.id);
      active.scrollIntoView({ block: "nearest" });
    }
  }

  function go(path) {
    close();
    input.blur();
    navigate(path);
  }

  function render(rawQuery) {
    const query = rawQuery.trim();
    const result = buildResults(query);
    const parts = [];
    options = [];
    let footerNode = null;

    if (!query) {
      if (result.trending.length) {
        parts.push(createGroupLabel("Popular right now", `${buildIndex().length.toLocaleString()} titles`));
        for (const entry of result.trending) {
          const option = createOption(entry, "", options.length);
          options.push(option);
          parts.push(option);
        }
      }
    } else if (result.matches.length) {
      parts.push(createGroupLabel(
        result.total > result.matches.length ? "Best matches" : "Matches",
        result.total > result.matches.length ? `${result.total} found` : ""
      ));
      for (const entry of result.matches) {
        const option = createOption(entry, result.query, options.length);
        options.push(option);
        parts.push(option);
      }
      if (result.related.length) {
        parts.push(createGroupLabel(`More like ${result.best.item.title}`, "similar plot & genre"));
        for (const hit of result.related) {
          const option = createOption(hit.entry, "", options.length, hit.plot);
          options.push(option);
          parts.push(option);
        }
      }
      footerNode = document.createElement("button");
      footerNode.type = "button";
      footerNode.className = "ss-footer";
      footerNode.dataset.search = result.query;
      footerNode.append(`See all ${result.total.toLocaleString()} ${result.total === 1 ? "result" : "results"} for `);
      const strong = document.createElement("strong");
      strong.textContent = `“${query}”`;
      footerNode.append(strong);
      const hint = document.createElement("kbd");
      hint.textContent = "↵";
      footerNode.append(hint);
    } else {
      panel.replaceChildren(createEmpty(query));
      activeIndex = -1;
      input.removeAttribute("aria-activedescendant");
      open();
      return;
    }

    if (!parts.length) {
      close();
      return;
    }

    list.replaceChildren(...parts);
    panel.replaceChildren(list);
    if (footerNode) panel.append(footerNode);
    activeIndex = -1;
    input.removeAttribute("aria-activedescendant");
    open();
  }

  input.addEventListener("input", () => {
    render(input.value);
  });

  input.addEventListener("focus", () => {
    render(input.value);
  });

  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (panel.hidden) {
        render(input.value);
        if (panel.hidden) return;
      }
      event.preventDefault();
      if (event.key === "ArrowDown") setActive(activeIndex + 1);
      else setActive(activeIndex - 1);
      return;
    }
    if (event.key === "Escape") {
      if (!panel.hidden) {
        event.preventDefault();
        close();
      }
      return;
    }
    if (event.key === "Enter") {
      if (!panel.hidden && activeIndex >= 0 && options[activeIndex]) {
        event.preventDefault();
        go(options[activeIndex].dataset.path);
      }
    }
  });

  panel.addEventListener("click", (event) => {
    const footer = event.target.closest(".ss-footer");
    if (footer) {
      go(`/search?q=${encodeURIComponent(footer.dataset.search || "")}`);
      return;
    }
    const option = event.target.closest(".ss-option");
    if (option) go(option.dataset.path);
  });

  panel.addEventListener("pointermove", (event) => {
    if (event.pointerType && event.pointerType !== "mouse") return;
    const option = event.target.closest(".ss-option");
    if (!option) return;
    const position = options.indexOf(option);
    if (position >= 0 && position !== activeIndex) setActive(position);
  });

  form.addEventListener("submit", close);

  document.addEventListener("pointerdown", (event) => {
    if (!form.contains(event.target)) close();
  });
}
