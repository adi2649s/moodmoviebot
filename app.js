(() => {
  "use strict";

  const byId = (id) => document.getElementById(id);
  function isUpcomingTitle(movie) {
    if (!movie) return false;
    if (movie.comingSoon === true) return true;
    if (movie.status && /^(upcoming|planned|in production|post production|rumored|announced)$/i.test(String(movie.status).trim())) return true;
    if (movie.releaseDate) {
      const released = Date.parse(movie.releaseDate);
      if (Number.isFinite(released)) return released > Date.now();
    }
    const year = Number(movie.year);
    return Number.isFinite(year) && year > new Date().getFullYear();
  }
  let movies = (Array.isArray(window.MOOD_MOVIES) ? window.MOOD_MOVIES : [])
    .filter((movie) => !isUpcomingTitle(movie));
  let catalog = new Map(movies.map((movie) => [movie.id, movie]));
  const moodList = byId("mood-list");
  const moodButtons = Array.from(moodList.querySelectorAll("[data-mood]"));
  const moods = new Map(moodButtons.map((button) => [button.dataset.mood, {
    first: button.dataset.first,
    currentId: button.dataset.first,
    label: button.querySelector(".mood-name").textContent,
    poster: button.querySelector(".mood-poster").getAttribute("src"),
    button,
    slot: button.querySelector(".mood-poster-slot"),
    pool: movies.filter((m) => Array.isArray(m.moods) && m.moods[0] === button.dataset.mood),
    cursor: 0
  }]));
  const genreInputs = Array.from(document.querySelectorAll('input[name="genre"]'));
  const typeInputs = Array.from(document.querySelectorAll('input[name="content-type"]'));
  const plotButtons = Array.from(document.querySelectorAll("[data-pref]"));
  const dialogOrigins = new WeakMap();
  const svgNS = "http://www.w3.org/2000/svg";
  const desktopMood = window.matchMedia("(min-width: 851px)");
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  function isReducedMotion() {
    const pref = document.documentElement.dataset.motionPref;
    if (pref === "reduced") return true;
    if (pref === "full") return false;
    return reducedMotion.matches;
  }

  function isHeroTrailersEnabled() {
    try {
      const raw = localStorage.getItem("moodmovie.settings");
      if (!raw) return true;
      const parsed = JSON.parse(raw);
      return parsed?.heroTrailers !== false;
    } catch {
      return true;
    }
  }

  const blankFilters = () => ({ type: "all", genres: [], plots: [], rating: 1 });
  const copyFilters = (filters) => ({
    type: filters.type,
    genres: [...filters.genres],
    plots: [...filters.plots],
    rating: filters.rating
  });

  function stored(key, fallback) {
    try {
      return localStorage.getItem("moodmovie." + key) ?? fallback;
    } catch {
      return fallback;
    }
  }

  function store(key, value) {
    try {
      localStorage.setItem("moodmovie." + key, value);
    } catch {
      // Session state remains usable when the browser restricts storage.
    }
  }

  function readFavorites(fallback = []) {
    let ids;
    try {
      ids = JSON.parse(stored("favorites", JSON.stringify(fallback)));
    } catch {
      ids = fallback;
    }
    return new Set((Array.isArray(ids) ? ids : fallback).filter((id) => catalog.has(id)));
  }

  const storedMood = stored("mood", "adventurous");
  const storedTitle = stored("title", "dune-two");
  const state = {
    mood: moods.has(storedMood) ? storedMood : "adventurous",
    title: catalog.has(storedTitle) ? storedTitle : "dune-two",
    filters: blankFilters(),
    favorites: readFavorites(),
    name: stored("name", "Movie lover").trim().slice(0, 32) || "Movie lover",
    expanded: false,
    scope: "all"
  };
  let draft = blankFilters();
  let showAllGenres = false;
  let toastTimer;
  let reelScope = "all";
  let cinema;
  const shelf = byId("similar-grid");
  const scenes = Array.from(document.querySelectorAll("[data-film-scene]"));
  let sceneSource = scenes[0].querySelector("img").getAttribute("src");
  let sceneRevision = 0;
  let heroTrailerTimer;
  let activeHeroTrailer = "";
  let heroTrailerMuted = true;

  const suggested = {
    "dune-two": ["interstellar", "blade-runner-2049", "the-martian", "arrival", "dune", "foundation"],
    "interstellar": ["arrival", "the-martian", "inception", "dune-two"],
    "paddington-two": ["fantastic-mr-fox", "ted-lasso", "kiki", "soul"],
    "la-la-land": ["before-sunrise", "about-time", "past-lives", "amelie"],
    "chef": ["walter-mitty", "ted-lasso", "perfect-days", "kiki"],
    "arrival": ["interstellar", "blade-runner-2049", "severance", "her"],
    "inception": ["dark-knight", "severance", "blade-runner-2049", "stranger-things"],
    "past-lives": ["her", "normal-people", "before-sunrise", "la-la-land"]
  };

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function icon(name) {
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("class", "od-icon");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const use = document.createElementNS(svgNS, "use");
    use.setAttribute("href", "#i-" + name);
    svg.append(use);
    return svg;
  }

  function photo(movie, role, alt = "") {
    const image = document.createElement("img");
    image.referrerPolicy = "no-referrer";
    image.src = movie[role];
    [image.width, image.height] = movie[role + "Size"] || (role === "still" ? [1280, 720] : [500, 750]);
    image.alt = alt;
    image.loading = "lazy";
    image.decoding = "async";
    image.addEventListener("error", () => {
      if (image.dataset.fallbackApplied) return;
      image.dataset.fallbackApplied = "1";
      const label = encodeURIComponent(String(movie.title || "Title").slice(0, 24));
      image.src = `data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 500 750'%3E%3Crect width='500' height='750' fill='%2316181f'/%3E%3Ctext x='32' y='660' fill='%23f7f6f6' font-family='Helvetica,Arial,sans-serif' font-size='26'%3E${label}%3C/text%3E%3C/svg%3E`;
    });
    return image;
  }

  function matches(movie, filters, mood = state.mood) {
    return (!mood || movie.moods.includes(mood))
      && (filters.type === "all" || movie.type === filters.type)
      && (!filters.genres.length || movie.genres.some((genre) => filters.genres.includes(genre)))
      && (!filters.plots.length || movie.preferences.some((plot) => filters.plots.includes(plot)))
      && (filters.rating === 1 || movie.rating >= filters.rating);
  }

  function reelTitles(filters = state.filters) {
    const mood = reelScope === "mood" ? state.mood : null;
    return movies.filter((movie) => matches(movie, filters, mood));
  }

  function shortGenre(genre) {
    return genre === "Science Fiction" ? "Sci-Fi" : genre;
  }

  function typeLabel(movie) {
    return movie.type === "tv" ? "TV show" : "Movie";
  }

  function niceCount(count, singular, plural = singular + "s") {
    return count + " " + (count === 1 ? singular : plural);
  }

  function toast(message) {
    const box = byId("toast");
    clearTimeout(toastTimer);
    box.textContent = message;
    box.hidden = false;
    toastTimer = setTimeout(() => { box.hidden = true; }, 2700);
  }

  function openDialog(dialog, trigger, initialFocus) {
    dialogOrigins.set(dialog, trigger || document.activeElement);
    if (!dialog.open) dialog.showModal();
    document.body.classList.add("modal-open");
    if (initialFocus) initialFocus.focus({ preventScroll: true });
  }

  function closeWithoutReturn(dialog) {
    dialogOrigins.delete(dialog);
    if (dialog.open) dialog.close();
  }

  document.querySelectorAll("dialog").forEach((dialog) => {
    dialog.querySelector("[data-close]").addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", (event) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const outside = event.clientX < rect.left || event.clientX > rect.right
        || event.clientY < rect.top || event.clientY > rect.bottom;
      if (outside) dialog.close();
    });
    dialog.addEventListener("close", () => {
      if (dialog.id === "trailer-dialog") {
        byId("player").replaceChildren();
        renderHeroTrailer(catalog.get(state.title));
      }
      const otherDialog = document.querySelector("dialog[open]");
      document.body.classList.toggle("modal-open", Boolean(otherDialog));
      const origin = dialogOrigins.get(dialog);
      if (origin?.isConnected && origin.getClientRects().length && (!otherDialog || otherDialog.contains(origin))) {
        origin.focus({ preventScroll: true });
      }
      dialogOrigins.delete(dialog);
    });
  });

  function ratingStars(movie) {
    const rating = element("span", "rating");
    rating.title = "User rating";
    rating.setAttribute("aria-label", movie.rating.toFixed(1) + " out of 10");
    const stars = element("span", "rating-stars");
    stars.setAttribute("aria-hidden", "true");
    const track = element("span", "rating-track");
    for (let star = 0; star < 5; star += 1) track.append(icon("star"));
    const fill = element("span", "rating-fill");
    fill.style.setProperty("--fraction", movie.rating * 10 + "%");
    fill.append(track.cloneNode(true));
    stars.append(track, fill);
    const number = element("strong", "", movie.rating.toFixed(1));
    number.append(element("span", "rating-total", "/10"));
    rating.append(stars, number);
    return rating;
  }

  function renderMetadata(movie) {
    const meta = byId("film-meta");
    const values = [element("span", "", String(movie.year))];
    if (movie.type === "tv") values.push(element("span", "", "TV series"));
    if (movie.runtime) values.push(element("span", "", movie.runtime));
    if (movie.certificate) values.push(element("span", "certification", movie.certificate));
    if (Number.isFinite(movie.rating)) values.push(ratingStars(movie));
    const fragment = document.createDocumentFragment();
    values.forEach((value, index) => {
      if (index) {
        const dot = element("i", "meta-dot" + (value.classList.contains("rating") ? " before-rating" : ""));
        dot.setAttribute("aria-hidden", "true");
        fragment.append(dot);
      }
      fragment.append(value);
    });
    meta.replaceChildren(fragment);
    byId("feature-genres").replaceChildren(...movie.genres.map((genre) =>
      element("span", "genre-badge", shortGenre(genre))
    ));
  }

  function renderOverview() {
    const movie = catalog.get(state.title);
    if (!movie) return;
    const plot = movie.plot.trim();
    const canExpand = plot.length > 190;
    let text = plot;
    if (canExpand && !state.expanded) {
      const boundary = plot.lastIndexOf(" ", 174);
      text = plot.slice(0, boundary > 100 ? boundary : 174).replace(/[,. ]+$/, "") + "…";
    }
    byId("overview-text").textContent = text;
    const more = byId("show-more");
    more.hidden = !canExpand;
    more.textContent = state.expanded ? "Show less" : "Show more";
    more.setAttribute("aria-expanded", String(state.expanded));
  }

  function renderFavoriteControls() {
    const count = state.favorites.size;
    const counter = byId("favorite-count");
    counter.textContent = String(count);
    counter.hidden = count === 0;
    byId("favorites-nav").setAttribute("aria-label", "Favorites, " + niceCount(count, "saved title"));
    byId("saved-total").textContent = "(" + count + ")";
    byId("profile-favorites").textContent = niceCount(count, "saved favorite");
    const movie = catalog.get(state.title);
    if (movie) {
      const saved = state.favorites.has(movie.id);
      const button = byId("save-feature");
      byId("favorite-glyph").replaceChildren(icon(saved ? "heart-fill" : "heart"));
      byId("favorite-label").textContent = saved ? "In Favorites" : "Add to Favorites";
      button.setAttribute("aria-pressed", String(saved));
      button.setAttribute("aria-label", (saved ? "Remove " : "Add ") + movie.title + (saved ? " from Favorites" : " to Favorites"));
    }
  }

  function setTheme(theme, persist = true) {
    const dark = theme !== "light";
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    byId("theme-switch").setAttribute("aria-checked", String(dark));
    byId("theme-switch").title = "Switch to " + (dark ? "light" : "dark") + " mode";
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = dark ? "#0a0a0d" : "#f4f2f3";
    if (persist) {
      store("theme", dark ? "dark" : "light");
      try {
        window.dispatchEvent(new CustomEvent("moodmovie:settings-updated", {
          detail: { changedKeys: ["theme"], source: "header" }
        }));
      } catch {
        // ignore
      }
    }
  }

  function renderMoods() {
    const mood = moods.get(state.mood);
    moodButtons.forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.mood === state.mood));
    });
    byId("mobile-mood").setAttribute("aria-label", "Choose your mood, currently " + mood.label);
    byId("match-mood-name").textContent = mood.label + " pick";
    for (const id of ["mobile-mood-poster", "match-mood-poster"]) {
      const poster = byId(id);
      if (poster.getAttribute("src") !== mood.poster) poster.setAttribute("src", mood.poster);
    }
  }

  function updateFilterCount() {
    const f = state.filters;
    const count = Number(f.type !== "all") + f.genres.length + f.plots.length + Number(f.rating > 1);
    const badge = byId("filter-count");
    badge.textContent = String(count);
    badge.hidden = !count;
    byId("open-filters").setAttribute("aria-label", count ? "Filters, " + niceCount(count, "active selection") : "Filters");
  }

  function similarity(movie, other) {
    const preferred = suggested[movie.id] || [];
    const position = preferred.indexOf(other.id);
    if (position >= 0) return 1000 - position;
    const genreOverlap = other.genres.filter((genre) => movie.genres.includes(genre)).length;
    const plotOverlap = other.preferences.filter((plot) => movie.preferences.includes(plot)).length;
    const moodOverlap = other.moods.filter((mood) => movie.moods.includes(mood)).length;
    return genreOverlap * 5 + plotOverlap * 3 + moodOverlap + Number(movie.type === other.type);
  }

  function relatedTitles() {
    const movie = catalog.get(state.title);
    if (!movie) return [];
    return reelTitles()
      .filter((other) => other.id !== movie.id)
      .sort((a, b) => similarity(movie, b) - similarity(movie, a)
        || b.rating - a.rating || a.title.localeCompare(b.title));
  }

  function titleCard(movie) {
    const card = element("button", "title-card");
    card.type = "button";
    card.dataset.pick = movie.id;
    card.setAttribute("aria-label", "Explore " + movie.title + ", " + movie.year);
    const image = element("span", "tile-image");
    image.append(photo(movie, "poster"));
    const info = element("span", "tile-info");
    const meta = element("span", "tile-meta");
    meta.append(element("span", "", movie.year + " · " + typeLabel(movie)));
    if (Number.isFinite(movie.rating)) {
      const result = element("span", "tile-rating");
      result.title = movie.ratingSource + " rating";
      result.append(icon("star"), document.createTextNode(movie.rating.toFixed(1)));
      meta.append(result);
    }
    info.append(element("span", "tile-name od-truncate", movie.title), meta);
    card.append(image, info);
    return card;
  }

  function shelfButtons() {
    const previous = byId("previous-picks");
    const next = byId("next-picks");
    const space = shelf.scrollWidth - shelf.clientWidth;
    const focused = document.activeElement;
    const overflow = shelf.clientWidth > 0 && space > 3;
    byId("paging").hidden = !overflow;
    previous.disabled = !overflow || shelf.scrollLeft < 2;
    next.disabled = !overflow || shelf.scrollLeft >= space - 2;
    if (overflow && focused === next && next.disabled) previous.focus({ preventScroll: true });
    if (overflow && focused === previous && previous.disabled) next.focus({ preventScroll: true });
  }

  function renderRelated() {
    const titles = relatedTitles().slice(0, 24);
    shelf.replaceChildren(...titles.map(titleCard));
    shelf.hidden = !titles.length;
    shelf.scrollTo({ left: 0, behavior: "instant" });
    byId("no-similar").hidden = Boolean(titles.length);
    shelfButtons();
  }

  const stillCache = new Map();

  function preloadStill(file) {
    if (!file || stillCache.has(file)) return stillCache.get(file) || null;
    const pre = new Image();
    pre.decoding = "async";
    pre.referrerPolicy = "no-referrer";
    pre.src = file;
    if (stillCache.size >= 80) {
      const oldest = stillCache.keys().next().value;
      stillCache.delete(oldest);
    }
    stillCache.set(file, pre);
    return pre;
  }

  function applyBackdropImage(src, size, instant) {
    const animate = !instant && !isReducedMotion() && document.documentElement.dataset.motion !== "paused";
    scenes.forEach((layer) => {
      const next = document.createElement("img");
      next.alt = "";
      next.decoding = "async";
      next.referrerPolicy = "no-referrer";
      if (size) [next.width, next.height] = size;
      next.src = src;
      const old = layer.lastElementChild;
      if (!animate || !old) {
        layer.replaceChildren(next);
        return;
      }
      old.classList.remove("arriving-still");
      next.classList.add("arriving-still");
      layer.replaceChildren(old, next);
      next.addEventListener("animationend", () => {
        old.remove();
        next.classList.remove("arriving-still");
      }, { once: true });
    });
  }

  function renderBackdrops(movie) {
    const file = movie?.still || "";
    if (sceneSource === file) return;
    sceneSource = file;
    const revision = ++sceneRevision;
    if (!movie || !file) {
      scenes.forEach((layer) => layer.replaceChildren());
      return;
    }

    const cached = preloadStill(file);
    if (cached && cached.complete && cached.naturalWidth > 0) {
      applyBackdropImage(file, movie.stillSize, false);
      return;
    }

    // Never leave the previous movie's backdrop waiting while the new high-res still downloads:
    // immediately paint the already-cached poster on frame 0, then promote to full still once ready.
    if (movie.poster && movie.poster !== file) {
      applyBackdropImage(movie.poster, movie.posterSize, true);
    }

    const image = cached || new Image();
    image.alt = "";
    image.decoding = "async";
    image.referrerPolicy = "no-referrer";
    const onReady = () => {
      if (revision !== sceneRevision) return;
      applyBackdropImage(file, movie.stillSize, false);
    };
    const onFail = () => {
      if (revision !== sceneRevision) return;
      if (!movie.poster) {
        scenes.forEach((layer) => layer.replaceChildren());
        sceneSource = "";
      }
    };
    image.addEventListener("load", onReady, { once: true });
    image.addEventListener("error", onFail, { once: true });
    if (!image.src) image.src = file;
  }

  function clearHeroTrailer() {
    clearTimeout(heroTrailerTimer);
    activeHeroTrailer = "";
    const layer = byId("hero-trailer-layer");
    if (layer) {
      layer.classList.remove("is-ready");
      layer.replaceChildren();
    }
    const soundBtn = byId("hero-trailer-sound");
    if (soundBtn) soundBtn.hidden = true;
  }

  function renderHeroTrailer(movie) {
    const layer = byId("hero-trailer-layer");
    const soundBtn = byId("hero-trailer-sound");
    if (!layer) return;
    const trailerId = (movie?.trailer || "").trim();
    const discoverHidden = Boolean(byId("discover")?.hidden);
    const disabled = !trailerId || location.protocol === "file:" || isReducedMotion() || !isHeroTrailersEnabled() || discoverHidden;

    if (disabled) {
      clearHeroTrailer();
      return;
    }

    if (activeHeroTrailer === trailerId && layer.querySelector("iframe")) {
      if (soundBtn) soundBtn.hidden = false;
      return;
    }

    clearTimeout(heroTrailerTimer);
    layer.classList.remove("is-ready");
    layer.replaceChildren();
    activeHeroTrailer = trailerId;
    if (soundBtn) {
      soundBtn.hidden = false;
      soundBtn.setAttribute("aria-pressed", String(!heroTrailerMuted));
      soundBtn.textContent = heroTrailerMuted ? "Trailer audio: Off" : "Trailer audio: On";
    }

    heroTrailerTimer = setTimeout(() => {
      if (activeHeroTrailer !== trailerId || byId("discover")?.hidden || document.hidden) return;
      const safeId = encodeURIComponent(trailerId);
      const frame = document.createElement("iframe");
      frame.src = `https://www.youtube-nocookie.com/embed/${safeId}?autoplay=1&mute=${heroTrailerMuted ? 1 : 0}&controls=0&rel=0&modestbranding=1&playsinline=1&loop=1&playlist=${safeId}&disablekb=1&fs=0&enablejsapi=1`;
      frame.title = (movie?.title || "Featured title") + " background trailer";
      frame.allow = "autoplay; encrypted-media";
      frame.tabIndex = -1;
      frame.referrerPolicy = "strict-origin-when-cross-origin";
      frame.addEventListener("load", () => {
        if (activeHeroTrailer === trailerId) layer.classList.add("is-ready");
      }, { once: true });
      layer.replaceChildren(frame);
    }, 30);
  }

  const heroSoundBtn = byId("hero-trailer-sound");
  if (heroSoundBtn) {
    heroSoundBtn.addEventListener("click", () => {
      heroTrailerMuted = !heroTrailerMuted;
      heroSoundBtn.setAttribute("aria-pressed", String(!heroTrailerMuted));
      heroSoundBtn.textContent = heroTrailerMuted ? "Trailer audio: Off" : "Trailer audio: On";
      const frame = byId("hero-trailer-layer")?.querySelector("iframe");
      if (frame?.contentWindow) {
        frame.contentWindow.postMessage(
          JSON.stringify({ event: "command", func: heroTrailerMuted ? "mute" : "unMute", args: [] }),
          "https://www.youtube-nocookie.com"
        );
      }
    });
  }

  const discoverNode = byId("discover");
  if (discoverNode && window.MutationObserver) {
    new MutationObserver(() => {
      if (discoverNode.hidden) clearHeroTrailer();
      else renderHeroTrailer(catalog.get(state.title));
    }).observe(discoverNode, { attributes: true, attributeFilter: ["hidden"] });
  }

  function renderRecommendation(preferred = state.title, announce = true) {
    const matchesNow = reelTitles();
    const movie = matchesNow.find((item) => item.id === preferred)
      || matchesNow.find((item) => item.id === moods.get(state.mood).first)
      || matchesNow[0];
    state.title = movie?.id ?? "";
    state.expanded = false;
    if (movie && !movie.moods.includes(state.mood)) state.mood = movie.moods[0];
    if (state.title) store("title", state.title);
    store("mood", state.mood);
    byId("reel-all").setAttribute("aria-pressed", String(reelScope === "all"));
    byId("reel-mood").setAttribute("aria-pressed", String(reelScope === "mood"));
    byId("reel-mood").title = "Show " + state.mood + " picks";
    cinema?.sync(matchesNow, state.title);
    const activeIndex = matchesNow.findIndex((item) => item.id === state.title);
    if (activeIndex >= 0 && matchesNow.length > 1) {
      const nextMovie = matchesNow[(activeIndex + 1) % matchesNow.length];
      window.MoodHero?.prefetch(nextMovie);
      for (const step of [-2, -1, 1, 2]) {
        const adj = matchesNow[(activeIndex + step + matchesNow.length) % matchesNow.length];
        if (adj?.still) preloadStill(adj.still);
      }
    }
    renderBackdrops(movie);
    renderHeroTrailer(movie);
    renderMoods();
    updateFilterCount();
    window.MoodHero?.update(movie || null);
    byId("feature").hidden = !movie;
    byId("empty-results").hidden = Boolean(movie);
    byId("similar").hidden = !movie;
    renderFavoriteControls();
    if (!movie) {
      byId("empty-help").textContent = reelScope === "mood" ? "Try another mood or clear the filters." : "Clear the filters to browse the full catalog.";
      byId("result-announcement").textContent = "No matching titles for your " + state.mood + " mood.";
      return;
    }
    const poster = byId("feature-poster");
    poster.referrerPolicy = "no-referrer";
    poster.dataset.fallbackApplied = "";
    poster.onerror = () => {
      if (poster.dataset.fallbackApplied) return;
      poster.dataset.fallbackApplied = "1";
      const label = encodeURIComponent(String(movie.title || "Title").slice(0, 24));
      poster.src = `data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 500 750'%3E%3Crect width='500' height='750' fill='%231c1e26'/%3E%3Ctext x='32' y='660' fill='%23f7f6f6' font-family='Helvetica,Arial,sans-serif' font-size='26'%3E${label}%3C/text%3E%3C/svg%3E`;
    };
    poster.src = movie.poster;
    poster.alt = movie.title + " poster";
    [poster.width, poster.height] = movie.posterSize;
    const title = byId("film-title");
    title.textContent = movie.title;
    title.classList.toggle("long-title", movie.title.length > 28);
    title.tabIndex = -1;
    renderMetadata(movie);
    renderOverview();
    renderRelated();
    const play = byId("play-trailer");
    if (movie.trailer) {
      play.hidden = false;
      play.href = "https://www.youtube.com/watch?v=" + encodeURIComponent(movie.trailer);
      play.setAttribute("aria-label", "Play trailer for " + movie.title);
    } else {
      play.hidden = true;
      play.removeAttribute("href");
      play.removeAttribute("aria-label");
    }
    if (location.protocol === "file:") play.removeAttribute("aria-haspopup");
    const featureEl = byId("feature");
    if (featureEl) {
      featureEl.dataset.tmdbId = String(movie.tmdbId);
      featureEl.dataset.type = movie.type;
    }
    const watchBtn = byId("watch-feature");
    if (watchBtn) {
      watchBtn.href = movie.type === "tv"
        ? "/watch/tv/" + encodeURIComponent(movie.tmdbId) + "/1/1"
        : "/watch/movie/" + encodeURIComponent(movie.tmdbId);
      watchBtn.setAttribute("aria-label", "Watch " + movie.title);
    }
    const detailBtn = byId("detail-feature");
    if (detailBtn) {
      detailBtn.href = "/" + (movie.type === "tv" ? "tv" : "movie") + "/" + encodeURIComponent(movie.tmdbId);
      detailBtn.setAttribute("aria-label", "Open details for " + movie.title);
    }
    byId("share-feature").setAttribute("aria-label", "Share " + movie.title);
    if (announce) {
      byId("result-announcement").textContent = movie.title + ", " + movie.year + ". " + niceCount(matchesNow.length, "title") + " in the reel.";
    }
  }

  function focusFeature() {
    const target = byId("film-title");
    target.focus({ preventScroll: true });
    const rect = byId("feature").getBoundingClientRect();
    const headerBottom = document.querySelector(".site-header").getBoundingClientRect().bottom;
    if (rect.top < headerBottom || rect.top > innerHeight * .7) {
      byId("recommendation").scrollIntoView({ behavior: reducedMotion.matches ? "instant" : "smooth", block: "start" });
    }
  }

  function pickTitle(id, sourceDialog = null) {
    const movie = catalog.get(id);
    if (!movie) return;
    let cleared = false;
    if (sourceDialog) {
      if (!movie.moods.includes(state.mood)) state.mood = movie.moods[0];
      if (!matches(movie, state.filters)) {
        const filters = state.filters;
        if (filters.type !== movie.type) filters.type = "all";
        if (!movie.genres.some((genre) => filters.genres.includes(genre))) filters.genres = [];
        if (!movie.preferences.some((plot) => filters.plots.includes(plot))) filters.plots = [];
        if (movie.rating < filters.rating) filters.rating = 1;
        cleared = true;
      }
      closeWithoutReturn(sourceDialog);
    }
    renderRecommendation(movie.id);
    focusFeature();
    if (cleared) toast("Updated filters to show this title");
  }

  let previewedMood = null;

  function clearMoodPreview() {
    previewedMood?.classList.remove("is-previewing");
    previewedMood = null;
  }

  function dismissOutsideMood(event) {
    if (previewedMood && !previewedMood.contains(event.target)) clearMoodPreview();
  }
  document.addEventListener("pointerdown", dismissOutsideMood);
  document.addEventListener("focusin", dismissOutsideMood);
  moodList.addEventListener("pointerover", (event) => {
    const touch = event.pointerType === "touch";
    moodList.toggleAttribute("data-touch", touch);
    if (!touch) clearMoodPreview();
  });

  function collapseMoods() {
    clearMoodPreview();
    byId("mood-panel").classList.remove("is-open");
    byId("mobile-mood").setAttribute("aria-expanded", "false");
  }

  byId("mobile-mood").addEventListener("click", () => {
    clearMoodPreview();
    const open = byId("mood-panel").classList.toggle("is-open");
    byId("mobile-mood").setAttribute("aria-expanded", String(open));
  });

  moodButtons.forEach((button) => {
    button.addEventListener("click", (event) => {
      const touch = event.pointerType === "touch" || (!event.pointerType && event.detail > 0 && moodList.hasAttribute("data-touch"));
      if (touch && previewedMood !== button) {
        clearMoodPreview();
        previewedMood = button;
        button.classList.add("is-previewing");
        return;
      }
      reelScope = "mood";
      state.mood = button.dataset.mood;
      const chosenMood = moods.get(state.mood);
      renderRecommendation(chosenMood.currentId || chosenMood.first);
      collapseMoods();
      if (!desktopMood.matches) byId("mobile-mood").focus({ preventScroll: true });
    });
  });

  byId("show-more").addEventListener("click", () => {
    state.expanded = !state.expanded;
    renderOverview();
  });
  byId("theme-switch").addEventListener("click", () => {
    setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
  });
  byId("similar-grid").addEventListener("click", (event) => {
    const card = event.target.closest("[data-pick]");
    if (card) pickTitle(card.dataset.pick);
  });
  byId("reel-all").addEventListener("click", () => {
    reelScope = "all";
    renderRecommendation();
  });
  byId("reel-mood").addEventListener("click", () => {
    reelScope = "mood";
    renderRecommendation();
  });

  function enablePosterDepth() {
    const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)");
    let surface = null;
    let frame = 0;
    let pointerX = 0;
    let pointerY = 0;

    function clear() {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      if (surface) {
        surface.style.removeProperty("--look-x");
        surface.style.removeProperty("--look-y");
        surface = null;
      }
    }
    function paint() {
      frame = 0;
      const bounds = surface?.getBoundingClientRect();
      if (!bounds?.width || !bounds.height) return;
      const relative = (offset, size) => Math.max(-1, Math.min(1, 2 * offset / size - 1)).toFixed(3);
      surface.style.setProperty("--look-x", relative(pointerX - bounds.left, bounds.width));
      surface.style.setProperty("--look-y", relative(pointerY - bounds.top, bounds.height));
    }
    function move(event) {
      if (event.pointerType === "touch" || isReducedMotion() || document.documentElement.dataset.motion === "paused" || !finePointer.matches) {
        clear();
        return;
      }
      const next = event.target.closest(".hero, #feature, .title-card");
      if (surface !== next) clear();
      if (!next) return;
      surface = next;
      pointerX = event.clientX;
      pointerY = event.clientY;
      if (!frame) frame = requestAnimationFrame(paint);
    }
    for (const region of document.querySelectorAll(".hero, #feature, #similar-grid")) {
      region.addEventListener("pointermove", move, { passive: true });
      region.addEventListener("pointerleave", clear);
      region.addEventListener("pointercancel", clear);
    }
    finePointer.addEventListener("change", clear);
    reducedMotion.addEventListener("change", clear);
    window.addEventListener("blur", clear);
  }
  function pageShelf(direction) {
    const first = shelf.children[0];
    const second = shelf.children[1];
    if (!first || !second) return;
    const step = second.offsetLeft - first.offsetLeft;
    if (step <= 0) return;
    const count = Math.max(1, Math.floor((shelf.clientWidth + step - first.offsetWidth) / step));
    const current = Math.round(shelf.scrollLeft / step);
    shelf.scrollTo({ left: (current + direction * count) * step, behavior: reducedMotion.matches ? "instant" : "smooth" });
  }
  byId("next-picks").addEventListener("click", () => pageShelf(1));
  byId("previous-picks").addEventListener("click", () => pageShelf(-1));
  shelf.addEventListener("scroll", shelfButtons, { passive: true });
  if (window.ResizeObserver) new ResizeObserver(shelfButtons).observe(shelf);
  else window.addEventListener("resize", shelfButtons);
  shelf.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const card = event.target.closest("[data-pick]");
    const next = event.key === "ArrowLeft" ? card?.previousElementSibling : card?.nextElementSibling;
    if (next) {
      event.preventDefault();
      next.focus();
    }
  });

  function toggleFavorite(id) {
    const movie = catalog.get(id);
    if (!movie) return;
    const next = readFavorites([...state.favorites]);
    const add = !state.favorites.has(id);
    if (add) next.add(id);
    else next.delete(id);
    state.favorites = next;
    store("favorites", JSON.stringify([...next]));
    window.dispatchEvent(new CustomEvent("moodmovie:watch-updated"));
    renderFavoriteControls();
    if (byId("library").open) {
      const list = byId("library-list");
      const keepScroll = list.scrollTop;
      renderLibrary();
      list.scrollTop = keepScroll;
      const sameButton = list.querySelector('[data-save="' + id + '"]');
      (sameButton || byId("title-search")).focus({ preventScroll: true });
    } else {
      toast(add ? "Added to Favorites" : "Removed from Favorites");
    }
  }
  byId("save-feature").addEventListener("click", () => toggleFavorite(state.title));

  function updateDraftControls() {
    typeInputs.forEach((input) => { input.checked = draft.type === input.value; });
    genreInputs.forEach((input) => {
      input.checked = draft.genres.includes(input.value);
      const label = input.closest("label");
      if (label.hasAttribute("data-extra-genre")) label.hidden = !showAllGenres && !input.checked;
    });
    plotButtons.forEach((button) => button.setAttribute("aria-pressed", String(draft.plots.includes(button.dataset.pref))));
    byId("more-genres").setAttribute("aria-expanded", String(showAllGenres));
    byId("more-genres").textContent = showAllGenres ? "Show fewer genres" : "Show all genres";
    byId("more-genres").hidden = !byId("genre-options").querySelector("[data-extra-genre]");
    byId("min-rating").value = String(draft.rating);
    byId("rating-value").value = draft.rating + " / 10";
    const count = reelTitles(draft).length;
    byId("apply-filters").textContent = "Show " + niceCount(count, "match", "matches");
  }

  byId("open-filters").addEventListener("click", (event) => {
    draft = copyFilters(state.filters);
    showAllGenres = false;
    updateDraftControls();
    byId("filter-drawer").querySelector(".drawer-body").scrollTop = 0;
    openDialog(byId("filter-drawer"), event.currentTarget, byId("filter-drawer").querySelector("[data-close]"));
  });
  typeInputs.forEach((input) => input.addEventListener("change", () => {
    if (input.checked) draft.type = input.value;
    updateDraftControls();
  }));
  genreInputs.forEach((input) => input.addEventListener("change", () => {
    draft.genres = genreInputs.filter((option) => option.checked).map((option) => option.value);
    updateDraftControls();
  }));
  byId("more-genres").addEventListener("click", () => {
    showAllGenres = !showAllGenres;
    updateDraftControls();
  });
  plotButtons.forEach((button) => button.addEventListener("click", () => {
    const key = button.dataset.pref;
    draft.plots = draft.plots.includes(key) ? draft.plots.filter((plot) => plot !== key) : [...draft.plots, key];
    updateDraftControls();
  }));
  byId("min-rating").addEventListener("input", (event) => {
    draft.rating = Number(event.target.value);
    updateDraftControls();
  });
  byId("reset-draft").addEventListener("click", () => {
    draft = blankFilters();
    updateDraftControls();
  });
  byId("apply-filters").addEventListener("click", () => {
    state.filters = copyFilters(draft);
    renderRecommendation();
    byId("filter-drawer").close();
  });
  byId("clear-filters").addEventListener("click", () => {
    state.filters = blankFilters();
    renderRecommendation();
    byId("open-filters").focus({ preventScroll: true });
  });

  function searchText(text) {
    return String(text || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  }

  function phoneticText(text) {
    return searchText(text)
      .replace(/aa+/g, "a").replace(/ee+/g, "i").replace(/oo+/g, "u")
      .replace(/bh/g, "b").replace(/dh/g, "d").replace(/kh/g, "k")
      .replace(/ph/g, "f").replace(/sh/g, "s").replace(/v/g, "w");
  }

  function libraryRow(movie) {
    const row = element("div", "library-row");
    const pick = element("button", "pick-row");
    pick.type = "button";
    pick.dataset.pick = movie.id;
    pick.setAttribute("aria-label", "Choose " + movie.title + ", " + movie.year);
    const detail = element("span", "od-field od-fill");
    detail.append(element("strong", "", movie.title), element("small", "", movie.year + " · " + typeLabel(movie) + " · " + shortGenre(movie.genres[0])));
    pick.append(photo(movie, "poster"), detail);
    const save = element("button", "icon-button");
    save.type = "button";
    save.dataset.save = movie.id;
    const saved = state.favorites.has(movie.id);
    save.setAttribute("aria-pressed", String(saved));
    save.setAttribute("aria-label", (saved ? "Remove " : "Save ") + movie.title + (saved ? " from Favorites" : " to Favorites"));
    save.append(icon(saved ? "heart-fill" : "heart"));
    row.append(pick, save);
    return row;
  }

  function renderLibrary() {
    document.querySelectorAll("[data-scope]").forEach((button) =>
      button.setAttribute("aria-pressed", String(button.dataset.scope === state.scope))
    );
    byId("library-title").textContent = state.scope === "saved" ? "Your favorites" : "Find a title";
    const query = searchText(byId("title-search").value);
    const pQuery = phoneticText(query);
    const list = byId("library-list");
    const results = movies.filter((movie) => {
      if (!(state.scope === "all" || state.favorites.has(movie.id))) return false;
      if (!query) return true;
      return searchText(movie.title).includes(query)
        || phoneticText(movie.title).includes(pQuery)
        || String(movie.year || "") === query
        || String(movie.tmdbId || "") === query
        || String(movie.imdbId || "").toLowerCase() === query;
    });
    if (results.length) {
      const visible = results.slice(0, 80).map(libraryRow);
      if (results.length > 80) {
        const hint = element("p", "about-note", `Showing 80 of ${results.length} matches — type a title to narrow results.`);
        visible.push(hint);
      }
      list.replaceChildren(...visible);
      return;
    }
    const empty = element("div", "empty-list");
    const noFavorites = state.scope === "saved" && state.favorites.size === 0;
    empty.append(element("h3", "", noFavorites ? "No saved titles yet" : "No titles found"));
    empty.append(element("p", "", noFavorites
      ? "Tap the heart on a movie or show to keep it here."
      : "Try another title or search the full catalog."));
    const browse = element("button", "text-button", "Browse all titles");
    browse.type = "button";
    browse.dataset.browse = "all";
    empty.append(browse);
    list.replaceChildren(empty);
  }

  function openLibrary(scope, trigger) {
    state.scope = scope;
    byId("title-search").value = "";
    renderFavoriteControls();
    renderLibrary();
    byId("library-list").scrollTop = 0;
    openDialog(byId("library"), trigger, byId("title-search"));
  }

  byId("browse-titles").addEventListener("click", (event) => openLibrary("all", event.currentTarget));
  byId("favorites-nav").addEventListener("click", (event) => openLibrary("saved", event.currentTarget));
  byId("search-favorites").addEventListener("click", (event) => openLibrary("all", event.currentTarget));
  document.querySelectorAll("[data-scope]").forEach((button) => button.addEventListener("click", () => {
    state.scope = button.dataset.scope;
    renderLibrary();
    byId("library-list").scrollTop = 0;
  }));
  byId("title-search").addEventListener("input", () => {
    renderLibrary();
    byId("library-list").scrollTop = 0;
  });
  byId("library-list").addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.pick) pickTitle(button.dataset.pick, byId("library"));
    else if (button.dataset.save) toggleFavorite(button.dataset.save);
    else if (button.dataset.browse) {
      state.scope = "all";
      byId("title-search").value = "";
      renderLibrary();
      byId("title-search").focus();
    }
  });

  function playMovieTrailer(movie, event, trigger = event.currentTarget) {
    if (location.protocol === "file:" || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (!movie?.trailer) return;
    event.preventDefault();
    byId("trailer-title").textContent = movie.title + " trailer";
    const directLink = byId("trailer-external");
    directLink.href = trigger.href;
    const frame = element("iframe");
    frame.src = "https://www.youtube-nocookie.com/embed/" + encodeURIComponent(movie.trailer) + "?autoplay=1&rel=0&playsinline=1";
    frame.title = movie.title + " trailer";
    frame.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
    frame.allowFullscreen = true;
    frame.referrerPolicy = "strict-origin-when-cross-origin";
    byId("player").replaceChildren(frame);
    clearHeroTrailer();
    openDialog(byId("trailer-dialog"), trigger, byId("trailer-dialog").querySelector("[data-close]"));
  }
  byId("play-trailer").addEventListener("click", (event) => playMovieTrailer(catalog.get(state.title), event));

  byId("share-feature").addEventListener("click", (event) => {
    const movie = catalog.get(state.title);
    if (!movie) return;
    byId("share-title").textContent = "Share " + movie.title;
    byId("share-url").value = movie.source;
    byId("copy-status").textContent = "";
    openDialog(byId("share-dialog"), event.currentTarget, byId("copy-link"));
  });
  byId("copy-link").addEventListener("click", async () => {
    const field = byId("share-url");
    const link = field.value;
    let copied = false;
    try {
      await navigator.clipboard.writeText(link);
      copied = true;
    } catch {
      field.focus();
      field.select();
      try { copied = document.execCommand("copy"); } catch { /* The selected link can be copied manually. */ }
    }
    if (byId("share-dialog").open && field.value === link) {
      byId("copy-status").textContent = copied ? "Title link copied." : "The link is selected. Use your device’s Copy command.";
    }
  });

  function renderProfile() {
    const authUser = window.__APP_AUTH__?.authenticated ? window.__APP_AUTH__.user : null;
    if (authUser && authUser.name && state.name === "Movie lover") {
      state.name = authUser.name.slice(0, 32);
    }
    byId("profile-display").textContent = state.name;
    byId("profile-name").value = state.name;
    byId("profile-name").setCustomValidity("");
    byId("profile-open").setAttribute("aria-label", "Open profile for " + state.name);
    byId("profile-favorites").textContent = niceCount(state.favorites.size, "saved favorite");
    const authMeta = byId("profile-auth-meta");
    if (authMeta) {
      authMeta.hidden = !authUser;
      if (authUser) {
        byId("profile-auth-email").textContent = authUser.email || "—";
        byId("profile-auth-method").textContent = authUser.authMethod || "Google Account";
      }
    }
  }
  window.addEventListener("moodmovie:auth-updated", (event) => {
    const u = event.detail?.authenticated ? event.detail.user : null;
    if (u?.name) {
      state.name = u.name.slice(0, 32);
      store("name", state.name);
    }
    renderProfile();
  });
  byId("profile-open").addEventListener("click", (event) => {
    renderProfile();
    openDialog(byId("profile-dialog"), event.currentTarget, byId("profile-dialog").querySelector("[data-close]"));
  });
  function saveName() {
    const input = byId("profile-name");
    const name = input.value.trim();
    if (!name) {
      input.setCustomValidity("Enter a display name.");
      input.reportValidity();
      input.focus();
      return;
    }
    state.name = name.slice(0, 32);
    store("name", state.name);
    renderProfile();
    byId("profile-dialog").close();
    toast("Display name saved");
  }
  byId("profile-name").addEventListener("input", (event) => event.target.setCustomValidity(""));
  byId("profile-name").addEventListener("keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); saveName(); }
  });
  byId("profile-save").addEventListener("click", saveName);
  byId("profile-favorites-open").addEventListener("click", () => {
    closeWithoutReturn(byId("profile-dialog"));
    openLibrary("saved", byId("profile-open"));
  });
  byId("donate-open")?.addEventListener("click", (event) => {
    openDialog(byId("about-dialog"), event.currentTarget, byId("about-dialog").querySelector("[data-close]"));
  });
  byId("privacy-open")?.addEventListener("click", (event) => {
    openDialog(byId("privacy-dialog"), event.currentTarget, byId("privacy-dialog").querySelector("[data-close]"));
  });

  byId("home-link").addEventListener("click", (event) => {
    event.preventDefault();
    reelScope = "all";
    collapseMoods();
    renderRecommendation(state.title);
    window.scrollTo({ top: 0, behavior: isReducedMotion() ? "instant" : "smooth" });
  });
  byId("discover-nav").addEventListener("click", (event) => {
    event.preventDefault();
    byId("recommendation").focus({ preventScroll: true });
    byId("recommendation").scrollIntoView({ behavior: isReducedMotion() ? "instant" : "smooth", block: "start" });
  });
  window.addEventListener("storage", (event) => {
    if (event.key === "moodmovie.favorites" || event.key === null) {
      state.favorites = readFavorites();
      renderFavoriteControls();
      if (byId("library").open) renderLibrary();
    }
    if (event.key === "moodmovie.theme" || event.key === null) {
      setTheme(stored("theme", "dark"), false);
    }
    if (event.key === "moodmovie.name" || event.key === null) {
      state.name = stored("name", "Movie lover").trim().slice(0, 32) || "Movie lover";
      if (!byId("profile-dialog").open) renderProfile();
    }
  });

  function startMoodRhythm() {
    let beat = 0;
    const keys = moodButtons.map((b) => b.dataset.mood);

    function slideMoodPoster(moodKey) {
      const entry = moods.get(moodKey);
      if (!entry || !entry.slot || entry.pool.length < 2) return;
      if (entry.button.matches(":hover, :focus-within, .is-previewing")) return;

      entry.cursor = (entry.cursor + 1) % entry.pool.length;
      const nextMovie = entry.pool[entry.cursor];
      if (!nextMovie || !nextMovie.poster || nextMovie.poster === entry.poster) return;

      const preload = new Image();
      preload.decoding = "async";
      preload.onload = () => {
        if (!entry.slot.isConnected) return;
        const currentImgs = Array.from(entry.slot.querySelectorAll(".mood-poster"));
        const previous = currentImgs[currentImgs.length - 1];
        // Clean up any stale transitioning images
        currentImgs.slice(0, -1).forEach((el) => el.remove());

        const incoming = document.createElement("img");
        incoming.className = "mood-poster mood-poster-in";
        incoming.src = nextMovie.poster;
        incoming.alt = "";
        incoming.width = nextMovie.posterSize?.[0] || 500;
        incoming.height = nextMovie.posterSize?.[1] || 750;
        incoming.decoding = "async";

        if (previous) {
          previous.classList.remove("mood-poster-in");
          previous.classList.add("mood-poster-out");
          const removePrev = () => { if (previous.isConnected) previous.remove(); };
          previous.addEventListener("animationend", removePrev, { once: true });
          setTimeout(removePrev, 960);
        }

        entry.slot.append(incoming);
        entry.button.classList.add("is-beating");
        setTimeout(() => entry.button.classList.remove("is-beating"), 850);

        entry.poster = nextMovie.poster;
        entry.currentId = nextMovie.id;
        if (moodKey === state.mood) {
          for (const id of ["mobile-mood-poster", "match-mood-poster"]) {
            const p = byId(id);
            if (p) p.setAttribute("src", nextMovie.poster);
          }
        }
      };
      preload.src = nextMovie.poster;
    }

    setInterval(() => {
      if (document.hidden || isReducedMotion()) return;
      const discover = byId("discover");
      if (discover && discover.hidden) return;
      const moodKey = keys[beat % keys.length];
      beat = (beat + 1) % keys.length;
      slideMoodPoster(moodKey);
    }, 2400);
  }

  cinema = window.WinterCinema.mount({
    movies,
    selectTitle: (id, announce) => renderRecommendation(id, announce),
    viewDetails: focusFeature
  });
  enablePosterDepth();
  setTheme(stored("theme", "dark"), false);
  renderProfile();
  renderRecommendation(state.title, false);
  startMoodRhythm();

  window.addEventListener("moodmovie:settings-updated", (event) => {
    const keys = event.detail?.changedKeys || [];
    if (keys.includes("heroTrailers") || keys.includes("motionMode")) {
      renderHeroTrailer(catalog.get(state.title));
    }
    if (keys.includes("theme") && event.detail?.source !== "header") {
      setTheme(stored("theme", "dark"), false);
    }
  });

  window.addEventListener("moodmovie:catalog-updated", () => {
    movies = (Array.isArray(window.MOOD_MOVIES) ? window.MOOD_MOVIES : [])
      .filter((movie) => !isUpcomingTitle(movie));
    catalog = new Map(movies.map((movie) => [movie.id, movie]));
    for (const [key, entry] of moods.entries()) {
      entry.pool = movies.filter((m) => Array.isArray(m.moods) && m.moods[0] === key);
    }
    if (byId("library")?.open) renderLibrary();
  });
})();
