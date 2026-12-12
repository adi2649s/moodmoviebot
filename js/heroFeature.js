/* Keeps the hero copy in sync with the poster currently centered in the reel.
 * Cast is resolved keylessly from Wikipedia (infobox "starring" + pageimages)
 * and cached in localStorage so reel browsing stays instant. */
(() => {
  "use strict";

  const API = "https://en.wikipedia.org/w/api.php";
  const TVMAZE_API = "https://api.tvmaze.com/singlesearch/shows";
  const CACHE_KEY = "moodmovie.cast.v2";
  const CACHE_TTL = 1000 * 60 * 60 * 24 * 14;
  const MAX_CAST = 5;
  const MAX_ENTRIES = 220;

  let memory = new Map();
  let updateToken = 0;
  let store = readStore();

  function byId(id) {
    return document.getElementById(id);
  }

  function readStore() {
    try {
      const parsed = JSON.parse(localStorage.getItem(CACHE_KEY));
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  function writeStore() {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(store));
    } catch {
      // Storage can be unavailable or full; the in-memory cache still works.
    }
  }

  function pruneStore() {
    const keys = Object.keys(store);
    if (keys.length <= MAX_ENTRIES) return;
    keys
      .sort((a, b) => (store[a]?.at || 0) - (store[b]?.at || 0))
      .slice(0, keys.length - MAX_ENTRIES)
      .forEach((key) => delete store[key]);
  }

  function withTimeout(url, ms = 4500) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    return fetch(url, { signal: controller.signal, headers: { Accept: "application/json" } })
      .then((response) => {
        if (!response.ok) throw new Error("Wikipedia request failed: " + response.status);
        return response.json();
      })
      .finally(() => clearTimeout(timer));
  }

  function wiki(params) {
    const url = new URL(API);
    Object.entries({ ...params, format: "json", formatversion: "2", origin: "*" })
      .forEach(([key, value]) => url.searchParams.set(key, value));
    return withTimeout(url.toString());
  }

  function cleanName(value) {
    return String(value || "")
      .replace(/<[^>]*>/g, "")
      .replace(/\{\{[^}]*\}\}/g, "")
      .replace(/\s+/g, " ")
      .replace(/^[\s*#"']+|[\s*#"']+$/g, "")
      .trim();
  }

  function parseStarring(wikitext) {
    const match = String(wikitext || "").match(
      /\|\s*(?:starring|voices)\s*=\s*([\s\S]*?)(?=\n\s*\|\s*[\w -]+\s*=|\n\s*\}\})/i
    );
    if (!match) return [];

    const block = match[1];
    const entries = [];
    const add = (displayName, wikiTitle) => {
      const clean = cleanName(displayName).replace(/\s*\([^)]*\)$/, "").trim();
      if (!clean || /^(plainlist|flatlist|ubl|unbulleted list|hlist|starring|voices)$/i.test(clean)) return;
      if (clean.length > 42) return;
      if (!entries.some((existing) => existing.name.toLowerCase() === clean.toLowerCase())) {
        entries.push({ name: clean, wikiTitle: cleanName(wikiTitle || clean) || clean });
      }
    };

    const link = /\[\[([^\]|#]+)(?:\|([^\]]+))?\]\]/g;
    let found;
    while ((found = link.exec(block))) add(found[2] || found[1], found[1]);

    if (!entries.length) {
      block
        .replace(/^\{\{\s*(?:plainlist|flatlist|ubl|unbulleted list|hlist)\s*\|?/i, "")
        .replace(/\}\}\s*$/, "")
        .split(/<br\s*\/?>|[\n*]/i)
        .map(cleanName)
        .filter(Boolean)
        .forEach((name) => add(name, name));
    }

    return entries.slice(0, MAX_CAST);
  }

  function applyAliases(names, query) {
    const alias = new Map(names.map((name) => [name, name]));
    const normalized = query?.normalized || [];
    const redirects = query?.redirects || [];
    names.forEach((name) => {
      const step = normalized.find((entry) => entry.from === alias.get(name));
      if (step) alias.set(name, step.to);
    });
    names.forEach((name) => {
      const step = redirects.find((entry) => entry.from === alias.get(name));
      if (step) alias.set(name, step.to);
    });
    return alias;
  }

  async function fetchPortraits(names) {
    if (!names.length) return {};
    try {
      const data = await wiki({
        action: "query",
        prop: "pageimages",
        piprop: "thumbnail",
        titles: names.join("|"),
        pithumbsize: 160,
        pilimit: "max",
        redirects: 1
      });
      const query = data?.query || {};
      const alias = applyAliases(names, query);
      const pages = Object.values(query.pages || {});
      const portraits = {};
      names.forEach((name) => {
        const finalTitle = alias.get(name);
        const page = pages.find((candidate) =>
          String(candidate.title).toLowerCase() === String(finalTitle).toLowerCase()
        );
        if (page?.thumbnail?.source) portraits[name] = page.thumbnail.source;
      });
      return portraits;
    } catch {
      return {};
    }
  }

  async function loadFromTVmaze(movie) {
    try {
      const url = `${TVMAZE_API}?q=${encodeURIComponent(movie.title)}&embed=cast`;
      const show = await withTimeout(url, 4500);
      const castRows = show?._embedded?.cast;
      if (!Array.isArray(castRows) || !castRows.length) return [];
      const seen = new Set();
      const out = [];
      for (const row of castRows) {
        const name = cleanName(row?.person?.name);
        if (!name || seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        const image = row?.person?.image?.medium || row?.person?.image?.original || "";
        out.push({ name, image });
        if (out.length >= MAX_CAST) break;
      }
      return out;
    } catch {
      return [];
    }
  }

  async function loadFromWikipedia(movie) {
    const year = movie.year ? String(movie.year) : "";
    const kind = movie.type === "tv" ? "TV series" : "film";
    const candidates = [];
    if (year) candidates.push(`${movie.title} (${year} ${kind})`);
    candidates.push(`${movie.title} (${kind})`);
    candidates.push(movie.title);

    let wikitext = "";
    let networkFailed = false;
    for (const page of candidates) {
      try {
        const data = await wiki({ action: "parse", page, prop: "wikitext", redirects: 1 });
        if (data?.parse?.wikitext) {
          wikitext = data.parse.wikitext;
          break;
        }
      } catch {
        networkFailed = true;
        break;
      }
    }

    if (!wikitext && !networkFailed) {
      try {
        const data = await wiki({
          action: "query",
          list: "search",
          srsearch: `${movie.title} ${year} ${kind}`.trim(),
          srlimit: 1
        });
        const hit = data?.query?.search?.[0];
        if (hit?.title) {
          const parsed = await wiki({ action: "parse", page: hit.title, prop: "wikitext", redirects: 1 });
          wikitext = parsed?.parse?.wikitext || "";
        }
      } catch {
        // No cast available.
      }
    }

    const entries = parseStarring(wikitext);
    let cast = [];
    if (entries.length) {
      const lookupTitles = entries.map((entry) => entry.wikiTitle);
      const portraits = await fetchPortraits(lookupTitles);
      cast = entries.map((entry) => ({
        name: entry.name,
        image: portraits[entry.wikiTitle] || portraits[entry.name] || ""
      }));
    }

    const hasImages = cast.some((person) => Boolean(person.image));
    if ((!cast.length || !hasImages) && movie.type === "tv") {
      const tvCast = await loadFromTVmaze(movie);
      if (tvCast.length) {
        if (!cast.length) {
          cast = tvCast;
        } else {
          const tvImages = new Map(tvCast.map((p) => [p.name.toLowerCase(), p.image]));
          cast = cast.map((person) => ({
            name: person.name,
            image: person.image || tvImages.get(person.name.toLowerCase()) || ""
          }));
          if (!cast.some((p) => Boolean(p.image)) && tvCast.some((p) => Boolean(p.image))) {
            cast = tvCast;
          }
        }
      }
    }

    if (!cast.length) return { cast: [], ok: Boolean(wikitext) };
    return { cast, ok: true };
  }

  function cacheFresh(entry) {
    if (!entry) return false;
    const ttl = entry.ok === false ? 1000 * 60 * 60 : CACHE_TTL;
    return Date.now() - entry.at < ttl;
  }

  function getCast(movie) {
    const key = movie.id;
    const cached = store[key];
    if (cacheFresh(cached)) {
      return Promise.resolve(Array.isArray(cached.cast) ? cached.cast : []);
    }
    if (memory.has(key)) return memory.get(key);

    const pending = loadFromWikipedia(movie)
      .catch(() => ({ cast: [], ok: false }))
      .then((result) => {
        store[key] = { at: Date.now(), cast: result.cast, ok: result.ok };
        pruneStore();
        writeStore();
        return result.cast;
      })
      .finally(() => memory.delete(key));

    memory.set(key, pending);
    return pending;
  }

  function initials(name) {
    return String(name || "?")
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0])
      .join("")
      .toUpperCase();
  }

  function summarize(plot) {
    const clean = String(plot || "").replace(/\s+/g, " ").trim();
    if (!clean) return "";
    const sentence = clean.match(/^.*?[.!?](?=\s|$)/);
    let summary = (sentence ? sentence[0] : clean).trim();
    if (summary.length > 240) {
      summary = summary.slice(0, 236).replace(/[\s,;:.—-]+\S*$/, "").trim() + "…";
    }
    return summary;
  }

  function avatarNode(person) {
    const avatar = document.createElement("span");
    avatar.className = "cast-avatar";
    if (person.image) {
      const img = document.createElement("img");
      img.src = person.image;
      img.alt = "";
      img.loading = "eager";
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      img.addEventListener("error", () => {
        img.remove();
        avatar.textContent = initials(person.name);
      }, { once: true });
      avatar.append(img);
    } else {
      avatar.textContent = initials(person.name);
      avatar.setAttribute("aria-hidden", "true");
    }
    return avatar;
  }

  function castItem(person) {
    const item = document.createElement("li");
    item.className = "hero-cast-item";
    item.append(avatarNode(person));
    const label = document.createElement("span");
    label.className = "cast-name";
    label.textContent = person.name;
    label.title = person.name;
    item.append(label);
    return item;
  }

  function renderSkeleton(list) {
    list.classList.add("is-loading");
    list.replaceChildren(...Array.from({ length: 4 }, (_, index) => {
      const item = document.createElement("li");
      item.className = "hero-cast-item";
      const avatar = document.createElement("span");
      avatar.className = "cast-avatar";
      const label = document.createElement("span");
      label.className = "cast-name";
      label.textContent = "Loading";
      item.append(avatar, label);
      item.dataset.skeleton = String(index);
      return item;
    }));
  }

  function renderCast(movie, cast, token) {
    if (token !== updateToken) return;
    const block = byId("hero-cast-block");
    const list = byId("hero-cast");
    if (!block || !list) return;
    list.classList.remove("is-loading");
    if (!cast.length) {
      list.replaceChildren();
      block.hidden = true;
      return;
    }
    list.replaceChildren(...cast.map(castItem));
    list.setAttribute("aria-label", "Cast of " + movie.title);
    block.hidden = false;
  }

  function update(movie) {
    const token = ++updateToken;
    const title = byId("welcome");
    const plot = byId("hero-plot");
    const block = byId("hero-cast-block");
    const list = byId("hero-cast");

    if (!title || !plot || !block || !list) return;

    if (!movie) {
      title.textContent = "Nothing matches yet";
      plot.textContent = "Clear a filter or choose another mood to bring titles back into the reel.";
      list.replaceChildren();
      block.hidden = true;
      return;
    }

    title.textContent = movie.title;
    plot.textContent = summarize(movie.plot) || "No synopsis available for this title yet.";

    const cached = store[movie.id];
    if (cacheFresh(cached)) {
      renderCast(movie, Array.isArray(cached.cast) ? cached.cast : [], token);
      return;
    }

    block.hidden = false;
    renderSkeleton(list);
    getCast(movie).then((cast) => renderCast(movie, cast, token));
  }

  function prefetch(movie) {
    if (!movie || document.hidden) return;
    if (cacheFresh(store[movie.id])) return;
    getCast(movie);
  }

  window.MoodHero = { update, prefetch };
})();
