/**
 * Lightweight SPA router supporting clean History API paths
 * (`/watch/movie/693134?server=vidy`, `/watch/tv/1396/1/1?server=naafiri`,
 * `/movie/693134`, `/tv/1396`, `/search?q=dune`)
 * as well as hash URLs (`#/watch/...`) when opened from disk or static hosts.
 */

const listeners = new Set();

function getEffectivePathAndSearch() {
  if (location.hash && location.hash.startsWith("#/")) {
    const raw = location.hash.slice(1);
    const qIdx = raw.indexOf("?");
    if (qIdx >= 0) {
      return { pathname: raw.slice(0, qIdx), search: raw.slice(qIdx) };
    }
    return { pathname: raw, search: "" };
  }
  return { pathname: location.pathname, search: location.search };
}

export function parseRoute() {
  const { pathname, search } = getEffectivePathAndSearch();
  const params = new URLSearchParams(search);
  const cleanPath = pathname.replace(/\/+$/, "") || "/";

  // /watch/movie/{tmdb_id}?server=vidy&party=CODE
  const watchMovieMatch = cleanPath.match(/^\/watch\/movie\/([^/]+)$/i);
  if (watchMovieMatch) {
    return {
      view: "watch",
      type: "movie",
      tmdbId: decodeURIComponent(watchMovieMatch[1]),
      season: null,
      episode: null,
      server: params.get("server") || "",
      party: params.get("party") ? params.get("party").toUpperCase() : ""
    };
  }

  // /watch/tv/{tmdb_id}/{season}/{episode}?server=naafiri&party=CODE
  const watchTvMatch = cleanPath.match(/^\/watch\/tv\/([^/]+)(?:\/(\d+)(?:\/(\d+))?)?$/i);
  if (watchTvMatch) {
    return {
      view: "watch",
      type: "tv",
      tmdbId: decodeURIComponent(watchTvMatch[1]),
      season: Number(watchTvMatch[2] || 1) || 1,
      episode: Number(watchTvMatch[3] || 1) || 1,
      server: params.get("server") || "",
      party: params.get("party") ? params.get("party").toUpperCase() : ""
    };
  }

  // /movie/{tmdb_id} or /tv/{tmdb_id}
  const detailMatch = cleanPath.match(/^\/(movie|tv)\/([^/]+)$/i);
  if (detailMatch) {
    return {
      view: "detail",
      type: detailMatch[1].toLowerCase(),
      tmdbId: decodeURIComponent(detailMatch[2])
    };
  }

  // /party or /party/{code}
  const partyMatch = cleanPath.match(/^\/party(?:\/([^/]+))?$/i);
  if (partyMatch) {
    return {
      view: "party",
      code: partyMatch[1] ? decodeURIComponent(partyMatch[1]).toUpperCase() : "",
      type: params.get("type") || "",
      tmdbId: params.get("tmdb") || "",
      season: Number(params.get("season") || 1) || 1,
      episode: Number(params.get("episode") || 1) || 1
    };
  }

  // /login
  if (cleanPath === "/login") {
    return { view: "login" };
  }

  // /reels?genre=...&type=...&tmdb=...
  if (cleanPath === "/reels") {
    return {
      view: "reels",
      genre: params.get("genre") || "All",
      type: params.get("type") || "all",
      tmdbId: params.get("tmdb") || ""
    };
  }

  // /search?q=...&type=...&genre=...
  if (cleanPath === "/search") {
    return {
      view: "search",
      query: params.get("q") || "",
      type: params.get("type") || "all",
      genre: params.get("genre") || "All"
    };
  }

  if (cleanPath === "/" || cleanPath === "/index.html") {
    return { view: "home" };
  }

  return { view: "not-found", path: cleanPath };
}

export function buildPath(path) {
  if (location.protocol === "file:") {
    return "#" + (path.startsWith("/") ? path : "/" + path);
  }
  return path.startsWith("/") ? path : "/" + path;
}

export function navigate(path, { replace = false, scroll = true } = {}) {
  const target = buildPath(path);
  if (location.protocol === "file:") {
    if (replace) history.replaceState(null, "", target);
    else location.hash = target;
  } else if (replace) {
    history.replaceState(null, "", target);
  } else {
    history.pushState(null, "", target);
  }
  if (scroll) window.scrollTo({ top: 0, behavior: "instant" });
  const route = parseRoute();
  listeners.forEach((fn) => fn(route));
}

export function subscribeRoute(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

window.addEventListener("popstate", () => {
  const route = parseRoute();
  listeners.forEach((fn) => fn(route));
});

window.addEventListener("hashchange", () => {
  const route = parseRoute();
  listeners.forEach((fn) => fn(route));
});
