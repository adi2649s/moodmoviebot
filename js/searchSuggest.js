/**
 * Smart header search combobox backed by the trained hybrid searchEngine.
 */
import { navigate } from "./router.js";
import {
  advancedSearch,
  buildIndex,
  clearRecentSearches,
  plotSimilarity,
  recordSearchPick,
  relatedTo,
  norm
} from "./searchEngine.js";

const SCOPES = [
  { id: "all", label: "All" },
  { id: "movie", label: "Movies" },
  { id: "tv", label: "Series" },
  { id: "anime", label: "Anime" },
  { id: "new", label: "New" }
];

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
  const lower = String(text).toLowerCase();
  const at = lower.indexOf(query.toLowerCase());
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

function createGroupLabel(text, hint, actionLabel = "", onAction = null) {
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
  if (actionLabel && typeof onAction === "function") {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ss-group-clear";
    btn.textContent = actionLabel;
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onAction();
    });
    group.append(btn);
  }
  return group;
}

function createOption(entry, query, index, { plotScore = null, badge = "" } = {}) {
  const option = document.createElement("button");
  option.type = "button";
  option.className = "ss-option";
  option.id = `ss-option-${index}`;
  option.setAttribute("role", "option");
  option.setAttribute("aria-selected", "false");
  option.dataset.path = detailPath(entry.item);
  option.dataset.itemId = entry.item.id || "";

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

  const titleRow = document.createElement("span");
  titleRow.className = "ss-title-row";
  const title = document.createElement("span");
  title.className = "ss-title";
  highlightTitle(title, entry.item.title, query);
  titleRow.append(title);

  const tag = badge || (entry.isNew ? "New" : "");
  if (tag) {
    const pill = document.createElement("span");
    pill.className = `ss-badge ${tag === "New" ? "is-new" : ""}`;
    pill.textContent = tag;
    titleRow.append(pill);
  }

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
  copy.append(titleRow, meta);
  option.append(copy);

  option.append(icon("i-chevron-right", "ss-go od-icon"));
  return option;
}

