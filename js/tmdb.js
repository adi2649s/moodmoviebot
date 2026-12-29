import { isReleasedTitle } from "./release.js";
import { advancedSearch } from "./searchEngine.js";

const detailCache = new Map();
const seasonCache = new Map();

export function getLocalCatalog() {
  return Array.isArray(window.MOOD_MOVIES) ? window.MOOD_MOVIES : [];
}

export function getStreamableCatalog() {
  return getLocalCatalog().filter((item) => isReleasedTitle(item));
}

export function findLocalByTmdb(type, tmdbId) {
  const normalizedType = type === "tv" ? "tv" : "movie";
  const target = String(tmdbId);
  return getLocalCatalog().find(
    (item) => item.type === normalizedType && String(item.tmdbId) === target
  ) || null;
}

export function fallbackPosterDataUri(title = "Title", type = "movie") {
  const safe = String(title).replace(/[<>&"']/g, "");
  const label = type === "tv" ? "SERIES" : "MOVIE";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 750" width="500" height="750"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1d1f27"/><stop offset="100%" stop-color="#0d0e12"/></linearGradient></defs><rect width="500" height="750" fill="url(#g)"/><rect x="32" y="36" width="96" height="28" rx="14" fill="#e50914"/><text x="80" y="55" text-anchor="middle" fill="#fff" font-family="Helvetica,Arial,sans-serif" font-weight="700" font-size="12">${label}</text><text x="32" y="640" fill="#f7f6f6" font-family="Helvetica,Arial,sans-serif" font-weight="700" font-size="28">${safe.slice(0, 26)}</text></svg>`;
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
}

export function isTmdbConfigured() {
  return false;
}

export async function getTrendingTitles() {
  const seen = new Set();
  const candidates = getStreamableCatalog().filter((m) => {
    if (!m.trending || !m.poster) return false;
    const key = `${m.type}:${m.tmdbId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // Respect live Top 10 trendingRank first (#1..#10), then curated popular high-rated titles
  return candidates.sort((a, b) => {
    const aRank = Number.isFinite(a.trendingRank) ? a.trendingRank : 9999;
    const bRank = Number.isFinite(b.trendingRank) ? b.trendingRank : 9999;
    if (aRank !== bRank) return aRank - bRank;
    const aTier = (a.popular ? 2 : 0) + ((a.rating || 0) >= 7.5 ? 1 : 0);
    const bTier = (b.popular ? 2 : 0) + ((b.rating || 0) >= 7.5 ? 1 : 0);
    if (bTier !== aTier) return bTier - aTier;
    return 0;
  });
}

export async function getPopularTitles(type = "all") {
  return getStreamableCatalog().filter(
    (m) => (m.popular || m.rating >= 7.8) && (type === "all" || m.type === type)
  );
}

export async function getNewlyAddedTitles(type = "all") {
  const seen = new Set();
  const candidates = [];
  const list = getStreamableCatalog();
  for (let idx = 0; idx < list.length; idx += 1) {
    const item = list[idx];
    if (!item?.poster) continue;
    if (type !== "all" && item.type !== type) continue;
    const key = `${item.type}:${item.tmdbId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({ item, idx });
  }
  candidates.sort((a, b) => {
    const aAdded = a.item.addedAt || "";
    const bAdded = b.item.addedAt || "";
    if (aAdded !== bAdded) return bAdded.localeCompare(aAdded);
    if (Boolean(aAdded) && aAdded === bAdded) return b.idx - a.idx;
    const aRel = a.item.releaseDate || "";
    const bRel = b.item.releaseDate || "";
    if (aRel !== bRel) return bRel.localeCompare(aRel);
    const yearDiff = (Number(b.item.year) || 0) - (Number(a.item.year) || 0);
    if (yearDiff !== 0) return yearDiff;
    return b.idx - a.idx;
  });
  return candidates.slice(0, 24).map((entry) => entry.item);
}

export async function getTitleDetails(type, tmdbId) {
  const normalizedType = type === "tv" ? "tv" : "movie";
  const key = `${normalizedType}:${tmdbId}`;
  if (detailCache.has(key)) return detailCache.get(key);

  const local = findLocalByTmdb(normalizedType, tmdbId);
  if (local) {
    detailCache.set(key, local);
    return local;
  }

  // Keyless fallback so direct deep links to any TMDB ID stay playable
  const synthetic = {
    id: `tmdb-${normalizedType}-${tmdbId}`,
    tmdbId: Number(tmdbId) || tmdbId,
    type: normalizedType,
    title: `${normalizedType === "tv" ? "Series" : "Movie"} #${tmdbId}`,
    year: "",
    rating: null,
    ratingSource: "User",
    runtime: "",
    genres: [normalizedType === "tv" ? "TV Series" : "Movie"],
    plot: "Streaming directly across the 13 configured playback providers.",
    source: `https://www.themoviedb.org/${normalizedType}/${tmdbId}`,
    poster: fallbackPosterDataUri(`#${tmdbId}`, normalizedType),
    posterSize: [500, 750],
    still: "",
    seasons: normalizedType === "tv"
      ? [{ season: 1, name: "Season 1", episodeCount: 10 }]
      : undefined
  };
  detailCache.set(key, synthetic);
  return synthetic;
}

export async function getSeasonEpisodes(tmdbId, seasonNumber, fallbackSeasons = []) {
  const sNum = Number(seasonNumber) || 1;
  const cacheKey = `${tmdbId}:s${sNum}`;
  if (seasonCache.has(cacheKey)) return seasonCache.get(cacheKey);

  const localSeason = (fallbackSeasons || []).find((s) => Number(s.season) === sNum);
  const count = localSeason?.episodeCount || 10;
  const names = Array.isArray(localSeason?.episodes) ? localSeason.episodes : [];
  const episodes = Array.from({ length: count }, (_, idx) => {
    const epNum = idx + 1;
    return {
      episode: epNum,
      name: names[idx] || `Episode ${epNum}`,
      overview: "",
      runtime: "",
      airDate: ""
    };
  });
  seasonCache.set(cacheKey, episodes);
  return episodes;
}

function normalizeSearch(text) {
  return String(text || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export async function searchTitles(query, typeFilter = "all") {
  if (typeof window.__refreshMoodCatalog === "function") {
    await window.__refreshMoodCatalog();
  }
  const q = String(query || "").trim();
  const scope = typeFilter === "movie" || typeFilter === "tv" || typeFilter === "anime" || typeFilter === "new"
    ? typeFilter
    : "all";
  if (!q) {
    return getStreamableCatalog().filter((item) => {
      if (scope === "movie") return item.type === "movie";
      if (scope === "tv") return item.type === "tv";
      if (scope === "new") return Boolean(item.addedAt);
      return true;
    }).sort((a, b) => (b.addedAt || "").localeCompare(a.addedAt || ""));
  }
  const res = advancedSearch(q, { scope, maxMatches: 240, maxRelated: 0 });
  return res.matches.map((entry) => entry.item);
}
