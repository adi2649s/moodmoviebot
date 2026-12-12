/* Keeps the hero copy in sync with the poster currently centered in the reel.
 * Cast is resolved keylessly from Wikipedia (infobox "starring" + pageimages)
 * and cached in localStorage so reel browsing stays instant. */
(() => {
  "use strict";

  const API = "https://en.wikipedia.org/w/api.php";
  const CACHE_KEY = "moodmovie.cast.v1";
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
      /\|\s*starring\s*=\s*([\s\S]*?)(?=\n\s*\|\s*[a-zA-Z_]+\s*=|\n\}\})/
    );
    if (!match) return [];

    const block = match[1];
    const names = [];
    const add = (name) => {
      const clean = cleanName(name).replace(/\s*\([^)]*\)$/, "").trim();
      if (!clean || /^(plainlist|flatlist|ubl|unbulleted list|starring)$/i.test(clean)) return;
      if (clean.length > 42) return;
      if (!names.some((existing) => existing.toLowerCase() === clean.toLowerCase())) names.push(clean);
    };

    const link = /\[\[([^\]|#]+)(?:\|([^\]]+))?\]\]/g;
    let found;
    while ((found = link.exec(block))) add(found[2] || found[1]);

    if (!names.length) {
      block
        .split(/<br\s*\/?>|[\n*]/i)
        .map(cleanName)
        .filter(Boolean)
        .forEach(add);
    }

    return names.slice(0, MAX_CAST);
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
        titles: names.join("|"),
        pithumbsize: 128,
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

    const names = parseStarring(wikitext);
    if (!names.length) return { cast: [], ok: Boolean(wikitext) };
    const portraits = await fetchPortraits(names);
    return {
      cast: names.map((name) => ({ name, image: portraits[name] || "" })),
      ok: true
    };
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
      img.loading = "lazy";
      img.decoding = "async";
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