function createEmpty(query) {
  const empty = document.createElement("div");
  empty.className = "ss-empty";
  empty.setAttribute("role", "status");
  empty.append("No title, actor, genre, or plot matches ");
  const strong = document.createElement("strong");
  strong.textContent = `“${query}”`;
  empty.append(strong, ".");
  const hint = document.createElement("span");
  hint.className = "ss-empty-hint";
  hint.textContent = "Try a year (2023), director (nolan), mood (thriller), IMDb ID (tt...), or switch scope.";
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

  const scopeBar = document.createElement("div");
  scopeBar.className = "ss-scopes";
  scopeBar.setAttribute("role", "group");
  scopeBar.setAttribute("aria-label", "Filter search scope");
  let activeScope = "all";

  const scopeButtons = SCOPES.map((sc) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `ss-scope-pill ${sc.id === activeScope ? "is-active" : ""}`;
    btn.dataset.scope = sc.id;
    btn.textContent = sc.label;
    btn.setAttribute("aria-pressed", String(sc.id === activeScope));
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      activeScope = sc.id;
      scopeButtons.forEach((b) => {
        const active = b.dataset.scope === activeScope;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-pressed", String(active));
      });
      render(input.value);
      input.focus();
    });
    scopeBar.append(btn);
    return btn;
  });

  const list = document.createElement("div");
  list.className = "ss-list";
  list.id = "header-search-suggestions-list";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Search suggestions");
  panel.append(scopeBar, list);

  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "false");
  input.setAttribute("aria-controls", list.id);

  window.__rel = (title) => {
    const best = buildIndex().find((entry) => entry.title === norm(title));
    if (!best) return [];
    return relatedTo(best, new Set(), 10).map((hit) => ({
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
  let lastIndexById = new Map();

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

  function go(path, itemId = "") {
    if (itemId && lastIndexById.has(itemId)) {
      recordSearchPick(input.value, lastIndexById.get(itemId).item);
    } else if (input.value.trim()) {
      recordSearchPick(input.value, null);
    }
    close();
    input.blur();
    navigate(path);
  }

  function render(rawQuery) {
    const query = rawQuery.trim();
    const result = advancedSearch(query, {
      scope: activeScope,
      maxMatches: 8,
      maxRelated: 3,
      onBundleReady: () => {
        if (!panel.hidden) render(input.value);
      }
    });
    const totalCount = buildIndex().length;
    lastIndexById = new Map(buildIndex().map((e) => [e.item.id, e]));
    const parts = [];
    options = [];
    let footerNode = null;

    if (!query) {
      if (result.recentSearches.length) {
        parts.push(createGroupLabel("Recent searches", "", "Clear", () => {
          clearRecentSearches();
          render(input.value);
        }));
        const chipRow = document.createElement("div");
        chipRow.className = "ss-recent-row";
        for (const recent of result.recentSearches) {
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className = "ss-recent-chip";
          chip.textContent = recent;
          chip.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            input.value = recent;
            render(recent);
            input.focus();
          });
          chipRow.append(chip);
        }
        parts.push(chipRow);
      }

      if (result.newlyAdded.length) {
        parts.push(createGroupLabel("Newly added", `${totalCount.toLocaleString()} total`));
        for (const entry of result.newlyAdded) {
          const option = createOption(entry, "", options.length, { badge: "New" });
          options.push(option);
          parts.push(option);
        }
      }

      if (result.trending.length && activeScope !== "new") {
        parts.push(createGroupLabel("Trending right now", ""));
        for (const entry of result.trending.slice(0, 4)) {
          const option = createOption(entry, "", options.length);
          options.push(option);
          parts.push(option);
        }
      }
    } else if (result.hits.length) {
      if (result.didYouMean) {
        const dym = document.createElement("div");
        dym.className = "ss-dym";
        dym.append("Showing closest match for ");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ss-dym-btn";
        btn.textContent = result.didYouMean;
        btn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          input.value = result.didYouMean;
          render(result.didYouMean);
        });
        dym.append(btn);
        parts.push(dym);
      }

      parts.push(createGroupLabel(
        result.total > result.hits.length ? "Best matches" : "Matches",
        result.total > result.hits.length ? `${result.total} found` : ""
      ));
      for (const hit of result.hits) {
        const option = createOption(hit.entry, query, options.length, { badge: hit.badge });
        options.push(option);
        parts.push(option);
      }
      if (result.related.length) {
        parts.push(createGroupLabel(`More like ${result.best.item.title}`, "similar DNA"));
        for (const hit of result.related) {
          const option = createOption(hit.entry, "", options.length, { plotScore: hit.plot });
          options.push(option);
          parts.push(option);
        }
      }
      footerNode = document.createElement("button");
      footerNode.type = "button";
      footerNode.className = "ss-footer";
      footerNode.dataset.search = query;
      footerNode.append(`See all ${result.total.toLocaleString()} ${result.total === 1 ? "result" : "results"} for `);
      const strong = document.createElement("strong");
      strong.textContent = `“${query}”`;
      footerNode.append(strong);
      const hint = document.createElement("kbd");
      hint.textContent = "↵";
      footerNode.append(hint);
    } else {
      list.replaceChildren(createEmpty(query));
      panel.replaceChildren(scopeBar, list);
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
    panel.replaceChildren(scopeBar, list);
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
    if (typeof window.__refreshMoodCatalog === "function") {
      window.__refreshMoodCatalog().then((updated) => {
        if (updated && !panel.hidden) render(input.value);
      });
    }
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
        go(options[activeIndex].dataset.path, options[activeIndex].dataset.itemId);
      } else if (input.value.trim()) {
        recordSearchPick(input.value, null);
      }
    }
  });

  panel.addEventListener("click", (event) => {
    const footer = event.target.closest(".ss-footer");
    if (footer) {
      const qs = new URLSearchParams();
      if (footer.dataset.search) qs.set("q", footer.dataset.search);
      if (activeScope === "movie" || activeScope === "tv") qs.set("type", activeScope);
      else if (activeScope === "anime") qs.set("genre", "Anime");
      go(`/search?${qs.toString()}`);
      return;
    }
    const option = event.target.closest(".ss-option");
    if (option) go(option.dataset.path, option.dataset.itemId);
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
